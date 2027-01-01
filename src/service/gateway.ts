import { createServer as https, type Server as SecureServer } from 'node:https'
import { singlePort, type MediaHandler } from './single-port'
import { createServer as http } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join as pathJoin, extname } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import {
  MAX_SIGNAL,
  DEVICE_ID,
  asJson,
  clientMessage,
  serverMessage,
  ID,
  iceServer,
} from '../shared/protocol'
import { TURN_REFRESH_MS, type TurnIssuer } from './turn'
import type { ServerMessage } from '../shared/protocol'
import { isLocalIp, isMeshIp, isBrowserOrigin } from '../shared/config'
import type { Channel, PairingRoom } from './room'
import type { Identity } from './certificate'
import { WebHosts } from './web-host'
import type { WebHostEvent } from '../shared/web-host'

export const RELAY_LIMIT = 256
const WIRE_LIMIT = MAX_SIGNAL * 2 + 2048
const gatewayMessages = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('pass'),
    id: ID,
    raw: z.string().max(MAX_SIGNAL),
    source: z.string().max(100),
  }),
  z.object({ op: z.literal('close'), id: ID }),
  z.object({ op: z.literal('ready'), ice: z.array(iceServer).max(4).optional() }),
  z.object({ op: z.literal('ice'), ice: z.array(iceServer).min(1).max(4) }),
])
const upstreamMessages = z.discriminatedUnion('op', [
  z.object({ op: z.literal('send'), id: ID, message: serverMessage }),
  z.object({ op: z.literal('close'), id: ID }),
])
type Packet =
  z.infer<typeof gatewayMessages> | z.infer<typeof upstreamMessages> | ServerMessage | WebHostEvent
function write(socket: WebSocket, msg: Packet, directStream = false) {
  if (socket.readyState !== WebSocket.OPEN) return
  if (socket.bufferedAmount > (directStream ? 2 * 1024 * 1024 : 2 * WIRE_LIMIT))
    return socket.terminate()
  socket.send(JSON.stringify(msg))
}
function reject(socket: WebSocket, message: string) {
  write(socket, { type: 'end', message })
  socket.close()
}
function compare(a: string | undefined, b: string) {
  if (!a || !b) return false
  const buf = Buffer.from(a),
    expected = Buffer.from(b)
  return buf.length === expected.length && timingSafeEqual(buf, expected)
}
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
}
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' wss:; font-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
async function serve(
  root: string,
  req: IncomingMessage,
  res: ServerResponse,
  web?: WebHosts,
  relayToken?: string,
) {
  res.setHeader('Content-Security-Policy', CSP)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  const path = (req.url || '/').split('?')[0]
  const isBrowserHost = !!web && path === '/host'
  res.setHeader(
    'Permissions-Policy',
    'camera=(), geolocation=(), microphone=(self), display-capture=' +
      (isBrowserHost ? '(self)' : '()'),
  )
  if (req.method === 'POST' && req.url === '/v1/web-pass' && web && relayToken) {
    if (
      req.headers.origin ||
      req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] || 0) !== 0 ||
      !compare(req.headers.authorization, 'Bearer ' + relayToken)
    ) {
      res.writeHead(403, { Connection: 'close' }).end()
      return
    }
    const pass = web.passes.issue()
    if (!pass) {
      res.writeHead(429).end()
      return
    }
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify(pass))
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  if (path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('starferry/1')
    return
  }
  const file = path === '/' || isBrowserHost ? 'index.html' : path.slice(1)
  const type = mime[extname(file)]
  if (
    !type ||
    !/^(?:index\.html|screen\.(?:html|js)|star(?:-\d+)?\.(?:webmanifest|svg|png)|assets\/[\w-]+\.(?:js|css|svg|png|woff2))$/.test(
      file,
    )
  ) {
    res.writeHead(404).end()
    return
  }
  try {
    const data = await readFile(pathJoin(root, file))
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length })
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    res.writeHead(404).end()
  }
}

