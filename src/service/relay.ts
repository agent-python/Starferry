import { Monitor } from './monitor'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from './gateway'
import { turnIssuer } from './turn'
import { issueWebLink } from './web-link'
import { validateOrigin } from '../shared/config'

async function main() {
  const { STAR_TOKEN, STAR_ORIGIN, STAR_KEY, STAR_CERT, STAR_BIND, STAR_PORT } = process.env
  if (!STAR_ORIGIN || !STAR_TOKEN) throw Error('请设置 STAR_ORIGIN 和 STAR_TOKEN，详见自托管说明。')
  const publicOrigin = validateOrigin(STAR_ORIGIN)
  if (process.argv.includes('--web-link')) {
    const link = await issueWebLink(publicOrigin, STAR_TOKEN)
    console.info('一次性网页共享链接，过期时间 ' + new Date(link.expires).toISOString())
    console.info(link.url)
    return
  }
  if (Boolean(STAR_KEY) !== Boolean(STAR_CERT)) throw Error('请同时提供证书和私钥')
  const tls =
    STAR_KEY && STAR_CERT
      ? { key: readFileSync(STAR_KEY, 'utf8'), cert: readFileSync(STAR_CERT, 'utf8') }
      : undefined
  if (process.env.STAR_TURN_SECRET === STAR_TOKEN) throw Error('请为注册和 TURN 使用两个不同的随机密钥')
  const issueTurn = turnIssuer(process.env.STAR_TURN_URLS, process.env.STAR_TURN_SECRET)
  const port = Number(STAR_PORT || 43827)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('STAR_PORT 必须是 1 到 65535 之间的整数')
  if (!['0', '1'].includes(process.env.STAR_WEB_HOST ?? '0')) throw Error('STAR_WEB_HOST 只支持 0 或 1')
  const monitor = new Monitor(process.env)
  const server = await listen({
    monitor,
    root: join(__dirname, 'web'),
    bind: STAR_BIND || '127.0.0.1',
    port,
    tls,
    relayToken: STAR_TOKEN,
    publicOrigin,
    issueTurn,
    webHosting: process.env.STAR_WEB_HOST === '1',
  })
  monitor.serve(server.counts)
  console.info('星渡信令服务已启动', publicOrigin, server.port)
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      monitor.close()
      void server.close()
    })
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
