import { Router, type Request, type Response, type NextFunction } from 'express'
import { prisma } from '../db'
import { hashPassword, verifyPassword, generateToken, hashToken } from '../lib/crypto'
import { rateLimit } from '../lib/rateLimit'
import { config } from '../config'

// ---------------------------------------------------------------------------
// Auth middleware and routes
// ---------------------------------------------------------------------------

export interface AuthedRequest extends Request {
  userId?: string
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' })
  const tokenHash = hashToken(header.slice(7))
  prisma.session
    .findUnique({ where: { tokenHash } })
    .then((session) => {
      if (!session || session.expiresAt < new Date()) {
        return res.status(401).json({ error: 'Unauthorized' })
      }
      req.userId = session.userId
      next()
    })
    .catch(() => res.status(500).json({ error: 'Auth check failed' }))
}

export const authRouter = Router()

// A fixed scrypt hash verified against on unknown usernames, to keep login
// timing uniform (prevents username enumeration).
const DUMMY_HASH = hashPassword('dummy-password-for-constant-time')

authRouter.post('/login', rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string }
  if (!username || !password) return res.status(400).json({ error: 'username and password required' })
  const user = await prisma.user.findUnique({ where: { username } })
  // Always pay the scrypt cost so a missing username can't be distinguished by timing.
  const storedHash = user?.passwordHash ?? DUMMY_HASH
  const valid = verifyPassword(password, storedHash)
  if (!user || !valid) {
    return res.status(401).json({ error: 'Invalid credentials' })
  }
  const token = generateToken()
  // Opportunistic sweep of expired sessions.
  await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  await prisma.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + config.sessionTtlMs),
    },
  })
  res.json({ token, username: user.username })
})

authRouter.post('/logout', requireAuth, async (req, res) => {
  const tokenHash = hashToken((req.headers.authorization as string).slice(7))
  await prisma.session.deleteMany({ where: { tokenHash } })
  res.json({ ok: true })
})

authRouter.post('/password', requireAuth, async (req: AuthedRequest, res) => {
  const { current, next } = req.body as { current?: string; next?: string }
  const user = await prisma.user.findUnique({ where: { id: req.userId } })
  if (!user || !current || !next || !verifyPassword(current, user.passwordHash)) {
    return res.status(400).json({ error: 'Invalid current password' })
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: hashPassword(next) },
  })
  // Invalidate all existing sessions so only the current one survives.
  const currTokenHash = hashToken((req.headers.authorization as string).slice(7))
  await prisma.session.deleteMany({ where: { userId: user.id, tokenHash: { not: currTokenHash } } })
  res.json({ ok: true })
})
