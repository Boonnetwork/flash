type Level = 'info' | 'warn' | 'error' | 'debug'

function stamp() {
  return new Date().toISOString().slice(11, 23)
}

export const log = {
  info: (msg: string, ...rest: unknown[]) =>
    console.log(`[${stamp()}] INFO  ${msg}`, ...rest),
  warn: (msg: string, ...rest: unknown[]) =>
    console.warn(`[${stamp()}] WARN  ${msg}`, ...rest),
  error: (msg: string, ...rest: unknown[]) =>
    console.error(`[${stamp()}] ERROR ${msg}`, ...rest),
  debug: (msg: string, ...rest: unknown[]) => {
    if (process.env.DEBUG) console.debug(`[${stamp()}] DEBUG ${msg}`, ...rest)
  },
}
