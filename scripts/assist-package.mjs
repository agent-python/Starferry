import { readFileSync, writeFileSync, realpathSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { zipSync } from 'fflate'

const read = (file) => readFileSync(file)
const hash = (b) => createHash('sha256').update(b).digest('hex')
const build = resolve('build')
import { release } from './release-path.mjs'
const version = JSON.parse(read('package.json')).version
const appName = '星渡轻协助'
const preview = '其他平台预览'
export const targets = [
  { name: 'Windows-x64', os: 'windows', arch: 'amd64' },
  { name: 'macOS-AppleSilicon', os: 'darwin', arch: 'arm64' },
  { name: 'macOS-Intel', os: 'darwin', arch: 'amd64' },
  { name: 'Linux-x64', os: 'linux', arch: 'amd64' },
  { name: 'Linux-arm64', os: 'linux', arch: 'arm64' },
]
const mode = (n) => ({ os: 3, attrs: (n * 65536) >>> 0 })
export function assistPaths({ name, os, arch }) {
  const windows = os === 'windows',
    mac = os === 'darwin'
  const file = 'assist-' + os + '-' + arch + (windows ? '.exe' : '')
  const archive = (windows ? '' : preview + '/') + 'Starferry-Assist-' + name + '-' + version + '.zip'
  const folder = appName + '/'
  const main =
    folder +
    (windows
      ? appName + '.exe'
      : mac
        ? appName + '.app/Contents/MacOS/starferry-assist'
        : 'starferry-assist')
  return { file, archive, main, folder, mac, windows }
}
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDisplayName</key><string>星渡轻协助</string>
<key>CFBundleName</key><string>星渡轻协助</string>
<key>CFBundleExecutable</key><string>starferry-assist</string>
<key>CFBundleIdentifier</key><string>com.starferry.assist</string>
<key>CFBundleIconFile</key><string>Assist</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`
function icns() {
  const png = read('build/web/star-512.png')
  const header = Buffer.alloc(16)
  header.write('icns', 0)
  header.writeUInt32BE(16 + png.length, 4)
  header.write('ic09', 8)
  header.writeUInt32BE(8 + png.length, 12)
  return Buffer.concat([header, png])
}
export function packageAssist() {
  const meta = JSON.parse(read(join(build, 'assist-meta.json')))
  assert.equal(
    meta.web,
    hash(read('build/web/index.html')),
    'Rebuild lightweight hosts for the current client',
  )
  const notice = Buffer.concat([
    read(join(build, 'assist-licenses.txt')),
    Buffer.from('\n\n'),
    read(join(release, '星渡远程', 'THIRD_PARTY_NOTICES.txt')),
  ])
  const docs = read('docs/轻协助.md')
  for (const sub of [appName, preview]) {
    const dir = join(release, sub)
    mkdirSync(dir, { recursive: true })
    assert.equal(realpathSync(dir), dir)
  }
  const results = []
  for (const target of targets) {
    const { file, archive, folder, main, mac, windows } = assistPaths(target)
    const contents = read(join(build, file))
    assert.equal(meta.digests[file], hash(contents), 'Host binary changed')
    const entries = {
      [main]: [contents, mode(0o100755)],
      [folder + '使用说明.txt']: [docs, mode(0o100644)],
      [folder + 'THIRD_PARTY_NOTICES.txt']: [notice, mode(0o100644)],
    }
    if (mac) {
      const root = folder + appName + '.app/Contents/'
      entries[root + 'Info.plist'] = [Buffer.from(plist), mode(0o100644)]
      entries[root + 'Resources/Assist.icns'] = [icns(), mode(0o100644)]
    }
    if (windows) {
      for (const [path, [bytes]] of Object.entries(entries)) {
        const output = join(release, path)
        writeFileSync(output, bytes)
        results.push(output)
      }
    }
    const packed = zipSync(entries, { level: 6 })
    const dest = join(release, archive)
    writeFileSync(dest, packed)
    results.push(dest)
    console.log(archive, (packed.length / 1048576).toFixed(2) + ' MiB')
  }
  return results
}
