import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import {
  PIN_MS,
  REQUEST_MS,
  RECOVER_MS,
  MAX_SIGNAL,
  clientMessage,
  asJson,
  noGrants,
  grant,
  rtcSignal,
  GRID,
  canCombine,
  SHORT_CODE,
} from '../shared/protocol'
import type {
  ServerMessage,
  Pending,
  StartInfo,
  Display,
  Grant,
  IceServer,
  Intent,
  PairPass,
} from '../shared/protocol'
import type { HostCommand } from '../shared/config'
import type { MediaPlan } from './paired-media'
import { permitsPacket } from '../shared/stream'
import { TravelLease, enrollment, type Enrollment } from './travel'
import { isMeshIp, type Approval } from '../shared/config'

export interface Channel {
  readonly source: string
  send(message: ServerMessage): void
  close(): void
}
export type RoomOptions = {
  deviceId: string
  name: string
  route: 'lan' | 'relay'
  ice: IceServer[]
  managedTurn?: boolean
  relayOnly?: boolean
  onChange: () => void
  onEvent: (event: ServerMessage) => void
  onEnded: (info: StartInfo) => void
  now?: () => number
  paired?: (token: string) => { id: string; name: string } | undefined
  verifyCode?: (code: string) => Promise<boolean>
  webOnly?: boolean
  mobile?: boolean
  inputCheck?: boolean
  browserSite?: boolean
  onReturn?: (approval: Approval) => Promise<void>
  stream?: 'allowed' | 'prefer'
}
export function newCredentials(now = Date.now()) {
  return {
    pin: randomInt(0, 100_000_000).toString().padStart(8, '0'),
    secret: randomBytes(24).toString('base64url'),
    expires: now + PIN_MS,
  }
}
export function normalizedGrant(mode: Intent, grants: Grant, displays: Display[]): Grant {
  if (mode === 'files') return { ...noGrants(), files: true }
  return {
    ...grants,
    control:
      grants.control &&
      mode === 'control' &&
      displays.length > 0 &&
      displays.every((d) => d.canInput && d.kind === 'screen'),
    systemAudio: grants.systemAudio && displays.every((d) => d.kind === 'screen'),
  }
}
function equal(a: string, b: string) {
  const av = Buffer.from(a),
    bv = Buffer.from(b)
  return av.length === bv.length && timingSafeEqual(av, bv)
}
function reject(c: Channel, message: string, revoked?: string) {
  c.send({ type: 'end', message, ...(revoked ? { revoked } : {}) })
  c.close()
}

export class AttemptLimits {
  private bySource = new Map<string, number[]>()
  private recent: number[] = []
  allow(source: string, now: number) {
    this.recent = this.recent.filter((v) => v > now - 60_000)
    const taps = (this.bySource.get(source) || []).filter((v) => v > now - 60_000)
    if (taps.length >= 5 || this.recent.length >= 30) return false
    if (this.bySource.size >= 512) this.bySource.clear()
    taps.push(now)
    this.recent.push(now)
    this.bySource.set(source, taps)
    return true
  }
}

/** The main process owns all authorization and session lifetimes. A valid invitation
 * only puts the viewer in a one-person queue. Capturing and input still need approval. */
