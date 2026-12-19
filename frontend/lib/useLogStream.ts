'use client'

import { useEffect, useRef, useState } from 'react'
import { API_URL, getToken, type LogEvent } from './api'

// Live log stream from the backend WebSocket, with auto-reconnect.
export function useLogStream(max = 300) {
  const [events, setEvents] = useState<LogEvent[]>([])
  const [connected, setConnected] = useState(false)
  const wsRef = useRef<WebSocket | null>(null)
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let closed = false
    let retryMs = 2000

    const connect = () => {
      const token = getToken() ?? ''
      if (!token) return // nothing to authenticate with; don't spin
      const wsUrl = `${API_URL.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws
      ws.onopen = () => {
        setConnected(true)
        retryMs = 2000
      }
      ws.onclose = (ev) => {
        setConnected(false)
        // 4001 = unauthorized: the session is dead, reconnecting with the same
        // token is pointless and would loop forever.
        if (closed || ev.code === 4001) return
        retry.current = setTimeout(connect, retryMs)
        retryMs = Math.min(retryMs * 2, 60_000) // exponential backoff, capped
      }
      ws.onmessage = (msg) => {
        try {
          const ev = JSON.parse(msg.data) as LogEvent
          setEvents((prev) => [ev, ...prev].slice(0, max))
        } catch {
          /* ignore malformed frames */
        }
      }
    }

    connect()
    return () => {
      closed = true
      if (retry.current) clearTimeout(retry.current)
      wsRef.current?.close()
    }
  }, [max])

  return { events, connected }
}
