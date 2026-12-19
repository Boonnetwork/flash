import type { NextFunction, Request, Response } from 'express'

// Minimal in-memory fixed-window rate limiter (single-server deployment).
interface Bucket {
  count: number
  resetAt: number
}

export function rateLimit(opts: { windowMs: number; max: number; keyOf?: (req: Request) => string }) {
  const buckets = new Map<string, Bucket>()
  const keyOf = opts.keyOf ?? ((req) => req.ip ?? 'unknown')

  return (req: Request, res: Response, next: NextFunction) => {
    const key = keyOf(req)
    const now = Date.now()
    // Opportunistic eviction: clear expired buckets so the Map cannot grow
    // without bound on an already-shy server.
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k)
    }
    let bucket = buckets.get(key)
    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + opts.windowMs }
      buckets.set(key, bucket)
    }
    bucket.count++
    if (bucket.count > opts.max) {
      res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000))
      return res.status(429).json({ error: 'Too many requests' })
    }
    next()
  }
}
