import {
  RECOVER_MS,
  serverMessage,
  asJson,
  clientMessage,
  type ClientMessage,
  type Join,
  type ServerMessage,
  type PairPass,
  type StartInfo,
} from './protocol'

import { isBrowserOrigin, isLocalIp, isMeshIp } from './config'
import { ReturnIssue, viewerExpiry, type TravelChallenge, type TravelProof } from './travel'

export function canHoldInvitation(origin?: string) {
  if (!origin) return false
  if (isBrowserOrigin(origin)) return true
  try {
    const site = new URL(origin)
    return (
      site.origin === origin &&
      site.protocol === 'https:' &&
      site.port === '43826' &&
      isMeshIp(site.hostname)
    )
  } catch {
    return false
  }
}
export function validMediaEndpoint(info: StartInfo, origin?: string) {
  if (
    info.travel &&
    (!info.mobile ||
      !info.stream ||
      info.mode === 'files' ||
      info.displays.length !== 1 ||
      info.displays[0]?.kind !== 'screen')
  )
    return false
  if (info.stream) {
    try {
      if (!origin || info.route !== 'lan') return false
      const url = new URL(origin)
      if (isBrowserOrigin(origin))
        return (
          !!info.mobile && info.stream === 'prefer' && !info.pair && !info.ice.length && !info.relayOnly
        )
      if (url.origin !== origin || url.protocol !== 'https:' || !isLocalIp(url.hostname)) return false
      if (info.mobile && !isMeshIp(url.hostname)) return false
      if (!info.pair && (info.ice.length || info.relayOnly)) return false
    } catch {
      return false
    }
  }
  if (!info.pair) return !info.mobile || info.stream === 'prefer'
  if (!origin || info.route !== 'lan') return false
  let endpoint: URL
  try {
    endpoint = new URL(origin)
  } catch {
    return false
  }
  if (endpoint.protocol !== 'https:' || !isLocalIp(endpoint.hostname) || endpoint.origin !== origin)
    return false
  const { urls, username, credential } = info.pair
  if (
    !username ||
    !credential ||
    !/^[A-Za-z0-9_-]{24}$/.test(username) ||
    !/^[A-Za-z0-9_-]{43}$/.test(credential)
  )
    return false
  if (info.mobile && (!isMeshIp(endpoint.hostname) || !info.relayOnly)) return false
  if (urls !== 'turn:' + endpoint.hostname + ':' + (endpoint.port || '443') + '?transport=tcp')
    return false
  if (!info.relayOnly) return info.ice.length === 0
  const [a] = info.ice
  return (
    info.ice.length === 1 && a.urls === urls && a.username === username && a.credential === credential
  )
}

export type WireListener = {
  opened: () => void
  message: (v: string) => void
  closed: (reason: string) => void
  fail: (message: string) => void
}
export type ViewerWire = { send: (raw: string) => void; close: () => void }
type Factory = (c: WireListener) => ViewerWire
type State = Extract<ServerMessage, { type: 'state' }>
/** One live viewer may restore its existing prompt or its approved session.
 * The tokens are separate, rotate on use and are never stored or logged. */
