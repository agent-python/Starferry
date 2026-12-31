import { makeScratch } from './scratch.mjs'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
  realpathSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { NtExecutable, NtExecutableResource, Resource, Data } from 'resedit'
import { strict as assert } from 'node:assert'

const go = process.env.STAR_GO || 'go'
const own = resolve('portable')
const build = resolve('build')
const root = resolve('.scratch')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const test = process.argv.includes('--test')
const all = process.argv.includes('--all')
for (const folder of [build, root]) mkdirSync(folder, { recursive: true })
assert.equal(realpathSync(root), root)
const scratch = makeScratch('assist-build')
const site = join(scratch, 'site')
mkdirSync(join(site, 'assets'), { recursive: true })
for (const name of readdirSync(own)) {
  if (/^[a-z0-9_]+\.go$|^go\.(mod|sum)$/.test(name)) copyFileSync(join(own, name), join(scratch, name))
}
for (const path of readdirSync(join(build, 'web'), { recursive: true })) {
  const file = path.replaceAll('\\', '/')
  if (
    !/^(?:index\.html|screen\.(?:html|js)|star(?:-\d+)?\.(?:webmanifest|svg|png)|assets\/[\w-]+\.(?:js|css|svg|png|woff2))$/.test(
      file,
    )
  )
    continue
  copyFileSync(join(build, 'web', path), join(site, path))
}
const run = (args, env = {}) =>
  execFileSync(go, args, {
    cwd: scratch,
    env: { ...process.env, CGO_ENABLED: '0', ...env },
    windowsHide: true,
    stdio: 'inherit',
  })
const output = (args) =>
  execFileSync(go, args, { cwd: scratch, encoding: 'utf8', windowsHide: true }).trim()
run(['mod', 'download'])
run(['mod', 'verify'])
run(['test', '-mod=readonly', './...'])
run(['vet', '-mod=readonly', './...'])
function icon(file) {
  const exe = NtExecutable.from(readFileSync(file))
  const resources = NtExecutableResource.from(exe)
  const icon = Data.IconFile.from(readFileSync('build/star.ico'))
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    1,
    1033,
    icon.icons.map((i) => i.data),
  )
  const info = Resource.VersionInfo.createEmpty()
  info.setFileVersion(...pkg.version.split('.').map(Number), 0, 1033)
  info.setProductVersion(...pkg.version.split('.').map(Number), 0, 1033)
  info.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      FileDescription: '星渡轻协助',
      ProductName: '星渡轻协助',
      CompanyName: 'Starferry',
      InternalName: 'starferry-assist',
      OriginalFilename: '星渡轻协助.exe',
    },
  )
  info.outputToResourceEntries(resources.entries)
  resources.outputResource(exe)
  writeFileSync(file, Buffer.from(exe.generate()))
}
if (!test) {
  const goroot = output(['env', 'GOROOT'])
  const license = (dir) => readFileSync(join(dir, 'LICENSE'), 'utf8')
  const version = output(['env', 'GOVERSION'])
  const messages = ['Go ' + version + '\n' + license(goroot)]
  for (const lib of ['github.com/gorilla/websocket', 'golang.org/x/sys']) {
    const dir = output(['list', '-m', '-f', '{{.Dir}}', lib])
    messages.push(lib + ' ' + output(['list', '-m', '-f', '{{.Version}}', lib]) + '\n' + license(dir))
  }
  for (const lib of ['net', 'crypto', 'sys', 'text']) {
    const path = join(goroot, 'src', 'vendor', 'golang.org', 'x', lib)
    try {
      messages.push('Go vendor · golang.org/x/' + lib + '\n' + license(path))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  writeFileSync(join(build, 'assist-licenses.txt'), messages.join('\n\n' + '='.repeat(72) + '\n\n'))
}
const targets = test
  ? ['windows-amd64']
  : all
    ? ['windows-amd64', 'darwin-arm64', 'darwin-amd64', 'linux-amd64', 'linux-arm64']
    : ['windows-amd64']
const digests = {}
for (const target of targets) {
  const [os, arch] = target.split('-')
  const name = 'assist-' + (test ? 'test' : target) + (os === 'windows' ? '.exe' : '')
  const file = join(build, name)
  const args = [
    'build',
    '-mod=readonly',
    '-trimpath',
    '-buildvcs=false',
    '-ldflags',
    '-s -w' + (os === 'windows' && !test ? ' -H=windowsgui' : ''),
  ]
  if (test) args.push('-tags=exerciser')
  run([...args, '-o', file, '.'], { GOOS: os, GOARCH: arch })
  if (os === 'windows') icon(file)
  if (!test && os === 'windows')
    execFileSync(file, ['--verify-package'], { timeout: 15000, windowsHide: true })
  digests[name] = createHash('sha256').update(readFileSync(file)).digest('hex')
  console.log(name, (statSync(file).size / 1048576).toFixed(2) + ' MiB')
}
if (!test)
  writeFileSync(
    join(build, 'assist-meta.json'),
    JSON.stringify(
      {
        web: createHash('sha256')
          .update(readFileSync(join(site, 'index.html')))
          .digest('hex'),
        digests,
      },
      null,
      2,
    ),
  )
