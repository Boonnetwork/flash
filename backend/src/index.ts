import http from 'http'
import express from 'express'
import cors from 'cors'
import { WebSocketServer, type WebSocket } from 'ws'
import { config } from './config'
import { log } from './lib/logger'
import { bus } from './lib/events'
import { prisma } from './db'
import { hashToken } from './lib/crypto'
import { authRouter } from './api/auth'
import { api } from './api/routes'
import { wrapRouterAsyncErrors } from './api/asyncHandler'
import { engineManager } from './services/engineManager'

// ---------------------------------------------------------------------------
// HTTP + WebSocket server. REST under /api, live log stream at /ws.
// ---------------------------------------------------------------------------

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))

app.get('/health', (_req, res) => res.json({ ok: true, ts: Date.now() }))
app.get('/healthz', (_req, res) => res.json({ status: 'ok', ts: Date.now() }))
app.use('/api/auth', wrapRouterAsyncErrors(authRouter))
app.use('/api', wrapRouterAsyncErrors(api))

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

// Authenticate the /ws stream. The client must pass ?token=<bearer> in the URL,
// matching the same hash that guards the REST routes.
async function isAuthed(token: string | undefined): Promise<boolean> {
  if (!token) return false
  const session = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) } })
  return Boolean(session && session.expiresAt > new Date())
}

// Upgrade throttling and per-token socket caps: an unauthenticated flood must
// not drive a DB lookup per connection, and a valid token must not be able to
// open unbounded subscriptions.
const wsAttempts = new Map<string, { count: number; resetAt: number }>()
const WS_WINDOW_MS = 60_000
const WS_MAX_ATTEMPTS = 30
const MAX_SOCKETS_PER_TOKEN = 5
const socketsByToken = new Map<string, Set<WebSocket>>()

function wsRateLimited(ip: string): boolean {
  const now = Date.now()
  const b = wsAttempts.get(ip)
  if (!b || b.resetAt < now) {
    wsAttempts.set(ip, { count: 1, resetAt: now + WS_WINDOW_MS })
    return false
  }
  b.count++
  return b.count > WS_MAX_ATTEMPTS
}

wss.on('connection', (socket: WebSocket, req) => {
  const ip = req.socket.remoteAddress ?? 'unknown'
  if (wsRateLimited(ip)) {
    socket.close(4008, 'too many connections')
    return
  }
  const url = new URL(req.url ?? '', 'http://localhost')
  const token = url.searchParams.get('token') ?? undefined
  isAuthed(token)
    .then((ok) => {
      if (!ok) {
        socket.close(4001, 'unauthorized')
        return
      }
      const tokenKey = hashToken(token!)
      let set = socketsByToken.get(tokenKey)
      if (!set) {
        set = new Set()
        socketsByToken.set(tokenKey, set)
      }
      if (set.size >= MAX_SOCKETS_PER_TOKEN) {
        socket.close(4008, 'too many sockets for this token')
        return
      }
      set.add(socket)
      // Re-validate the session periodically: a socket must not stay subscribed
      // after the session is revoked (logout, password change, expiry).
      const authCheck = setInterval(() => {
        isAuthed(token)
          .then((stillValid) => {
            if (!stillValid) socket.close(4001, 'unauthorized')
          })
          .catch(() => socket.close(4001, 'unauthorized'))
      }, 60_000)
      const unsubscribe = bus.subscribe((ev) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(ev))
      })
      socket.on('close', () => {
        clearInterval(authCheck)
        unsubscribe()
        set!.delete(socket)
      })
    })
    .catch((err) => {
      log.error('WS auth check failed', err)
      socket.close(4001, 'unauthorized')
    })
})

async function main() {
  // Print a hint if no network exists yet.
  const count = await prisma.network.count()
  if (count === 0) log.warn('No networks configured. Run `npm run db:seed` or add one via the API.')

  server.listen(config.port, () => {
    log.info(`API listening on http://localhost:${config.port}`)
    log.info(`WebSocket log stream at ws://localhost:${config.port}/ws`)
  })
}

async function shutdown(code: number) {
  engineManager.stop()
  await prisma.$disconnect().catch(() => undefined)
  server.close()
  process.exit(code)
}

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

// Unhandled rejection: stop the engine and mark down, don't silently keep trading.
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection; stopping engine', reason)
  engineManager.stop()
})

// Uncaught exception: undefined state; stop the engine and exit so the process
// manager restarts us clean.
process.on('uncaughtException', (err) => {
  log.error('Uncaught exception', err)
  void shutdown(1)
})

main().catch((err) => {
  log.error('Fatal startup error', err)
  process.exit(1)
})
