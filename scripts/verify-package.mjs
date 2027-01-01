import { makeScratch } from './scratch.mjs'
import { assistPaths, targets } from './assist-package.mjs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve, sep } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, realpathSync, lstatSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { listPackage, extractFile } from '@electron/asar'
import { FuseState, FuseV1Options as Fuse, getCurrentFuseWire } from '@electron/fuses'
import { projectFiles } from './source.mjs'
import { relayAsset } from './setup-kit.mjs'
import { pocketName, privateName, checkContents } from './pocket-package.mjs'
import { loadPrivate } from './private-package.mjs'
import { handbook, hosting } from './handbook.mjs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const root = realpathSync('.')
import { release } from './release-path.mjs'
const tempRoot = join(root, '.scratch')
mkdirSync(tempRoot, { recursive: true })
assert.equal(realpathSync(tempRoot), tempRoot)
const fresh = makeScratch('verify-archive')
const verified = {}
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
const paths = readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8').trimEnd().split(/\r?\n/)
const good = (path) =>
  path &&
  !path.startsWith('/') &&
  !/[:\\\x00-\x1f]|(?:^|\/)(?:\.{1,2}|\.env|node_modules|\.scratch|\.git|test-results)(?:\/|$)|\.(?:key|pem|pfx|p12|log)$/i.test(
    path,
  )
