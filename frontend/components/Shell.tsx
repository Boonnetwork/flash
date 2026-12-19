'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { useAuth } from '@/lib/auth'
import { LoginForm } from './LoginForm'
import { NetworkProvider, NetworkSelector } from './NetworkContext'

const NAV = [
  { href: '/', label: 'Control' },
  { href: '/networks', label: 'Networks & RPCs' },
  { href: '/dexs', label: 'DEXs' },
  { href: '/tokens', label: 'Tokens & Pairs' },
  { href: '/settings', label: 'Strategy' },
]

export function Shell({ children }: { children: ReactNode }) {
  const { ready, authed, logout } = useAuth()
  const pathname = usePathname()

  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading…</div>
  if (!authed) return <LoginForm />

  return (
    <NetworkProvider>
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col">
        <header className="sticky top-0 z-10 border-b border-edge bg-slate-950/80 px-4 py-3 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold text-cyan-400">⚡ FlashArb</span>
              <NetworkSelector />
            </div>
            <button onClick={logout} className="text-xs text-slate-400 hover:text-slate-200">
              Sign out
            </button>
          </div>
          <nav className="mt-3 flex gap-1 overflow-x-auto">
            {NAV.map((n) => {
              const active = pathname === n.href
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition ${
                    active ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {n.label}
                </Link>
              )
            })}
          </nav>
        </header>
        <main className="flex-1 p-4">{children}</main>
      </div>
    </NetworkProvider>
  )
}
