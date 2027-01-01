import {
  asJson,
  dataMessage,
  GRID,
  type DataMessage,
  type Drawing,
  type Quality,
  type RemoteInput,
  type RtcSignal,
  type ServerMessage,
  type StartInfo,
} from '../shared/protocol'
import type { Role, Settings, BufferDelay } from '../shared/config'
import { permitsPacket, type StreamPacket, type Capabilities } from '../shared/stream'
import type { SessionChannel } from './stream-channel'
import { DirectStream, features } from './direct-stream'
import { avcEncodeSupport, avcDecodeSupport } from './avc'
import { PlaybackWatch } from './playback-watch'
import { PictureHistory, RtcPictureWatch, pictureEvents } from './picture-health'
import { FrameRecovery, type RefreshKind } from './frame-recovery'
import { CandidateInbox, nextOffer } from './negotiation'
import { ConnectionCheck } from './connection-check'
import { setReceiverDelay } from './playout'
import { initialMetrics, Meter, type Metrics } from './stats'
import { Catalog, type CatalogState } from './catalog'
import { canUseTools, type DeskApi } from '../shared/desktop-tools'
import { DeskExchange, type DeskState } from './desk-exchange'
import { WakeExchange, type WakeState } from './wake'
import { InputCheck } from './input-check'
import { MotionOrder, MotionQueue } from './motion'
import { RecordSignal } from './record-signal'
import { AutoQuality, sameQuality, type Protection } from './auto-quality'
import { Transfers, type Row, type TransferEnv } from './transfer'
import { halt, Mixer, overview, preferCodec, tune, type CaptureProvider } from './media'
import { clipPackets, ClipReader, drawingPackets } from './packets'
import { SnapshotPipe, type Snapshot } from './snapshot'
export type PeerOptions = {
  role: Role
  info: StartInfo
  settings: Settings
  signal: (s: RtcSignal) => void
  stop: (reason: string) => void
  notice: (message: string) => void
  requestScreen?: (selected: string) => void
  input?: (evt: RemoteInput, epoch?: number) => void
  inputCheck?: (epoch: number) => Promise<boolean>
  screenTool?: DeskApi
  checkSavedReturn?: () => Promise<boolean>
  source?: CaptureProvider
  destination?: TransferEnv['destination']
  onFile?: TransferEnv['complete']
  received?: (m: DataMessage) => void
}
export type ChatEntry = {
  at: number
  outgoing: boolean
  kind: 'chat' | 'clip' | 'status'
  text: string
}
export type PeerSnapshot = {
  info: StartInfo
  phase: 'starting' | 'connecting' | 'ready' | 'recovering' | 'ended'
  inbound?: MediaStream
  surface?: { canvas: HTMLCanvasElement; width: number; height: number }
  preview?: MediaStream
  snapshot?: Snapshot
  stats: Metrics
  quality: Quality
  protection?: Protection
  playout: BufferDelay
  delayUnavailable?: boolean
  connectionHint?: string
  waitingFrame?: boolean
  switchingPath?: boolean
  mic: boolean
  micPending?: boolean
  remoteMic: boolean
  remoteRecording: boolean
  messages: ChatEntry[]
  transfers: Row[]
  drawings: Drawing[]
  catalog?: CatalogState
  wake?: WakeState
  desk?: DeskState
}
const MAX_QUEUE = 1024 * 1024
export class RemotePeer {
  private readonly rtc?: RTCPeerConnection
  get pc() {
    if (!this.rtc) throw Error('本机没有 WebRTC 通道')
    return this.rtc
  }
  private outputVolume = 0
  setOutputVolume(value: number) {
    this.outputVolume = value
    this.stream?.volume(value)
  }
  private control?: SessionChannel
  private fast?: SessionChannel
  private bulk?: SessionChannel
  private stream?: DirectStream
  private streamCaps?: Capabilities
  private avcProbe?: Promise<boolean>
  private offeredAvc = false
  private avcEligible() {
    const info = this.state.info,
      choice = this.opt.settings.codec
    if (
      info.mode === 'files' ||
      !info.stream ||
      !(choice === 'H264' || (choice === 'auto' && (this.host || info.mobile)))
    )
      return false
    return (this.avcProbe ??= (this.host ? avcEncodeSupport : avcDecodeSupport).check())
  }
  private async sendStreamRequest(epoch?: number) {
    const allowed = await this.avcEligible()
    const info = this.state.info
    if (this.done || this.stream?.ready || info.recoveringUntil || epoch !== info.epoch) return
    const local = features(false)
    this.offeredAvc = !!(allowed && local.vp8)
    this.sendStream({ op: 'request', ...local, ...(this.offeredAvc ? { avc: true as const } : {}) })
  }
  private lastProbe = 0
  private waitingSince = 0
  private video?: RTCRtpTransceiver
  private audio?: RTCRtpTransceiver
  private localStream?: MediaStream
  private micStream?: MediaStream
  private selectedMic = ''
  get microphoneId() {
    return this.selectedMic
  }
  get voiceStream() {
    return this.state.mic ? this.micStream : undefined
  }
  selectMic(id: string) {
    if (
      this.done ||
      this.state.mic ||
      this.state.micPending ||
      typeof id !== 'string' ||
      id.length > 300
    )
      return false
    this.selectedMic = id
    return true
  }
  private mixer = new Mixer()
  private clips = new ClipReader()
  private audioGeneration = 0
  private micGeneration = 0
  private captureReady = false
  private paused = false
  private host: boolean
  private done = false
  private candidates = new CandidateInbox()
  private revision = 0
  private roundStarted = 0
  private usingPair = false
  private stalePing = false
  private lostControl = false
  private waitForPaint = false
  private switchStarted?: number
  private frameRecovery = new FrameRecovery()
  private checkedSamples = 0
  get displaySamples() {
    return this.checkedSamples
  }
  async checkSavedReturn() {
    if (this.done || this.host || !this.state.info.mobile || !this.state.info.travel) return false
    return (await this.opt.checkSavedReturn?.()) === true
  }
  private readonly pictureHistory = new PictureHistory()
  private readonly rtcPicture = new RtcPictureWatch()
  private remotePicture?: { epoch: number; sent: number; at: number }
  private localPicture?: { epoch: number; sent: number }
  private retryPictureAt = 0
  get pictureEvents() {
    return this.pictureHistory.list
  }
  private detectPictureFailure(reason: 'rtc-video' | 'rtc-player') {
    if (
      document.hidden ||
      !this.canUseCompatiblePath ||
      this.state.waitingFrame ||
      performance.now() < this.retryPictureAt
    )
      return false
    this.rtcPicture.reset()
    this.retryPictureAt = performance.now() + 30000
    this.pictureHistory.note(reason)
    this.opt.notice(pictureEvents[reason])
    return this.useCompatiblePath()
  }
  private checkRtcPicture(stats: Metrics, epoch?: number) {
    const info = this.state.info
    const live =
      !this.done &&
      !this.stream &&
      this.state.phase === 'ready' &&
      info.mode !== 'files' &&
      !!info.stream &&
      !!epoch &&
      epoch === info.epoch &&
      !info.recoveringUntil &&
      !this.paused
    if (this.host) {
      this.localPicture =
        live && epoch && this.captureReady && stats.rtpSent != null
          ? { epoch, sent: stats.rtpSent }
          : undefined
      return
    }
    const remote = this.remotePicture
    const at = performance.now()
    if (
      !live ||
      !this.canUseCompatiblePath ||
      this.state.waitingFrame ||
      document.hidden ||
      at < this.retryPictureAt ||
      !remote ||
      remote.epoch !== epoch ||
      at - remote.at > 2250 ||
      stats.rtpDecoded == null
    ) {
      this.rtcPicture.reset()
      return
    }
    if (
      this.rtcPicture.observe({ at, sent: remote.sent, decoded: stats.rtpDecoded, epoch: remote.epoch })
    )
      this.detectPictureFailure('rtc-video')
  }
  private checkDisplay?: () => void
  private measure = new Meter()
  private guard?: AutoQuality
  private resendQuality = false
  private pending: Promise<void> = Promise.resolve()
  private captureTask: Promise<void> = Promise.resolve()
  private captureVersion = 0
  private clock?: ReturnType<typeof setInterval>
  private rtt = -1
  private lastPing = Date.now()
  private lastRecovery = 0
  private disconnectedSince = 0
  private created = Date.now()
  private pinging = false
  private pausedInput = false
  private sequence = 0
  private motionOrder = new MotionOrder()
  private recoveringInput?: ReturnType<typeof setTimeout>
  private motion = new MotionQueue((event, fast) => this.transmitInput(event, fast))
  private transmitInput(event: RemoteInput, fast: boolean) {
    if (
      this.done ||
      this.host ||
      this.recoveringInput !== undefined ||
      this.state.phase !== 'ready' ||
      !this.state.info.grants.control
    )
      return
    const transmit = (event: RemoteInput, fast = false) =>
      this.send({ t: 'input', event, epoch: this.state.info.epoch, seq: ++this.sequence }, fast)
    if (fast) {
      transmit(event, true)
      return
    }
    const sendable = () =>
      this.control?.readyState === 'open' && this.control.bufferedAmount <= 64 * 1024
    if (sendable() && transmit(event)) return
    // Never replay a stale sequence of key presses. Stop heartbeats as well, so the
    // native watchdog can release everything even if no reset reaches the host.
    this.motion.clear()
    const until = performance.now() + 2000
    const reset = () => {
      this.recoveringInput = undefined
      if (this.done || this.state.phase !== 'ready' || !this.state.info.grants.control) return
      if (sendable() && transmit({ t: 'reset' })) {
        this.opt.notice('输入通道已恢复，已释放按键，请重新按下')
        return
      }
      if (performance.now() >= until) {
        this.fatal('输入通道持续拥堵，已结束连接并释放按键')
        return
      }
      this.recoveringInput = setTimeout(reset, 60)
    }
    this.recoveringInput = setTimeout(reset, 30)
  }
  private listeners = new Set<() => void>()
  private state: PeerSnapshot
  private qualityTimer?: ReturnType<typeof setTimeout>
  private receiving = 0
  private burst = 0
  private firstOpen = true
  private check = new ConnectionCheck()
  private warming = true
  private warmTimer?: ReturnType<typeof setTimeout>
  readonly files: Transfers
  readonly catalog: Catalog
  readonly wake: WakeExchange
  readonly desk: DeskExchange
  readonly recording: RecordSignal
  readonly shots: SnapshotPipe
  readonly inputCheck: InputCheck
  constructor(private opt: PeerOptions) {
    this.host = opt.role === 'host'
    this.selectedMic = opt.settings.deviceAudioId
    this.paused = opt.info.paused
    this.usingPair = !!(opt.info.relayOnly && opt.info.pair)
    if (
      opt.info.stream !== 'prefer' &&
      typeof RTCPeerConnection !== 'undefined' &&
      typeof MediaStream !== 'undefined'
    ) {
      try {
        this.rtc = new RTCPeerConnection({
          iceServers: opt.info.ice,
          bundlePolicy: 'max-bundle',
          iceTransportPolicy: opt.info.relayOnly ? 'relay' : 'all',
        })
      } catch {
        // Some private browsing sessions expose the interface but disable WebRTC.
      }
    }
    this.state = {
      info: { ...opt.info },
      phase: 'starting',
      inbound: typeof MediaStream === 'undefined' ? undefined : new MediaStream(),
      stats: { ...initialMetrics },
      quality: opt.settings.quality,
      playout: opt.settings.playout ?? null,
      mic: false,
      remoteMic: false,
      remoteRecording: false,
      messages: [],
      transfers: [],
      drawings: [],
    }
    if (!this.host && opt.info.mode !== 'files' && opt.settings.protectVideo) {
      this.guard = new AutoQuality(opt.settings.quality)
      this.state.protection = this.guard.info
    }
    this.files = new Transfers({
      send: (m) => this.send(m),
      wire: () => this.bulk,
      change: (transfers) => this.update({ transfers }),
      notify: opt.notice,
      destination: opt.destination,
      complete: opt.onFile,
    })
    this.desk = new DeskExchange({
      host: this.host,
      current: () =>
        !this.done &&
        !this.paused &&
        !this.state.switchingPath &&
        !this.state.waitingFrame &&
        this.state.phase === 'ready' &&
        (this.host || !document.hidden)
          ? this.state.info
          : undefined,
      send: (action, epoch) => this.send({ t: 'desk', action, epoch }),
      notice: opt.notice,
      change: (desk) => {
        if (!this.done) this.update({ desk })
      },
      native: opt.screenTool,
    })
    this.wake = new WakeExchange({
      host: this.host,
      allowed: () =>
        !this.done &&
        !this.paused &&
        this.state.phase === 'ready' &&
        this.state.info.mode !== 'files' &&
        this.state.info.route !== 'demo',
      onceAllowed: () => {
        const { info, switchingPath } = this.state
        return (
          !!info.mobile &&
          info.route === 'lan' &&
          !!info.travel?.returning &&
          canUseTools(info) &&
          !switchingPath
        )
      },
      consume:
        this.host && typeof window !== 'undefined' && window.star?.travelWake
          ? async (receipt) => {
              const { info } = this.state
              if (!info.epoch) return 'failed'
              const status = await window.star!.travelWake({
                op: 'use',
                receipt,
                session: this.id,
                epoch: info.epoch,
              })
              return status === 'sent' || status === 'simulated' ? status : 'failed'
            }
          : undefined,
      send: (action) => this.send({ t: 'wake', action, epoch: this.state.info.epoch }),
      notify: opt.notice,
      change: (wake) => this.update({ wake }),
      confirm:
        this.host && typeof window !== 'undefined' && window.star
          ? (device, until) =>
              window.star!.assistWake(this.id, this.state.info.epoch, device.origin, device.id, until)
          : undefined,
    })
    this.catalog = new Catalog({
      enabled: () =>
        !this.done &&
        this.state.phase === 'ready' &&
        !this.paused &&
        this.state.info.grants.files &&
        this.state.info.route !== 'demo',
      send: (action) => this.send({ t: 'catalog', action }),
      offer: (files) => {
        void this.files.offerAll(files)
      },
      notify: opt.notice,
      change: (catalog) => this.update({ catalog }),
    })
    this.recording = new RecordSignal({
      host: this.host,
      allowed: () =>
        !this.done &&
        this.state.phase === 'ready' &&
        this.state.info.mode !== 'files' &&
        this.state.info.grants.record &&
        !this.paused,
      epoch: () => this.state.info.epoch,
      send: (m) => this.send(m),
      indicator: (remoteRecording) => this.update({ remoteRecording }),
    })
    this.inputCheck = new InputCheck({
      host: this.host,
      epoch: () => {
        const { info, phase, waitingFrame, switchingPath } = this.state
        if (
          this.done ||
          phase !== 'ready' ||
          this.paused ||
          this.pausedInput ||
          waitingFrame ||
          switchingPath ||
          !info.mobile ||
          !info.inputCheck ||
          !info.grants.control ||
          info.mode !== 'control' ||
          info.recoveringUntil ||
          info.selected === GRID ||
          this.recoveringInput !== undefined ||
          (this.host ? !this.captureReady : document.hidden)
        )
          return
        return info.epoch
      },
      check: opt.inputCheck,
      send: (m) => this.send(m),
    })
    this.shots = new SnapshotPipe({
      host: this.host,
      allowed: () =>
        !this.done &&
        this.state.phase === 'ready' &&
        this.state.info.grants.record &&
        !this.paused &&
        (!this.host || this.captureReady),
      epoch: () => this.state.info.epoch,
      source: () => this.localStream,
      notify: opt.notice,
      change: (snapshot) => this.update({ snapshot }),
    })
    if (!this.rtc) return
    this.pc.onicecandidateerror = (e) => {
      if (this.usingPair) this.check.candidateError(e.errorCode)
    }
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.done)
        this.sendSignal({
          kind: 'ice',
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
          usernameFragment: candidate.usernameFragment,
        })
    }
    this.pc.ontrack = (event) => {
      const track = event.track
      if (this.host && track.kind !== 'audio') {
        track.stop()
        return
      }
      track.enabled = !this.paused && (!this.host || this.state.info.grants.voice)
      const inbound = new MediaStream([
        ...(this.state.inbound?.getTracks() || []).filter((t) => t.kind !== track.kind),
        track,
      ])
      if (!this.host && opt.info.mode !== 'files') this.setPlayout(this.state.playout, event.receiver)
      this.update({ inbound })
    }
    this.pc.onconnectionstatechange = () => this.connectivity()
    this.pc.oniceconnectionstatechange = () => this.connectivity()
    this.pc.ondatachannel = (e) => this.attach(e.channel)
    if (this.host) {
      this.attach(this.pc.createDataChannel('control', { ordered: true }))
      this.attach(this.pc.createDataChannel('motion', { ordered: false, maxRetransmits: 0 }))
      this.attach(this.pc.createDataChannel('files', { ordered: true }))
      if (opt.info.mode !== 'files')
        this.attach(this.pc.createDataChannel('snapshot', { ordered: true }))
    }
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.state
  get id() {
    return this.state.info.id
  }
  get role() {
    return this.opt.role
  }
  followDisplay(video: HTMLVideoElement) {
    if (this.done || this.host || !this.state.inbound || this.state.surface) return
    let presentations = 0
    const unsubscribe = this.measure.frameTiming.observe(video, () => {
      presentations++
    })
    const target = this.state.inbound
    const watch = new PlaybackWatch()
    const monitor =
      this.stream || this.state.info.stream
        ? setInterval(() => {
            const stream = this.stream
            const track = target.getVideoTracks()[0]
            if (
              this.done ||
              (stream ? !stream.ready : !this.canUseCompatiblePath) ||
              this.state.phase !== 'ready' ||
              this.paused ||
              this.state.surface ||
              this.state.info.recoveringUntil ||
              document.hidden ||
              !track ||
              this.state.inbound !== target ||
              video.srcObject !== target ||
              (video.paused && video.readyState >= 2 && track.readyState !== 'ended')
            ) {
              watch.reset()
              return
            }
            // If either the browser's presentation count or the compositor callback
            // advances, the player is healthy. Do not treat a busy UI thread or an
            // unsupported measurement API as a stalled video.
            const metrics = video.getVideoPlaybackQuality?.()
            if (!metrics && !unsubscribe && video.readyState >= 2 && track.readyState !== 'ended')
              return
            const count = metrics
              ? Math.max(0, metrics.totalVideoFrames - (metrics.droppedVideoFrames || 0))
              : 0
            const decoded = stream ? stream.pictures : this.state.stats.rtpDecoded
            if (decoded == null || (!stream && this.state.waitingFrame)) return watch.reset()
            if (watch.stalled(performance.now(), decoded, count + presentations)) {
              if (stream ? this.refreshVideo('player') : this.detectPictureFailure('rtc-player'))
                watch.reset()
            }
          }, 720)
        : undefined
    let next: number | undefined
    const ready = () => checkPaint(false)
    const checkPaint = (presented: boolean) => {
      if (
        !this.done &&
        this.state.waitingFrame &&
        !this.waitForPaint &&
        this.state.inbound === target &&
        video.srcObject === target &&
        !video.paused &&
        video.readyState >= 2 &&
        video.videoWidth &&
        target.getVideoTracks().some((t) => t.readyState === 'live')
      ) {
        // A decoded canvas can be ready before the video element presents it.
        if (
          !presented &&
          this.stream &&
          typeof video.requestVideoFrameCallback === 'function' &&
          typeof video.cancelVideoFrameCallback === 'function'
        ) {
          next ??= video.requestVideoFrameCallback(() => {
            next = undefined
            checkPaint(true)
          })
          return
        }
        this.waitingSince = 0
        if (this.stream) this.pictureHistory.painted()
        this.update({ waitingFrame: false, connectionHint: undefined })
      }
    }
    this.checkDisplay = ready
    video.addEventListener('playing', ready)
    video.addEventListener('loadeddata', ready)
    video.addEventListener('resize', ready)
    const check = setTimeout(ready, 100)
    return () => {
      clearTimeout(check)
      clearInterval(monitor)
      if (next !== undefined) video.cancelVideoFrameCallback(next)
      if (this.checkDisplay === ready) this.checkDisplay = undefined
      unsubscribe?.()
      video.removeEventListener('playing', ready)
      video.removeEventListener('loadeddata', ready)
      video.removeEventListener('resize', ready)
    }
  }
  get readings() {
    return this.measure.samples as readonly import('./stats').Reading[]
  }
  private update(part: Partial<PeerSnapshot>) {
    if (this.done) return
    this.state = { ...this.state, ...part }
    this.listeners.forEach((f) => f())
  }
  private fatal(error: unknown) {
    if (this.done) return
    this.opt.stop(error instanceof Error ? error.message : String(error))
  }
  private log(kind: ChatEntry['kind'], text: string, outgoing = false) {
    this.update({
      messages: [...this.state.messages.slice(-149), { kind, outgoing, text, at: Date.now() }],
    })
  }
  get usingStream() {
    return !!this.stream || !this.rtc
  }
  get canUseCompatiblePath() {
    const { info, phase } = this.state
    return (
      !this.done &&
      !this.host &&
      !!this.rtc &&
      !this.stream &&
      !!info.stream &&
      info.route === 'lan' &&
      info.mode !== 'files' &&
      !this.paused &&
      phase === 'ready' &&
      !info.recoveringUntil &&
      this.switchStarted === undefined
    )
  }
  useCompatiblePath() {
    if (!this.canUseCompatiblePath) return false
    const now = Date.now()
    this.release()
    this.motion.clear()
    this.desk.cancel()
    this.wake.reset()
    this.switchStarted = now
    this.update({ switchingPath: true })
    return this.negotiateStream(now, true)
  }
  private checkSwitch(now: number) {
    if (this.switchStarted === undefined) return
    const elapsed = now - this.switchStarted
    if (
      this.stream ||
      this.paused ||
      this.state.info.recoveringUntil ||
      this.state.phase !== 'ready' ||
      elapsed < 0 ||
      elapsed > 8500
    ) {
      this.switchStarted = undefined
      this.update({ switchingPath: false, connectionHint: undefined })
      if (elapsed > 8500 && !this.stream) {
        this.pictureHistory.note('path-failed')
        this.opt.notice('兼容通道未响应，已保留原连接')
      }
    } else if (now - this.lastProbe >= 2100) this.negotiateStream(now, true)
  }
  refreshVideo(kind: RefreshKind = 'manual') {
    if (
      this.done ||
      this.host ||
      !this.stream?.ready ||
      this.state.info.mode === 'files' ||
      this.paused ||
      this.state.phase !== 'ready' ||
      this.state.info.recoveringUntil ||
      document.hidden
    )
      return false
    const now = performance.now()
    const request = this.frameRecovery.request(now, kind)
    if (!request) return false
    this.release()
    if (!this.waitingSince || kind !== 'stalled') this.waitingSince = Date.now()
    this.waitForPaint = true
    if (kind === 'player') this.recording.end(true)
    const nextCodec = this.stream.waitForVideo(request.fallback, kind === 'player')
    if (kind === 'player') this.pictureHistory.note('player')
    else if (kind === 'stalled')
      this.pictureHistory.note(request.fallback ? (nextCodec === 'VP8' ? 'vp8' : 'jpeg') : 'refresh')
    this.update({
      waitingFrame: true,
      connectionHint:
        kind === 'player'
          ? '播放器停止刷新，正在切换为直接显示'
          : request.fallback
            ? nextCodec === 'VP8'
              ? 'H.264 解码没有响应，正在切换为 VP8'
              : '视频解码没有响应，正在尝试兼容图片模式'
            : '正在获取最新画面，恢复后即可操作',
    })
    // A ping and its reply traverse the same ordered connection as picture
    // packets. Ignore the queued screen data until the fresh reply arrives.
    this.send({ t: 'ping', when: now })
    return true
  }
  get channelState() {
    return this.stream
      ? this.stream.ready
        ? 'connected'
        : 'connecting'
      : (this.rtc?.connectionState ?? 'connecting')
  }
  private sendStream(packet: StreamPacket) {
    const info = this.state.info
    if (
      this.done ||
      !info.stream ||
      info.recoveringUntil ||
      !info.epoch ||
      !permitsPacket(packet, this.host, info)
    )
      return
    this.opt.signal({ kind: 'stream', epoch: info.epoch, packet })
  }
  private negotiateStream(now: number, force = false) {
    const info = this.state.info
    if (
      this.done ||
      !info.stream ||
      info.recoveringUntil ||
      (!force && this.state.phase === 'ready') ||
      this.stream?.ready
    )
      return false
    const elapsed = now - (this.firstOpen ? this.created : this.disconnectedSince || this.created)
    const round = this.roundStarted ? now - this.roundStarted : 0
    if (!force && !this.stream && info.stream !== 'prefer' && !this.lastProbe) {
      if (this.firstOpen) {
        const failed =
          this.usingPair &&
          this.check.relayUnavailable(this.rtc?.iceGatheringState ?? 'complete', round)
        if (!failed && elapsed < 16_000 && !(this.usingPair && round >= 6500)) return false
      } else if (elapsed < 10_000) return false
    }
    // Never send a new invite or repeat remote input. Only this small,
    // idempotent handshake may be retried within the current approval.
    if (force || now - this.lastProbe >= 2000) {
      this.lastProbe = now
      this.update({ connectionHint: '正在通过已验证的加密连接传输画面和操作' })
      if (this.host)
        this.sendStream(this.streamCaps ? { op: 'begin', ...this.streamCaps } : { op: 'probe' })
      else void this.sendStreamRequest(info.epoch)
    }
    return true
  }
  private async acceptStream(signal: Extract<RtcSignal, { kind: 'stream' }>) {
    const { packet, epoch } = signal
    const info = this.state.info
    if (
      !info.stream ||
      info.recoveringUntil ||
      epoch !== info.epoch ||
      !permitsPacket(packet, !this.host, info)
    )
      return
    if (packet.op === 'probe') {
      if (!this.stream) this.negotiateStream(Date.now(), true)
      return
    }
    if (packet.op === 'request') {
      if (!this.stream) {
        const local = features(true)
        const vp8 = packet.vp8 && local.vp8
        const avc = vp8 && packet.avc && (await this.avcEligible())
        if (this.done || this.state.info.recoveringUntil || epoch !== this.state.info.epoch) return
        this.installStream({
          vp8,
          opus: packet.opus && local.opus,
          ...(avc ? { avc: true as const } : {}),
        })
      }
      if (this.streamCaps) this.sendStream({ op: 'begin', ...this.streamCaps })
      return
    }
    if (packet.op === 'begin') {
      if (packet.avc && (!this.offeredAvc || !packet.vp8)) return
      if (!this.stream) this.installStream({ vp8: packet.vp8, opus: packet.opus, avc: packet.avc })
      this.sendStream({ op: 'open' })
      this.stream?.open()
      return
    }
    this.stream?.accept(packet)
  }
  private installStream(caps: Capabilities) {
    if (this.stream || this.done) return
    this.switchStarted = undefined
    // An active RTC session has cleared the disconnection timestamp. Give
    // the WSS open message its own bounded handshake time on a live change.
    if (!this.firstOpen && !this.disconnectedSince) this.disconnectedSince = Date.now()
    this.streamCaps = caps
    this.inputCheck.reset()
    this.desk.reset()
    this.wake.reset()
    if (!this.firstOpen) this.recording.end(true)
    if (this.guard && this.guard.info.step > 0) {
      // The compatibility path has its own congestion control. Do not keep
      // a prior WebRTC downshift as the new path's permanent ceiling.
      const target = this.guard.info.ceiling
      this.guard = new AutoQuality(target)
      this.resendQuality = true
      this.update({ quality: target, protection: this.guard.info })
    }
    this.waitForPaint = !this.host && this.state.info.mode !== 'files'
    this.lastProbe = Date.now()
    this.stalePing = false
    this.lastPing = Date.now()
    this.release()
    this.motion.clear()
    this.files.suspend(true)
    this.catalog.reset()
    this.shots.close()
    this.candidates.clear()
    if (this.rtc) {
      this.pc.onconnectionstatechange = this.pc.oniceconnectionstatechange = null
      this.pc.onicecandidateerror = null
      this.pc.ondatachannel = this.pc.onicecandidate = this.pc.ontrack = null
    }
    for (const ch of [this.control, this.fast, this.bulk]) {
      if (!ch) continue
      ch.onopen = ch.onclose = ch.onmessage = ch.onbufferedamountlow = null
      ch.close()
    }
    this.control = this.fast = this.bulk = undefined
    this.rtc?.close()
    halt(this.state.inbound)
    this.update({
      inbound: typeof MediaStream === 'undefined' ? undefined : new MediaStream(),
      phase: this.firstOpen ? 'connecting' : 'recovering',
      switchingPath: false,
      delayUnavailable: true,
      connectionHint: '正在启用加密兼容模式',
    })
    this.stream = new DirectStream({
      host: this.host,
      filesOnly: this.state.info.mode === 'files',
      mobile: !!this.state.info.mobile,
      caps,
      signal: (p) => this.sendStream(p),
      quality: () => this.state.quality,
      channel: (ch) => this.attach(ch),
      keyframe: () => this.frameRecovery.key(),
      painted: () => {
        if (!this.done && !this.host && !this.paused) this.checkedSamples++
        this.frameRecovery.painted(performance.now())
        if (!this.waitForPaint || this.done || this.paused) return
        this.waitForPaint = false
        this.checkDisplay?.()
      },
      display: (canvas) => {
        const old = this.state.surface
        if (this.done || this.host || this.paused || this.state.info.mode === 'files') return
        if (
          !old ||
          old.width !== canvas.width ||
          old.height !== canvas.height ||
          this.state.waitingFrame
        ) {
          this.waitingSince = 0
          this.pictureHistory.painted()
          const inbound = this.state.inbound
          const retiring = !old && !!inbound?.getVideoTracks().length
          if (retiring) {
            this.recording.end(true)
            this.opt.notice('播放器停止刷新，已切换为直接显示。画面录制在此模式下不可用。')
          }
          this.update({
            ...(retiring ? { inbound: new MediaStream(inbound.getAudioTracks()) } : {}),
            surface: { canvas, width: canvas.width, height: canvas.height },
            waitingFrame: false,
            connectionHint: undefined,
          })
        }
      },
      track: (track) => {
        if (this.done || (this.host && track.kind !== 'audio')) {
          track.stop()
          return
        }
        track.enabled = !this.paused && (!this.host || this.state.info.grants.voice)
        const other = (this.state.inbound?.getTracks() || []).filter((t) => t.kind !== track.kind)
        this.update({ inbound: new MediaStream([...other, track]) })
      },
      stop: (message) => this.fatal(message),
      notice: this.opt.notice,
    })
    this.stream.volume(this.outputVolume)
    if (this.paused) this.stream.reset(true)
    this.stream.camera(this.localStream?.getVideoTracks()[0])
    if (this.host && this.captureReady && this.localStream) void this.tune()
    void this.syncAudio().catch(() => this.opt.notice('兼容模式暂时无法发送声音，画面与控制仍然可用'))
  }
  private attach(ch: SessionChannel) {
    ch.binaryType = 'arraybuffer'
    if (ch.label === 'control' && !this.control) {
      this.control = ch
      ch.onopen = () => this.connectivity()
      if (ch.readyState === 'open') this.connectivity()
      ch.onmessage = (e) => this.receive(e.data, false)
      ch.onclose = () => {
        if (this.done || this.control !== ch) return
        if (!this.stream && this.state.info.stream) {
          this.stalePing = true
          this.connectivity()
          this.negotiateStream(Date.now(), true)
        } else this.fatal('控制通道已关闭')
      }
    } else if (ch.label === 'motion' && !this.fast) {
      this.fast = ch
      ch.onmessage = (e) => this.receive(e.data, true)
    } else if (ch.label === 'files' && !this.bulk) {
      this.bulk = ch
      ch.bufferedAmountLowThreshold = MAX_QUEUE / 4
      ch.onbufferedamountlow = () => this.files.writable()
      ch.onopen = () => this.files.writable()
      if (ch.readyState === 'open') this.files.writable()
      ch.onmessage = (e) => {
        if (this.state.info.grants.files && e.data instanceof ArrayBuffer) this.files.receive(e.data)
      }
      ch.onclose = () => {
        if (!this.done && this.state.info.stream && !this.stream) {
          this.files.suspend(true)
          this.negotiateStream(Date.now(), true)
        } else this.files.interrupt()
      }
    } else if (ch.label === 'snapshot' && this.state.info.mode !== 'files') this.shots.attach(ch)
    else ch.close()
  }
  private connectivity() {
    if (this.done) return
    const state = this.channelState,
      ice = this.stream
        ? this.stream.ready
          ? 'connected'
          : 'checking'
        : (this.rtc?.iceConnectionState ?? 'checking')
    if (state === 'closed' || ice === 'closed') return this.fatal('连接已结束')
    if (
      (this.stream && !!this.state.info.recoveringUntil) ||
      this.stalePing ||
      state === 'failed' ||
      state === 'disconnected' ||
      ice === 'disconnected' ||
      ice === 'failed'
    ) {
      if (!this.disconnectedSince) this.disconnectedSince = Date.now()
      if (this.firstOpen || this.state.phase === 'recovering') return
      this.lostControl = true
      this.inputCheck.reset()
      this.pictureHistory.note('reconnect')
      this.remotePicture = this.localPicture = undefined
      this.rtcPicture.reset()
      if (this.state.mic || this.state.micPending) void this.microphone(false)
      this.release()
      this.motion.clear()
      this.files.suspend(true)
      this.catalog.reset()
      this.wake.reset()
      this.desk.reset()
      this.shots.discard()
      this.recording.end(true)
      this.update({ phase: 'recovering', remoteMic: false, remoteRecording: false })
      return
    }
    if (
      (ice === 'connected' || ice === 'completed' || (state === 'connected' && ice === 'new')) &&
      this.control?.readyState === 'open' &&
      this.state.phase !== 'ready'
    ) {
      this.disconnectedSince = 0
      this.lastPing = Date.now()
      this.files.suspend(this.paused)
      if (this.stream && !this.firstOpen && !this.paused && this.state.info.grants.files)
        this.files.resynchronize()
      const resumed = this.lostControl
      this.lostControl = false
      if (resumed) this.pictureHistory.note('resumed')
      const needsRefresh =
        resumed &&
        !!this.stream &&
        !this.host &&
        this.state.info.mode !== 'files' &&
        !this.paused &&
        !this.waitForPaint
      const waitingFrame =
        needsRefresh ||
        (!this.host &&
          this.state.info.mode !== 'files' &&
          (this.firstOpen ||
            this.waitForPaint ||
            !this.state.inbound?.getVideoTracks().length ||
            !!this.state.waitingFrame))
      this.waitingSince = waitingFrame ? Date.now() : 0
      this.update({ phase: 'ready', waitingFrame, connectionHint: undefined })
      if (needsRefresh) this.refreshVideo('foreground')
      if (this.firstOpen) {
        this.firstOpen = false
        if (this.host && this.video)
          this.warmTimer = setTimeout(() => {
            this.warming = false
            void this.tune()
          }, 4300)
        if (!this.host && this.state.info.mode !== 'files') this.requestQuality(this.state.quality)
      } else if (!this.host && this.state.info.grants.control) this.release()
    }
  }
  private tryReconnect(now: number) {
    if (this.negotiateStream(now) || this.stream || !this.host || !this.roundStarted) return
    const action = nextOffer({
      signaling: this.pc.signalingState,
      initial: this.firstOpen,
      waitingForSignal: !!this.state.info.recoveringUntil,
      sinceRound: now - this.roundStarted,
      sinceLoss: this.disconnectedSince ? now - this.disconnectedSince : 0,
      sinceRetry: now - this.lastRecovery,
      canPair: !!this.state.info.pair && !this.usingPair,
      failed: this.pc.iceConnectionState === 'failed' || this.pc.connectionState === 'failed',
    })
    if (action === 'wait') return
    this.lastRecovery = now
    this.enqueue(async () => {
      if (this.stream || this.state.phase === 'ready' || this.state.info.recoveringUntil) return
      if (action === 'resend') {
        if (this.pc.signalingState === 'have-local-offer') this.describe('offer')
        return
      }
      if (this.pc.signalingState !== 'stable') return
      if (action === 'paired') this.switchToPair()
      await this.offer(true)
    })
  }
  private async tick() {
    if (this.done) return
    const now = Date.now()
    this.recording.tick()
    this.checkSwitch(now)
    if (this.stream && this.state.phase === 'ready' && this.state.info.grants.files)
      this.files.checkCursors(now)
    if (
      this.state.phase === 'ready' &&
      !this.state.info.recoveringUntil &&
      now - this.lastPing > 10_000 &&
      !document.hidden
    ) {
      this.stalePing = true
    }
    this.connectivity()
    if (this.done) return
    if (this.state.phase !== 'ready') {
      this.tryReconnect(now)
      const elapsed = now - (this.firstOpen ? this.created : this.disconnectedSince)
      const detail = this.check.hint(
        { ...this.state.info, relayOnly: this.usingPair || this.state.info.relayOnly },
        this.rtc?.iceGatheringState ?? 'complete',
        now - (this.roundStarted || this.created),
      )
      const connectionHint = this.state.info.recoveringUntil
        ? '正在重连信令，画面和操作已暂停'
        : this.lastProbe
          ? '正在通过已验证的加密连接传输画面和操作'
          : this.usingPair
            ? detail
              ? 'TCP 兼容通道未收到可用地址，请检查两端网络和手机的专网连接。'
              : '正在通过同一端口连接 TCP 兼容通道'
            : detail ||
              (elapsed > 4800
                ? this.state.info.route === 'demo'
                  ? '正在重新连接本机模拟桌面'
                  : '正在重试连接，请保持两端应用打开'
                : undefined)
      if (connectionHint !== this.state.connectionHint) this.update({ connectionHint })
      if (!this.state.info.recoveringUntil && elapsed > (this.firstOpen ? 42_000 : 32_000))
        return this.fatal(
          this.lastProbe
            ? '加密兼容模式连接超时，请检查两端是否保持在线并重新连接。'
            : this.usingPair
              ? 'TCP 兼容通道连接超时，请检查手机专网连接或重启共享后重试。'
              : detail ||
                (this.state.info.route === 'relay'
                  ? '连接超时，请检查信令和 TURN 中继配置'
                  : this.state.info.route === 'demo'
                    ? '本机模拟连接超时，请运行连接自检'
                    : '连接超时，请在电脑网络设置中启用 TCP 兼容通道。'),
        )
      if (this.firstOpen) return
    }
    if (
      this.stream?.ready &&
      !this.host &&
      !this.paused &&
      this.state.phase === 'ready' &&
      this.state.info.mode !== 'files' &&
      !this.state.info.recoveringUntil &&
      !document.hidden &&
      this.frameRecovery.overdue(performance.now())
    )
      this.refreshVideo('stalled')
    if (
      this.state.phase === 'ready' &&
      this.state.waitingFrame &&
      this.waitingSince &&
      !this.paused &&
      !document.hidden
    ) {
      const elapsed = now - this.waitingSince
      if (elapsed > 9000 && !this.stream && this.state.info.stream && now - this.lastProbe > 2200)
        this.negotiateStream(now, true)
      if (elapsed > 19000 && (this.stream || !this.state.stats.frames))
        this.update({
          connectionHint:
            '连接已建立，仍未收到画面。请检查电脑端是否允许屏幕采集，或重新选择共享来源。',
        })
    }
    if (this.control?.readyState === 'open') {
      this.send({ t: 'ping', when: performance.now() })
      if (this.resendQuality && this.state.phase === 'ready') this.requestQuality(this.state.quality)
      if (!this.host && this.state.info.grants.control && !this.paused) this.input({ t: 'pulse' })
      if (now - this.lastPing > 45000 && !document.hidden) return this.fatal('对方长时间没有响应')
    }
    if (this.pinging) return
    this.pinging = true
    try {
      const measuredEpoch = this.state.info.epoch
      const sampledStream = this.stream
      const stats = this.stream
        ? this.measure.record(
            this.stream.sample(this.rtt),
            !this.paused && this.state.phase === 'ready',
            !this.host && this.state.info.mode !== 'files',
          )
        : await this.measure.sample(
            this.pc,
            this.host,
            this.rtt,
            !this.paused && this.state.phase === 'ready',
            this.usingPair ? (this.state.info.mobile ? 'mobile' : 'paired') : undefined,
          )
      if (this.done || this.stream !== sampledStream) return
      if (!this.stream) this.checkRtcPicture(stats, measuredEpoch)
      this.update({ stats })
      const sample = this.readings.at(-1)
      if (sample && this.guard && !this.stream && !this.done && !this.state.switchingPath) {
        const next = this.guard.sample(
          sample,
          !document.hidden &&
            !this.paused &&
            this.state.info.selected !== GRID &&
            this.state.phase === 'ready',
          this.state.delayUnavailable ? null : this.state.playout,
        )
        if (next) {
          this.requestQuality(next)
          if (this.guard.info.step <= 1)
            this.opt.notice(
              this.guard.info.cause === 'stable'
                ? '链路已稳定，正在恢复画质'
                : '已临时下调串流画质，稳定后自动恢复',
            )
        }
      }
    } catch {
      /* Stats can disappear during shutdown. */
    } finally {
      this.pinging = false
    }
  }
  async start() {
    this.update({ phase: 'connecting' })
    this.clock = setInterval(() => void this.tick(), 1000)
    if (!this.rtc || this.stream) {
      if (!this.state.info.stream)
        return this.fatal(
          '当前浏览器不支持 WebRTC，且对方未启用加密兼容模式。请使用新版桌面端或更换浏览器。',
        )
      try {
        if (this.host && this.state.info.mode !== 'files') await this.capture()
        if (!this.done && !this.stream) this.negotiateStream(Date.now(), true)
        else if (this.stream) this.connectivity()
      } catch (e) {
        this.fatal(e)
      }
      return
    }
    if (!this.host) return
    try {
      if (this.state.info.mode !== 'files') {
        this.video = this.pc.addTransceiver('video', { direction: 'sendonly' })
        this.audio = this.pc.addTransceiver('audio', { direction: 'sendrecv' })
        if (!preferCodec(this.video, this.opt.settings.codec))
          this.opt.notice('当前设备不支持偏好编码，已改用自动协商')
        await this.capture()
      }
      if (!this.done && !this.stream) {
        if (this.state.info.stream === 'prefer') this.negotiateStream(Date.now(), true)
        else await this.enqueue(() => this.offer(false))
      }
    } catch (e) {
      this.fatal(e)
    }
  }
  private enqueue(task: () => Promise<void>) {
    this.pending = this.pending
      .then(async () => {
        if (!this.done) await task()
      })
      .catch((e) => {
        if (!this.stream && this.negotiateStream(Date.now(), true)) return
        this.fatal(e)
      })
    return this.pending
  }
  private sendSignal(signal: RtcSignal) {
    if (this.firstOpen || this.state.phase === 'recovering') this.check.note(signal, true)
    this.opt.signal(signal)
  }
  private switchToPair() {
    const server = this.state.info.pair
    if (!server || this.usingPair) return
    this.pc.setConfiguration({
      ...this.pc.getConfiguration(),
      iceServers: [server],
      iceTransportPolicy: 'relay',
    })
    this.usingPair = true
    this.check = new ConnectionCheck()
    this.update({ connectionHint: '正在通过同一端口连接 TCP 兼容通道' })
  }
  private describe(type: 'offer' | 'answer') {
    const local = this.pc.localDescription
    if (this.done || local?.type !== type) return
    this.sendSignal({
      kind: 'description',
      type,
      sdp: local.sdp,
      ...(this.revision ? { revision: this.revision } : {}),
      ...(this.usingPair ? { paired: true } : {}),
    })
  }
  private async offer(restart: boolean) {
    if (restart) this.check = new ConnectionCheck()
    const offer = await this.pc.createOffer({ iceRestart: restart })
    if (this.done) return
    await this.pc.setLocalDescription(offer)
    this.revision++
    this.roundStarted = Date.now()
    this.describe('offer')
  }
  acceptSignal(signal: RtcSignal) {
    return this.enqueue(async () => {
      if (signal.kind === 'stream') return this.acceptStream(signal)
      if (this.stream || !this.rtc) return
      if (signal.kind === 'ice') {
        if (this.firstOpen || this.state.phase === 'recovering') this.check.note(signal, false)
        const { kind, ...candidate } = signal
        await this.candidates.add(this.pc, candidate)
        return
      }
      if (this.host !== (signal.type === 'answer')) throw Error('协商角色不匹配')
      if (this.host) {
        if (
          this.pc.signalingState !== 'have-local-offer' ||
          (signal.revision && signal.revision !== this.revision)
        )
          return
      } else {
        if (signal.revision && signal.revision <= this.revision) {
          if (signal.revision === this.revision) this.describe('answer')
          return
        }
        this.revision = signal.revision || 0
        this.roundStarted = Date.now()
        this.check = new ConnectionCheck()
        if (signal.paired) this.switchToPair()
      }
      this.check.note(signal, false)
      await this.pc.setRemoteDescription({ type: signal.type, sdp: signal.sdp })
      await this.candidates.changed(this.pc)
      if (this.done) return
      if (!this.host) {
        this.video = this.pc.getTransceivers().find((t) => t.receiver.track.kind === 'video')
        this.audio = this.pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio')
        if (this.video) {
          this.video.direction = 'recvonly'
          preferCodec(this.video, this.opt.settings.codec)
        }
        if (this.audio) this.audio.direction = 'sendrecv'
        const answer = await this.pc.createAnswer()
        await this.pc.setLocalDescription(answer)
        this.describe('answer')
      } else if (this.video) await this.tune()
    })
  }
  private async tune() {
    const sender = this.video?.sender,
      stream = this.stream,
      quality = this.state.quality
    const track = stream ? this.localStream?.getVideoTracks()[0] : sender?.track
    if (track?.getSettings().displaySurface) {
      const fps = stream?.captureRate ?? quality.fps
      await track.applyConstraints({ frameRate: { ideal: fps, max: fps } }).catch(() => {})
      if (
        this.done ||
        this.paused ||
        this.state.quality !== quality ||
        this.stream !== stream ||
        track.readyState === 'ended'
      )
        return
    }
    if (stream) {
      if (!this.done) this.send({ t: 'qualityResult', value: quality })
      return
    }
    if (!sender?.track) return
    try {
      await tune(sender, quality, this.warming)
    } catch {
      this.opt.notice('当前编码器未接受部分参数，继续使用协商画质')
    }
    if (!this.done) this.send({ t: 'qualityResult', value: quality })
  }
  private stopCapture() {
    if (this.host && this.captureReady) this.release()
    this.captureVersion++
    this.captureReady = false
    this.stream?.camera()
    const stream = this.localStream
    this.localStream = undefined
    if (stream) {
      halt(stream)
      this.update({ preview: undefined })
    }
  }
  private async capture() {
    this.stopCapture()
    const version = this.captureVersion
    const stale = () => version !== this.captureVersion || this.done || this.paused
    const task = this.captureTask
      .then(async () => {
        if (stale() || !this.opt.source || (!this.video && !this.state.info.stream)) return
        const { selected, grants } = this.state.info
        let stream: MediaStream
        const source = this.opt.source
        const read = (sound: boolean) =>
          selected === GRID && this.state.info.grid
            ? overview(source, this.state.info.displays, sound, this.state.quality, stale)
            : source(selected, sound, this.state.quality)
        try {
          stream = await read(grants.systemAudio)
        } catch (e) {
          if (stale()) return
          if (
            !grants.systemAudio ||
            !['NotReadableError', 'AbortError', 'OverconstrainedError'].includes((e as Error).name)
          )
            throw e
          stream = await read(false)
        }
        if (stale()) {
          halt(stream)
          return
        }
        const video = stream.getVideoTracks()[0]
        if (!video || video.readyState === 'ended') {
          halt(stream)
          throw Error('无法读取所选屏幕')
        }
        const sound = stream.getAudioTracks()[0]
        if (grants.systemAudio && !sound) this.opt.notice('未能采集电脑声音，继续共享画面')
        if (sound)
          sound.onended = () => {
            if (!this.done && this.localStream === stream)
              this.opt.notice('系统声音已停止，可关闭再开启电脑声音')
          }
        this.localStream = stream
        video.onended = () => {
          if (!this.done && this.localStream === stream) this.fatal('共享画面已关闭')
        }
        if (this.stream) this.stream.camera(video)
        else if (this.video) await this.video.sender.replaceTrack(video)
        if (stale()) return
        await this.syncAudio()
        if (stale()) return
        this.captureReady = true
        this.update({ preview: stream })
        await this.tune()
      })
      .catch((error) => {
        if (!stale()) throw error
      })
    this.captureTask = task.catch(() => {})
    return task
  }
  private async syncAudio() {
    const generation = ++this.audioGeneration
    const trackList: MediaStreamTrack[] = []
    if (this.host && this.state.info.grants.systemAudio)
      trackList.push(...(this.localStream?.getAudioTracks() || []))
    if (this.state.info.grants.voice) trackList.push(...(this.micStream?.getAudioTracks() || []))
    for (const t of trackList) t.enabled = !this.paused
    const output = await this.mixer.combine(trackList)
    if (!this.done && generation === this.audioGeneration) {
      if (this.stream) await this.stream.audio(output)
      else if (this.audio) await this.audio.sender.replaceTrack(output)
    }
  }
  async microphone(on: boolean) {
    if (
      this.done ||
      (on &&
        (!this.state.info.grants.voice ||
          this.paused ||
          this.state.info.mode === 'files' ||
          this.state.phase !== 'ready' ||
          this.state.mic ||
          this.state.micPending))
    )
      return
    const request = ++this.micGeneration
    this.update({ micPending: on, mic: false })
    try {
      if (on && !this.micStream) {
        const input = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            ...(this.selectedMic ? { deviceId: { exact: this.selectedMic } } : {}),
          },
          video: false,
        })
        if (
          this.done ||
          request !== this.micGeneration ||
          !this.state.info.grants.voice ||
          this.paused
        ) {
          halt(input)
          return
        }
        if (!input.getAudioTracks().length) {
          halt(input)
          throw Error('未找到语音设备')
        }
        this.micStream = input
        input.getAudioTracks().forEach((t) => {
          t.onended = () => {
            if (this.micStream === input) void this.microphone(false)
          }
        })
      }
      if (!on) {
        halt(this.micStream)
        this.micStream = undefined
      }
      await this.syncAudio()
      if (this.done || request !== this.micGeneration) return
      if (on && !this.send({ t: 'mic', on: true })) {
        await this.microphone(false)
        this.opt.notice('语音通道暂不可用，已关闭麦克风')
        return
      }
      this.update({ mic: on, micPending: false })
      if (!on) this.send({ t: 'mic', on: false })
    } catch {
      if (this.done || request !== this.micGeneration) return
      halt(this.micStream)
      this.micStream = undefined
      this.update({ mic: false, micPending: false })
      this.send({ t: 'mic', on: false })
      this.opt.notice('无法打开麦克风，请核对系统权限和输入设备')
    }
  }
  change(event: Extract<ServerMessage, { type: 'state' }>) {
    if (this.done || this.id !== event.id) return
    const old = this.state.info
    const info = {
      ...old,
      grants: event.grants,
      paused: event.paused,
      selected: event.selected,
      recoveringUntil: event.recoveringUntil,
      epoch: event.epoch ?? old.epoch,
      ...(old.mobile
        ? {
            mobileRoute: event.recoveringUntil
              ? ('unknown' as const)
              : (event.mobileRoute ?? old.mobileRoute),
          }
        : {}),
    }
    if (event.ice && info.route === 'relay') {
      try {
        this.pc.setConfiguration({
          ...this.pc.getConfiguration(),
          iceServers: event.ice,
          iceTransportPolicy: old.relayOnly ? 'relay' : 'all',
        })
        info.ice = event.ice
      } catch {
        this.opt.notice('更新中继凭证失败，网络切换后可能需要重新连接')
      }
    }
    const switched = old.selected !== info.selected
    if (switched || info.paused !== old.paused || old.epoch !== info.epoch || info.recoveringUntil) {
      this.guard?.resetWindow()
      this.remotePicture = this.localPicture = undefined
      this.rtcPicture.reset()
    }
    if (
      !info.grants.control ||
      info.paused ||
      switched ||
      info.epoch !== old.epoch ||
      info.recoveringUntil
    )
      this.inputCheck.reset()
    if (!info.grants.control || info.paused || switched || info.epoch !== old.epoch) this.release()
    if (!info.grants.files) this.files.revoke()
    if (!info.grants.files || info.paused) this.catalog.reset()
    if (
      info.paused ||
      info.epoch !== old.epoch ||
      switched ||
      info.recoveringUntil ||
      (this.state.wake?.once && !info.grants.control)
    )
      this.wake.reset()
    if (
      !info.grants.control ||
      info.paused ||
      info.epoch !== old.epoch ||
      switched ||
      info.recoveringUntil
    )
      this.desk.reset()
    if (!info.grants.clipboard || info.paused) this.clips.reset()
    if (!info.grants.record || info.paused || switched || info.epoch !== old.epoch) this.shots.discard()
    if (!info.grants.record || info.paused) this.recording.end(true)
    this.paused = info.paused
    this.files.suspend(info.paused || this.state.phase === 'recovering')
    const replaced =
      old.epoch !== info.epoch &&
      !switched &&
      old.paused === info.paused &&
      old.grants.control === info.grants.control
    if (!info.recoveringUntil && (old.recoveringUntil || replaced)) {
      this.lastPing = Date.now()
      this.lastRecovery = 0
      this.stalePing = false
    }
    // Reusing the same canvas track after a route or display change must
    // not enable input against the last image from the previous epoch.
    const fresh =
      !!this.stream &&
      !this.host &&
      info.mode !== 'files' &&
      !info.paused &&
      (switched || old.paused || old.epoch !== info.epoch)
    if (fresh) {
      this.waitForPaint = true
      this.waitingSince = Date.now()
    }
    this.update({
      info,
      ...(fresh ? { waitingFrame: true } : {}),
      ...(switched ? { drawings: [] } : {}),
      ...(!info.grants.voice ? { remoteMic: false } : {}),
      ...(!info.grants.record ? { remoteRecording: false } : {}),
    })
    if (this.stream) {
      if (info.epoch !== old.epoch || this.paused !== old.paused || switched) {
        this.frameRecovery.reset()
        this.stream.reset(info.paused)
        if (this.state.phase === 'ready' && info.grants.files && !info.paused && !info.recoveringUntil)
          this.files.resynchronize()
      }
      if (
        (old.grants.voice && !info.grants.voice) ||
        (old.grants.systemAudio && !info.grants.systemAudio)
      )
        this.stream.silence()
      this.connectivity()
    }
    if (this.host && info.paused) this.stopCapture()
    if ((info.paused && !old.paused) || (old.grants.voice && !info.grants.voice))
      void this.microphone(false)
    this.state.inbound?.getTracks().forEach((t) => {
      t.enabled = !info.paused && (!this.host || info.grants.voice)
    })
    if (this.host && info.mode !== 'files' && !info.paused) {
      if (!info.grants.systemAudio) this.localStream?.getAudioTracks().forEach((t) => t.stop())
      if (switched || info.grants.systemAudio !== old.grants.systemAudio || old.paused)
        void this.capture().catch((e) => this.fatal(e))
    }
  }
  private send(msg: DataMessage, fast = false) {
    if (this.done) return false
    const ch = fast && this.fast?.readyState === 'open' ? this.fast : this.control
    if (!ch || ch.readyState !== 'open' || ch.bufferedAmount > (fast ? 16_384 : MAX_QUEUE)) return false
    try {
      ch.send(JSON.stringify(msg))
      return true
    } catch {
      return false
    }
  }
  private receive(raw: unknown, fast: boolean) {
    if (this.done || typeof raw !== 'string' || raw.length > 100_000) return
    if (Date.now() - this.receiving > 1000) {
      this.receiving = Date.now()
      this.burst = 0
    }
    if (++this.burst > 2400) return this.fatal('对方消息频率异常')
    const parsed = dataMessage.safeParse(asJson(raw))
    if (!parsed.success) return
    let m = parsed.data
    const { grants, displays } = this.state.info
    if (fast && (m.t !== 'input' || !['move', 'relative'].includes(m.event.t))) return
    if (m.t === 'clip' || m.t === 'clipPart') {
      if (!grants.clipboard || this.paused) return
      const text = this.clips.read(m)
      if (!text) return
      m = { t: 'clip', text }
    }
    switch (m.t) {
      case 'inputProbe':
      case 'inputStatus':
        if (this.state.info.mobile && this.state.info.inputCheck) void this.inputCheck.receive(m)
        return
      case 'ping':
        this.send({
          t: 'pong',
          when: m.when,
          ...(this.host && this.stream ? { delivery: this.stream.outgoing } : {}),
          ...(this.host && !this.stream && !this.paused && this.localPicture
            ? { picture: this.localPicture }
            : {}),
        })
        break
      case 'pong':
        this.stream?.note(m.delivery)
        if (
          !this.host &&
          !this.stream &&
          m.picture &&
          m.picture.epoch === this.state.info.epoch &&
          !this.paused &&
          !this.state.info.recoveringUntil
        )
          this.remotePicture = { ...m.picture, at: performance.now() }
        if (!this.paused && !this.host && this.frameRecovery.acknowledged(m.when, performance.now()))
          this.stream?.resumeVideo()
        this.rtt = Math.round(Math.min(60000, Math.max(0, performance.now() - m.when)))
        this.lastPing = Date.now()
        if (this.stalePing) {
          this.stalePing = false
          this.connectivity()
        }
        break
      case 'input':
        if (
          this.host &&
          grants.control &&
          this.state.info.selected !== GRID &&
          !this.paused &&
          !this.pausedInput &&
          this.captureReady &&
          this.state.phase === 'ready' &&
          m.epoch === this.state.info.epoch &&
          this.motionOrder.accept(m.event, m.seq)
        )
          this.opt.input?.(m.event, m.epoch)
        break
      case 'quality':
        if (this.host && (this.video || this.stream) && this.state.info.mode !== 'files') {
          this.update({ quality: m.value })
          if (this.qualityTimer) clearTimeout(this.qualityTimer)
          this.qualityTimer = setTimeout(() => void this.tune(), 100)
        }
        break
      case 'qualityResult':
        if (!this.host && sameQuality(this.state.quality, m.value)) this.resendQuality = false
        break
      case 'screen':
        if (
          this.host &&
          !this.paused &&
          (displays.some((d) => d.id === m.id) || (m.id === GRID && this.state.info.grid)) &&
          m.id !== this.state.info.selected
        )
          this.opt.requestScreen?.(m.id)
        break
      case 'chat':
      case 'status':
        this.log(m.t, m.text)
        break
      case 'clip':
        if (grants.clipboard) this.log('clip', m.text)
        break
      case 'mic':
        this.update({ remoteMic: grants.voice && m.on })
        break
      case 'record':
      case 'recordAck':
        this.recording.receive(m)
        break
      case 'draw':
        if (!this.paused) this.update({ drawings: [...this.state.drawings.slice(-79), m] })
        break
      case 'clear':
        this.update({ drawings: [] })
        break
      case 'catalog':
        this.catalog.receive(m.action)
        break
      case 'desk':
        this.desk.receive(m.action, m.epoch)
        return
      case 'wake':
        if (m.epoch === this.state.info.epoch) this.wake.receive(m.action)
        break
      case 'file':
        if (grants.files) this.files.incoming(m.file)
        break
      case 'transfer':
        if (grants.files && (m.action !== 'cursor' || this.stream?.ready)) void this.files.handle(m)
        break
    }
    this.opt.received?.(m)
  }
  input(event: RemoteInput) {
    if (
      this.done ||
      this.state.waitingFrame ||
      this.state.switchingPath ||
      document.hidden ||
      this.host ||
      this.state.phase !== 'ready' ||
      this.recoveringInput !== undefined ||
      this.paused ||
      !this.state.info.grants.control ||
      this.pausedInput ||
      this.state.info.selected === GRID
    )
      return
    this.motion.push(event)
  }
  release() {
    if (this.host) this.opt.input?.({ t: 'reset' }, this.state.info.epoch)
    else this.motion.push({ t: 'reset' })
  }
  suspendInput(paused: boolean) {
    if (paused) this.release()
    this.pausedInput = paused
  }
  text(kind: 'chat' | 'clip' | 'status', text: string) {
    if (kind === 'clip' && (!this.state.info.grants.clipboard || this.paused)) return false
    if (!dataMessage.safeParse({ t: kind, text }).success) return false
    const ok =
      kind === 'clip' ? clipPackets(text).every((m) => this.send(m)) : this.send({ t: kind, text })
    if (ok) this.log(kind, text, true)
    return ok
  }
  requestScreen(id: string) {
    if (this.host) this.opt.requestScreen?.(id)
    else this.send({ t: 'screen', id })
  }
  private requestQuality(value: Quality) {
    if (this.done || this.host || this.state.info.mode === 'files') return
    this.update({ quality: value, protection: this.guard?.info })
    this.resendQuality = !this.send({ t: 'quality', value })
  }
  setPlayout(value: BufferDelay, incoming?: RTCRtpReceiver) {
    if (this.host || this.done || this.state.info.mode === 'files') return
    if (this.stream) {
      this.update({ playout: value, delayUnavailable: true })
      return
    }
    if (!this.rtc) return
    const receivers = this.pc.getReceivers().filter((r) => r.track.readyState !== 'ended')
    if (incoming) receivers.push(incoming)
    if (!setReceiverDelay(receivers, value)) {
      setReceiverDelay(receivers, null)
      this.update({ playout: value, delayUnavailable: true })
      return
    }
    this.update({ playout: value, delayUnavailable: false })
  }
  setQuality(value: Quality) {
    if (this.guard) this.guard = new AutoQuality(value)
    this.requestQuality(value)
  }
  protect(on: boolean) {
    if (this.host || this.done || this.state.info.mode === 'files' || !!this.guard === on) return
    const ceiling = this.guard?.info.ceiling || this.state.quality
    this.guard = on ? new AutoQuality(ceiling) : undefined
    this.requestQuality(ceiling)
  }
  draw(m: Drawing) {
    if (this.paused) return
    const sent = drawingPackets(m).filter((part) => this.send(part))
    this.update({ drawings: [...this.state.drawings, ...sent].slice(-80) })
  }
  clearDrawing() {
    this.send({ t: 'clear' })
    this.update({ drawings: [] })
  }
  close() {
    if (this.done) return
    this.release()
    this.recording.end(true)
    this.update({ phase: 'ended' })
    this.done = true
    this.inputCheck.reset()
    this.listeners.clear()
    clearInterval(this.clock)
    clearTimeout(this.qualityTimer)
    clearTimeout(this.warmTimer)
    clearTimeout(this.recoveringInput)
    this.motion.clear()
    this.measure.frameTiming.stop()
    this.candidates.clear()
    this.clips.reset()
    this.shots.close()
    this.catalog.reset()
    this.wake.reset()
    this.desk.reset()
    this.files.dispose()
    this.stream?.close()
    halt(this.localStream)
    halt(this.state.inbound)
    halt(this.micStream)
    this.mixer.dispose()
    for (const ch of [this.fast, this.control, this.bulk]) ch?.close()
    this.rtc?.close()
  }
}