export class PairingRoom {
  credentials: ReturnType<typeof newCredentials>
  active?: StartInfo
  pending?: Pending
  private lease?: TravelLease
  private awaitingSave = 0
  private offered?: Enrollment
  standbyCheckpoint() {
    if (
      this.closed ||
      this.recheckingHost ||
      !this.options.mobile ||
      this.options.browserSite ||
      this.options.route !== 'lan' ||
      this.active ||
      this.pending ||
      this.awaitingSave ||
      !this.lease
    )
      throw Error('请先让已授权的手机断开，等待电脑进入专网待命')
    return this.lease.checkpoint(this.now())
  }
  restoreStandby(lease: TravelLease) {
    if (
      this.closed ||
      this.active ||
      this.pending ||
      this.lease ||
      !this.options.mobile ||
      !this.options.onReturn ||
      this.options.browserSite ||
      this.options.route !== 'lan' ||
      !lease.valid(this.now()) ||
      lease.checkpoint(this.now()).hostId !== this.options.deviceId
    )
      throw Error('当前共享不能恢复外出授权')
    this.lease = lease
    this.credentials = { pin: '', secret: '', expires: 0 }
  }
  get travel() {
    return this.lease?.summary()
  }
  // Only the main process may schedule a one-use wake during standby.
  // Expiry is checked here as well as on the periodic room tick.
  get wakeGrant() {
    const now = this.now()
    if (this.closed || this.awaitingSave || !this.lease?.valid(now) || !this.lease.summary().control)
      return
    const { id, expires } = this.lease.status(false, now)
    return { id, expires }
  }
  get awakeRequest() {
    if (!this.lease?.keepAwake || !this.lease.valid(this.now()) || this.closed) return
    return this.awaitingSave ? ('confirming' as const) : ('enabled' as const)
  }
  private peer?: Channel
  // A phone may have restarted while the gateway still sees its previous
  // socket as open. Keep at most one waiting socket. It is *not* the peer,
  // cannot receive media and must authenticate from scratch after release.
  private nextReturn?: { c: Channel; id: string; target: string; since: number; until: number }
  private cancelReturn(message: string) {
    const waiting = this.nextReturn
    this.nextReturn = undefined
    if (waiting) reject(waiting.c, message)
  }
  private releaseReturn() {
    const waiting = this.nextReturn
    if (!waiting) return
    this.nextReturn = undefined
    const { c, id, target, until } = waiting
    const now = this.now()
    if (this.closed || this.recheckingHost || !this.lease)
      return reject(c, '外出访问已关闭', this.lease ? undefined : id)
    if (this.peer || this.pending || this.wasPaused || now >= until)
      return reject(c, '上次连接尚未结束，请稍后重试')
    const q = this.lease.challenge(c, id, target, now)
    if (q) c.send(q)
    else reject(c, '外出授权已失效，请回到电脑重新连接')
  }
  // Only an already validated request from an authenticated mobile peer
  // may survive a short interruption while waiting for *local* approval.
  // Neither the public share state nor any on-screen prompt gets this token.
  private holdToken?: string
  private holdReceipt?: string
  private firstReply?: { token: string; until: number }
  // This window is only for a lost 'waiting' reply, never for an approved session.
  private interruptedHold?: { token: string; receipt: string; until: number }
  private waiting(c: Channel, hold: boolean, waitKey?: string) {
    const request = this.pending
    if (!request) return
    this.firstReply =
      hold && waitKey
        ? { token: waitKey, until: Math.min(request.until, this.now() + RECOVER_MS) }
        : undefined
    this.holdToken = hold ? randomBytes(32).toString('base64url') : undefined
    this.holdReceipt = hold ? randomBytes(32).toString('base64url') : undefined
    const remainingMs = Math.max(1, Math.min(REQUEST_MS, request.until - this.now()))
    c.send({
      type: 'waiting',
      until: request.until,
      ...(this.holdToken
        ? {
            hold: { id: request.id, token: this.holdToken, remainingMs },
            holdReceipt: this.holdReceipt,
          }
        : {}),
    })
  }
  private ticket = ''
  // A separate one-use receipt may recover an interrupted ticket rotation.
  // It is never sufficient by itself, or after the new peer sends anything.
  private receipt?: string
  private pendingReceipt?: { ticket: string; receipt: string; source: string; until: number }
  private canResume = false
  private mobileSource?: string
  private recheckingHost = false
  private retired = new WeakSet<Channel>()
  checkMobileHost(checking: boolean) {
    if (!this.options.mobile || this.closed || this.recheckingHost === checking) return
    this.recheckingHost = checking
    if (checking && this.nextReturn) {
      const { c } = this.nextReturn
      this.nextReturn = undefined
      c.close()
    }
    const previous = this.peer
    if (checking && previous) {
      this.retired.add(previous)
      this.detach(previous)
      previous.close()
    }
  }
  private wasPaused = false
  private managed: IceServer[] = []
  private attempts = new AttemptLimits()
  private checks = new Map<Channel, symbol>()
  private verifying = 0
  private now: () => number
  private closed = false
  constructor(private options: RoomOptions) {
    this.now = options.now || Date.now
    this.credentials = newCredentials(this.now())
  }
  private servers() {
    if (this.options.route !== 'relay') return []
    const combined = [...this.managed, ...this.options.ice]
    return this.options.relayOnly ? combined.filter((s) => s.urls.startsWith('turn')) : combined
  }
  useTurn(servers: IceServer[]) {
    if (this.closed || this.options.route !== 'relay') return
    if (this.options.managedTurn) {
      if (
        !servers.length ||
        servers.some((s) => !s.urls.startsWith('turn') || !s.username || !s.credential)
      )
        throw Error('信令服务未提供临时 TURN 账号，请检查服务配置或关闭此选项')
      this.managed = servers
    }
    const ice = this.servers()
    if (this.options.relayOnly && !ice.length) throw Error('仅中继模式需要至少一个 TURN 服务')
    if (this.active && this.options.managedTurn) {
      this.active.ice = ice
      this.sendState(false, true)
    }
  }
  // Input, capture and file requests can arrive between the periodic room ticks.
  get authorized() {
    if (
      this.closed ||
      !this.active ||
      (this.lease && !this.lease.valid(this.now())) ||
      (this.awaitingSave && this.now() >= this.awaitingSave)
    )
      return
    return this.active
  }
  notePath(source: string, value: NonNullable<StartInfo['mobileRoute']>) {
    const current = this.authorized
    if (
      !current?.mobile ||
      current.recoveringUntil ||
      !this.peer ||
      this.peer.source !== source ||
      this.mobileSource !== source ||
      current.mobileRoute === value
    )
      return
    current.mobileRoute = value
    this.sendState()
  }
  approvedSource(id: string) {
    const active = this.authorized
    return active?.id === id && !active.recoveringUntil ? this.peer?.source : undefined
  }
  owns(c: Channel) {
    return c === this.peer
  }
  tick() {
    if (this.closed) return
    if (this.nextReturn && this.now() >= this.nextReturn.until)
      this.cancelReturn('上次连接尚未结束，请稍后重试')
    if (this.pendingReceipt && this.now() >= this.pendingReceipt.until) this.pendingReceipt = undefined
    if (this.firstReply && this.now() >= this.firstReply.until) this.firstReply = undefined
    if (this.interruptedHold && this.now() >= this.interruptedHold.until)
      this.interruptedHold = undefined
    if (this.awaitingSave && this.now() >= this.awaitingSave)
      return this.end('手机未确认保存外出授权，请检查存储权限或仅连接一次')
    if (this.lease && !this.lease.valid(this.now())) return this.end('外出访问已到期，授权已失效')
    if (this.active?.recoveringUntil && this.now() >= this.active.recoveringUntil)
      this.end('恢复连接超时，已结束共享', !this.wasPaused)
    if (this.pending && this.now() >= this.pending.until) {
      if (this.pending.returning) this.end('核对电脑超时，请在授权期内重新连接', true)
      else this.end('本机未在 60 秒内确认，请重新申请')
    }
    if (this.pending?.recoveringUntil && this.now() >= this.pending.recoveringUntil)
      this.end('恢复等待确认的连接超时，请使用新邀请')
    if (!this.lease && !this.active && !this.pending && this.credentials.expires <= this.now())
      this.rotate()
  }
  rotate() {
    if (this.active) return
    if (this.lease) return this.end('已撤销外出访问')
    if (this.pending) {
      this.end('邀请已更新，请使用新验证码')
      return
    }
    this.credentials = newCredentials(this.now())
    this.options.onChange()
  }
  receive(c: Channel, raw: string) {
    if (this.closed) return reject(c, '共享已关闭')
    if (this.recheckingHost || this.retired.has(c)) return c.close()
    this.tick()
    if (this.nextReturn?.c === c) return this.cancelReturn('已取消等待上次连接')
    if (this.checks.delete(c)) return reject(c, '验证已取消，请重新连接')
    const parsed = raw.length <= MAX_SIGNAL && clientMessage.safeParse(asJson(raw))
    if (!parsed || !parsed.success) {
      if (this.owns(c)) this.end('对端消息格式错误')
      else reject(c, '请检查两端版本是否一致')
      return
    }
    const msg = parsed.data
    if (this.owns(c)) {
      // The replacement socket cannot send an application message before
      // the viewer has received the rotated ticket. Retire the receipt now.
      this.pendingReceipt = undefined
      this.firstReply = undefined
      this.interruptedHold = undefined
      if (msg.type === 'heartbeat') {
        if (this.nextReturn && msg.id === this.active?.id && this.now() - this.nextReturn.since >= 3000)
          this.cancelReturn('上次连接仍在线，请先在原页面断开')
        if (
          (this.active?.id === msg.id && this.active.heartbeat) ||
          (this.holdToken && this.pending?.id === msg.id)
        )
          c.send({ type: 'alive', id: msg.id, seq: msg.seq })
        return
      }
      if (msg.type === 'travelSaved') {
        if (!this.awaitingSave || !this.lease || this.active?.travel?.id !== msg.id) return
        if (!msg.ok) return this.end('手机未能保存本机密钥，请使用普通模式连接')
        this.awaitingSave = 0
        this.options.onChange()
        return
      }
      if (msg.type === 'leave')
        return this.end(
          '对方已离开',
          !!this.pending?.returning || (!!this.active && !this.active.paused),
        )
      if (msg.type === 'signal' && msg.id === this.active?.id) {
        if (msg.signal.kind === 'stream') {
          if (
            !this.active?.stream ||
            this.active.epoch !== msg.signal.epoch ||
            !permitsPacket(msg.signal.packet, false, this.active)
          )
            return
          if (msg.signal.packet.op === 'open') this.canResume = true
        }
        if (msg.signal.kind === 'description' && msg.signal.type !== 'answer')
          return this.end('协商异常')
        if (msg.signal.kind === 'description') this.canResume = true
        this.options.onEvent(msg)
      }
      return
    }
    if (msg.type === 'continueRequest' || msg.type === 'recoverRequest') {
      const pending = this.pending
      if (
        !pending ||
        pending.returning ||
        this.active ||
        !this.holdToken ||
        (msg.type === 'continueRequest' && msg.id !== pending.id) ||
        msg.target !== this.options.deviceId ||
        c.source !== pending.source ||
        !this.holdReceipt
      )
        return reject(c, '等待中的申请已失效，请重新扫码')
      if (msg.type === 'recoverRequest') {
        // Only the first, already validated request may be looked up. Once
        // the phone responds or approval starts, no lookup can restore it.
        const first = this.firstReply
        if (!first || this.now() >= first.until || !equal(msg.token, first.token))
          return reject(c, '等待中的申请已失效，请重新扫码')
      } else {
        const old = this.interruptedHold
        const current =
          equal(msg.token, this.holdToken) && (!msg.receipt || equal(msg.receipt, this.holdReceipt))
        const lostReply =
          old &&
          msg.receipt &&
          old.until > this.now() &&
          equal(msg.token, old.token) &&
          equal(msg.receipt, old.receipt)
        if (!current && !lostReply) return reject(c, '等待中的申请已失效，请重新扫码')
        this.interruptedHold =
          !msg.receipt && current
            ? {
                token: this.holdToken,
                receipt: this.holdReceipt,
                until: Math.min(pending.until, this.now() + 12500),
              }
            : undefined
      }
      const previous = this.peer
      // Replace the object too. An approval still in display enumeration
      // must never carry over to a different connection behind the dialog.
      this.pending = { ...pending, recoveringUntil: undefined }
      this.peer = c
      previous?.close()
      this.waiting(c, true)
      this.options.onChange()
      return
    }
    if (msg.type === 'resume') {
      const active = this.active
      const pending = this.pendingReceipt
      const primary =
        equal(msg.ticket, this.ticket) &&
        (!msg.receipt || (this.receipt && equal(msg.receipt, this.receipt)))
      const interrupted =
        pending &&
        msg.receipt &&
        pending.source === c.source &&
        pending.until > this.now() &&
        equal(msg.ticket, pending.ticket) &&
        equal(msg.receipt, pending.receipt)
      if (
        !active ||
        !this.canResume ||
        (this.mobileSource !== undefined && this.mobileSource !== c.source) ||
        (this.lease && !this.lease.matchesSource(c)) ||
        active.id !== msg.id ||
        msg.target !== this.options.deviceId ||
        !(primary || interrupted)
      )
        return reject(c, '恢复凭证已失效，请重新发起连接')
      // Only a confirmed local endpoint issues receipts. Keep the original
      // time window bounded even if the failed socket is still half-open.
      this.pendingReceipt =
        !msg.receipt && this.receipt && !interrupted
          ? {
              ticket: this.ticket,
              receipt: this.receipt,
              source: c.source,
              until: this.now() + 12500,
            }
          : undefined
      this.receipt = this.receipt ? randomBytes(32).toString('base64url') : undefined
      const previous = this.peer
      this.peer = c
      if (previous) previous.close()
      this.ticket = randomBytes(32).toString('base64url')
      active.epoch = (active.epoch || 0) + 1
      if (active.recoveringUntil) active.paused = this.wasPaused
      if (active.mobile) active.mobileRoute = 'unknown'
      active.recoveringUntil = undefined
      this.cancelReturn('上次连接已经恢复，请先在原页面断开')
      this.sendState(true)
      return
    }
    if (msg.type === 'travelProof') {
      const lease = this.lease
      if (
        !lease ||
        !this.options.onReturn ||
        this.peer ||
        this.pending ||
        !lease.prove(c, msg, this.now())
      )
        return reject(c, '外出授权无效，请回到电脑重新连接')
      if (this.active) {
        if (!this.active.recoveringUntil || this.wasPaused)
          return reject(c, '已有会话，请先在电脑端结束')
        this.end('已在授权手机上重新连接', true)
      }
      if (this.lease !== lease || this.closed) return reject(c, '外出授权已关闭')
      this.peer = c
      const id = randomBytes(16).toString('hex')
      this.pending = {
        id,
        name: lease.name,
        mode: lease.mode,
        route: 'lan',
        source: c.source,
        until: Math.min(this.now() + 15_000, lease.expires),
        returning: true,
        stream: true,
      }
      c.send({ type: 'waiting', until: this.pending.until })
      this.options.onChange()
      void this.options.onReturn(lease.approval(id)).catch(() => {
        if (this.peer === c && this.pending?.id === id) this.end('屏幕或设备状态已变化，外出授权已撤销')
      })
      return
    }
    if (msg.type !== 'join') return reject(c, '请先申请连接')
    if (this.options.browserSite && (!msg.stream || msg.paired || msg.remember))
      return reject(c, '请用浏览器打开最新的专网邀请')
    if (msg.returnTo) {
      if (this.peer || this.pending || this.wasPaused) {
        const now = this.now()
        if (
          !msg.waitForRelease ||
          this.nextReturn ||
          !this.peer ||
          this.wasPaused ||
          this.active?.paused ||
          this.awaitingSave ||
          !msg.stream ||
          msg.code ||
          msg.paired ||
          msg.travelDevice ||
          msg.remember ||
          msg.holdRequest ||
          !this.lease?.matchesReturn(c, msg.returnTo, msg.target, now)
        )
          return reject(c, '已有会话，请稍后重试')
        if (!this.attempts.allow(c.source, now)) return reject(c, '请求过多，请稍后重试')
        const until = Math.min(now + RECOVER_MS, this.lease.expires)
        this.nextReturn = { c, id: msg.returnTo, target: msg.target, since: now, until }
        return c.send({ type: 'waiting', previous: true, until })
      }
      if (!this.attempts.allow(c.source, this.now())) return reject(c, '请求过多，请稍后重试')
      const challenge =
        msg.stream &&
        !msg.code &&
        !msg.paired &&
        !msg.travelDevice &&
        this.lease?.challenge(c, msg.returnTo, msg.target, this.now())
      if (!challenge)
        return reject(
          c,
          '外出授权已失效，请回到电脑重新连接',
          this.options.mobile && !this.lease && msg.target === this.options.deviceId
            ? msg.returnTo
            : undefined,
        )
      return c.send(challenge)
    }
    if (this.lease) return reject(c, '已为指定手机保留外出访问，其他连接暂不可用')
    if (this.peer || this.active || this.pending) return reject(c, '设备正在处理其他会话，请稍后再试')
    const { name, mode, target, code } = msg
    if (!this.attempts.allow(c.source, this.now())) return reject(c, '请求过多，请在一分钟后重试')
    const local = this.options.route === 'lan'
    const paired =
      local && msg.paired && target === this.options.deviceId && !code
        ? this.options.paired?.(msg.paired)
        : undefined
    if (msg.paired && !paired) return reject(c, '配对已失效，请改用本次验证码')
    const invalid = '设备码或验证码无效，请检查邀请是否过期'
    if ((target && target !== this.options.deviceId) || (!target && !local)) return reject(c, invalid)
    const prompt = (customCode = false) => {
      this.peer = c
      const intent = this.options.webOnly && mode === 'control' ? 'watch' : mode
      this.offered =
        local &&
        this.options.mobile &&
        !this.options.webOnly &&
        this.options.onReturn &&
        mode !== 'files' &&
        target === this.options.deviceId &&
        msg.stream &&
        this.options.stream &&
        isMeshIp(c.source)
          ? enrollment(msg.travelDevice)
          : undefined
      this.pending = {
        ...(this.offered
          ? {
              canTravel: true,
              ...(msg.travelMax === 720
                ? { travelMax: 720 as const, ...(msg.travelDay ? { travelDay: true } : {}) }
                : {}),
            }
          : {}),
        name,
        id: randomBytes(16).toString('hex'),
        mode: intent,
        route: this.options.route,
        source: c.source,
        until: this.now() + REQUEST_MS,
        ...(customCode ? { customCode: true } : {}),
        ...(local && !this.options.webOnly && msg.stream && this.options.stream
          ? { stream: true }
          : {}),
        ...(paired
          ? { pairId: paired.id, pairedName: paired.name }
          : local && msg.remember
            ? { remember: true }
            : {}),
      }
      this.waiting(
        c,
        !!(
          local &&
          this.options.mobile &&
          msg.holdRequest &&
          msg.stream &&
          this.options.stream &&
          !this.options.webOnly &&
          !paired &&
          !customCode &&
          target === this.options.deviceId &&
          isMeshIp(c.source)
        ),
        msg.waitKey,
      )
      this.options.onChange()
    }
    if (paired || equal(code, this.credentials.pin) || equal(code, this.credentials.secret))
      return prompt()
    if (!local || !this.options.verifyCode || !SHORT_CODE.test(code)) return reject(c, invalid)
    // Check a separately configured LAN code asynchronously, never blocking media or the stop button.
    if (this.verifying >= 2) return reject(c, '正在验证其他连接，请稍后再试')
    const generation = this.credentials,
      attempt = Symbol()
    this.checks.set(c, attempt)
    this.verifying++
    const verify = this.options.verifyCode
    void Promise.resolve()
      .then(() => verify(code))
      .catch(() => false)
      .then((ok) => {
        this.verifying--
        if (this.checks.get(c) !== attempt) return
        this.checks.delete(c)
        this.tick()
        if (this.closed || generation !== this.credentials || !ok) return reject(c, invalid)
        if (this.peer || this.active || this.pending)
          return reject(c, '设备正在处理其他会话，请稍后再试')
        prompt(true)
      })
  }
  private sendState(restored = false, refresh = false) {
    if (!this.active) return
    const { id, grants, paused, selected, recoveringUntil, epoch } = this.active
    const event = {
      type: 'state' as const,
      id,
      grants,
      paused,
      selected,
      recoveringUntil,
      epoch,
      ...(this.active.mobile
        ? { mobileRoute: recoveringUntil ? ('unknown' as const) : this.active.mobileRoute }
        : {}),
      ...((refresh || restored) && this.options.managedTurn ? { ice: this.active.ice } : {}),
    }
    this.options.onChange()
    this.options.onEvent(event)
    this.peer?.send(
      restored
        ? { ...event, ticket: this.ticket, ...(this.receipt ? { receipt: this.receipt } : {}) }
        : event,
    )
  }
  detach(c: Channel) {
    this.lease?.forgetChallenge(c)
    if (this.nextReturn?.c === c) this.nextReturn = undefined
    this.checks.delete(c)
    if (this.peer !== c) return
    if (this.pending && this.holdToken && !this.active && !this.pending.returning) {
      this.peer = undefined
      this.pending = {
        ...this.pending,
        recoveringUntil: Math.min(this.now() + RECOVER_MS, this.pending.until),
      }
      this.options.onChange()
      return
    }
    // A verified phone can lose its socket after storage confirmation
    // or during the next return, before the first media handshake.
    // Discard that session, never the previously confirmed, unexpired grant.
    // A new channel must answer its own challenge and pass every check again.
    if (!this.active || !this.canResume) {
      const preserve =
        !!this.pending?.returning ||
        (!!this.active?.travel && !this.awaitingSave && !this.active.paused)
      return this.end('对方已断开连接', preserve)
    }
    this.peer = undefined
    this.wasPaused = this.active.paused || !!this.options.webOnly
    this.active.paused = true
    this.active.epoch = (this.active.epoch || 0) + 1
    this.active.recoveringUntil = this.now() + RECOVER_MS
    this.sendState()
    this.releaseReturn()
  }
  command(
    command: HostCommand,
    available: Display[] = [],
    approvedPass?: PairPass,
    media?: MediaPlan | 'stream',
  ) {
    this.tick()
    if (this.closed || (!this.peer && !this.active && !(this.pending && command.type === 'decline')))
      throw Error('连接已结束')
    if (command.type === 'decide') {
      if (!this.peer) throw Error('连接已结束')
      if (!this.pending || this.pending.id !== command.approval.id) throw Error('连接请求已失效')
      const returning = !!this.pending.returning
      if (returning && !this.lease) throw Error('外出授权已撤销')
      const approved = returning ? this.lease!.approval(this.pending.id) : command.approval
      const { id, selected, displays, grants } = approved
      const { name, mode } = this.pending
      const pass =
        this.pending.remember && command.approval.remember && this.options.route === 'lan'
          ? approvedPass
          : undefined
      const chosen: Display[] = []
      if (mode !== 'files') {
        const known = new Map(available.map((d) => [d.id, d]))
        if (
          !Array.isArray(displays) ||
          !displays.includes(selected) ||
          displays.length > 32 ||
          displays.includes(GRID) ||
          new Set(displays).size !== displays.length
        )
          throw Error('请选择要共享的屏幕或窗口')
        for (const source of displays) {
          const found = known.get(source)
          if (!found || !found.id || (chosen.length && chosen[0].kind !== found.kind))
            throw Error('共享范围已变化，请重新选择')
          if (found.kind === 'window' && (found.canInput || chosen.length >= 4))
            throw Error('一次最多共享四个只读窗口')
          if (found.kind === 'board' && (found.canInput || chosen.length >= 4))
            throw Error('一次最多共享四个资料页')
          chosen.push(found)
        }
      }
      const connection = (side: 'host' | 'viewer') =>
        media && media !== 'stream' && this.options.route === 'lan' && !this.options.webOnly
          ? {
              pair: media[side],
              ice: media.force ? [media[side]] : [],
              relayOnly: media.force,
            }
          : {
              ice: this.servers(),
              relayOnly: this.options.route === 'relay' && !!this.options.relayOnly,
            }
      const started: StartInfo = {
        id,
        remoteName: name,
        mode,
        hostId: this.options.deviceId,
        grants: normalizedGrant(mode, grant.parse(grants), chosen),
        displays: chosen,
        selected: mode === 'files' ? '' : selected,
        paused: false,
        since: this.now(),
        route: this.options.route,
        ...connection('host'),
        ...(this.options.mobile ? { mobile: true, mobileRoute: 'unknown' as const } : {}),
        ...(this.options.mobile &&
        this.options.route === 'lan' &&
        !this.options.webOnly &&
        this.options.inputCheck &&
        this.pending.stream &&
        this.options.stream &&
        mode === 'control' &&
        chosen.some((d) => d.canInput && d.kind === 'screen')
          ? { inputCheck: true as const }
          : {}),
        ...(this.pending.stream && this.options.stream
          ? { stream: media === 'stream' ? 'prefer' : this.options.stream, heartbeat: true }
          : {}),
        epoch: 1,
        grid: approved.grid === true && canCombine(chosen),
      }
      if (returning) {
        this.lease!.check(chosen[0], this.now())
        if (!this.lease!.matchesSource(this.peer)) throw Error('手机专网设备已变化')
      } else if (approved.travelMinutes !== undefined) {
        if (approved.travelMinutes === 1440 && !this.pending.travelDay)
          throw Error('这台手机不支持 24 小时授权')
        if (approved.travelMinutes === 720 && this.pending.travelMax !== 720)
          throw Error('这台手机最多保留 8 小时，请更新手机端')
        this.lease = TravelLease.grant(
          this.offered,
          this.peer.source,
          started,
          approved.travelMinutes,
          this.now(),
          approved.keepAwake,
        )
      }
      if (this.lease) {
        started.travel = this.lease.status(returning, this.now())
        if (!returning) this.awaitingSave = this.now() + 15_000
      }
      this.offered = undefined
      this.mobileSource = started.mobile ? this.peer.source : undefined
      this.firstReply = undefined
      this.holdToken = undefined
      this.holdReceipt = undefined
      this.interruptedHold = undefined
      this.active = started
      this.pending = undefined
      this.credentials = { pin: '', secret: '', expires: 0 }
      this.options.onChange()
      this.ticket = randomBytes(32).toString('base64url')
      this.receipt =
        started.heartbeat && started.route === 'lan' && !this.options.webOnly
          ? randomBytes(32).toString('base64url')
          : undefined
      // A title can contain the full name of a private document. Disclose only
      // numbered labels, in the order chosen at approval. Local titles stay local.
      const publicSources = chosen.map((d, i) =>
        d.kind === 'window' && !this.options.webOnly ? { ...d, name: '窗口 ' + (i + 1) } : d,
      )
      this.peer.send({
        type: 'start',
        info: {
          ...this.active,
          ...connection('viewer'),
          displays: publicSources,
          remoteName: this.options.name,
        },
        ticket: this.ticket,
        ...(this.receipt ? { receipt: this.receipt } : {}),
        ...(pass ? { pass } : {}),
      })
      this.options.onEvent({ type: 'start', info: this.active })
      return
    }
    if (command.type === 'decline') {
      if (this.pending?.id === command.id) this.end('对方拒绝了连接请求')
      return
    }
    const info = this.active
    if (!info || info.id !== command.id) throw Error('会话已过期')
    if (command.type === 'stop') return this.end('本机已结束共享')
    if (command.type === 'signal') {
      const signal = rtcSignal.parse(command.signal)
      if (
        signal.kind === 'stream' &&
        (!info.stream || signal.epoch !== info.epoch || !permitsPacket(signal.packet, true, info))
      )
        return
      if (signal.kind === 'description' && signal.type !== 'offer') throw Error('协商顺序错误')
      this.peer?.send({ ...command, signal })
      return
    }
    const prior = { selected: info.selected, control: info.grants.control, paused: info.paused }
    if (command.type === 'grant')
      info.grants = normalizedGrant(info.mode, grant.parse(command.grants), info.displays)
    if (command.type === 'pause') {
      if (info.recoveringUntil) throw Error('正在恢复连接，可直接结束会话')
      info.paused = Boolean(command.paused)
      if (info.paused) this.cancelReturn('电脑已暂停共享，请先在电脑上继续')
    }
    if (command.type === 'screen') {
      if (info.paused) throw Error('共享已暂停，请先继续共享')
      if (
        command.selected === GRID
          ? !info.grid
          : !info.displays.some((item) => item.id === command.selected)
      )
        throw Error('未授权该屏幕')
      info.selected = command.selected
    }
    this.lease?.narrow(info.grants)
    // Motion events can arrive on an unordered channel after permissions change.
    if (
      info.selected !== prior.selected ||
      info.grants.control !== prior.control ||
      info.paused !== prior.paused
    )
      info.epoch = (info.epoch || 0) + 1
    this.sendState()
  }
  end(message: string, retain = false) {
    this.offered = undefined
    if (this.awaitingSave || !retain || !this.lease?.valid(this.now())) this.lease = undefined
    this.awaitingSave = 0
    const peer = this.peer,
      info = this.active
    this.peer = undefined
    this.pending = undefined
    this.active = undefined
    this.canResume = false
    this.mobileSource = undefined
    this.ticket = ''
    this.firstReply = undefined
    this.holdToken = undefined
    this.holdReceipt = undefined
    this.interruptedHold = undefined
    this.pendingReceipt = undefined
    this.receipt = undefined
    this.wasPaused = false
    if (info) this.options.onEnded(info)
    this.credentials = this.lease ? { pin: '', secret: '', expires: 0 } : newCredentials(this.now())
    if (peer) reject(peer, message, this.lease ? undefined : info?.travel?.id)
    if (info) this.options.onEvent({ type: 'end', message })
    this.options.onChange()
    this.releaseReturn()
  }
  dispose() {
    if (this.closed) return
    this.closed = true
    for (const c of this.checks.keys()) reject(c, '已关闭共享')
    this.checks.clear()
    this.end('已关闭共享')
  }
}
