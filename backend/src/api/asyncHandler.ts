import type { NextFunction, Request, RequestHandler, Response, Router } from 'express'
import { log } from '../lib/logger'

// Express 4 does not forward rejected promises to error middleware, so an
// unhandled rejection in an async handler crashes the process. This wraps a
// Router's layers so every async handler's rejection becomes a safe 500.
type RouteLayer = { route?: { stack: Array<{ handle: RequestHandler }> } }
type NonRouteLayer = { handle?: RequestHandler }

export function wrapRouterAsyncErrors(router: Router) {
  const stack = (router as unknown as { stack: RouteLayer[] }).stack
  for (const layer of stack) {
    if (layer.route) {
      for (const routeLayer of layer.route.stack) {
        routeLayer.handle = wrapHandler(routeLayer.handle)
      }
      continue
    }
    const nonRoute = layer as unknown as NonRouteLayer
    if (typeof nonRoute.handle === 'function') {
      nonRoute.handle = wrapHandler(nonRoute.handle as RequestHandler)
    }
  }
  return router
}

function wrapHandler(original: RequestHandler): RequestHandler {
  if (original.constructor?.name !== 'AsyncFunction') return original
  return function wrapped(req: Request, res: Response, next: NextFunction) {
    let out: unknown
    try {
      out = original(req, res, next)
    } catch (err) {
      safeError(req, res, next, err)
      return
    }
    if (out && typeof (out as Promise<unknown>).catch === 'function') {
      ;(out as Promise<unknown>).catch((err) => safeError(req, res, next, err))
    }
  }
}

function safeError(req: Request, res: Response, next: NextFunction, err: unknown) {
  if (res.headersSent || res.destroyed) {
    next(err)
    return
  }
  // Never leak internal details (Prisma/viem/driver internals) to the client.
  log.error(`Request ${req.method} ${req.originalUrl} failed`, err)
  res.status(500).json({ error: 'Internal error' })
}
