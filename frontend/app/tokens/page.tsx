'use client'

import { useEffect, useState } from 'react'
import { api, type Dex, type Pair, type Token } from '@/lib/api'
import { run } from '@/lib/api'
import { useNetwork } from '@/components/NetworkContext'
import { Badge, Button, Card, EmptyState, Field, Toggle, inputCls } from '@/components/ui'

export default function TokensPage() {
  const { active } = useNetwork()
  const [tokens, setTokens] = useState<Token[]>([])
  const [pairs, setPairs] = useState<Pair[]>([])
  const [dexs, setDexs] = useState<Dex[]>([])
  const [addr, setAddr] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pairForm, setPairForm] = useState({ dexId: '', tokenInId: '', tokenOutId: '', feeBps: '30', isStable: false })

  const load = async () => {
    if (!active) return
    const [t, p, d] = await Promise.all([
      api.get<Token[]>(`/api/networks/${active.id}/tokens`),
      api.get<Pair[]>(`/api/networks/${active.id}/pairs`),
      api.get<Dex[]>(`/api/networks/${active.id}/dexs`),
    ])
    setTokens(t)
    setPairs(p)
    setDexs(d)
  }
  useEffect(() => {
    load().catch((e) => setError((e as Error).message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id])

  async function addToken() {
    if (!active || !addr) return
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/networks/${active.id}/tokens`, { address: addr.trim() })
      setAddr('')
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function addPair() {
    if (!active) return
    setError('')
    try {
      await api.post(`/api/networks/${active.id}/pairs`, { ...pairForm, feeBps: Number(pairForm.feeBps) })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!active) return <EmptyState>Select a network first.</EmptyState>

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg bg-rose-950/60 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <Card title={`Tokens · ${active.name}`}>
        <div className="flex gap-2">
          <input className={inputCls} placeholder="Paste ERC-20 address to auto-fetch symbol & decimals" value={addr} onChange={(e) => setAddr(e.target.value)} />
          <Button onClick={addToken} disabled={busy || !addr}>
            {busy ? 'Fetching…' : 'Add token'}
          </Button>
        </div>
        <div className="mt-4 space-y-2">
          {tokens.length === 0 && <EmptyState>No tokens yet.</EmptyState>}
          {tokens.map((t) => (
            <div key={t.id} className="flex items-center gap-2 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
              <Toggle checked={t.isActive} onChange={(v) => run(api.patch(`/api/tokens/${t.id}`, { isActive: v }), load)} />
              <span className="font-medium text-slate-200">{t.symbol}</span>
              <Badge tone="slate">{t.decimals} decimals</Badge>
              <span className="flex-1 truncate text-xs text-slate-600">{t.address}</span>
              <button className="text-xs text-rose-400" onClick={() => run(api.del(`/api/tokens/${t.id}`), load)}>
                delete
              </button>
            </div>
          ))}
        </div>
      </Card>

      <Card
        title="Trading pairs"
        action={
          <Button
            variant="ghost"
            onClick={async () => {
              setBusy(true)
              setError('')
              try {
                const r = await api.post<{ created: number; probed: number }>(`/api/networks/${active.id}/pairs/discover`, { maxTokens: 30 })
                await load()
                setError(`Discovered ${r.created} new pairs (${r.probed} pools probed).`)
              } catch (e) {
                setError((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
            disabled={busy}
          >
            {busy ? 'Discovering…' : 'Auto-discover from factory'}
          </Button>
        }
      >
        <div className="space-y-2">
          {pairs.length === 0 && <EmptyState>No pairs yet. Add a DEX and two tokens, then pair them.</EmptyState>}
          {pairs.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
              <Toggle checked={p.isActive} onChange={(v) => run(api.patch(`/api/pairs/${p.id}`, { isActive: v }), load)} />
              <span className="text-slate-200">
                {p.tokenIn?.symbol}/{p.tokenOut?.symbol}
              </span>
              <Badge tone="cyan">{p.dex?.name}</Badge>
              <Badge tone="slate">{p.feeBps} bps</Badge>
              {p.isStable && <Badge tone="amber">stable</Badge>}
              <span className="flex-1" />
              <button className="text-xs text-rose-400" onClick={() => run(api.del(`/api/pairs/${p.id}`), load)}>
                delete
              </button>
            </div>
          ))}
        </div>

        <div className="mt-4 grid gap-2 border-t border-edge pt-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="DEX">
            <select className={inputCls} value={pairForm.dexId} onChange={(e) => setPairForm({ ...pairForm, dexId: e.target.value })}>
              <option value="">--</option>
              {dexs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Token in">
            <select className={inputCls} value={pairForm.tokenInId} onChange={(e) => setPairForm({ ...pairForm, tokenInId: e.target.value })}>
              <option value="">--</option>
              {tokens.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.symbol}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Token out">
            <select className={inputCls} value={pairForm.tokenOutId} onChange={(e) => setPairForm({ ...pairForm, tokenOutId: e.target.value })}>
              <option value="">--</option>
              {tokens.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.symbol}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Fee (bps)">
            <input className={inputCls} value={pairForm.feeBps} onChange={(e) => setPairForm({ ...pairForm, feeBps: e.target.value })} />
          </Field>
          <div className="flex items-end gap-2">
            <label className="flex items-center gap-1 text-xs text-slate-400">
              <input type="checkbox" checked={pairForm.isStable} onChange={(e) => setPairForm({ ...pairForm, isStable: e.target.checked })} /> Stable
            </label>
            <Button onClick={addPair} disabled={!pairForm.dexId || !pairForm.tokenInId || !pairForm.tokenOutId}>
              Add
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
