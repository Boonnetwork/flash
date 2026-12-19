// Thin typed fetch wrapper around the backend REST API.

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'

const TOKEN_KEY = 'flasharb.token'

export function getToken(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string | null) {
  if (typeof window === 'undefined') return
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken()
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error ?? `Request failed (${res.status})`)
  }
  return res.json() as Promise<T>
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
}

/** Run a promise, then a follow-up, without leaving rejections unhandled. */
export function run(promise: Promise<unknown>, then?: () => unknown) {
  return promise
    .then(() => then?.())
    .catch((err) => console.error((err as Error).message ?? 'Request failed'))
}

// --------------------------------- types ----------------------------------

export interface Network {
  id: string
  name: string
  chainId: number
  isActive: boolean
  nativeSymbol: string
  explorerUrl?: string | null
  flashLoanVault?: string | null
  flashLoanKind: string
  executorAddress?: string | null
  l1FeeOracle?: string | null
  rpcEndpoints: RpcEndpoint[]
  relays: Relay[]
  botConfig?: BotConfig | null
}

export interface RpcEndpoint {
  id: string
  label: string
  url: string
  kind: 'HTTP' | 'WEBSOCKET'
  isPaid: boolean
  isActive: boolean
  lastLatency?: number | null
}

export interface Relay {
  id: string
  name: string
  url: string
  isEnabled: boolean
}

export interface Dex {
  id: string
  name: string
  protocol: string
  router: string
  factory: string
  quoter?: string | null
  feeBps: number
  isActive: boolean
}

export interface Token {
  id: string
  address: string
  symbol: string
  name?: string | null
  decimals: number
  isActive: boolean
}

export interface Pair {
  id: string
  dexId: string
  tokenInId: string
  tokenOutId: string
  feeBps: number
  isStable: boolean
  isActive: boolean
  tokenIn?: Token
  tokenOut?: Token
  dex?: Dex
}

export interface BotConfig {
  isRunning: boolean
  dryRun: boolean
  simulationOnly: boolean
  minProfitUsd: number
  maxGasPriceGwei: number
  maxSlippageBps: number
  maxHops: number
  tradeSizeWei: string
  cooldownMs: number
}

export interface TradeLog {
  id: string
  status: string
  path: string
  expectedProfit?: string | null
  realizedProfit?: string | null
  txHash?: string | null
  gasPriceGwei?: number | null
  error?: string | null
  dryRun: boolean
  createdAt: string
}

export interface LogEvent {
  type: 'opportunity' | 'simulated' | 'skipped' | 'submitted' | 'confirmed' | 'error' | 'status'
  network?: string
  message: string
  data?: Record<string, unknown>
  ts: number
}
