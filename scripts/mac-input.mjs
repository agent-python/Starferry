import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { resolve, join } from 'node:path'

const cwd = resolve('native/mac'),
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
  const env = { GOOS: 'darwin', GOARCH: arch }
  const dir = resolve('build/native/mac-' + (arch === 'arm64' ? 'arm64' : 'x64'))
  mkdirSync(dir, { recursive: true })
  assert.equal(realpathSync(dir), dir)
  const bin = join(dir, 'StarInput')
  run(['vet', '-mod=readonly', '.'], env)
  run(
    ['build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-ldflags', '-s -w', '-o', bin, '.'],
    env,
  )
  const data = readFileSync(bin)
  assert.equal(data.readUInt32LE(0), 0xfeedfacf)
  assert.equal(data.readUInt32LE(4), arch === 'arm64' ? 0x100000c : 0x1000007)
  console.log('StarInput macOS ' + arch + ' ' + (data.length / 1048576).toFixed(2) + ' MiB')
}
const purego = 'github.com/ebitengine/purego'
const parts = []
const add = (name, dir) => parts.push(name + '\n' + readFileSync(join(dir, 'LICENSE'), 'utf8'))
const goroot = output(['env', 'GOROOT'])
add('Go ' + output(['env', 'GOVERSION']), goroot)
add(
  purego + ' ' + output(['list', '-m', '-f', '{{.Version}}', purego]),
  output(['list', '-m', '-f', '{{.Dir}}', purego]),
)
for (const lib of ['sys', 'text', 'crypto']) {
  try {
    add('Go vendor · golang.org/x/' + lib, join(goroot, 'src/vendor/golang.org/x', lib))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
writeFileSync('build/native/mac-notice.txt', parts.join('\n\n' + '='.repeat(72) + '\n\n'))
