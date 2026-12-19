'use client'

import { useEffect, useState } from 'react'
import { api, type BotConfig, type TradeLog, type LogEvent } from '@/lib/api'
import { useNetwork } from '@/components/NetworkContext'
import { useLogStream } from '@/lib/useLogStream'
import { Badge, Button, Card, EmptyState, Toggle } from '@/components/ui'
import { fmtWei, timeAgo, shortAddr } from '@/lib/format'

interface LiveStatus {
  running: boolean
  latency: number
}

export default function ControlPage() {
  const { active } = useNetwork()
  const { events, connected } = useLogStream()
  const [running, setRunning] = useState(false)
  const [latency, setLatency] = useState(0)
  const [config, setConfig] = useState<BotConfig | null>(null)
  const [trades, setTrades] = useState<TradeLog[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    if (!active) return
    const [st, cfg, t] = await Promise.all([
      api.get<LiveStatus>('/api/status'),
      api.get<BotConfig>(`/api/networks/${active.id}/config`),
      api.get<TradeLog[]>(`/api/networks/${active.id}/trades`),
    ])
    setRunning(st.running)
    setLatency(st.latency)
    setConfig(cfg)
    setTrades(t)
  }

  useEffect(() => {
    load().catch((e) => setError((e as Error).message))
    const id = setInterval(() => {
      api.get<LiveStatus>('/api/status').then((s) => {
        setRunning(s.running)
        setLatency(s.latency)
      })
    }, 4000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id])

  async function toggleRun() {
    if (!active) return
    setBusy(true)
    setError('')
    try {
      if (running) await api.post(`/api/networks/${active.id}/stop`)
      else await api.post(`/api/networks/${active.id}/start`)
      setRunning(!running)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function setDryRun(v: boolean) {
    if (!active || !config) return
    const cfg = await api.patch<BotConfig>(`/api/networks/${active.id}/config`, { dryRun: v, simulationOnly: v })
    setConfig(cfg)
  }

  if (!active) return <EmptyState>Add a network under Networks & RPCs to get started.</EmptyState>

  // Only realized (confirmed) trades count toward PnL; simulated/reverted are
  // hypothetical and would otherwise inflate the number.
  const pnl = trades
    .filter((t) => t.status === 'CONFIRMED')
    .reduce((sum, t) => sum + BigInt(t.realizedProfit ?? t.expectedProfit ?? '0'), 0n)

  return (
    <div className="space-y-4">
      {/* Stat strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Bot" value={running ? 'RUNNING' : 'STOPPED'} tone={running ? 'green' : 'slate'} />
        <Stat label="Network" value={active.name} tone="cyan" />
        <Stat label="RPC latency" value={`${latency} ms`} tone={latency > 0 ? 'green' : 'slate'} />
        <Stat label="Est. PnL" value={`${fmtWei(pnl)} ${active.nativeSymbol}`} tone="amber" />
      </div>

      <Card
        title="Master Control"
        action={
          <Button onClick={toggleRun} disabled={busy} variant={running ? 'danger' : 'primary'}>
            {busy ? '…' : running ? 'Stop Bot' : 'Start Bot'}
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-6">
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-400">Dry run</span>
            <Toggle checked={config?.dryRun ?? true} onChange={setDryRun} disabled={running} />
            <Badge tone={config?.dryRun ? 'amber' : 'red'}>{config?.dryRun ? 'Paper trading' : 'LIVE'}</Badge>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-rose-500'}`} />
            <span className="text-slate-400">{connected ? 'Log stream connected' : 'Log stream offline'}</span>
          </div>
          <span className="text-xs text-slate-500">Executor: {shortAddr(active.executorAddress)}</span>
        </div>
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Live Feed">
          <div className="max-h-80 space-y-1.5 overflow-y-auto">
            {events.length === 0 && <EmptyState>Waiting for engine events…</EmptyState>}
            {events.map((ev: LogEvent, i) => (
              <div key={i} className="flex items-start gap-2 rounded-md bg-slate-900/60 px-2 py-1.5 text-xs">
                <EventDot type={ev.type} />
                <span className="flex-1 text-slate-300">{ev.message}</span>
                <span className="whitespace-nowrap text-slate-600">{new Date(ev.ts).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Recent Trades">
          <div className="max-h-80 space-y-1.5 overflow-y-auto">
            {trades.length === 0 && <EmptyState>No trades logged yet.</EmptyState>}
            {trades.slice(0, 20).map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded-md bg-slate-900/60 px-2 py-1.5 text-xs">
                <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                <span className="flex-1 truncate text-slate-400">{t.path}</span>
                <span className="text-slate-300">{fmtWei(t.expectedProfit)}</span>
                <span className="text-slate-600">{timeAgo(t.createdAt)}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone: 'green' | 'red' | 'cyan' | 'amber' | 'slate' }) {
  const color = {
    green: 'text-emerald-400',
    red: 'text-rose-400',
    cyan: 'text-cyan-400',
    amber: 'text-amber-400',
    slate: 'text-slate-300',
  }[tone]
  return (
    <div className="rounded-xl border border-edge bg-panel p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 truncate text-lg font-semibold ${color}`}>{value}</div>
    </div>
  )
}

function EventDot({ type }: { type: LogEvent['type'] }) {
  const c = {
    opportunity: 'bg-cyan-400',
    simulated: 'bg-amber-400',
    skipped: 'bg-slate-500',
    submitted: 'bg-emerald-400',
    confirmed: 'bg-emerald-500',
    error: 'bg-rose-500',
    status: 'bg-slate-400',
  }[type]
  return <span className={`mt-1 h-1.5 w-1.5 flex-none rounded-full ${c}`} />
}

function statusTone(s: string): 'green' | 'red' | 'cyan' | 'amber' | 'slate' {
  if (s === 'CONFIRMED') return 'green'
  if (s === 'REVERTED' || s === 'FAILED') return 'red'
  if (s === 'SUBMITTED') return 'cyan'
  if (s === 'SIMULATED' || s === 'SKIPPED') return 'amber'
  return 'slate'
}
