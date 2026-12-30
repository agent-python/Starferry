import { quickAssist, checkLanSource } from './assist'
import {
  asJson,
  MAX_SIGNAL,
  type Grant,
  type StartInfo,
  type ServerMessage,
  type Intent,
} from '../shared/protocol'
import {
  WEB_SOURCE,
  webTicket,
  webGrants,
  limitWebGrants,
  webHostEvent,
  type WebHostCommand,
  type WebListing,
} from '../shared/web-host'
import { defaults } from '../shared/config'
import { halt } from './media'
import { RemotePeer } from './peer'

type Published = {
  listing?: WebListing
  peer?: RemotePeer
  busy: boolean
  opening?: boolean
  ended?: string
}
type Approval = { id: string; name: string; mode: Intent; grants: Grant }
type State = Extract<ServerMessage, { type: 'state' }>
type Event = Extract<ServerMessage, { type: 'signal' | 'start' | 'state' | 'end' }>

/** An owner must explicitly pick a new browser capture before each initial start or resume.
 * Neither a signaling message nor a reconnect is sufficient to open the browser picker. */
export class BrowserHost {
  private socket?: WebSocket
  private current: Published = { busy: false }
  private listeners = new Set<() => void>()
  private closed = false
  private generation = 0
  private selection?: MediaStream
  private deadline?: ReturnType<typeof setTimeout>
  private approved?: Approval
  private manualPause = false
  private resuming = false
  private localAddress = ''
  private onlyTurn = false
  private alias = ''
  constructor(private notify: (text: string) => void) {}
  snapshot = () => this.current
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private update(data: Partial<Published>) {
    this.current = { ...this.current, ...data }
    this.listeners.forEach((f) => f())
  }
  private send(cmd: WebHostCommand) {
    if (this.closed) return
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 2 * MAX_SIGNAL) {
      this.close('信令通道不可用，已停止共享')
      return
    }
    try {
      this.socket.send(JSON.stringify(cmd))
    } catch {
      this.close('信令连接中断，已停止共享')
    }
  }
  open(ticket: string, name: string, relayOnly: boolean, adapter = '') {
    if (this.closed || this.socket || !webTicket.safeParse(ticket).success) return
    this.localAddress = adapter
    if (!!adapter !== quickAssist() || (adapter && relayOnly))
      return this.close('本机协助参数无效，请重新打开轻协助')
    this.alias = name
    this.onlyTurn = relayOnly
    this.update({ opening: true })
    if (
      !window.isSecureContext ||
      (!adapter && location.protocol !== 'https:') ||
      !window.RTCPeerConnection
    )
      return this.close('请使用支持 WebRTC 的现代浏览器打开 HTTPS 链接')
    try {
      const socket = (this.socket = new WebSocket(
        (adapter ? 'ws://' : 'wss://') + location.host + '/v1/web-host',
      ))
      this.deadline = setTimeout(() => this.close('连接服务超时，请重新获取链接'), 15000)
      socket.onopen = () => {
        this.send({ op: 'open', ticket, name, relayOnly, ...(adapter ? { adapter } : {}) })
        ticket = ''
      }
      socket.onmessage = (e) => {
        if (this.closed) return
        const packet =
          typeof e.data === 'string' &&
          e.data.length < MAX_SIGNAL * 2 &&
          webHostEvent.safeParse(asJson(e.data))
        if (!packet || !packet.success) return this.close('信令格式异常，已退出')
        const msg = packet.data
        if (msg.op === 'closed') return this.close(msg.reason)
        if (msg.op === 'listing') {
          if (adapter ? !msg.lan || !checkLanSource(msg.lan.origin, adapter) : !!msg.lan)
            return this.close('协助地址有误，已关闭共享')
          if (this.current.peer) return this.close('连接状态无效')
          clearTimeout(this.deadline)
          if (msg.pending?.id !== this.current.listing?.pending?.id) {
            this.discard()
            this.approved = undefined
            this.update({ busy: false })
          }
          this.update({ listing: msg, opening: false })
          return
        }
        if (
          msg.message.type !== 'waiting' &&
          msg.message.type !== 'travelChallenge' &&
          msg.message.type !== 'alive'
        )
          this.message(msg.message)
      }
      socket.onerror = () =>
        this.close(
          adapter ? '本机轻协助已退出，请重新打开' : '网页共享服务不可用，请确认此服务已经启用网页共享',
        )
      socket.onclose = () => this.close('网页共享已关闭')
    } catch {
      this.close('无法连接网页共享服务')
    }
  }
  rotate() {
    if (!this.current.peer && !this.current.busy) this.send({ op: 'rotate' })
  }
  decline() {
    const request = this.current.listing?.pending
    if (!request || this.current.peer) return
    this.discard()
    this.approved = undefined
    this.update({ busy: false })
    this.send({ op: 'decline', id: request.id })
  }
  private discard() {
    this.generation++
    clearTimeout(this.deadline)
    halt(this.selection)
    this.selection = undefined
    this.resuming = false
  }
  private async select(filesOnly: boolean) {
    if (this.closed || this.current.busy) return
    this.discard()
    const version = this.generation
    this.update({ busy: true })
    let capture: MediaStream | undefined
    try {
      if (!filesOnly) {
        if (!navigator.mediaDevices?.getDisplayMedia)
          throw Error('此浏览器不支持屏幕共享，仍可使用文件会话')
        capture = await navigator.mediaDevices.getDisplayMedia({
          audio: false,
          video: { frameRate: { ideal: 60, max: 144 } },
        })
        if (version !== this.generation || this.closed) {
          halt(capture)
          return
        }
        const tracks = capture.getVideoTracks()
        const track = tracks[0]
        if (tracks.length !== 1 || track.readyState !== 'live') throw Error('未选中有效的画面')
        capture.getAudioTracks().forEach((t) => {
          t.stop()
          capture?.removeTrack(t)
        })
        this.selection = capture
        track.addEventListener(
          'ended',
          () => {
            if (this.generation === version) this.close('已从浏览器停止共享')
          },
          { once: true },
        )
      }
      this.deadline = setTimeout(() => this.close('未能及时开始共享，已关闭采集'), 12000)
      const settings = capture?.getVideoTracks()[0].getSettings()
      return {
        source: settings ? { width: settings.width || 1, height: settings.height || 1 } : undefined,
        version,
      }
    } catch (e) {
      halt(capture)
      if (version !== this.generation || this.closed) return
      this.update({ busy: false })
      this.notify(
        e instanceof DOMException
          ? '没有取得画面，未开始共享。请检查浏览器权限或重新选择。'
          : (e as Error).message,
      )
    }
  }
  private async takeSource() {
    const stream = this.selection
    this.selection = undefined
    if (!stream || this.closed || stream.getVideoTracks()[0]?.readyState !== 'live') {
      halt(stream)
      throw Error('没有已授权的浏览器画面，请重新发起共享')
    }
    return stream
  }
  async approve(grants: Grant) {
    const request = this.current.listing?.pending
    if (!request || this.current.peer || this.approved) return
    const files = request.mode === 'files'
    const chosen = await this.select(files)
    if (
      !chosen ||
      this.generation !== chosen.version ||
      this.closed ||
      this.current.listing?.pending !== request
    )
      return
    const permitted = webGrants(grants, files)
    this.approved = { id: request.id, name: request.name, mode: request.mode, grants: permitted }
    this.send({ op: 'decide', id: request.id, grants: permitted, source: chosen.source })
  }
  private start(info: StartInfo) {
    const approved = this.approved,
      listing = this.current.listing
    const files = approved?.mode === 'files'
    if (
      this.current.peer ||
      !listing ||
      !approved ||
      info.id !== approved.id ||
      info.hostId !== listing.id ||
      info.remoteName !== approved.name ||
      info.mode !== approved.mode ||
      info.mode === 'control' ||
      info.route !== (this.localAddress ? 'lan' : 'relay') ||
      (this.localAddress && info.ice.length) ||
      info.stream ||
      info.pair ||
      info.mobile ||
      info.paused ||
      info.recoveringUntil ||
      info.grid ||
      info.relayOnly !== this.onlyTurn ||
      (files
        ? info.displays.length !== 0 || !!this.selection
        : !this.selection ||
          info.displays.length !== 1 ||
          info.displays[0].kind !== 'window' ||
          info.displays[0].id !== WEB_SOURCE ||
          info.selected !== WEB_SOURCE ||
          info.displays[0].canInput)
    ) {
      return this.close('会话范围与本次授权不符，已停止共享')
    }
    clearTimeout(this.deadline)
    info.grants = limitWebGrants(info.grants, approved.grants)
    const peer = new RemotePeer({
      role: 'host',
      info,
      settings: defaults(this.alias),
      notice: this.notify,
      source: () => this.takeSource(),
      signal: (signal) => this.send({ op: 'signal', id: info.id, signal }),
      stop: (message) => this.close(message),
    })
    this.update({ listing: undefined, peer, busy: false })
    void peer.start()
  }
  private message(msg: Event) {
    try {
      if (msg.type === 'end') return this.close(msg.message)
      if (msg.type === 'start') return this.start(msg.info)
      const peer = this.current.peer,
        approval = this.approved
      if (!peer || !approval || msg.id !== peer.id) return this.close('收到不属于本次会话的消息')
      if (msg.type === 'signal') {
        void peer.acceptSignal(msg.signal)
        return
      }
      if (msg.selected !== peer.snapshot().info.selected) return this.close('共享来源已变化')
      if (msg.paused || msg.recoveringUntil) {
        if (msg.recoveringUntil || !this.resuming) {
          this.manualPause = true
          this.discard()
          this.update({ busy: false })
        }
      } else if (this.resuming) {
        this.manualPause = false
        this.resuming = false
        clearTimeout(this.deadline)
        this.update({ busy: false })
      }
      peer.change({
        ...msg,
        paused: msg.paused || this.manualPause,
        grants: limitWebGrants(msg.grants, approval.grants),
      })
    } catch {
      this.close('共享状态更新失败，已停止共享')
    }
  }
  private localChange(detail: Partial<State>) {
    const peer = this.current.peer
    if (!peer) return
    const { id, grants, selected, epoch, paused, recoveringUntil } = peer.snapshot().info
    peer.change({ type: 'state', id, grants, selected, epoch, paused, recoveringUntil, ...detail })
  }
  grant(next: Grant) {
    const info = this.current.peer?.snapshot().info
    if (!info || !this.approved || info.mode === 'files' || this.current.busy) return
    const grants = webGrants(next)
    this.approved.grants = grants
    this.localChange({ grants: limitWebGrants(info.grants, grants) })
    this.send({ op: 'grant', id: info.id, grants })
  }
  async pause() {
    const info = this.current.peer?.snapshot().info
    if (!info || this.current.busy || info.recoveringUntil) return
    if (info.paused) {
      const selection = await this.select(info.mode === 'files')
      if (!selection || this.generation !== selection.version || this.closed) return
      this.resuming = true
      this.send({ op: 'pause', id: info.id, paused: false })
    } else {
      this.manualPause = true
      this.localChange({ paused: true })
      this.send({ op: 'pause', id: info.id, paused: true })
    }
  }
  close(reason = '本次网页共享已结束') {
    if (this.closed) return
    this.closed = true
    this.discard()
    this.approved = undefined
    const peer = this.current.peer
    peer?.close()
    if (this.socket) {
      this.socket.onmessage = null
      this.socket.onopen = null
      this.socket.onerror = null
      this.socket.onclose = null
      this.socket.close()
      this.socket = undefined
    }
    this.update({ listing: undefined, peer: undefined, busy: false, opening: false, ended: reason })
  }
}
