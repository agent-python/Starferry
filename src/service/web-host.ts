import { randomBytes, randomInt } from 'node:crypto'
import type { WebSocket } from 'ws'
import { PairingRoom } from './room'
import { MAX_SIGNAL, asJson, type Display } from '../shared/protocol'
import { TURN_REFRESH_MS, type TurnIssuer } from './turn'
import {
  WEB_ROOM_MS,
  WEB_TICKET_MS,
  WEB_SOURCE,
  webHostCommand,
  webGrants,
  type WebHostEvent,
} from '../shared/web-host'

type Entry = { room: PairingRoom; until: number; refresh: number; end: (reason: string) => void }
export class HostPasses {
  private tickets = new Map<string, number>()
  private purge(now: number) {
    for (const [k, expires] of this.tickets) if (now >= expires) this.tickets.delete(k)
  }
  issue(now = Date.now()) {
    this.purge(now)
    if (this.tickets.size >= 64) return
    const ticket = randomBytes(32).toString('base64url'),
      expires = now + WEB_TICKET_MS
    this.tickets.set(ticket, expires)
    return { ticket, expires }
  }
  redeem(ticket: string, now = Date.now()) {
    this.purge(now)
    return this.tickets.delete(ticket)
  }
}

/** Only enabled by an explicit service option. A browser receives one registration, not the server token. */
export class WebHosts {
  readonly passes = new HostPasses()
  private rooms = new Map<string, Entry>()
  constructor(
    private unavailable: (id: string) => boolean,
    private issueTurn?: TurnIssuer,
  ) {}
  resolve(id: string) {
    return this.rooms.get(id)?.room
  }
  get size() {
    return this.rooms.size
  }
  tick() {
    const now = Date.now()
    for (const entry of this.rooms.values()) {
      if (now >= entry.until) {
        entry.end('网页共享达到两小时时限')
        continue
      }
      entry.room.tick()
      if (this.issueTurn && now >= entry.refresh) {
        entry.refresh = now + TURN_REFRESH_MS
        try {
          entry.room.useTurn(this.issueTurn())
        } catch {
          entry.end('无法更新中继凭证')
        }
      }
    }
  }
  close() {
    for (const entry of this.rooms.values()) entry.end('信令服务已停止')
    this.rooms.clear()
  }
  register(socket: WebSocket, send: (msg: WebHostEvent) => void) {
    let id = '',
      room: PairingRoom | undefined,
      closed = false
    let count = 0,
      mark = Date.now()
    const end = (reason: string) => {
      if (closed) return
      closed = true
      clearTimeout(deadline)
      if (id) this.rooms.delete(id)
      room?.dispose()
      send({ op: 'closed', reason })
      socket.close()
    }
    const deadline = setTimeout(() => end('网页共享申请超时'), 12000)
    socket.once('close', () => end('网页共享已关闭'))
    socket.on('message', (data, binary) => {
      if (closed) return
      const raw = data.toString()
      if (Date.now() - mark > 10000) {
        mark = Date.now()
        count = 0
      }
      if (binary || ++count > 220 || raw.length > MAX_SIGNAL) return end('网页端请求异常')
      const parsed = webHostCommand.safeParse(asJson(raw))
      if (!parsed.success) return end('网页端版本不匹配')
      const cmd = parsed.data
      if (cmd.op === 'open') {
        if (room || !this.passes.redeem(cmd.ticket))
          return end('网页共享链接已使用或失效，请获取新链接')
        clearTimeout(deadline)
        if (cmd.relayOnly && !this.issueTurn) return end('此服务没有配置 TURN 中继，请联系管理员')
        do id = String(randomInt(100_000_000, 1_000_000_000))
        while (this.unavailable(id) || this.rooms.has(id))
        const until = Date.now() + WEB_ROOM_MS
        const publish = () => {
          if (closed || !room || room.active) return
          const p = room.pending
          send({
            op: 'listing',
            id,
            until,
            ...room.credentials,
            pending: p ? { name: p.name, id: p.id, mode: p.mode, until: p.until } : undefined,
          })
        }
        room = new PairingRoom({
          deviceId: id,
          name: cmd.name,
          route: 'relay',
          webOnly: true,
          ice: [],
          managedTurn: !!this.issueTurn,
          relayOnly: cmd.relayOnly,
          onChange: publish,
          onEnded() {},
          onEvent: (message) => {
            if (closed) return
            if (message.type === 'end') return end(message.message)
            send({ op: 'event', message })
          },
        })
        try {
          if (this.issueTurn) room.useTurn(this.issueTurn())
        } catch {
          return end('中继配置不可用')
        }
        this.rooms.set(id, { room, until, refresh: Date.now() + TURN_REFRESH_MS, end })
        publish()
        return
      }
      if (!room) return end('网页共享尚未登记')
      if (cmd.op === 'rotate') {
        room.rotate()
        return
      }
      try {
        if (cmd.op === 'decide') {
          const pending = room.pending
          if (!pending || pending.id !== cmd.id) return
          const files = pending.mode === 'files'
          if (files === !!cmd.source) return end('共享范围不匹配')
          const displays: Display[] = cmd.source
            ? [
                {
                  id: WEB_SOURCE,
                  name: '浏览器共享画面',
                  kind: 'window',
                  ...cmd.source,
                  primary: true,
                  canInput: false,
                },
              ]
            : []
          room.command(
            {
              type: 'decide',
              approval: {
                id: cmd.id,
                grants: webGrants(cmd.grants, files),
                displays: displays.map((d) => d.id),
                selected: files ? '' : WEB_SOURCE,
              },
            },
            displays,
          )
        } else if (cmd.op === 'decline') {
          if (room.pending?.id === cmd.id) room.command({ type: 'decline', id: cmd.id })
        } else if (room.active?.id === cmd.id) {
          if (cmd.op === 'stop') room.command({ type: 'stop', id: cmd.id })
          if (cmd.op === 'signal') room.command({ type: 'signal', id: cmd.id, signal: cmd.signal })
          if (cmd.op === 'pause' && !room.active.recoveringUntil)
            room.command({ type: 'pause', id: cmd.id, paused: cmd.paused })
          if (cmd.op === 'grant')
            room.command({
              type: 'grant',
              id: cmd.id,
              grants: webGrants(cmd.grants, room.active.mode === 'files'),
            })
        }
      } catch {
        end('会话状态已变化，请重新申请')
      }
    })
  }
}
