'use client'

import { useEffect, useState } from 'react'
import { api, type BotConfig } from '@/lib/api'
import { useNetwork } from '@/components/NetworkContext'
import { Badge, Button, Card, EmptyState, Field, Toggle, inputCls } from '@/components/ui'

export default function SettingsPage() {
  const { active } = useNetwork()
  const [cfg, setCfg] = useState<BotConfig | null>(null)
  const [saved, setSaved] = useState(false)
  const [wallet, setWallet] = useState<{ configured: boolean }>({ configured: false })
  const [pk, setPk] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!active) return
    api.get<BotConfig>(`/api/networks/${active.id}/config`).then(setCfg).catch((e) => setError((e as Error).message))
  }, [active?.id])

  useEffect(() => {
    api.get<{ configured: boolean }>('/api/wallet').then(setWallet).catch(() => {})
  }, [])

  async function save() {
    if (!active || !cfg) return
    setSaved(false)
    setError('')
    try {
      const updated = await api.patch<BotConfig>(`/api/networks/${active.id}/config`, cfg)
      setCfg(updated)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!active || !cfg) return <EmptyState>Select a network first.</EmptyState>

  const num = (k: keyof BotConfig) => ({
    value: String(cfg[k]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setCfg({ ...cfg, [k]: Number(e.target.value) } as BotConfig),
  })

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg bg-rose-950/60 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <Card
        title={`Strategy & Risk · ${active.name}`}
        action={
          <div className="flex items-center gap-2">
            {saved && <Badge tone="green">saved</Badge>}
            <Button onClick={save}>Save</Button>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Min net profit (USD)">
            <input className={inputCls} type="number" step="0.1" {...num('minProfitUsd')} />
          </Field>
          <Field label="Max gas price (Gwei)">
            <input className={inputCls} type="number" step="1" {...num('maxGasPriceGwei')} />
          </Field>
          <Field label="Max slippage (bps)" hint="100 bps = 1%">
            <input className={inputCls} type="number" step="10" {...num('maxSlippageBps')} />
          </Field>
          <Field label="Max hop count">
            <select className={inputCls} value={cfg.maxHops} onChange={(e) => setCfg({ ...cfg, maxHops: Number(e.target.value) })}>
              <option value={2}>2 (cross-DEX)</option>
              <option value={3}>3 (triangular)</option>
              <option value={4}>4 (multi-hop)</option>
            </select>
          </Field>
          <Field label="Trade size (wei)" hint="Amount borrowed per trade">
            <input className={inputCls} value={cfg.tradeSizeWei} onChange={(e) => setCfg({ ...cfg, tradeSizeWei: e.target.value })} />
          </Field>
          <Field label="Cooldown (ms)">
            <input className={inputCls} type="number" step="100" {...num('cooldownMs')} />
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-6 border-t border-edge pt-4">
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-400">Dry run</span>
            <Toggle checked={cfg.dryRun} onChange={(v) => setCfg({ ...cfg, dryRun: v, simulationOnly: v })} />
            <Badge tone={cfg.dryRun ? 'amber' : 'red'}>{cfg.dryRun ? 'Paper' : 'LIVE'}</Badge>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-400">Simulation only</span>
            <Toggle checked={cfg.simulationOnly} onChange={(v) => setCfg({ ...cfg, simulationOnly: v })} />
          </div>
        </div>
      </Card>

      <Card title="Executor wallet">
        <p className="text-sm text-slate-400">
          Private key is encrypted with AES-256-GCM before storage. {wallet.configured ? <Badge tone="green">configured</Badge> : <Badge tone="amber">not configured</Badge>}
        </p>
        <div className="mt-3 flex gap-2">
          <input className={inputCls} type="password" placeholder="0x… (64 hex)" value={pk} onChange={(e) => setPk(e.target.value)} />
          <Button
            onClick={async () => {
              try {
                await api.post('/api/wallet', { privateKey: pk })
                setPk('')
                setWallet({ configured: true })
              } catch (e) {
                setError((e as Error).message)
              }
            }}
            disabled={!pk}
          >
            Save key
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
              try {
                await api.del('/api/wallet')
                setWallet({ configured: false })
                setPk('')
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            Clear
          </Button>
        </div>
      </Card>
    </div>
  )
}
