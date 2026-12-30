import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { resolve, join } from 'node:path'

const cwd = resolve('native/linux'),
  go = process.env.STAR_GO || 'go'
const run = (args, env = {}) =>
  execFileSync(go, args, {
    cwd,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', ...env },
  })
const output = (args) => execFileSync(go, args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
run(['mod', 'download'])
run(['mod', 'verify'])
run(['test', '-count=1', '-mod=readonly', '.'])
run(['vet', '-mod=readonly', '.'])
for (const arch of ['arm64', 'amd64']) {
  const env = { GOOS: 'linux', GOARCH: arch }
  const dir = resolve('build/native/linux-' + (arch === 'arm64' ? 'arm64' : 'x64'))
  mkdirSync(dir, { recursive: true })
  assert.equal(realpathSync(dir), dir)
  const bin = join(dir, 'StarInput')
  run(['vet', '-mod=readonly', '.'], env)
  const flags = ['-mod=readonly', '-trimpath', '-buildvcs=false', '-ldflags', '-s -w']
  run(['build', ...flags, '-o', bin, '.'], env)
  if (process.argv.includes('--fixture'))
    run(['test', '-c', ...flags, '-o', join(dir, 'InputCheck'), '.'], env)
  const data = readFileSync(bin)
  assert.equal(data.subarray(0, 5).toString('hex'), '7f454c4602')
  assert.equal(data.readUInt16LE(18), arch === 'arm64' ? 183 : 62)
  console.log('StarInput Linux ' + arch + ' ' + (data.length / 1048576).toFixed(2) + ' MiB')
}
const parts = []
const add = (name, dir) => parts.push(name + '\n' + readFileSync(join(dir, 'LICENSE'), 'utf8'))
const goroot = output(['env', 'GOROOT'])
add('Go ' + output(['env', 'GOVERSION']), goroot)
for (const module of [
  'github.com/ebitengine/purego',
  'github.com/godbus/dbus/v5',
  'golang.org/x/sys',
]) {
  add(
    module + ' ' + output(['list', '-m', '-f', '{{.Version}}', module]),
    output(['list', '-m', '-f', '{{.Dir}}', module]),
  )
}
for (const lib of ['sys', 'text', 'crypto']) {
  try {
    add('Go vendor · golang.org/x/' + lib, join(goroot, 'src/vendor/golang.org/x', lib))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
writeFileSync('build/native/linux-notice.txt', parts.join('\n\n' + '='.repeat(72) + '\n\n'))
