'use client'

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, type Network } from '@/lib/api'
import { Badge } from './ui'

interface NetworkState {
  networks: Network[]
  active: Network | null
  loading: boolean
  reload: () => Promise<void>
  select: (id: string) => Promise<void>
}

const Ctx = createContext<NetworkState | null>(null)

export function NetworkProvider({ children }: { children: ReactNode }) {
  const [networks, setNetworks] = useState<Network[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const reload = useCallback(async () => {
    const list = await api.get<Network[]>('/api/networks')
    setNetworks(list)
    setActiveId((prev) => prev ?? list.find((n) => n.isActive)?.id ?? list[0]?.id ?? null)
    setLoading(false)
  }, [])

  useEffect(() => {
    reload().catch(() => setLoading(false))
  }, [reload])

  const select = useCallback(async (id: string) => {
    const prev = activeId
    setActiveId(id)
    try {
      await api.patch(`/api/networks/${id}`, { isActive: true })
      await reload()
    } catch (err) {
      // Roll back the optimistic selection and surface the failure.
      setActiveId(prev)
      console.error('Network switch failed:', (err as Error).message)
      window.dispatchEvent(new CustomEvent('flasharb:error', { detail: (err as Error).message }))
    }
  }, [activeId, reload])

  const active = networks.find((n) => n.id === activeId) ?? null

  return <Ctx.Provider value={{ networks, active, loading, reload, select }}>{children}</Ctx.Provider>
}

export function useNetwork(): NetworkState {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useNetwork must be used inside NetworkProvider')
  return ctx
}

export function NetworkSelector() {
  const { networks, active, select } = useNetwork()
  if (!networks.length) return <Badge tone="amber">No networks</Badge>
  return (
    <select
      value={active?.id ?? ''}
      onChange={(e) => select(e.target.value)}
      className="rounded-lg border border-edge bg-slate-900 px-2 py-1 text-xs text-slate-200"
    >
      {networks.map((n) => (
        <option key={n.id} value={n.id}>
          {n.name} ({n.chainId})
        </option>
      ))}
    </select>
  )
}
