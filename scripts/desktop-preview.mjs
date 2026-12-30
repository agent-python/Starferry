import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { resolve, relative, join } from 'node:path'
import { getRawHeader, extractFile } from '@electron/asar'
import {
  FuseVersion,
  FuseV1Options as Fuse,
  flipFuses,
  getCurrentFuseWire,
  FuseState,
} from '@electron/fuses'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const systems = {
  'linux-x64': 'Linux-x64',
  'linux-arm64': 'Linux-arm64',
  'darwin-arm64': 'macOS-AppleSilicon',
  'darwin-x64': 'macOS-Intel',
}
const selections =
  process.argv
    .find((v) => v.startsWith('--targets='))
    ?.slice(10)
    .split(',') || Object.keys(systems)
const phase = process.argv.find((v) => v.startsWith('--phase='))?.slice(8) || 'prepare'
assert.ok(['prepare', 'finish', 'verify'].includes(phase))
import { release } from './release-path.mjs'
const archive = resolve(release, pkg.productName, 'resources/app.asar')
const sha = (data) => createHash('sha256').update(data).digest('hex')
assert.equal(sha(extractFile(archive, 'desktop/main.cjs')), sha(readFileSync('build/prod/main.cjs')))
const integrity = sha(getRawHeader(archive).headerString)
const version = pkg.devDependencies.electron
assert.match(version, /^\d+\.\d+\.\d+$/)
const checksums = JSON.parse(readFileSync('node_modules/electron/checksums.json', 'utf8'))
const sumfile = resolve(release, 'SHA256SUMS.txt')
const results = []
for (const target of selections) {
  assert.ok(Object.hasOwn(systems, target))
  const darwin = target.startsWith('darwin')
  const vendor = 'electron-v' + version + '-' + target + '.zip'
  const lab = resolve(process.env.STAR_RUNTIME_DIR || '.scratch/electron-lab')
  const runtime = join(lab, vendor)
  const folder = resolve('build/preview', target)
  mkdirSync(folder, { recursive: true })
  assert.equal(realpathSync(folder), folder)
  const engine = join(folder, 'engine')
  const name = 'Starferry-Desktop-' + systems[target] + '-' + pkg.version + '.zip'
  const output = resolve(release, '其他平台预览', name)
  const args = {
    runtime,
    folder,
    archive,
    target,
    output,
    integrity,
    version: pkg.version,
    darwin,
    sha: sha(readFileSync(archive)),
  }
  const task = (action) => {
    const result = spawnSync(
      process.env.STAR_PYTHON || 'python',
      ['scripts/preview_archive.py', action],
      {
        windowsHide: true,
        input: JSON.stringify(args),
        encoding: 'utf8',
        env: { ...process.env, PYTHONUTF8: '1' },
        timeout: 240000,
      },
    )
    if (result.stdout) console.log(result.stdout.trim())
    if (result.status !== 0) throw Error(result.stderr || String(result.error))
  }
  const fuses = {
    version: FuseVersion.V1,
    [Fuse.RunAsNode]: false,
    [Fuse.EnableCookieEncryption]: true,
    [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
    [Fuse.EnableNodeCliInspectArguments]: false,
    [Fuse.EnableEmbeddedAsarIntegrityValidation]: darwin,
    [Fuse.OnlyLoadAppFromAsar]: true,
    [Fuse.GrantFileProtocolExtraPrivileges]: false,
  }
  async function checkWire() {
    const wire = await getCurrentFuseWire(engine)
    for (const [k, v] of Object.entries(fuses))
      if (k !== 'version') assert.equal(wire[k], v ? FuseState.ENABLE : FuseState.DISABLE, 'Fuse ' + k)
  }
  if (phase === 'prepare') {
    assert.ok(existsSync(runtime), 'Place official ' + vendor + ' in ' + lab)
    assert.equal(sha(readFileSync(runtime)), checksums[vendor], 'Electron archive mismatch')
    task('engine')
    await flipFuses(engine, fuses)
    await checkWire()
    task('build')
    if (darwin) {
      console.log('Awaiting signed bundle for ' + target)
      continue
    }
  }
  if (phase === 'finish' && darwin) task('finish')
  task('check')
  await checkWire()
  const digest = sha(readFileSync(output))
  const file = relative(release, output).replaceAll('\\', '/')
  results.push({ target, file, digest })
  console.log(systems[target] + ' · verified archive, platform, runtime and ASAR')
}
if (process.argv.includes('--publish')) {
  const current = readFileSync(sumfile, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter((row) => !results.some((r) => row.endsWith('  ' + r.file)))
  for (const { digest, file } of results) current.push(digest + '  ' + file)
  writeFileSync(sumfile, current.join('\n') + '\n')
}
writeFileSync(
  'test-results/preview-' + phase + '.json',
  JSON.stringify({ state: 'passed', at: new Date(), results }, null, 2),
)
