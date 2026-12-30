import { get } from 'node:https'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { isLocalIp, validateOrigin } from '../shared/config'

export function proxyOrigin(value: string) {
  const error = () => Error('请填写 HTTP 或 HTTPS 代理根地址，不要包含登录信息、路径和参数')
  if (typeof value !== 'string' || value.length > 320) throw error()
  value = value.trim()
  if (!value) return ''
  if (!/^https?:\/\/[^\/\\@?#\s]+\/?$/i.test(value)) throw error()
  try {
    const u = new URL(value)
    if (
      !u.hostname ||
      u.username ||
      u.password ||
      u.pathname !== '/' ||
      (u.protocol !== 'http:' && u.protocol !== 'https:') ||
      u.port === '0'
    )
      throw error()
    return u.origin
  } catch {
    throw error()
  }
}
export function proxyFor(target: string, configured: string, setting: string, simulation = false) {
  if (!setting || !configured || validateOrigin(target) !== validateOrigin(configured)) return
  const u = new URL(target)
  // Traffic to directly paired LAN hosts never uses a proxy. Test fixtures use only loopback.
  if (isLocalIp(u.hostname) && !simulation) return
  const proxy = proxyOrigin(setting)
  if (!proxy) return
  if (simulation && (u.hostname !== '127.0.0.1' || new URL(proxy).hostname !== '127.0.0.1'))
    throw Error('模拟代理只允许回环网络')
  if (proxy === target) throw Error('代理地址不能与信令服务相同')
  return new HttpsProxyAgent(proxy, { negotiate: false, timeout: 10000 })
}

export function checkRelay(address: string, setting: string, simulation = false, ca?: string) {
  const origin = validateOrigin(address)
  if (simulation && new URL(origin).hostname !== '127.0.0.1') throw Error('模拟模式只允许回环网络')
  const agent = proxyFor(origin, origin, setting, simulation)
  const started = performance.now()
  return new Promise<{ duration: number; viaProxy: boolean }>((resolve, reject) => {
    // Anonymous, bounded health check only. No redirects, secrets, cookies or response text in diagnostics.
    const req = get(
      origin + '/healthz',
      {
        agent: agent || false,
        ca,
        allowPartialTrustChain: !!ca,
        minVersion: 'TLSv1.2',
        maxHeaderSize: 16384,
        headers: { Accept: 'text/plain' },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          text += chunk
          if (text.length > 128) req.destroy(Error('invalid status response'))
        })
        res.on('end', () => {
          if (res.statusCode === 200 && text === 'starferry/1')
            resolve({ duration: Math.round(performance.now() - started), viaProxy: !!agent })
          else if (res.statusCode === 407) reject(Error('代理需要认证，请使用已授权的代理地址'))
          else reject(Error('服务未通过星渡协议检查，请核对信令地址和反向代理配置'))
        })
        res.on('error', () => reject(Error('信令服务未完整响应')))
      },
    )
    const deadline = setTimeout(() => req.destroy(Error('timeout')), 10500)
    req.on('close', () => {
      clearTimeout(deadline)
      agent?.destroy()
    })
    req.on('error', (e) => {
      const code = (e as NodeJS.ErrnoException).code
      const details =
        code === 'ENOTFOUND'
          ? '请检查域名解析'
          : code && /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)
            ? '请核对 HTTPS 证书、域名和系统时间'
            : e.message === 'timeout' || code === 'ETIMEDOUT'
              ? '请求超时，请检查防火墙和网络'
              : agent
                ? '请核对应用内代理与信令地址'
                : '请核对地址和服务状态'
      reject(Error('未连接到信令服务，' + details))
    })
  })
}
