import type { ViewerWire, WireListener } from '../shared/link'

export type DialPurpose = 'connect' | 'return'

/** A phone's private-network route can disappear during Wi-Fi handover.
 * Retry only a failed transport before WSS opens. The Join and any pairing
 * data are owned by ViewerLink, never buffered or replayed here. */
export function firstDial(
  sink: WireListener,
  dial: (events: WireListener) => ViewerWire,
  until: number,
  canContinue: () => boolean,
  retrying: (attempt: number) => void,
  purpose: DialPurpose = 'connect',
): ViewerWire {
  // A VPN can report online several seconds before it can reach the host.
  // Spread code-free return attempts over the existing deadline. Leave
  // initial invitations and pairing on the shorter three-attempt schedule.
  const delays = purpose === 'return' ? [800, 2100, 3600, 4500, 5000, 5000] : [800, 2100]
  let stopped = false,
    opened = false,
    generation = 0,
    tries = 0
  let wire: ViewerWire | undefined, timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    if (stopped) return
    stopped = true
    generation++
    clearTimeout(timer)
    wire?.close()
    wire = undefined
  }
  const abort = (reason: string) => {
    stop()
    sink.fail(reason)
  }
  const timeout = '连接电脑专网超时，请检查专网和共享状态后重试'
  const changed = '手机连接方式已经改变，请回到前台确认专网后重试'
  const open = () => {
    if (stopped) return
    const left = until - Date.now()
    if (!Number.isFinite(left) || left <= 0) return abort(timeout)
    if (!canContinue()) return abort(changed)
    const id = ++generation
    tries++
    const live = () => !stopped && generation === id
    const lost = (reason: string) => {
      if (!live()) return
      generation++
      clearTimeout(timer)
      wire?.close()
      wire = undefined
      const wait = delays[tries - 1]
      if (opened || wait === undefined || Date.now() + wait + 600 >= until) {
        stopped = true
        sink.closed(reason)
        return
      }
      if (!canContinue()) return abort(changed)
      timer = setTimeout(open, wait)
      retrying(tries + 1)
    }
    // A silent dial must not consume the whole UI deadline.
    timer = setTimeout(() => lost(timeout), Math.min(12500, left))
    let creating = true
    const handle = (fn: () => void) => {
      if (creating) queueMicrotask(fn)
      else fn()
    }
    try {
      const next = dial({
        opened: () =>
          handle(() => {
            if (!live() || opened) return
            if (Date.now() >= until) return abort(timeout)
            if (!canContinue()) return abort(changed)
            clearTimeout(timer)
            opened = true
            sink.opened()
          }),
        message: (raw) =>
          handle(() => {
            if (live() && opened) sink.message(raw)
          }),
        closed: (reason) => handle(() => lost(reason)),
        fail: (reason) =>
          handle(() => {
            if (live()) abort(reason)
          }),
      })
      creating = false
      if (live()) wire = next
      else next.close()
    } catch {
      if (live()) abort('无法启动手机连接，请重新打开应用')
    }
  }
  // Return the wire before any initial error can reach the caller.
  queueMicrotask(open)
  return {
    close: stop,
    send: (raw) => {
      if (opened && !stopped) wire?.send(raw)
    },
  }
}
