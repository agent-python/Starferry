// Package integration check. Replace Electron with an in-memory user choice and never start an installer.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { release, version } from './release-path.mjs'
const root = mkdtempSync(resolve('.scratch/flow-'))
const entry = join(root, 'companion.cjs')
const tmp = globalThis.fetch
const url = 'https://starferry.bruceai.cn'
const msi = 'Starferry-Windows-x64-' + version + '.msi'
const feed = readFileSync(join(release, 'updates-v2.json'))
const calls = [],
  alerts = []
const tasks = new Map()
const timer = (fn, ms) => {
  tasks.set(ms, fn)
  return { unref() {} }
}
let quits = 0,
  opened = 0,
  asked = 0,
  agree = false,
  bad = false,
  changed = false,
  ready = true,
  previous = '1.5.4'
const sum = (buf) => createHash('sha256').update(buf).digest('hex')
const digest = sum(readFileSync(join(release, msi)))
const api = {
  app: {
    getVersion: () => previous,
    getPath: () => root,
    isPackaged: true,
    getLoginItemSettings: () => ({ openAtLogin: false }),
    quit() {
      quits++
    },
  },
  BrowserWindow: { getFocusedWindow: () => ({}) },
  Notification: class {
    static isSupported() {
      return true
    }
    constructor(options) {
      this.options = options
    }
    on() {}
    show() {
      alerts.push(this.options.title)
    }
  },
  dialog: {
    showMessageBox: async (w, v) => {
      assert.equal(v.defaultId, 0)
      assert(v.message.includes(version))
      asked++
      return { response: agree ? 1 : 0 }
    },
  },
  shell: {
    openPath: async (path) => {
      assert(path.startsWith(root) && path.endsWith(msi))
      assert.equal(sum(readFileSync(path)), digest)
      assert.match(readFileSync(path + ':Zone.Identifier', 'utf8'), /ZoneId=3/)
      opened++
      return ''
    },
  },
}
try {
  globalThis.starMockAPI = api
  await build({
    entryPoints: ['src/desktop/companion.ts'],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile: entry,
    plugins: [
      {
        name: 'test-double',
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: 'api', namespace: 'fixture' }))
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'module.exports = globalThis.starMockAPI',
          }))
        },
      },
    ],
  })
  globalThis.fetch = async (req, options) => {
    assert.equal(options.redirect, 'error')
    calls.push(req)
    if (req === url + '/updates-v2.json') return new Response(changed ? '{}' : feed)
    assert.equal(req, url + '/packages/v' + version + '/' + msi)
    if (bad) return new Response('incomplete')
    return new Response(Readable.toWeb(createReadStream(join(release, msi))))
  }
  const { companion } = createRequire(import.meta.url)(entry)
  const { request } = companion(
    () => ready,
    () => [],
  )
  const check = () => request({ type: 'check' })
  const install = () => request({ type: 'install', version })
  const status = await request({ type: 'status' })
  assert.equal(status.origin, url)
  assert.equal(status.auto, true)
  await assert.rejects(install)
  assert((await check()).newer)
  assert.equal(calls.length, 1)
  const timeout = globalThis.setTimeout,
    interval = globalThis.setInterval
  try {
    globalThis.setTimeout = globalThis.setInterval = timer
    companion(
      () => true,
      () => [],
    ).start()
  } finally {
    globalThis.setTimeout = timeout
    globalThis.setInterval = interval
  }
  assert.equal(tasks.size, 2)
  await tasks.get(30000)()
  await tasks.get(86400000)()
  assert.equal(alerts.length, 1)
  assert(alerts[0].includes(version))
  assert.equal(calls.length, 3)
  assert(calls.every((s) => s.endsWith('updates-v2.json')))
  assert.equal(opened + quits + asked, 0)
  ready = false
  await assert.rejects(install)
  ready = true
  changed = true
  await assert.rejects(install)
  changed = false
  assert.equal(opened + quits + asked, 0)
  assert((await check()).installerBytes)
  bad = true
  await assert.rejects(install)
  bad = false
  assert.equal(opened + quits + asked, 0)
  assert.match((await install()).message, /取消/)
  assert.equal(asked, 1)
  assert.equal(opened + quits, 0)
  assert.equal(readdirSync(root).filter((k) => k.startsWith('update-msi-')).length, 0)
  agree = true
  await install()
  assert.equal(asked, 2)
  assert.equal(opened, 1)
  assert.equal(quits, 1)
  previous = version
  assert(!(await check()).newer)
  await assert.rejects(install)
  previous = '99.0.0'
  assert(!(await check()).newer)
  await assert.rejects(install)
  const state = await request({ type: 'source', origin: url, auto: false })
  assert.equal(state.auto, false)
  assert.equal(
    (
      await companion(
        () => true,
        () => [],
      ).request({ type: 'status' })
    ).auto,
    false,
  )
  console.log(
    'MSI flow passed: active connections, signature recheck, incomplete download, cancellation, approved OS handoff (mocked), zone, opt-out and downgrade prevention',
  )
} finally {
  globalThis.fetch = tmp
  delete globalThis.starMockAPI
  rmSync(root, { recursive: true, force: true })
}
