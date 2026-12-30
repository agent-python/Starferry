import { createServer, type Socket } from 'node:net'
import type { Server as SecureServer } from 'node:https'

export type MediaHandler = (socket: Socket, source: string) => void

// Only HTTPS and a TURN Allocate request are valid first records. Inspect on the existing
// listener so a second listening port or firewall exception is never needed.
export function singlePort(https: SecureServer, allocate: MediaHandler) {
  const active = new Set<Socket>()
  const addresses = new Map<string, string>()
  const key = (socket: Socket) => socket.localPort + ':' + socket.remotePort
  function dispatch(socket: Socket, source: string) {
    const name = key(socket)
    if (active.size >= 320 || !source || socket.destroyed) {
      socket.destroy()
      return
    }
    addresses.set(name, source)
    socket.once('close', () => addresses.delete(name))
    active.add(socket)
    const fail = () => {
      socket.destroy()
    }
    socket.once('close', () => active.delete(socket))
    socket.on('error', fail)
    socket.setTimeout(6000, fail)
    const peek = () => {
      const first = socket.read(1) as Buffer | null
      if (!first) return
      if (first[0] !== 22 && first[0] !== 0) return fail()
      if (first[0] === 0 && socket.readableLength < 7) {
        // Do not unshift until all 8 bytes have arrived. Unshifting here could
        // trigger another readable notification for the very same byte.
        socket.off('readable', peek)
        socket.on('readable', finish)
        return
      }
      if (first[0] === 0) return finish()
      handoff()
      socket.unshift(first)
      https.emit('connection', socket)
    }
    const handoff = () => {
      socket.off('readable', peek)
      socket.off('readable', finish)
      socket.setTimeout(0)
      socket.off('timeout', fail)
    }
    const finish = () => {
      const header = socket.read(7) as Buffer | null
      if (!header) return
      if (header[0] !== 3 || header.readUInt16BE(1) > 2048 || header.readUInt32BE(3) !== 0x2112a442)
        return fail()
      handoff()
      socket.unshift(Buffer.concat([Buffer.from([0]), header]))
      allocate(socket, source)
    }
    socket.on('readable', peek)
    socket.once('end', () => {
      if (socket.listeners('readable').some((fn) => fn === peek || fn === finish)) fail()
    })
  }
  const listener = createServer((socket) =>
    dispatch(socket, (socket.remoteAddress || '').replace(/^::ffff:/, '')),
  )
  listener.maxConnections = 320
  return {
    listener,
    dispatch,
    source: (socket: Socket) => addresses.get(key(socket)),
    destroy: () => {
      for (const socket of active) socket.destroy()
    },
  }
}
