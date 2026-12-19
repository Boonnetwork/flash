'use client'

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { setToken } from './api'

interface AuthState {
  ready: boolean
  authed: boolean
  login: (username: string, password: string) => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [authed, setAuthed] = useState(false)

  useEffect(() => {
    setAuthed(Boolean(localStorage.getItem('flasharb.token')))
    setReady(true)
  }, [])

  const login = useCallback(async (username: string, password: string) => {
    const { api } = await import('./api')
    const res = await api.post<{ token: string }>('/api/auth/login', { username, password })
    setToken(res.token)
    setAuthed(true)
  }, [])

  const logout = useCallback(() => {
    setToken(null)
    setAuthed(false)
    location.reload()
  }, [])

  return <AuthContext.Provider value={{ ready, authed, login, logout }}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
