'use client'

import { useEffect, useState } from 'react'
import { api, type Dex } from '@/lib/api'
import { run } from '@/lib/api'
import { useNetwork } from '@/components/NetworkContext'
import { Badge, Button, Card, EmptyState, Field, Toggle, inputCls } from '@/components/ui'
import { shortAddr } from '@/lib/format'

const PROTOCOLS = ['V2', 'V3', 'SOLIDLY']

export default function DexsPage() {
  const { active } = useNetwork()
  const [dexs, setDexs] = useState<Dex[]>([])
  const [error, setError] = useState('')
  const [form, setForm] = useState({ name: '', protocol: 'V2', router: '', factory: '', quoter: '', feeBps: '30' })

  const load = async () => {
    if (!active) return
    setDexs(await api.get<Dex[]>(`/api/networks/${active.id}/dexs`))
  }
  useEffect(() => {
    load().catch((e) => setError((e as Error).message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id])

  async function add() {
    if (!active) return
    setError('')
    try {
      await api.post(`/api/networks/${active.id}/dexs`, { ...form, feeBps: Number(form.feeBps) })
      setForm({ name: '', protocol: 'V2', router: '', factory: '', quoter: '', feeBps: '30' })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!active) return <EmptyState>Select a network first.</EmptyState>

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg bg-rose-950/60 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <Card title={`DEXs · ${active.name}`}>
        <div className="space-y-2">
          {dexs.length === 0 && <EmptyState>No DEXs yet. Paste a router and factory below.</EmptyState>}
          {dexs.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
              <Toggle checked={d.isActive} onChange={(v) => run(api.patch(`/api/dexs/${d.id}`, { isActive: v }), load)} />
              <span className="font-medium text-slate-200">{d.name}</span>
              <Badge tone="cyan">{d.protocol}</Badge>
              <Badge tone="slate">{d.feeBps} bps</Badge>
              <span className="text-xs text-slate-500">router {shortAddr(d.router)} · factory {shortAddr(d.factory)}</span>
              <span className="flex-1" />
              <button className="text-xs text-rose-400" onClick={() => run(api.del(`/api/dexs/${d.id}`), load)}>
                delete
              </button>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Add DEX">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Uniswap V3" />
          </Field>
          <Field label="Protocol type">
            <select className={inputCls} value={form.protocol} onChange={(e) => setForm({ ...form, protocol: e.target.value })}>
              {PROTOCOLS.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </Field>
          <Field label="Router address">
            <input className={inputCls} value={form.router} onChange={(e) => setForm({ ...form, router: e.target.value })} placeholder="0x…" />
          </Field>
          <Field label="Factory address">
            <input className={inputCls} value={form.factory} onChange={(e) => setForm({ ...form, factory: e.target.value })} placeholder="0x…" />
          </Field>
          <Field label="Quoter (optional)">
            <input className={inputCls} value={form.quoter} onChange={(e) => setForm({ ...form, quoter: e.target.value })} placeholder="0x…" />
          </Field>
          <Field label="Default fee (bps)">
            <input className={inputCls} value={form.feeBps} onChange={(e) => setForm({ ...form, feeBps: e.target.value })} placeholder="30" />
          </Field>
        </div>
        <div className="mt-3">
          <Button onClick={add} disabled={!form.name || !form.router || !form.factory}>
            Add DEX
          </Button>
        </div>
      </Card>
    </div>
  )
}
