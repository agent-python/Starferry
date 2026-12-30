import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

// These components never use CGo, a background service or an installed VPN client.
// Keep test-only coordination servers out of every distribution build.
const flags =
  'ts_omit_logtail,ts_omit_ssh,ts_omit_portmapper,ts_omit_webclient,ts_omit_advertiseexitnode,ts_omit_advertiseroutes,ts_omit_useroutes,ts_omit_useexitnode,ts_omit_serve,ts_omit_clientupdate,ts_omit_drive,ts_omit_taildrop,ts_omit_capture,ts_omit_remoteconfig,ts_omit_captiveportal,ts_omit_wakeonlan,ts_omit_relayserver,ts_omit_appconnectors,ts_omit_outboundproxy'
const go = process.env.STAR_GO || 'go'
const here = resolve('build/native')
const check = process.argv.includes('--test')
const verifyOnly = process.argv.includes('--verify')
const platforms = {
  'win32-x64': ['windows', 'amd64', ''],
  'linux-x64': ['linux', 'amd64', 'linux-x64'],
  'linux-arm64': ['linux', 'arm64', 'linux-arm64'],
  'darwin-x64': ['darwin', 'amd64', 'mac-x64'],
  'darwin-arm64': ['darwin', 'arm64', 'mac-arm64'],
}
const current = process.platform + '-' + process.arch
const targets =
  process.argv
    .find((v) => v.startsWith('--targets='))
    ?.slice(10)
    .split(',') || (process.argv.includes('--all') ? Object.keys(platforms) : [current])
for (const name of targets) assert.ok(Object.hasOwn(platforms, name), 'Unsupported platform ' + name)
const components = [
  ['link', 'StarPair', 'starferry-pair/1', ''],
  ['mobile', 'StarMobile', 'starferry-mobile/1', flags],
]
const env = { ...process.env, CGO_ENABLED: '0', GOWORK: 'off', GOTOOLCHAIN: 'local', GOFLAGS: '' }
delete env.GOOS
delete env.GOARCH
const run = (cwd, args, cross = {}, capture = false) =>
  execFileSync(go, args, {
    cwd,
    env: { ...env, ...cross },
    windowsHide: true,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    timeout: 900000,
    maxBuffer: 24 * 1024 * 1024,
  })?.trim()
const output = (dir, cmd, target) => run(dir, cmd, target, true)
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const legalNames = /^(?:LICEN[SC]E|COPYING|NOTICE|PATENTS|AUTHORS)(?:\.(?:md|txt))?$/i
function addModule(list, title, folder) {
  if (list.has(title)) return
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isFile() && legalNames.test(e.name))
    .map((e) => e.name)
    .sort()
  assert.ok(
    files.some((f) => /^(?:LICEN[SC]E|COPYING)/i.test(f)),
    'No license found for ' + title,
  )
  list.set(
    title,
    files.map((f) => '[' + f + ']\n' + readFileSync(join(folder, f), 'utf8').trim()).join('\n\n'),
  )
}
mkdirSync(here, { recursive: true })
assert.equal(realpathSync(here), here)
if (!verifyOnly)
  for (const [name, , , tags] of components) {
    const dir = resolve('native', name)
    const opt = tags ? ['-tags=' + tags] : []
    console.log('Checking ' + name)
    run(dir, ['mod', 'verify'])
    run(dir, ['test', '-mod=readonly', '-timeout=55s', ...opt, './...'])
    run(dir, ['vet', '-mod=readonly', ...opt, './...'])
  }
if (check) process.exit(0)
for (const target of targets) {
  const [GOOS, GOARCH, folder] = platforms[target],
    cross = { GOOS, GOARCH }
  const destination = join(here, folder)
  mkdirSync(destination, { recursive: true })
  assert.equal(realpathSync(destination), destination)
  const notices = new Map()
  const root = output('.', ['env', 'GOROOT'])
  const goversion = output('.', ['env', 'GOVERSION'])
  addModule(notices, 'Go · ' + goversion, root)
  for (const library of ['crypto', 'net', 'sys', 'text']) {
    const path = join(root, 'src', 'vendor', 'golang.org', 'x', library)
    if (existsSync(join(path, 'LICENSE')))
      addModule(notices, 'Go vendor · golang.org/x/' + library, path)
  }
  const manifest = { target, goversion, digests: {} }
  for (const [name, title, version, tags] of components) {
    const dir = resolve('native', name)
    const opt = tags ? ['-tags=' + tags] : []
    const lines = output(
      dir,
      [
        'list',
        '-deps',
        '-mod=readonly',
        ...opt,
        '-f',
        '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Version}}|{{.Dir}}{{end}}{{end}}',
        '.',
      ],
      cross,
    ).split(/\r?\n/)
    for (const item of new Set(lines)) {
      if (!item) continue
      const [lib, v, base] = item.split('|')
      assert.ok(lib && v && base)
      addModule(notices, lib + ' ' + v, base)
    }
    const filename = title + (GOOS === 'windows' ? '.exe' : '')
    const file = join(destination, filename)
    if (!verifyOnly)
      run(
        dir,
        [
          'build',
          '-trimpath',
          '-mod=readonly',
          '-buildvcs=false',
          ...opt,
          '-ldflags',
          '-s -w -buildid=' + (GOOS === 'windows' ? ' -H=windowsgui' : ''),
          '-o',
          file,
          '.',
        ],
        cross,
      )
    const meta = output(dir, ['version', '-m', file])
    assert.ok(
      meta.includes('GOOS=' + GOOS) &&
        meta.includes('GOARCH=' + GOARCH) &&
        meta.includes('CGO_ENABLED=0'),
    )
    assert.ok(!meta.includes('mobilelab') && !meta.includes('testcontrol'))
    if (tags) assert.ok(meta.includes('ts_omit_ssh') && meta.includes('ts_omit_advertiseroutes'))
    if (current === target) {
      const value = execFileSync(file, ['--verify-package'], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      }).trim()
      assert.equal(value, version)
    }
    manifest.digests[filename] = hash(file)
    console.log(target, filename, (statSync(file).size / 1048576).toFixed(2) + ' MiB')
  }
  const license = join(destination, 'Network-NOTICES.txt')
  const data =
    Array.from(notices.keys())
      .sort()
      .map((k) => k + '\n\n' + notices.get(k))
      .join('\n\n' + '='.repeat(72) + '\n\n') + '\n'
  if (!verifyOnly) writeFileSync(license, data)
  assert.equal(readFileSync(license, 'utf8'), data)
  manifest.digests['Network-NOTICES.txt'] = hash(license)
  const index = join(destination, 'network-build.json')
  if (!verifyOnly) writeFileSync(index, JSON.stringify(manifest, null, 2))
  assert.deepEqual(JSON.parse(readFileSync(index, 'utf8')), manifest)
}
