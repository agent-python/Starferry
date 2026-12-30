import { request } from 'node:https'
import type { Agent } from 'node:http'
import { asJson } from '../shared/protocol'
import { validateOrigin } from '../shared/config'
import { webPass } from '../shared/web-host'

/** Only a configured owner can issue a short-lived browser registration link.
 * Never redirect the authenticated request and only construct links for the configured origin. */
export function issueWebLink(address: string, token: string, agent?: Agent, ca?: string) {
  const origin = validateOrigin(address)
  if (!/^[\x21-\x7e]{32,240}$/.test(token)) throw Error('请先保存被控端注册密钥')
  return new Promise<{ url: string; expires: number }>((resolve, reject) => {
    const fail = () => reject(Error('未能签发网页共享链接，请核对信令服务和 HTTPS 证书'))
    const req = request(
      origin + '/v1/web-pass',
      {
        method: 'POST',
        minVersion: 'TLSv1.2',
        ca,
        allowPartialTrustChain: !!ca,
        maxHeaderSize: 16384,
        agent: agent || false,
        headers: { Authorization: 'Bearer ' + token, 'Content-Length': 0, Accept: 'application/json' },
      },
      (res) => {
        if (res.statusCode !== 201) {
          res.resume()
          reject(
            Error(
              res.statusCode === 403
                ? '注册密钥未通过核对'
                : res.statusCode === 429
                  ? '尚未过期的链接过多，请稍后再试'
                  : '服务未启用网页共享，请检查 STAR_WEB_HOST 配置',
            ),
          )
          return
        }
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          body += part
          if (body.length > 512) req.destroy(Error('invalid response'))
        })
        res.on('error', fail)
        res.on('end', () => {
          const value = webPass.safeParse(asJson(body))
          if (!value.success || value.data.expires <= Date.now()) return fail()
          resolve({ url: origin + '/host#ticket=' + value.data.ticket, expires: value.data.expires })
        })
      },
    )
    const deadline = setTimeout(() => req.destroy(Error('timeout')), 12000)
    req.on('error', fail)
    req.on('close', () => {
      clearTimeout(deadline)
      agent?.destroy()
    })
    req.end()
  })
}