for (const line of paths) {
  const [, expected, name] = line.match(/^([a-f0-9]{64})  (.+)$/) || []
  assert.ok(good(name), 'Invalid checksum path')
  const full = join(release, name)
  assert.equal(realpathSync(full), full)
  assert.ok(lstatSync(full).isFile())
  assert.equal(hash(readFileSync(full)), expected, 'Checksum mismatch for ' + name)
  assert.ok(!Object.hasOwn(verified, name), 'Duplicate checksum path')
  verified[name] = expected
}
const bundles = []
if (verified[pocketName]) {
  const details = checkContents(join(release, pocketName))
  assert.equal(details.sha256, verified[pocketName])
  bundles.push({ file: pocketName, entries: details.components, digest: details.sha256 })
  console.log('Android client and embedded site are consistent')
}
if (verified[privateName]) {
  const details = checkContents(
    join(release, privateName),
    loadPrivate(resolve(process.env.STAR_ANDROID_TOOLS || '.scratch/android-lab')).parts,
  )
  assert.equal(details.sha256, verified[privateName])
  bundles.push({ file: privateName, entries: details.components, digest: details.sha256 })
  console.log('Android private client, native libraries and embedded site are consistent')
}
for (const [type, dir] of [
  ['Windows-x64', pkg.productName],
  ['Relay', '信令服务'],
  ['Source', 'starferry'],
]) {
  const file = 'Starferry-' + type + '-' + pkg.version + '.zip'
  assert.ok(verified[file], 'Missing checksum for ' + file)
  const data = unzipSync(readFileSync(join(release, file)))
  const names = Object.keys(data).sort()
  const lower = names.map((n) => n.toLowerCase())
  assert.equal(new Set(lower).size, names.length)
  const base = dir + '/'
  if (type === 'Source')
    assert.deepEqual(
      names,
      projectFiles().map((f) => base + f),
    )
  for (const name of names) {
    assert.ok(name.startsWith(base) && good(name), 'Unexpected zip entry ' + name)
    const relative = name.slice(base.length)
    const target = type === 'Source' ? join(root, relative) : join(release, name)
    assert.equal(realpathSync(target), target)
    assert.equal(hash(data[name]), hash(readFileSync(target)), 'Archive mismatch ' + name)
    if (type === 'Windows-x64') {
      const dest = resolve(fresh, name)
      assert.ok(dest.startsWith(fresh + sep))
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data[name], { flag: 'wx' })
    }
  }
  if (type === 'Windows-x64') {
    for (const need of [
      '星渡远程.exe',
      'resources/app.asar',
      'resources/native/StarInput.exe',
      'resources/native/StarPair.exe',
      'resources/native/StarMobile.exe',
      'resources/native/Network-NOTICES.txt',
      'locales/zh-CN.pak',
      '快速开始.txt',
      handbook,
      'THIRD_PARTY_NOTICES.txt',
    ])
      assert.ok(data[base + need], need)
    assert.equal(hash(data[base + handbook]), verified[handbook])
    for (const file of [pocketName, privateName]) {
      const installer = data[base + '安卓手机/' + file]
      if (verified[file]) assert.equal(hash(installer), verified[file])
      else assert.equal(installer, undefined)
    }
  }
  if (type === 'Relay') {
    for (const need of [
      'relay.cjs',
      'web/index.html',
      'web/screen.js',
      'web/screen.html',
      'Dockerfile',
      'compose.yaml',
      'Caddyfile',
      'example.env',
      '.dockerignore',
      hosting,
    ])
      assert.ok(data[base + need], need)
    assert.equal(hash(data[base + hosting]), verified[hosting])
    const index = Buffer.from(data[base + 'web/index.html']).toString('utf8')
    for (const match of index.matchAll(/\.\/assets\/([\w.-]+)/g))
      assert.ok(data[base + 'web/assets/' + match[1]])
    assert.ok(!names.some((n) => /bar\.html|layer\.html|client\.bin|\.exe$/i.test(n)))
  }
  bundles.push({ file, entries: names.length, digest: verified[file] })
  console.log(file, names.length, 'files matched')
}
if (Object.keys(verified).some((name) => name.includes('Starferry-Assist-'))) {
  for (const target of targets) {
    const { file, archive, main, folder, mac, windows } = assistPaths(target)
    assert.ok(verified[archive])
    const zip = readFileSync(join(release, archive))
    const entries = unzipSync(zip)
    assert.equal(Object.keys(entries).length, mac ? 5 : 3)
    for (const name of Object.keys(entries)) assert.ok(name.startsWith(folder) && good(name))
    const exe = Buffer.from(entries[main])
    assert.equal(hash(exe), hash(readFileSync(join('build', file))))
    assert.ok(!exe.includes(Buffer.from('assist test failed')))
    assert.deepEqual(Buffer.from(entries[folder + '使用说明.txt']), readFileSync('docs/轻协助.md'))
    const notice = Buffer.from(entries[folder + 'THIRD_PARTY_NOTICES.txt']).toString('utf8')
    assert.ok(
      notice.includes('github.com/gorilla/websocket') &&
        notice.includes('golang.org/x/sys') &&
        notice.includes('react-dom'),
    )
    const end = zip.lastIndexOf(Buffer.from('504b0506', 'hex'))
    assert.ok(end > 0)
    const first = zip.readUInt32LE(end + 16)
    assert.equal(zip.readUInt32LE(first), 0x02014b50)
    assert.equal(
      zip.subarray(first + 46, first + 46 + zip.readUInt16LE(first + 28)).toString('utf8'),
      main,
    )
    assert.equal(zip.readUInt32LE(first + 38) >>> 16, 0o100755)
    if (windows) {
      assert.equal(exe.subarray(0, 2).toString('ascii'), 'MZ')
      assert.equal(exe.readUInt16LE(exe.readUInt32LE(60) + 4), 0x8664)
      const check = spawnSync(join(release, main), ['--verify-package'], {
        timeout: 12000,
        windowsHide: true,
      })
      assert.equal(check.status, 0, 'Lightweight startup failed')
    } else if (mac) {
      assert.equal(exe.readUInt32LE(0), 0xfeedfacf)
      assert.equal(exe.readUInt32LE(4), target.arch === 'arm64' ? 0x0100000c : 0x01000007)
      const root = folder + '星渡轻协助.app/Contents/'
      assert.match(
        Buffer.from(entries[root + 'Info.plist']).toString('utf8'),
        /<string>starferry-assist<\/string>/,
      )
      assert.equal(
        Buffer.from(entries[root + 'Resources/Assist.icns'])
          .subarray(0, 4)
          .toString('ascii'),
        'icns',
      )
    } else {
      assert.equal(exe.readUInt32BE(0), 0x7f454c46)
      assert.equal(exe.readUInt16LE(18), target.arch === 'arm64' ? 183 : 62)
    }
    bundles.push({ file: archive, entries: Object.keys(entries).length, digest: verified[archive] })
    console.log(target.name, 'architecture, executable mode, notices and contents verified')
  }
}
const app = join(fresh, pkg.productName)
const exe = join(app, pkg.productName + '.exe')
const archive = join(app, 'resources', 'app.asar')
for (const [binary, marker] of [
  ['StarPair.exe', 'starferry-pair/1'],
  ['StarMobile.exe', 'starferry-mobile/1'],
]) {
  const file = join(app, 'resources', 'native', binary)
  assert.equal(hash(readFileSync(file)), hash(readFileSync(join('build/native', binary))))
  const run = spawnSync(file, ['--verify-package'], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  })
  assert.equal(run.status, 0)
  assert.equal(run.stdout.trim(), marker)
}
const licenses = readFileSync(join(app, 'resources/native/Network-NOTICES.txt'), 'utf8')
for (const module of ['tailscale.com', 'github.com/pion/turn/v5', 'golang.zx2c4.com/wireguard'])
  assert.ok(licenses.includes(module))