type GatewayConfig = {
  monitor?: import('./monitor').Monitor
  root: string
  bind: string
  port: number
  tls?: Identity
  room?: PairingRoom
  relayToken?: string
  publicOrigin?: string
  issueTurn?: TurnIssuer
  webHosting?: boolean
  media?: MediaHandler
  privateEntry?: boolean
}
export async function listen(config: GatewayConfig) {
  const { root, bind, port, tls, room, relayToken, publicOrigin, issueTurn } = config
  if (!tls && bind !== '127.0.0.1' && bind !== '::1') throw Error('明文服务只可监听本机回环地址')
  if (!room && (!relayToken || !/^[\x21-\x7e]{32,240}$/.test(relayToken)))
    throw Error('自托管信令需要 32 至 240 位可打印的随机密钥')
  if (room && relayToken) throw Error('请选择一种运行模式')
  const server = tls ? https({ ...tls, minVersion: 'TLSv1.2' }) : http()
  const entry =
    tls && room && config.media ? singlePort(server as SecureServer, config.media) : undefined
  const listener = entry?.listener || server
  if (
    config.privateEntry &&
    (!entry ||
      !publicOrigin ||
      !(isMeshIp(new URL(publicOrigin).hostname) || isBrowserOrigin(publicOrigin)) ||
      new URL(publicOrigin).origin !== publicOrigin ||
      !publicOrigin.startsWith('https://'))
  )
    throw Error('手机专网入口不可用')
  server.requestTimeout = 15_000
  server.headersTimeout = 12_000
  server.keepAliveTimeout = 5000
  server.maxConnections = RELAY_LIMIT + 32
  if (config.webHosting && room) throw Error('临时网页共享仅适用于自托管信令服务')
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: WIRE_LIMIT })
  const hosts = new Map<string, WebSocket>()
  const web = config.webHosting ? new WebHosts((id) => hosts.has(id), issueTurn) : undefined
  const siteHost =
    config.privateEntry && publicOrigin && isBrowserOrigin(publicOrigin)
      ? new URL(publicOrigin).host
      : undefined
  server.on('request', (req, res) => {
    if (closed) return res.destroy()
    if (siteHost && req.headers.host !== siteHost) {
      res.writeHead(421, { Connection: 'close' }).end()
      return
    }
    void serve(root, req, res, web, relayToken)
  })
  const guests = new Map<string, { socket: WebSocket; host: WebSocket }>()
  // A private phone has 25 s for the whole return, including proof and
  // the display check. A single 12 s heartbeat could leave a vanished peer
  // occupying 24 s of that budget. Keep 12 s of tolerance after a ping, but
  // start probing within 3 s. A new caller cannot force an active peer out.
  const maxMissed = config.privateEntry ? 4 : 1
  const outstanding = new WeakMap<WebSocket, number>()
  let closed = false
  let closing: Promise<void> | undefined
  let origin = publicOrigin || ''
  const tick = setInterval(() => {
    room?.tick()
    web?.tick()
  }, 1000)
  const heartbeat = setInterval(() => {
    for (const s of wss.clients) {
      const missed = outstanding.get(s) ?? 0
      if (missed >= maxMissed) {
        s.terminate()
        continue
      }
      outstanding.set(s, missed + 1)
      if (s.readyState === WebSocket.OPEN) s.ping()
    }
  }, 12_000 / maxMissed)
  function registerHost(s: WebSocket, id: string) {
    if (hosts.has(id) || web?.resolve(id)) return reject(s, '设备码已在线')
    if (config.monitor && !config.monitor.admit('hosts', hosts.size))
      return reject(s, '服务器已达到共享设备上限')
    hosts.set(id, s)
    const refresh = issueTurn
      ? setInterval(() => write(s, { op: 'ice', ice: issueTurn() }), TURN_REFRESH_MS)
      : undefined
    s.on('message', (data, binary) => {
      if (config.monitor && !config.monitor.transfer(data, s)) return s.close(1008)
      const packet = !binary && upstreamMessages.safeParse(asJson(data.toString()))
      if (!packet || !packet.success) return s.close(1008)
      const m = packet.data,
        g = guests.get(m.id)
      if (g && g.host === s) {
        if (m.op === 'close') g.socket.close()
        else write(g.socket, m.message)
      }
    })
    s.on('close', () => {
      clearInterval(refresh)
      hosts.delete(id)
      for (const guest of guests.values()) if (guest.host === s) reject(guest.socket, '共享设备已离线')
    })
    write(s, { op: 'ready', ice: issueTurn?.() })
  }
  function viewer(s: WebSocket, source: string) {
    const id = randomBytes(16).toString('hex')
    const c: Channel = {
      source,
      send: (msg) => write(s, msg, !!room?.active?.stream && room.owns(c)),
      close: () => s.close(),
    }
    const deadline = setTimeout(() => s.close(1008), 15_000)
    let count = 0,
      bytes = 0,
      start = Date.now()
    let local = room
    s.on('message', (data, binary) => {
      if (config.monitor && !config.monitor.transfer(data, s)) return s.close(1008)
      const raw = data.toString()
      if (binary || raw.length > MAX_SIGNAL) return s.close(1009)
      if (Date.now() - start > 10_000) {
        start = Date.now()
        count = 0
        bytes = 0
      }
      const streamed = room?.active?.stream && room.owns(c)
      bytes += data instanceof Buffer ? data.length : raw.length
      if (++count > (streamed ? 5400 : 220) || bytes > (streamed ? 64 : 16) * 1024 * 1024)
        return s.close(1008)
      clearTimeout(deadline)
      if (local) {
        local.receive(c, raw)
        return
      }
      let guest = guests.get(id)
      if (!guest) {
        const request = clientMessage.safeParse(asJson(raw))
        if (!request.success || (request.data.type !== 'join' && request.data.type !== 'resume'))
          return reject(s, '邀请格式无效')
        local = web?.resolve(request.data.target)
        if (local) {
          local.receive(c, raw)
          return
        }
        const host = hosts.get(request.data.target)
        if (!host) return reject(s, '设备不在线或设备码不正确')
        guest = { socket: s, host }
        if (config.monitor && !config.monitor.admit('guests', guests.size))
          return reject(s, '服务器已达到访客上限')
        guests.set(id, guest)
      }
      write(guest.host, { op: 'pass', source, id, raw })
    })
    s.on('close', () => {
      clearTimeout(deadline)
      if (local) local.detach(c)
      else {
        const guest = guests.get(id)
        guests.delete(id)
        if (guest) write(guest.host, { op: 'close', id })
      }
    })
  }
  server.on('upgrade', (req, socket, head) => {
    const url = req.url || '',
      source = config.privateEntry
        ? entry?.source(req.socket) || ''
        : (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
    const fail = () => {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    if (
      closed ||
      wss.clients.size >= RELAY_LIMIT ||
      (room && !isLocalIp(source)) ||
      (siteHost && req.headers.host !== siteHost)
    )
      return fail()
    const isOwner = url.startsWith('/v1/host/')
    const id = url.slice('/v1/host/'.length)
    if (isOwner) {
      if (
        !relayToken ||
        !DEVICE_ID.test(id) ||
        !compare(req.headers.authorization, 'Bearer ' + relayToken) ||
        req.headers.origin
      )
        return fail()
    } else if (
      (url !== '/v1/peer' && (!web || url !== '/v1/web-host')) ||
      req.headers.origin !== origin
    )
      return fail()
    wss.handleUpgrade(req, socket, head, (s) => {
      s.on('error', () => s.terminate())
      s.on('pong', () => outstanding.delete(s))
      if (isOwner) registerHost(s, id)
      else if (web && url === '/v1/web-host') web.register(s, (msg) => write(s, msg))
      else viewer(s, source)
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      if (config.privateEntry) return resolve()
      listener.once('error', reject)
      listener.listen(port, bind, () => resolve())
    })
  } catch (e) {
    clearInterval(tick)
    clearInterval(heartbeat)
    throw e
  }
  const address = config.privateEntry ? { port } : listener.address()
  if (!address || typeof address === 'string') throw Error('监听端口失败')
  if (!origin) origin = new URL((tls ? 'https://' : 'http://') + bind + ':' + address.port).origin
  return {
    origin,
    port: address.port,
    acceptPrivate: (socket: import('node:net').Socket, source: string) => {
      if (!config.privateEntry || !entry || !isMeshIp(source) || closed) {
        socket.destroy()
        return
      }
      entry.dispatch(socket, source)
    },
    counts: () => ({
      hosts: hosts.size + (web?.size || 0),
      guests: guests.size,
      open: wss.clients.size,
    }),
    close: () => {
      if (closing) return closing
      closed = true
      clearInterval(tick)
      clearInterval(heartbeat)
      web?.close()
      // A disposed room has revoked every grant and sent its final notice.
      // Do not tear down that TLS connection until its close is acknowledged
      // or the bounded grace period expires. No new socket can enter here.
      const ending = [...wss.clients].filter((s) => room && s.readyState === WebSocket.CLOSING)
      for (const s of wss.clients) if (!ending.includes(s)) s.terminate()
      wss.close()
      const done = new Promise<void>((resolve) => {
        if (!config.privateEntry) listener.close(() => resolve())
        else resolve()
      })
      server.closeAllConnections()
      closing = (async () => {
        if (ending.length) {
          await new Promise<void>((resolve) => {
            let remaining = ending.length
            const timer = setTimeout(resolve, 1700)
            for (const client of ending)
              client.once('close', () => {
                if (!--remaining) {
                  clearTimeout(timer)
                  resolve()
                }
              })
          })
          for (const s of ending) if (s.readyState !== WebSocket.CLOSED) s.terminate()
        }
        entry?.destroy()
        await done
      })()
      return closing
    },
  }
}

export async function connectHost({
  origin,
  deviceId,
  token,
  room,
  onClose,
  ca,
  expectedTurn,
  agent,
}: {
  origin: string
  deviceId: string
  token: string
  room: PairingRoom
  onClose: () => void
  ca?: string
  expectedTurn?: string
  agent?: import('node:http').Agent
}) {
  const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + '/v1/host/' + deviceId, {
    headers: { Authorization: 'Bearer ' + token },
    perMessageDeflate: false,
    maxPayload: WIRE_LIMIT,
    handshakeTimeout: 12_000,
    agent,
    ca,
    allowPartialTrustChain: !!ca,
  })
  const channels = new Map<string, Channel>()
  let registered = false,
    closing = false
  let last = Date.now()
  const interval = setInterval(() => {
    room.tick()
    if (Date.now() - last > 35_000) socket.terminate()
  }, 1000)
  socket.on('ping', () => {
    last = Date.now()
  })
  socket.on('close', () => {
    clearInterval(interval)
    channels.clear()
    if (registered && !closing) onClose()
  })
  socket.on('error', () => socket.terminate())
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => socket.terminate(), 15_000)
    socket.once('close', () => {
      clearTimeout(deadline)
      if (!registered) reject(Error('未连上信令服务，请检查地址、证书、设备码和注册密钥'))
    })
    socket.on('message', (data, binary) => {
      const p = !binary && gatewayMessages.safeParse(asJson(data.toString()))
      if (!p || !p.success) return socket.close(1008)
      const m = p.data
      if (m.op === 'ready' || m.op === 'ice') {
        if (registered !== (m.op === 'ice')) return socket.close(1008)
        if (expectedTurn && m.ice?.some((s) => s.urls !== expectedTurn)) return socket.close(1008)
        try {
          room.useTurn(m.ice || [])
        } catch (e) {
          reject(e)
          socket.terminate()
          return
        }
        if (m.op === 'ready') {
          registered = true
          clearTimeout(deadline)
          resolve()
        }
        return
      }
      const { id } = m
      if (m.op === 'close') {
        const c = channels.get(id)
        if (c) room.detach(c)
        channels.delete(id)
        return
      }
      let c = channels.get(id)
      if (!c) {
        if (channels.size >= RELAY_LIMIT) {
          write(socket, { op: 'close', id })
          return
        }
        c = {
          source: m.source,
          send: (message) => write(socket, { op: 'send', id, message }),
          close: () => {
            channels.delete(id)
            write(socket, { op: 'close', id })
          },
        }
        channels.set(id, c)
      }
      room.receive(c, m.raw)
    })
  })
  return {
    close: async () => {
      closing = true
      clearInterval(interval)
      socket.terminate()
    },
  }
}
