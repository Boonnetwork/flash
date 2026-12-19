'use client'

import { useEffect, useState } from 'react'
import { api, type Network, type RpcEndpoint } from '@/lib/api'
import { run } from '@/lib/api'
import { useNetwork } from '@/components/NetworkContext'
import { Badge, Button, Card, EmptyState, Field, Toggle, inputCls } from '@/components/ui'
import { shortAddr } from '@/lib/format'

export default function NetworksPage() {
  const { networks, active, reload, select } = useNetwork()
  const [netId, setNetId] = useState<string | null>(null)
  const [rpcs, setRpcs] = useState<RpcEndpoint[]>([])
  const [relays, setRelays] = useState<{ id: string; name: string; url: string; isEnabled: boolean }[]>([])
  const [pinging, setPinging] = useState(false)
  const [error, setError] = useState('')

  const current = networks.find((n) => n.id === netId) ?? active

  // network creation form
  const [newNet, setNewNet] = useState({ name: '', chainId: '', explorerUrl: '', flashLoanVault: '' })
  // rpc form
  const [rpc, setRpc] = useState({ label: '', url: '', kind: 'HTTP', isPaid: false })
  // relay form
  const [relay, setRelay] = useState({ name: '', url: '' })
  // network settings
  const [settings, setSettings] = useState({ executorAddress: '', flashLoanVault: '', l1FeeOracle: '' })

  useEffect(() => {
    if (!current) return
    setNetId(current.id)
    setRpcs(current.rpcEndpoints)
    setRelays(current.relays)
    setSettings({
      executorAddress: current.executorAddress ?? '',
      flashLoanVault: current.flashLoanVault ?? '',
      l1FeeOracle: current.l1FeeOracle ?? '',
    })
  }, [current?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function refreshCurrent() {
    await reload()
    if (current) {
      const fresh = (await api.get<Network[]>('/api/networks')).find((n) => n.id === current.id)
      if (fresh) {
        setRpcs(fresh.rpcEndpoints)
        setRelays(fresh.relays)
      }
    }
  }

  async function addNetwork() {
    setError('')
    try {
      await api.post('/api/networks', {
        name: newNet.name,
        chainId: Number(newNet.chainId),
        explorerUrl: newNet.explorerUrl || undefined,
        flashLoanVault: newNet.flashLoanVault || undefined,
      })
      setNewNet({ name: '', chainId: '', explorerUrl: '', flashLoanVault: '' })
      await reload()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function addRpc() {
    if (!current) return
    setError('')
    try {
      await api.post(`/api/networks/${current.id}/rpcs`, rpc)
      setRpc({ label: '', url: '', kind: 'HTTP', isPaid: false })
      await refreshCurrent()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function ping() {
    if (!current) return
    setPinging(true)
    try {
      await api.post(`/api/networks/${current.id}/rpcs/ping`)
      await refreshCurrent()
    } finally {
      setPinging(false)
    }
  }

  async function saveSettings() {
    if (!current) return
    await api.patch(`/api/networks/${current.id}`, settings)
    await reload()
  }

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg bg-rose-950/60 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <Card title="Networks" action={<Button variant="ghost" onClick={() => current && select(current.id)}>Set active</Button>}>
        <div className="flex flex-wrap gap-2">
          {networks.map((n) => (
            <button
              key={n.id}
              onClick={() => setNetId(n.id)}
              className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                n.id === current?.id ? 'border-cyan-500 bg-cyan-950/40' : 'border-edge bg-slate-900 hover:border-slate-600'
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="font-medium text-slate-200">{n.name}</span>
                {n.isActive && <Badge tone="green">active</Badge>}
              </div>
              <span className="text-xs text-slate-500">chain {n.chainId}</span>
            </button>
          ))}
        </div>

        <div className="mt-4 grid gap-3 border-t border-edge pt-4 sm:grid-cols-2">
          <Field label="New network name">
            <input className={inputCls} value={newNet.name} onChange={(e) => setNewNet({ ...newNet, name: e.target.value })} placeholder="Optimism" />
          </Field>
          <Field label="Chain ID">
            <input className={inputCls} value={newNet.chainId} onChange={(e) => setNewNet({ ...newNet, chainId: e.target.value })} placeholder="10" />
          </Field>
          <Field label="Explorer URL">
            <input className={inputCls} value={newNet.explorerUrl} onChange={(e) => setNewNet({ ...newNet, explorerUrl: e.target.value })} placeholder="https://optimistic.etherscan.io" />
          </Field>
          <Field label="Flash loan vault / pool">
            <input className={inputCls} value={newNet.flashLoanVault} onChange={(e) => setNewNet({ ...newNet, flashLoanVault: e.target.value })} placeholder="0x…" />
          </Field>
        </div>
        <div className="mt-3">
          <Button onClick={addNetwork} disabled={!newNet.name || !newNet.chainId}>
            Add network
          </Button>
        </div>
      </Card>

      {current && (
        <>
          <Card
            title={`RPC endpoints · ${current.name}`}
            action={
              <Button variant="ghost" onClick={ping} disabled={pinging}>
                {pinging ? 'Pinging…' : 'Ping all'}
              </Button>
            }
          >
            <div className="space-y-2">
              {rpcs.length === 0 && <EmptyState>No RPCs yet. Paste one below.</EmptyState>}
              {rpcs.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
                  <span className={`h-2 w-2 rounded-full ${r.lastLatency ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                  <span className="font-medium text-slate-200">{r.label}</span>
                  <Badge tone={r.isPaid ? 'amber' : 'slate'}>{r.isPaid ? 'paid' : 'free'}</Badge>
                  <Badge tone="slate">{r.kind}</Badge>
                  <span className="text-slate-400">{r.lastLatency != null ? `${r.lastLatency} ms` : '--'}</span>
                  {r.isActive && <Badge tone="green">primary</Badge>}
                  <span className="flex-1 truncate text-xs text-slate-600">{r.url}</span>
                  <button className="text-xs text-cyan-400" onClick={() => run(api.patch(`/api/rpcs/${r.id}`, { isActive: true }), refreshCurrent)}>
                    use
                  </button>
                  <button className="text-xs text-rose-400" onClick={() => run(api.del(`/api/rpcs/${r.id}`), refreshCurrent)}>
                    delete
                  </button>
                </div>
              ))}
            </div>

            <div className="mt-4 grid gap-2 border-t border-edge pt-4 sm:grid-cols-[1fr_2fr_auto_auto_auto]">
              <input className={inputCls} placeholder="Label" value={rpc.label} onChange={(e) => setRpc({ ...rpc, label: e.target.value })} />
              <input className={inputCls} placeholder="https://… or wss://…" value={rpc.url} onChange={(e) => setRpc({ ...rpc, url: e.target.value })} />
              <select className={inputCls} value={rpc.kind} onChange={(e) => setRpc({ ...rpc, kind: e.target.value })}>
                <option>HTTP</option>
                <option>WEBSOCKET</option>
              </select>
              <label className="flex items-center gap-1 text-xs text-slate-400">
                <input type="checkbox" checked={rpc.isPaid} onChange={(e) => setRpc({ ...rpc, isPaid: e.target.checked })} /> Paid
              </label>
              <Button onClick={addRpc} disabled={!rpc.label || !rpc.url}>
                Add
              </Button>
            </div>
          </Card>

          <Card title="Private relay (MEV protection)">
            <div className="space-y-2">
              {relays.length === 0 && <EmptyState>No relays configured.</EmptyState>}
              {relays.map((r) => (
                <div key={r.id} className="flex items-center gap-3 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
                  <Toggle
                    checked={r.isEnabled}
                    onChange={(v) => run(api.patch(`/api/relays/${r.id}`, { isEnabled: v }), refreshCurrent)}
                  />
                  <span className="font-medium text-slate-200">{r.name}</span>
                  <span className="flex-1 truncate text-xs text-slate-600">{r.url}</span>
                  <button className="text-xs text-rose-400" onClick={() => run(api.del(`/api/relays/${r.id}`), refreshCurrent)}>
                    delete
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-4 grid gap-2 border-t border-edge pt-4 sm:grid-cols-[1fr_2fr_auto]">
              <input className={inputCls} placeholder="Flashbots Protect" value={relay.name} onChange={(e) => setRelay({ ...relay, name: e.target.value })} />
              <input className={inputCls} placeholder="https://rpc.flashbots.net" value={relay.url} onChange={(e) => setRelay({ ...relay, url: e.target.value })} />
              <Button
                onClick={async () => {
                  await api.post(`/api/networks/${current.id}/relays`, relay)
                  setRelay({ name: '', url: '' })
                  await refreshCurrent()
                }}
                disabled={!relay.name || !relay.url}
              >
                Add relay
              </Button>
            </div>
          </Card>

          <Card title="Network settings">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Executor contract" hint="Paste the deployed FlashArbExecutor address">
                <input className={inputCls} value={settings.executorAddress} onChange={(e) => setSettings({ ...settings, executorAddress: e.target.value })} placeholder="0x…" />
              </Field>
              <Field label="Flash loan vault">
                <input className={inputCls} value={settings.flashLoanVault} onChange={(e) => setSettings({ ...settings, flashLoanVault: e.target.value })} placeholder="0x…" />
              </Field>
              <Field label="L1 fee oracle" hint="Optional, e.g. Arbitrum GasPriceOracle">
                <input className={inputCls} value={settings.l1FeeOracle} onChange={(e) => setSettings({ ...settings, l1FeeOracle: e.target.value })} placeholder="0x…" />
              </Field>
            </div>
            <div className="mt-3 flex items-center gap-3">
              <Button onClick={saveSettings}>Save settings</Button>
              <span className="text-xs text-slate-500">
                Active: {shortAddr(current.executorAddress)} · chain {current.chainId}
              </span>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}
