import { createServer } from 'node:http'
import { connect, type Socket } from 'node:net'
import { once } from 'node:events'
import type { Duplex } from 'node:stream'

// Fixed loopback fixture. It has no configurable destination other than the isolated relay port.
export async function fixedProxy(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid fixture port')
  const tunnels = new Set<Duplex>()
  const seen: { destination?: string; auth: boolean }[] = []
  const server = createServer((_, res) => {
    res.writeHead(405).end()
  })
  const keep = (stream: Duplex) => {
    tunnels.add(stream)
    stream.once('close', () => tunnels.delete(stream))
    stream.on('error', () => stream.destroy())
  }
  server.on('connect', (req, socket, first) => {
    if (req.url !== '127.0.0.1:' + port) {
      socket.destroy()
      return
    }
    seen.push({
      destination: req.url,
      auth: !!(req.headers.authorization || req.headers['proxy-authorization']),
    })
    const upstream: Socket = connect(port, '127.0.0.1')
    keep(socket)
    keep(upstream)
    socket.on('close', () => upstream.destroy())
    upstream.on('close', () => socket.destroy())
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n')
      if (first.length) upstream.write(first)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No fixture address')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    seen,
    close: async () => {
      for (const stream of tunnels) stream.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
