import path from 'path'
import dotenv from 'dotenv'

// Works both in dev (tsx, __dirname = src) and compiled (dist/src): the backend
// root is always two levels up from the file in the dist layout, one in dev.
// Use cwd's .env, falling back to the file-relative location.
dotenv.config({ path: path.resolve(process.cwd(), '.env') })

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-change-me',
  walletEncryptionKey: process.env.WALLET_ENCRYPTION_KEY ?? '',
  sessionTtlMs: 1000 * 60 * 60 * 24 * 7, // 7 days
  engineTickMs: Number(process.env.ENGINE_TICK_MS ?? 400),
  quoteTtlMs: 2000,
}
