import { EventEmitter } from 'events'

export interface LogEvent {
  type: 'opportunity' | 'simulated' | 'skipped' | 'submitted' | 'confirmed' | 'error' | 'status'
  networkId?: string
  network?: string
  message: string
  data?: Record<string, unknown>
  ts: number
}

class EventBus extends EventEmitter {
  publish(ev: Omit<LogEvent, 'ts'>) {
    this.emit('log', { ...ev, ts: Date.now() } satisfies LogEvent)
  }
  subscribe(fn: (ev: LogEvent) => void) {
    this.on('log', fn)
    return () => this.off('log', fn)
  }
}

export const bus = new EventBus()
bus.setMaxListeners(50)