export class ViewerLink {
  private wire?: ViewerWire
  private resume?: Extract<ClientMessage, { type: 'resume' }>
  private receipt?: string
  private saved?: { id: string; ok: boolean; sentAfter: number }
  private waitingForTicket = false
  // A pending request is not an approved session. It has a separate,
  // single-use token and no media, grants or ordinary resume ticket.
  private hold?: { id: string; token: string; until: number; receipt?: string; sent?: boolean }
  private firstReply?: { token: string; until: number; sent?: boolean }
  private state?: State
  private closed = false
  private until = 0
  private challenged = false
  private proof?: AbortController
  private returnUntil = 0
  private returnSent = false
  private attempt = 0
  private generation = 0
  private outbox: string[] = []
  private timer?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private handshake?: ReturnType<typeof setTimeout>
  private routeTimeout = 6_500
  private healthTimer?: ReturnType<typeof setTimeout>
  private recover?: (message: string) => void
  private switchTimer?: ReturnType<typeof setTimeout>
  private nextSwitchProbe = 0
  private nextSeq = 0
  private confirmed = 0
  private sentAt = 0
  private validatedAt = 0
  private expectedCheck = 0
  private allowedFreshProbe = true
  constructor(
    private request: Join,
    private factory: Factory,
    private onMessage: (m: ServerMessage) => void,
    private remember?: (pass: PairPass, info: StartInfo) => void,
    private origin?: string,
    private travel?: {
      prove?: (question: TravelChallenge, signal: AbortSignal) => Promise<TravelProof>
      save?: (info: StartInfo) => Promise<boolean>
    },
  ) {
    // Only the private, code-free "return" handshake can be restarted.
    // New invitations, pairing credentials and signatures are never replayed.
    if (
      travel?.prove &&
      request.returnTo &&
      request.target &&
      request.stream &&
      !request.code &&
      !request.paired &&
      !request.travelDevice &&
      !request.remember &&
      !request.holdRequest &&
      canHoldInvitation(origin)
    ) {
      this.request = { ...request, waitForRelease: true }
      this.returnUntil = Date.now() + RECOVER_MS
      this.deadline = setTimeout(() => this.end('外出连接超时，请检查两端专网后重新连接'), RECOVER_MS)
    }
    this.open()
  }
  // TCP can remain OPEN after the phone's old route has disappeared. Require
  // an application-level round trip, even if the other direction is still busy.
  private reportStorage() {
    if (!this.saved || this.closed || this.until || !this.state || !this.wire) return
    const { id, ok } = this.saved
    this.saved.sentAfter = this.nextSeq
    this.send({ type: 'travelSaved', id, ok })
  }
  private checkPath = () => {
    clearTimeout(this.healthTimer)
    if (!this.recover || !(this.hold || (this.state && this.resume)) || this.closed || this.until)
      return
    const id = this.hold?.id ?? this.state?.id
    if (!id) return
    if (this.hold && Date.now() >= this.hold.until) return this.end('本机未在 60 秒内确认，请重新申请')
    const now = Date.now()
    if (now < this.validatedAt) this.validatedAt = now
    if (now - this.validatedAt >= 7500) {
      // A suspended or overloaded browser can dispatch a timer before the
      // already-queued network callbacks. Try exactly one fresh probe then.
      if (!this.allowedFreshProbe || now - this.expectedCheck < 1800)
        return this.recover('电脑没有响应，正在重新连接')
      this.allowedFreshProbe = false
      this.validatedAt = now - 4500
    }
    this.sentAt = now
    this.expectedCheck = now + 2000
    this.healthTimer = setTimeout(this.checkPath, 2000)
    this.send({ type: 'heartbeat', id, seq: ++this.nextSeq })
  }
  private clearSwitch() {
    clearTimeout(this.switchTimer)
    this.switchTimer = undefined
  }
  private monitor() {
    this.clearSwitch()
    if (!this.recover || !(this.hold || (this.resume && this.state))) return
    this.confirmed = this.nextSeq
    this.validatedAt = Date.now()
    this.allowedFreshProbe = true
    this.expectedCheck = this.validatedAt + 1200
    this.sentAt = 0
    clearTimeout(this.healthTimer)
    this.healthTimer = setTimeout(this.checkPath, 1200)
  }
  networkChanged(handover = false) {
    if (this.closed) return
    if (this.returnUntil && this.timer && !this.wire && Date.now() < this.returnUntil) {
      clearTimeout(this.timer)
      this.open()
      return
    }
    if (!(this.firstReply || this.hold || (this.resume && this.state))) return
    if (this.until) {
      if (!this.wire && this.timer && Date.now() < this.until) {
        clearTimeout(this.timer)
        this.open()
      }
      return
    }
    if (!this.recover) return
    const now = Date.now()
    if (handover && !this.switchTimer && now >= this.nextSwitchProbe) {
      // A validated Android handover can leave a silent, half-open socket.
      // An old queued 'alive' reply cannot vouch for the new route.
      this.confirmed = this.nextSeq
      const floor = this.nextSeq + 1
      const recover = this.recover
      this.nextSwitchProbe = now + 1500
      this.switchTimer = setTimeout(() => {
        this.switchTimer = undefined
        if (this.closed || this.until || this.recover !== recover || this.confirmed >= floor) return
        // A suspended event loop can dispatch this timer ahead of a valid
        // queued response. Leave the normal heartbeat watchdog in charge.
        const elapsed = Date.now() - now
        if (elapsed >= 2800 && elapsed < 4600) recover('手机网络已切换，正在重新建立连接')
      }, 2800)
      this.checkPath()
      return
    }
    if (now - this.sentAt >= 600) this.checkPath()
  }
  private open() {
    if (this.closed) return
    this.timer = undefined
    const gen = ++this.generation
    const current = () => !this.closed && this.generation === gen
    const retry = (msg: string) => {
      if (!current()) return
      this.generation++
      this.proof?.abort()
      this.proof = undefined
      clearTimeout(this.handshake)
      clearTimeout(this.healthTimer)
      this.clearSwitch()
      this.wire?.close()
      this.wire = undefined
      if (this.firstReply?.sent) return this.end('电脑无法恢复原申请，请重新扫码')
      if (!this.firstReply && !this.hold && (!this.resume || !this.state)) {
        const wait = this.attempt === 0 ? 650 : 1900
        if (!this.returnSent || this.attempt >= 2 || Date.now() + wait >= this.returnUntil)
          return this.end(msg)
        this.attempt++
        this.challenged = false
        this.onMessage({ type: 'waiting', until: this.returnUntil, recovering: true })
        if (!this.closed) this.timer = setTimeout(() => this.open(), wait)
        return
      }
      if (!this.until) {
        const pending = this.hold || this.firstReply
        const left = pending ? Math.min(RECOVER_MS, pending.until - Date.now()) : RECOVER_MS
        if (left <= 0)
          return this.end(
            this.hold ? '本机未在 60 秒内确认，请重新申请' : '电脑无法恢复原申请，请重新扫码',
          )
        this.until = Date.now() + left
        this.deadline = setTimeout(() => this.end('恢复连接超时，请重新连接'), left)
        if (pending) this.onMessage({ type: 'waiting', until: this.until, recovering: true })
        else if (this.state)
          this.onMessage({ ...this.state, paused: true, recoveringUntil: this.until })
      }
      const wait = Math.min(4000, 400 * 2 ** Math.min(4, this.attempt++))
      if (!this.closed) this.timer = setTimeout(() => this.open(), wait)
    }
    try {
      this.wire = this.factory({
        opened: () => {
          if (!current()) return
          if (!this.firstReply && !this.hold && !this.resume) {
            const request = this.request
            if (
              request.holdRequest &&
              request.stream &&
              request.target &&
              request.code &&
              !request.paired &&
              !request.returnTo &&
              canHoldInvitation(this.origin)
            ) {
              // Retain a random, in-memory lookup key instead of the invitation.
              // If the very first waiting reply is lost, never replay the code.
              const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
                .replaceAll('+', '-')
                .replaceAll('/', '_')
                .replace(/=+$/, '')
              this.firstReply = { token, until: Date.now() + RECOVER_MS }
              this.request = { ...request, code: '', paired: undefined }
              clearTimeout(this.handshake)
              this.handshake = setTimeout(() => retry('电脑未回复连接申请'), 8500)
              return this.wire?.send(JSON.stringify({ ...request, waitKey: token }))
            }
            if (this.returnUntil) {
              if (Date.now() >= this.returnUntil) return this.end('外出连接超时，请重新连接')
              this.returnSent = true
              clearTimeout(this.handshake)
              this.handshake = setTimeout(() => retry('电脑未回复外出验证，请重新连接'), 12500)
            }
            return this.wire?.send(JSON.stringify(this.request))
          }
          if (this.until) {
            if (Date.now() >= this.until) return this.end('恢复连接超时，请重新连接')
            // The authenticated connection is open. Give the resume request
            // its own response deadline, still bounded by the original 25s.
            clearTimeout(this.handshake)
            this.handshake = setTimeout(() => retry('电脑未及时确认恢复请求'), 6500)
          }
          if (this.firstReply) {
            if (!this.until || this.firstReply.sent) return
            this.firstReply.sent = true
            return this.wire?.send(
              JSON.stringify({
                type: 'recoverRequest',
                target: this.request.target,
                token: this.firstReply.token,
              }),
            )
          }
          if (this.hold) {
            const { id, token, receipt, sent } = this.hold
            this.hold.sent = true
            this.wire?.send(
              JSON.stringify({
                type: 'continueRequest',
                id,
                target: this.request.target,
                token,
                ...(sent && receipt ? { receipt } : {}),
              }),
            )
            return
          }
          // An interrupted response may have consumed the original ticket.
          // Attach the independent receipt only on an unanswered retry.
          const receipt = this.waitingForTicket && this.receipt
          this.waitingForTicket = true
          this.wire?.send(JSON.stringify(receipt ? { ...this.resume, receipt } : this.resume))
        },
        message: (raw) => {
          if (!current()) return
          const p = serverMessage.safeParse(asJson(raw))
          if (!p.success) return this.end('对方信令格式错误')
          const m = p.data
          if (m.type === 'end') return this.end(m.message, m.revoked)
          if (this.returnUntil && Date.now() >= this.returnUntil)
            return this.end('外出连接超时，请重新连接')
          if (this.until && Date.now() >= this.until) return this.end('恢复连接超时，请重新连接')
          if (m.type === 'alive') {
            if (
              (this.hold?.id ?? this.state?.id) === m.id &&
              !this.until &&
              m.seq > this.confirmed &&
              m.seq <= this.nextSeq &&
              this.recover === retry
            ) {
              // On the ordered socket, an answer to a newer probe proves
              // that the host already received the storage confirmation.
              if (this.saved && m.seq > this.saved.sentAfter) this.saved = undefined
              this.clearSwitch()
              this.confirmed = m.seq
              this.validatedAt = Date.now()
              this.allowedFreshProbe = true
            }
            return
          }
          if (m.type === 'waiting') {
            if (this.state) return
            if (m.previous) {
              if (!this.returnUntil || !this.returnSent || this.challenged || this.hold || m.hold)
                return this.end('外出连接状态不匹配，请重新连接')
              // The release wait does not restart the 25 s return deadline.
              clearTimeout(this.handshake)
              return this.onMessage({ type: 'waiting', previous: true, until: this.returnUntil })
            }
            if (!m.hold) {
              if (this.hold || this.until) return this.end('电脑无法恢复原申请，请重新扫码')
              if (this.firstReply || (this.returnUntil && this.challenged)) clearTimeout(this.handshake)
              this.firstReply = undefined
              return this.onMessage({ type: 'waiting', until: this.returnUntil || Date.now() + 60000 })
            }
            const prior = this.hold
            const now = Date.now()
            if (
              !this.request.holdRequest ||
              !this.request.stream ||
              !canHoldInvitation(this.origin) ||
              this.request.paired ||
              this.request.returnTo ||
              !this.request.target ||
              (prior && (!this.until || prior.id !== m.hold.id || prior.token === m.hold.token)) ||
              (this.until && !prior && !this.firstReply?.sent)
            )
              return this.end('等待确认的连接身份不匹配，请使用新邀请')
            const until = Math.min(prior?.until ?? Infinity, now + m.hold.remainingMs)
            if (until <= now) return this.end('等待确认的连接已过期，请重新申请')
            this.request = { ...this.request, code: '', paired: undefined }
            this.firstReply = undefined
            this.hold = { id: m.hold.id, token: m.hold.token, until, receipt: m.holdReceipt }
            this.attempt = 0
            this.until = 0
            clearTimeout(this.handshake)
            clearTimeout(this.deadline)
            this.routeTimeout = 12500
            this.recover = retry
            this.monitor()
            return this.onMessage({ type: 'waiting', until })
          }
          if (m.type === 'travelChallenge') {
            if (
              this.challenged ||
              this.state ||
              !this.travel?.prove ||
              !this.request.returnTo ||
              m.id !== this.request.returnTo ||
              m.hostId !== this.request.target
            )
              return this.end('外出访问身份不匹配')
            this.challenged = true
            const proof = (this.proof = new AbortController())
            void this.travel
              .prove(m, proof.signal)
              .then((answer) => {
                if (!current() || this.state || proof.signal.aborted) return
                if (this.returnUntil && Date.now() >= this.returnUntil)
                  return this.end('外出连接超时，请重新连接')
                this.send(answer)
              })
              .catch((error) => {
                if (!current() || this.state || proof.signal.aborted) return
                if (error instanceof ReturnIssue) {
                  if (error.kind === 'route') return retry(error.message)
                  return this.end(error.message)
                }
                this.end('无法使用此设备上的授权，请回到电脑重新连接')
              })
            return
          }
          if (m.type === 'start') {
            if (this.state) return this.end('会话身份冲突')
            if (this.firstReply) {
              if (this.until) return this.end('电脑无法恢复原申请，请重新扫码')
              this.firstReply = undefined
              clearTimeout(this.handshake)
            }
            if (this.hold) {
              if (
                this.until ||
                !m.info.mobile ||
                !m.info.stream ||
                m.info.route !== 'lan' ||
                m.info.id !== this.hold.id ||
                m.info.hostId !== this.request.target ||
                this.hold.until <= Date.now()
              )
                return this.end('原申请已失效，请使用新邀请')
              this.hold = undefined
              this.recover = undefined
              clearTimeout(this.healthTimer)
            }
            if (!validMediaEndpoint(m.info, this.origin))
              return this.end('画面通道与当前邀请不匹配，请重新扫码')
            const { id, hostId, selected, grants, paused, epoch, travel } = m.info
            if (
              this.request.returnTo &&
              (!this.challenged ||
                !travel?.returning ||
                travel.id !== this.request.returnTo ||
                hostId !== this.request.target)
            )
              return this.end('电脑未能确认外出授权')
            if (travel) {
              const now = Date.now()
              const expires = viewerExpiry(travel, m.info.since, now)
              if (expires <= now) return this.end('外出授权已过期，请在电脑旁重新申请')
              travel.expires = expires
            }
            if (travel && !this.request.returnTo) {
              if (
                travel.returning ||
                !this.travel?.save ||
                this.request.travelDevice?.id !== travel.id ||
                hostId !== this.request.target
              )
                return this.end('外出授权与当前设备不匹配')
              void this.travel
                .save(m.info)
                .catch(() => false)
                .then((ok) => {
                  if (this.closed || this.state?.id !== id) return
                  this.saved = { id: travel.id, ok, sentAfter: Infinity }
                  this.reportStorage()
                })
            }
            if (this.returnUntil) {
              clearTimeout(this.handshake)
              clearTimeout(this.deadline)
              this.returnSent = false
              this.returnUntil = 0
              this.attempt = 0
            }
            this.proof?.abort()
            this.proof = undefined
            this.travel = undefined
            if (
              m.pass &&
              this.request.remember &&
              m.info.route === 'lan' &&
              (!this.request.target || this.request.target === hostId)
            )
              this.remember?.(m.pass, m.info)
            this.request = { ...this.request, code: '', paired: undefined }
            this.state = { type: 'state', id, grants, selected, paused, epoch }
            if (m.ticket) this.resume = { type: 'resume', id, target: hostId, ticket: m.ticket }
            if (m.info.heartbeat && m.info.route === 'lan' && m.info.stream && this.resume) {
              this.recover = retry
              // The Android TCP and private node dialers can legitimately
              // need up to 11 s after a cellular handover. Do not cancel
              // a live connection attempt with the response timer.
              this.routeTimeout = 12_500
              this.receipt = m.receipt
              this.monitor()
            }
            this.onMessage({ type: 'start', info: m.info })
            return
          }
          if (m.type === 'state') {
            if (m.id !== this.state?.id) return
            const { ticket, receipt, ...safe } = m
            if (this.until && (!this.resume || !ticket)) return this.end('对方未能确认恢复会话')
            if (ticket && this.resume) {
              this.resume = { ...this.resume, ticket }
              this.waitingForTicket = false
              this.receipt = this.recover ? receipt : undefined
            }
            const restored = !!this.until
            this.state = safe
            this.until = 0
            if (restored) this.reportStorage()
            if (restored && this.recover) {
              this.recover = retry
              this.monitor()
              // Confirm delivery immediately to retire the old receipt.
              if (this.receipt) this.checkPath()
            }
            this.attempt = 0
            clearTimeout(this.deadline)
            clearTimeout(this.handshake)
            this.onMessage(safe)
            for (const raw of this.outbox.splice(0)) this.wire?.send(raw)
            return
          }
          if (!this.until) this.onMessage(m)
        },
        closed: retry,
        fail: (msg) => {
          if (current()) this.end(msg)
        },
      })
      if (this.until) this.handshake = setTimeout(() => retry('重新连接超时'), this.routeTimeout)
    } catch {
      retry('无法建立连接')
    }
  }
  private end(message: string, revoked?: string) {
    if (this.closed) return
    const matching =
      revoked && (revoked === this.request.returnTo || revoked === this.request.travelDevice?.id)
    this.close()
    this.onMessage({ type: 'end', message, ...(matching ? { revoked } : {}) })
  }
  send(value: ClientMessage) {
    const p = clientMessage.safeParse(value)
    if (
      !p.success ||
      this.closed ||
      p.data.type === 'join' ||
      p.data.type === 'resume' ||
      p.data.type === 'recoverRequest' ||
      p.data.type === 'continueRequest'
    )
      return
    if (this.firstReply && p.data.type !== 'leave') return
    if (this.hold && p.data.type !== 'heartbeat' && p.data.type !== 'leave') return
    const raw = JSON.stringify(p.data)
    if (this.until && p.data.type === 'signal') {
      if (p.data.signal.kind === 'stream') return
      if (this.outbox.length < 64) this.outbox.push(raw)
    } else this.wire?.send(raw)
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.generation++
    clearTimeout(this.timer)
    clearTimeout(this.healthTimer)
    this.clearSwitch()
    this.recover = undefined
    clearTimeout(this.deadline)
    clearTimeout(this.handshake)
    this.hold = undefined
    this.firstReply = undefined
    this.resume = undefined
    this.receipt = undefined
    this.waitingForTicket = false
    this.proof?.abort()
    this.proof = undefined
    this.travel = undefined
    this.saved = undefined
    this.state = undefined
    this.request = { ...this.request, code: '', paired: undefined }
    this.outbox = []
    this.wire?.close()
    this.wire = undefined
  }
}