const pathsInApp = listPackage(archive).map((p) => p.replaceAll('\\', '/'))
for (const path of [
  'desktop/main.cjs',
  'desktop/preload.cjs',
  'web/index.html',
  'web/screen.html',
  'web/screen.js',
  'web/bar.html',
  'web/layer.html',
  'web/assets/stream-audio.js',
  'star.png',
]) {
  assert.ok(pathsInApp.includes('/' + path), 'App resource missing ' + path)
}
assert.ok(!pathsInApp.some((p) => !good(p.slice(1))))
const phoneKit = JSON.parse(extractFile(archive, 'phone-kit.json').toString('utf8'))
const expected = {}
for (const [edition, name] of [
  ['standard', pocketName],
  ['private', privateName],
]) {
  if (verified[name])
    expected[edition] = { name, sha256: verified[name], bytes: lstatSync(join(release, name)).size }
}
assert.deepEqual(phoneKit, expected)
const setup = extractFile(archive, 'setup.zip')
assert.equal(hash(setup), hash(readFileSync('build/setup.zip')))
const template = unzipSync(setup)
const essentials = [
  'relay.cjs',
  'THIRD_PARTY_NOTICES.txt',
  'Dockerfile',
  'compose.yaml',
  'Caddyfile',
  '.dockerignore',
  '自托管说明.md',
]
for (const key of [
  ...essentials,
  'web/index.html',
  'web/screen.js',
  'web/screen.html',
  'web/star.webmanifest',
])
  assert.ok(template[key]?.length, key)
for (const [key, data] of Object.entries(template)) {
  assert.ok(
    good(key) &&
      (essentials.includes(key) || (key.startsWith('web/') && relayAsset.test(key.slice(4)))),
    key,
  )
  assert.equal(hash(data), hash(readFileSync(join(release, '信令服务', key))), key)
}
const main = extractFile(archive, 'desktop/main.cjs').toString('utf8')
assert.ok(!main.includes('STARFERRY_'), 'Unexpected test build')
assert.equal(hash(extractFile(archive, 'desktop/main.cjs')), hash(readFileSync('build/prod/main.cjs')))
const settings = await getCurrentFuseWire(exe)
for (const key of [
  Fuse.RunAsNode,
  Fuse.EnableNodeOptionsEnvironmentVariable,
  Fuse.EnableNodeCliInspectArguments,
  Fuse.GrantFileProtocolExtraPrivileges,
])
  assert.equal(settings[key], FuseState.DISABLE)
for (const key of [
  Fuse.EnableCookieEncryption,
  Fuse.EnableEmbeddedAsarIntegrityValidation,
  Fuse.OnlyLoadAppFromAsar,
])
  assert.equal(settings[key], FuseState.ENABLE)
const result = spawnSync(
  exe,
  ['--verify-package', '--verify-practice', '--user-data-dir=' + join(fresh, 'profile')],
  { encoding: 'utf8', windowsHide: true, timeout: 90000 },
)
assert.equal(result.status, 0, result.stderr || result.error?.message || 'Startup failed')
// If the desktop parser silently ignores a newer preview name, an ordinary
// startup check will see an empty kit and pass. Exercise each pinned edition
// against a same-size dummy in the disposable extraction only.
const checkedPhoneEditions = []
for (const [edition, { name, sha256 }] of Object.entries(expected)) {
  const local = join(app, '安卓手机', name)
  assert.ok(local.startsWith(fresh + sep))
  assert.equal(realpathSync(local), local)
  assert.equal(lstatSync(local).nlink, 1)
  const bytes = readFileSync(local)
  assert.equal(hash(bytes), sha256)
  try {
    writeFileSync(local, Buffer.alloc(bytes.length))
    const check = spawnSync(
      exe,
      ['--verify-package', '--user-data-dir=' + join(fresh, 'check-' + edition)],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
    )
    assert.equal(check.status, 22, 'Desktop must reject a modified ' + edition + ' APK')
    checkedPhoneEditions.push(edition)
  } finally {
    writeFileSync(local, bytes)
  }
}
mkdirSync('test-results', { recursive: true })
writeFileSync(
  'test-results/archive-verify.json',
  JSON.stringify(
    {
      state: 'passed',
      at: new Date(),
      version: pkg.version,
      files: paths.length,
      bundles,
      asarEntries: pathsInApp.length,
      fuses: true,
      extractedStartup: true,
      practiceMediaAndInput: true,
      checkedPhoneEditions,
    },
    null,
    2,
  ),
)
console.log(
  'SHA-256, ZIP round trip, production bundle, Electron fuses and startup from a clean extraction passed.',
)
