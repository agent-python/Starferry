import { randomBytes } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { setupDomain, type SetupDraft } from '../shared/setup'

const fixed = [
  'relay.cjs',
  'THIRD_PARTY_NOTICES.txt',
  'Dockerfile',
  'compose.yaml',
  'Caddyfile',
  '.dockerignore',
  '自托管说明.md',
  'web/index.html',
  'web/screen.html',
  'web/screen.js',
  'web/star.webmanifest',
]
const allowed = /^web\/(?:star(?:-\d+)?\.(?:svg|png)|assets\/[\w-]+\.(?:js|css|svg|png|woff2))$/
const folder = 'starferry-server/'
function instructions(domain: string, web: boolean) {
  return `星渡远程 · 私人部署包
服务地址　https://${domain}
临时网页共享　${web ? '已配置允许签发短期链接' : '默认关闭'}

本包内的 .env 含有明文注册密钥。请使用受保护的传输方式，只交给信任的服务器管理员。
切勿把 ZIP 放入公开下载目录或发给主控端。客户端仅回填了草稿，部署成功后还需保存。
将此包作为全新服务部署。升级时应保留服务器已有的 .env，避免更换其他设备在用的密钥。

1. 将域名解析到自有服务器，确认 DNS、HTTPS 证书签发条件及 TCP 80、443 可用。
   如配置了 IPv6，确认 IPv6 也指向正确的服务器。HTTP/3 可选 UDP 443。
2. 在装有 Docker Engine 与 Compose v2 的服务器上解压，进入 starferry-server。
   保留所有隐藏文件。在 Linux 上运行下列命令，勿在共享终端打印 .env 或完整配置。

   chmod 600 .env
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps

3. 等待证书签发，使用浏览器检查 https://${domain}/healthz 。
   在客户端选择「检查连接」，确认后「保存设置」，再手动开启跨网共享。
   主控端只需服务地址及邀请信息。每次连接仍需被控端在本机确认。
4. 请妥善保管 .env 的受保护备份，及时清理多余的压缩包和副本。
   复杂网络需另配 TURN。排障、维护与停止方法见同目录的自托管说明.md。
`
}
export function privateBundle(template: Uint8Array, value: unknown, web: unknown) {
  const domain = setupDomain(value)
  if (!domain || typeof web !== 'boolean') throw Error('请填写有效的独立域名')
  if (template.length > 12 * 1024 * 1024) throw Error('部署模板体积异常')
  let size = 0
  const items = unzipSync(template, {
    filter: (item) => {
      size += item.originalSize
      if (size > 32 * 1024 * 1024 || (!fixed.includes(item.name) && !allowed.test(item.name)))
        throw Error('部署模板内容无效')
      return true
    },
  })
  if (
    fixed.some((p) => !items[p]?.length) ||
    !Object.keys(items).some((p) => /^web\/assets\/index-[\w-]+\.js$/.test(p))
  )
    throw Error('部署模板不完整')
  const token = randomBytes(32).toString('hex')
  const config = `STAR_DOMAIN=${domain}
STAR_TOKEN=${token}
STAR_WEB_HOST=${web ? 1 : 0}
STAR_TURN_URLS=
STAR_TURN_SECRET=
`
  const files: Zippable = {}
  for (const [name, data] of Object.entries(items)) files[folder + name] = data
  files[folder + '.env'] = [Buffer.from(config), { os: 3, attrs: (0o100600 << 16) >>> 0 }]
  files[folder + '.gitignore'] = Buffer.from('.env\n.env.*\n*.zip\n')
  files[folder + '启动说明.txt'] = Buffer.from(instructions(domain, web))
  const draft: SetupDraft = { relay: 'https://' + domain, token }
  return { data: zipSync(files, { level: 6 }), draft }
}

/** Destination comes only from a main-process native save dialog. Never replace existing files. */
export async function saveBundle(path: string, template: Uint8Array, domain: unknown, web: unknown) {
  if (!/\.zip$/i.test(path)) throw Error('请选择新的 ZIP 文件名')
  const { data, draft } = privateBundle(template, domain, web)
  const file = await open(path, 'wx', 0o600).catch((e) => {
    if (e.code === 'EEXIST') throw Error('文件已存在，请使用新文件名')
    throw Error('无法创建文件，请选择有写入权限的私有目录')
  })
  try {
    await file.writeFile(data)
    await file.sync()
    await file.close()
  } catch {
    await file.close().catch(() => {})
    await unlink(path).catch(() => {})
    throw Error('写入失败，请检查目标目录与剩余空间')
  }
  return draft
}
