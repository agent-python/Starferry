import { canHoldInvitation, type ViewerWire, type WireListener } from '../shared/link'
import { firstDial, type DialPurpose } from './first-dial'

const disconnected = '连接已断开，请检查对方的共享状态'

function direct(link: WireListener, privateSite = false): ViewerWire {
  const socket = new WebSocket('wss://' + location.host + '/v1/peer')
  socket.onopen = link.opened
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') link.message(event.data)
  }
  socket.onclose = ({ code }) => {
    // An explicit policy, protocol or format rejection cannot be fixed by
    // dialing again. Browsers generally hide a failed handshake behind 1006.
    if (privateSite && [1002, 1003, 1007, 1008, 1009, 1010, 1015].includes(code))
      link.fail('专网连接被拒绝，请检查电脑共享状态和两端版本')
    else link.closed(disconnected)
  }
  return {
    send: (text) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(text)
    },
    close: () => socket.close(),
  }
}

// One connecting socket at a time. A network handover can leave a browser
// stuck in CONNECTING on the old route. Retire it without spending an
// attempt or forwarding a late open. ViewerLink owns all post-open retries.
function waitForRoute(link: WireListener, initial: boolean): ViewerWire {
  let wire: ViewerWire | undefined,
    stopped = false,
    opened = false,
    generation = 0
  let fallback: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    clearTimeout(fallback)
    fallback = undefined
    window.removeEventListener('online', check)
    window.removeEventListener('offline', check)
    document.removeEventListener('visibilitychange', check)
  }
  const retire = () => {
    generation++
    const old = wire
    wire = undefined
    old?.close()
  }
  const close = () => {
    if (stopped) return
    stopped = true
    cleanup()
    retire()
  }
  const fail = (reason: string) => {
    if (stopped) return
    close()
    link.fail(reason)
  }
  const start = (probe = false) => {
    if (stopped || opened) return
    if (document.hidden || (!probe && navigator.onLine === false)) {
      if (wire) retire()
      if (document.hidden && initial) return fail('已停止连接，请回到前台重新连接')
      // Treat navigator.onLine as a hint. An otherwise reachable private
      // site can remain "offline" or receive no online event at all.
      if (!document.hidden && !fallback)
        fallback = setTimeout(
          () => {
            fallback = undefined
            start(true)
          },
          initial ? 9000 : 3000,
        )
      return
    }
    if (wire) return
    clearTimeout(fallback)
    fallback = undefined
    const id = ++generation
    const live = () => !stopped && generation === id
    try {
      wire = direct(
        {
          opened() {
            if (!live() || opened) return
            if (document.hidden) return check()
            opened = true
            cleanup()
            link.opened()
          },
          message(raw) {
            if (live() && opened) link.message(raw)
          },
          closed(reason) {
            if (!live()) return
            close()
            link.closed(reason)
          },
          fail(reason) {
            if (live()) fail(reason)
          },
        },
        true,
      )
    } catch {
      fail('浏览器无法建立专网连接，请检查当前地址和安全设置')
    }
  }
  const check = () => start()
  window.addEventListener('online', check)
  window.addEventListener('offline', check)
  document.addEventListener('visibilitychange', check)
  queueMicrotask(check)
  return {
    close,
    send(raw) {
      if (!stopped && opened) wire?.send(raw)
    },
  }
}

export function browserDialer(
  origin: string,
  until: number,
  retrying: (attempt: number) => void,
  purpose: DialPurpose = 'connect',
) {
  const privateSite = origin === location.origin && canHoldInvitation(origin)
  let first = true
  return (link: WireListener): ViewerWire => {
    if (!privateSite) return direct(link)
    if (!first) return waitForRoute(link, false)
    first = false
    return firstDial(
      link,
      (events) => waitForRoute(events, true),
      until,
      () => !document.hidden && location.origin === origin,
      retrying,
      purpose,
    )
  }
}
