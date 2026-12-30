import { connect, TLSSocket } from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { WebSocket } from 'ws'
import {
  join,
  MAX_SIGNAL,
  FINGERPRINT,
  type ServerMessage,
  type Join,
  type PairPass,
  type StartInfo,
} from '../shared/protocol'
import { ViewerLink } from '../shared/link'
import { isLocalIp, validateOrigin, type Destination } from '../shared/config'
import { fingerprint } from '../service/certificate'

async function probe(url: URL) {
  return new Promise<Buffer>((resolve, reject) => {
    // Probe the public certificate before sending any request or invitation.
    const tls = connect({
      host: url.hostname,
      port: Number(url.port || 443),
      rejectUnauthorized: false,
      minVersion: 'TLSv1.2',
    })
    tls.setTimeout(6500, () => tls.destroy(Error('设备连接超时')))
    tls.once('error', reject)
    tls.once('secureConnect', () => {
      const cert = tls.getPeerCertificate()
      tls.end()
      if (cert.raw) resolve(cert.raw)
      else reject(Error('未找到对方的证书'))
    })
  })
}
export async function verifyEndpoint(
  dest: Destination,
  confirm: (fp: string, origin: string) => Promise<boolean>,
) {
  const origin = validateOrigin(dest.origin),
    url = new URL(origin)
  if (dest.fingerprint && !FINGERPRINT.test(dest.fingerprint)) throw Error('指纹无效')
  if (!isLocalIp(url.hostname)) {
    if (dest.fingerprint) throw Error('自定义指纹仅用于局域网邀请')
    return undefined
  }
  let data: Buffer
  try {
    data = await probe(url)
  } catch {
    throw Error('无法访问设备，请检查地址、网段、防火墙和共享开关')
  }
  const cert = new X509Certificate(data),
    fp = fingerprint(data)
  if (
    !cert.checkIP(url.hostname) ||
    Date.parse(cert.validTo) < Date.now() ||
    Date.parse(cert.validFrom) > Date.now()
  )
    throw Error('设备证书已失效，或地址不匹配')
  if (dest.fingerprint ? fp !== dest.fingerprint : !(await confirm(fp, origin)))
    throw Error('证书指纹未通过核对，请重新获取邀请')
  return cert.toString()
}

export function dial(
  dest: Destination,
  request: Join,
  ca: string | undefined,
  onMessage: (e: ServerMessage) => void,
  remember?: (pass: PairPass, info: StartInfo) => void,
  agent?: import('node:http').Agent,
) {
  const origin = validateOrigin(dest.origin)
  const expected = ca ? fingerprint(ca) : undefined
  if ((request.paired || request.remember) && (!expected || !isLocalIp(new URL(origin).hostname)))
    throw Error('配对需要已核对证书的局域网直连')
  return new ViewerLink(
    join.parse(request),
    (listener) => {
      const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + '/v1/peer', {
        agent,
        ca,
        origin,
        allowPartialTrustChain: !!ca,
        perMessageDeflate: false,
        maxPayload: MAX_SIGNAL,
        handshakeTimeout: 10000,
      })
      let last = Date.now(),
        reason = '信令连接已断开'
      const watchdog = setInterval(() => {
        if (Date.now() - last > 32_000) socket.terminate()
      }, 3000)
      socket.on('ping', () => {
        last = Date.now()
      })
      // Pin every new connection, including signaling recovery. A pairing secret
      // is sent only once the peer certificate matches the verified invitation.
      let verified = !expected
      socket.once('upgrade', (response) => {
        if (!expected) return
        const peer =
          response.socket instanceof TLSSocket ? response.socket.getPeerCertificate().raw : undefined
        verified = !!peer && fingerprint(peer) === expected
      })
      socket.on('open', () => {
        if (!verified) {
          listener.fail('对方证书发生变化，请重新获取邀请')
          socket.close(1008)
          return
        }
        listener.opened()
      })
      socket.on('message', (data, binary) => {
        if (verified && !binary) listener.message(data.toString())
      })
      socket.on('error', (err) => {
        const code = (err as NodeJS.ErrnoException).code
        reason = '未连上设备，请检查证书、网络和共享状态' + (code ? '（' + code + '）' : '')
        socket.terminate()
      })
      socket.on('close', () => {
        clearInterval(watchdog)
        listener.closed(reason)
      })
      return {
        send(raw: string) {
          if (verified && socket.readyState === WebSocket.OPEN) socket.send(raw)
        },
        close() {
          clearInterval(watchdog)
          if (socket.readyState === WebSocket.OPEN) socket.close()
          else if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
        },
      }
    },
    onMessage,
    remember,
    origin,
  )
}
