import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { unzipSync } from 'fflate'
import { desktop, button, click, screenshot, startServer } from './harness.mjs'
import { eventually } from './browser.mjs'

const errors = []
let host = await desktop('setup', errors)
const { dir, page: p } = host
const bundle = join(dir, 'Starferry-Private.zip')
const config = async (page) => page.evaluate(async () => (await window.star.boot()).settings.network)
const go = async (page) => {
  await click(page, '设置')
  await click(page, '网络')
  await click(page, '创建服务器部署包')
}
async function standalone(files, saved) {
  const base = join(dir, 'test-service')
  const host = '127.0.0.1'
  for (const [key, data] of Object.entries(files)) {
    if (!/^starferry-server\/(?:relay\.cjs|web\/(?:assets\/)?[\w.-]+)$/.test(key)) continue
    const file = join(base, key.slice('starferry-server/'.length))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const reserve = createServer()
  reserve.listen(0, host)
  await once(reserve, 'listening')
  const port = reserve.address().port
  await new Promise((resolve) => reserve.close(resolve))
  const service = spawn(process.execPath, ['relay.cjs'], {
    cwd: base,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...saved,
      STAR_BIND: host,
      STAR_PORT: String(port),
      STAR_ORIGIN: 'https://' + saved.STAR_DOMAIN,
    },
  })
  const url = 'http://' + host + ':' + port
  try {
    await eventually(
      async () =>
        (await fetch(url + '/healthz')
          .then((r) => r.text())
          .catch(() => '')) === 'starferry/1',
      'exported service',
    )
    assert.equal((await fetch(url + '/')).status, 200)
    for (const path of ['/.env', '/relay.cjs', '/compose.yaml', '/bar.html', '/layer.html']) {
      assert.ok((await fetch(url + path)).status >= 400)
    }
    const issue = (token) =>
      fetch(url + '/v1/web-pass', { method: 'POST', headers: { Authorization: 'Bearer ' + token } })
    assert.equal((await issue('')).status, 403)
    assert.equal((await issue(saved.STAR_TOKEN)).status, 201)
  } finally {
    if (service.exitCode === null && service.signalCode === null) {
      const done = once(service, 'close')
      service.kill()
      await done
    }
  }
}
try {
  await go(p)
  const dialog = p.getByRole('dialog')
  const create = button(dialog, '保存私人部署包')
  const field = dialog.getByLabel('服务器域名')
  assert.ok(!(await create.isEnabled()))
  await field.fill('https://desk.example.net/unsafe')
  assert.ok(!(await create.isEnabled()))
  await field.fill('https://Desk.Example.NET/')
  assert.ok(await create.isEnabled())
  assert.equal(
    await dialog.getByRole('switch', { name: '回填到本机设置草稿' }).getAttribute('aria-checked'),
    'true',
  )
  assert.equal(
    await dialog.getByRole('switch', { name: '允许临时网页共享' }).getAttribute('aria-checked'),
    'false',
  )
  await screenshot(p, 'setup')
  await dialog.getByRole('switch', { name: '允许临时网页共享' }).click()
  await create.click()
  await dialog.getByText('部署包已保存').waitFor()
  assert.ok(existsSync(bundle))
  const files = unzipSync(readFileSync(bundle))
  const text = (name) => Buffer.from(files['starferry-server/' + name]).toString()
  const env = parseEnv(text('.env'))
  assert.equal(env.STAR_DOMAIN, 'desk.example.net')
  assert.equal(env.STAR_WEB_HOST, '1')
  assert.equal(env.STAR_TOKEN.length, 64)
  assert.ok(!text('启动说明.txt').includes(env.STAR_TOKEN))
  assert.ok(text('.dockerignore').startsWith('**') && !text('.dockerignore').includes('!.env'))
  for (const file of ['Dockerfile', 'Caddyfile', 'compose.yaml', '.dockerignore'])
    assert.equal(text(file), readFileSync('deploy/' + file, 'utf8'))
  assert.ok(Object.keys(files).every((s) => s.startsWith('starferry-server/') && !s.includes('..')))
  const draft = await config(p)
  assert.ok(!draft.relay && !draft.token)
  await click(dialog, '返回网络设置')
  assert.equal(
    await p.getByPlaceholder('https://relay.example.com').inputValue(),
    'https://desk.example.net',
  )
  assert.ok((await p.getByPlaceholder('至少 32 位随机密钥').inputValue()) === env.STAR_TOKEN)
  await click(p, '保存设置')
  await eventually(async () => !!(await config(p)).token, 'save network')
  assert.ok(!readFileSync(join(dir, 'client.bin')).includes(env.STAR_TOKEN))
  await host.close()
  await standalone(files, env)
  host = await desktop('setup-restart', errors, dir)
  const page = host.page
  assert.ok((await config(page)).token === env.STAR_TOKEN)
  await go(page)
  assert.equal(
    await page.getByRole('switch', { name: '回填到本机设置草稿' }).getAttribute('aria-checked'),
    'false',
  )
  await page.getByLabel('服务器域名').fill('another.example.net')
  await click(page, '保存私人部署包')
  await page
    .getByText(/文件已存在/)
    .first()
    .waitFor()
  assert.ok(
    parseEnv(Buffer.from(unzipSync(readFileSync(bundle))['starferry-server/.env']).toString())
      .STAR_TOKEN === env.STAR_TOKEN,
  )
  unlinkSync(bundle)
  await click(page, '保存私人部署包')
  await click(page, '返回网络设置')
  assert.ok((await page.getByPlaceholder('至少 32 位随机密钥').inputValue()) === env.STAR_TOKEN)
  assert.equal(
    await page.getByPlaceholder('https://relay.example.com').inputValue(),
    'https://desk.example.net',
  )
  await click(page, '远程连接')
  await startServer(page)
  unlinkSync(bundle)
  assert.ok(
    await page.evaluate(async () =>
      window.star.setupServer('desk.example.net', false).then(
        () => false,
        () => true,
      ),
    ),
  )
  assert.ok(!existsSync(bundle))
  assert.deepEqual(errors, [])
  const report = {
    state: 'passed',
    at: new Date(),
    entries: Object.keys(files).length,
    approved: 201,
    rejected: 403,
    standalone: 'loopback',
    draft: true,
    encryptedRestart: true,
    noOverwrite: true,
    activeBlocked: true,
  }
  console.log(report)
  writeFileSync('test-results/setup.json', JSON.stringify(report, null, 2))
} finally {
  if (existsSync(bundle)) unlinkSync(bundle)
  await host.close()
}
