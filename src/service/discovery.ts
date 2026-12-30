import { randomBytes } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'
import { isIPv4 } from 'node:net'
import { z } from 'zod'
import { title, DEVICE_ID, FINGERPRINT, asJson } from '../shared/protocol'
import { isLocalIp, type Nearby, type NetworkDevice } from '../shared/config'

// Application-specific link-local discovery. There is no address sweep and no
// response to unrelated datagrams. V2 adds the public certificate digest for
// side-by-side verification. The reply alone is never proof of identity.
const GROUP = '239.255.43.82'
const PORT = 43829
const nonce = z.string().regex(/^[0-9a-f]{24}$/)
const query = z.object({ event: z.enum(['starferry.find/1', 'starferry.find/2']), nonce }).strict()
const reply = z
  .object({
    event: z.literal('starferry.here/1'),
    nonce,
    id: z.string().regex(DEVICE_ID),
    name: title,
    port: z.number().int().min(1024).max(65535),
  })
  .strict()
const mobileReply = reply.extend({
  event: z.literal('starferry.here/2'),
  fingerprint: z.string().regex(FINGERPRINT),
})
const num = (ip: string) => ip.split('.').reduce((n, v) => ((n << 8) | Number(v)) >>> 0, 0)
export function sameSubnet(ip: string, device: NetworkDevice) {
  const { address, netmask } = device
  if (!isLocalIp(ip) || !isIPv4(ip) || !isIPv4(address) || !isIPv4(netmask) || netmask === '0.0.0.0')
    return false
  return (num(ip) & num(netmask)) === (num(address) & num(netmask))
}
function cancel(s: Socket) {
  try {
    s.close()
  } catch {
    /* already stopped */
  }
}
export function announce(
  adapter: NetworkDevice,
  details: { name: string; id: string; port: number },
  onlyLoopback = false,
  certDigest?: string,
) {
  const isTest = onlyLoopback && adapter.address === '127.0.0.1'
  const s = createSocket({ type: 'udp4', reuseAddr: true })
  let last = 0,
    count = 0
  return new Promise<{ close: () => void; port: number }>((resolve, reject) => {
    s.on('error', (e) => {
      cancel(s)
      reject(e)
    })
    s.on('message', (msg, source) => {
      if (!sameSubnet(source.address, adapter) || msg.length > 192 || source.port < 1024) return
      const packet = query.safeParse(asJson(msg.toString('utf8')))
      if (!packet.success) return
      if (Date.now() - last > 5000) {
        last = Date.now()
        count = 0
      }
      if (++count > 16) return
      const payload = {
        nonce: packet.data.nonce,
        id: details.id,
        name: details.name,
        port: details.port,
      }
      const answer =
        packet.data.event === 'starferry.find/2'
          ? mobileReply.safeParse({ ...payload, event: 'starferry.here/2', fingerprint: certDigest })
          : reply.safeParse({ ...payload, event: 'starferry.here/1' })
      if (answer.success) s.send(JSON.stringify(answer.data), source.port, source.address, () => {})
    })
    s.bind(isTest ? 0 : PORT, isTest ? '127.0.0.1' : '0.0.0.0', () => {
      try {
        if (!isTest) s.addMembership(GROUP, adapter.address)
        resolve({ close: () => cancel(s), port: s.address().port })
      } catch (e) {
        cancel(s)
        reject(e)
      }
    })
  })
}
export function nearby(adapter: NetworkDevice, loopbackPort?: number, wait = 1650) {
  const test = !!loopbackPort && adapter.address === '127.0.0.1'
  const s = createSocket('udp4'),
    token = randomBytes(12).toString('hex')
  const result = new Map<string, Nearby>()
  const request = JSON.stringify({ event: 'starferry.find/1', nonce: token })
  return new Promise<Nearby[]>((resolve, reject) => {
    let done = false,
      repeat: ReturnType<typeof setTimeout> | undefined
    const alarm = setTimeout(() => finish(), wait)
    function finish(error?: Error) {
      if (done) return
      done = true
      clearTimeout(alarm)
      clearTimeout(repeat)
      cancel(s)
      if (error) reject(error)
      else resolve([...result.values()])
    }
    function send() {
      if (done) return
      s.send(request, test ? loopbackPort! : PORT, test ? '127.0.0.1' : GROUP, (e) => {
        if (e) finish(e)
      })
    }
    s.on('error', finish)
    s.on('message', (msg, from) => {
      if (
        result.size >= 60 ||
        msg.length > 640 ||
        !sameSubnet(from.address, adapter) ||
        from.port !== (test ? loopbackPort : PORT)
      )
        return
      const decoded = reply.safeParse(asJson(msg.toString('utf8')))
      if (!decoded.success || decoded.data.nonce !== token) return
      const { id, name, port } = decoded.data
      const origin = 'https://' + from.address + ':' + port
      result.set(origin, { origin, id, name })
    })
    s.bind(0, adapter.address, () => {
      try {
        if (!test) {
          s.setMulticastInterface(adapter.address)
          s.setMulticastTTL(1)
        }
        send()
        repeat = setTimeout(send, Math.max(20, wait / 2))
      } catch (e) {
        finish(e as Error)
      }
    })
  })
}
