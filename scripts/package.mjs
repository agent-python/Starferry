import { makeScratch } from './scratch.mjs'
import { packageAssist } from './assist-package.mjs'
import { pocketName, privateName, checkContents } from './pocket-package.mjs'
import { loadPrivate } from './private-package.mjs'
import { createPackage, getRawHeader } from '@electron/asar'
import {
  FuseVersion,
  FuseV1Options as Fuse,
  flipFuses,
  getCurrentFuseWire,
  FuseState,
} from '@electron/fuses'
import { NtExecutable, NtExecutableResource, Data, Resource } from 'resedit'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
  lstatSync,
  unlinkSync,
  realpathSync,
} from 'node:fs'
import { dirname, join, resolve, relative, basename } from 'node:path'
import { zipSync } from 'fflate'
import electron from 'electron'
import { buildManual, handbook, hosting } from './handbook.mjs'
import { sourceZip } from './source.mjs'
import { notices, relayAsset } from './setup-kit.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('The package target is Windows x64.')
const root = realpathSync(process.cwd())
const app = JSON.parse(readFileSync('package.json', 'utf8'))
const title = app.productName
const bin = dirname(electron)
const version = app.version
import { release } from './release-path.mjs'
const output = join(release, title)
const run = join(output, title + '.exe')
const service = join(release, '信令服务')
const resources = join(output, 'resources')
const archive = join(resources, 'app.asar')
mkdirSync('.scratch', { recursive: true })
const temp = makeScratch('package')
const contents = join(temp, 'app')
for (const folder of [output, resources, service, contents, join(output, 'locales')])
  mkdirSync(folder, { recursive: true })
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const networkFiles = ['StarPair.exe', 'StarMobile.exe', 'Network-NOTICES.txt']
const networkPaths = networkFiles.map((file) => join(resources, 'native', file))
const appFiles = [
  ...networkPaths,
  run,
  archive,
  join(resources, 'native', 'StarInput.exe'),
  join(output, 'THIRD_PARTY_NOTICES.txt'),
]
const relayFiles = [join(service, 'relay.cjs'), join(service, 'THIRD_PARTY_NOTICES.txt')]
for (const folder of [release, output, service, resources]) {
  if (realpathSync(folder) !== join(root, relative(root, folder)))
    throw Error('Release directory must not be a link')
}
if (readFileSync('build/prod/main.cjs', 'utf8').includes('STARFERRY_'))
  throw Error('Production build contains test environment keys')
const versionInfo = {
  name: app.name,
  version,
  productName: title,
  main: 'desktop/main.cjs',
  description: app.description,
}
writeFileSync(join(contents, 'package.json'), JSON.stringify(versionInfo))
mkdirSync(join(contents, 'desktop'), { recursive: true })
for (const file of ['main', 'preload', 'bar-preload', 'layer-preload'])
  copyFileSync(join('build/prod', file + '.cjs'), join(contents, 'desktop', file + '.cjs'))
cpSync('build/web', join(contents, 'web'), { recursive: true })
copyFileSync('build/star.png', join(contents, 'star.png'))
copyFileSync('build/setup.zip', join(contents, 'setup.zip'))
for (const name of readdirSync(bin)) {
  if (['electron.exe', 'locales', 'resources', 'version'].includes(name)) continue
  cpSync(join(bin, name), join(output, name), { recursive: true })
  appFiles.push(join(output, name))
}
for (const name of ['zh-CN.pak', 'zh-TW.pak', 'en-US.pak']) {
  copyFileSync(join(bin, 'locales', name), join(output, 'locales', name))
  appFiles.push(join(output, 'locales', name))
}
mkdirSync(join(resources, 'native'), { recursive: true })
copyFileSync('build/native/StarInput.exe', join(resources, 'native', 'StarInput.exe'))
const proof = JSON.parse(readFileSync('build/native/network-build.json', 'utf8'))
if (
  proof.target !== 'win32-x64' ||
  realpathSync(join(resources, 'native')) !== join(resources, 'native')
)
  throw Error('Invalid network package target')
for (const file of networkFiles) {
  const from = join('build', 'native', file)
  if (hash(from) !== proof.digests[file]) throw Error('Unexpected local network file: ' + file)
  copyFileSync(from, join(resources, 'native', file))
}
// Keep the APKs outside the executable archive for USB copy. A small,
// immutable manifest in app.asar pins the version, length and digest.
const kit = {}
const phoneFolder = join(output, '安卓手机')
const includedAndroid = []
for (const [edition, flag, file] of [
  ['standard', '--pocket', pocketName],
  ['private', '--private', privateName],
]) {
  if (!process.argv.includes(flag)) continue
  const from = join(release, file)
  if (realpathSync(from) !== from || !lstatSync(from).isFile()) throw Error('Unexpected APK origin')
  const details = checkContents(
    from,
    edition === 'private'
      ? loadPrivate(resolve(process.env.STAR_ANDROID_TOOLS || '.scratch/android-lab')).parts
      : undefined,
  )
  mkdirSync(phoneFolder, { recursive: true })
  if (realpathSync(phoneFolder) !== phoneFolder || !lstatSync(phoneFolder).isDirectory())
    throw Error('Unexpected phone directory')
  const to = join(phoneFolder, file)
  if (
    existsSync(to) &&
    (!lstatSync(to).isFile() || realpathSync(to) !== to || lstatSync(to).nlink !== 1)
  )
    throw Error('Unexpected phone file')
  copyFileSync(from, to)
  if (hash(to) !== details.sha256) throw Error('Incomplete phone installation kit')
  kit[edition] = { name: file, sha256: details.sha256, bytes: statSync(to).size }
  appFiles.push(to)
  includedAndroid.push(from)
}
writeFileSync(join(contents, 'phone-kit.json'), JSON.stringify(kit))
await createPackage(contents, archive)
const headerHash = createHash('sha256').update(getRawHeader(archive).headerString).digest('hex')
const exe = NtExecutable.from(readFileSync(electron), { ignoreCert: true })
const resource = NtExecutableResource.from(exe)
const ico = Data.IconFile.from(readFileSync('build/star.ico'))
for (const group of Resource.IconGroupEntry.fromEntries(resource.entries)) {
  Resource.IconGroupEntry.replaceIconsForResource(
    resource.entries,
    group.id,
    group.lang,
    ico.icons.map((i) => i.data),
  )
}
for (const vi of Resource.VersionInfo.fromEntries(resource.entries)) {
  vi.setFileVersion(...version.split('.').map(Number), 0, 1033)
  vi.setProductVersion(...version.split('.').map(Number), 0, 1033)
  vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      CompanyName: 'Starferry',
      ProductName: title,
      FileDescription: title,
      InternalName: 'starferry',
      OriginalFilename: basename(run),
      LegalCopyright: 'Starferry Project',
    },
  )
  vi.outputToResourceEntries(resource.entries)
}
const integrity = new TextEncoder().encode(
  JSON.stringify([{ file: 'resources\\app.asar', alg: 'sha256', value: headerHash }]),
)
resource.entries.push({
  type: 'INTEGRITY',
  id: 'ELECTRONASAR',
  lang: 1033,
  codepage: 0,
  bin: integrity.buffer,
})
resource.outputResource(exe)
writeFileSync(run, Buffer.from(exe.generate()))
const fuseConfig = {
  version: FuseVersion.V1,
  [Fuse.RunAsNode]: false,
  [Fuse.EnableCookieEncryption]: true,
  [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
  [Fuse.EnableNodeCliInspectArguments]: false,
  [Fuse.EnableEmbeddedAsarIntegrityValidation]: true,
  [Fuse.OnlyLoadAppFromAsar]: true,
  [Fuse.GrantFileProtocolExtraPrivileges]: false,
}
await flipFuses(run, fuseConfig)
const wire = await getCurrentFuseWire(run)
for (const [k, v] of Object.entries(fuseConfig))
  if (k !== 'version' && wire[k] !== (v ? FuseState.ENABLE : FuseState.DISABLE))
    throw Error('Fuse verification failed ' + k)
writeFileSync(join(output, 'THIRD_PARTY_NOTICES.txt'), notices())
buildManual()
for (const [from, to] of [
  ...['LICENSE', 'PRIVACY.md', 'SIGNING.md'].map((name) => [
    name,
    name === 'LICENSE' ? 'Starferry-LICENSE.txt' : name,
  ]),
  ['docs/快速开始.md', '快速开始.txt'],
  ['ios/first-use.html', 'iOS-首次使用.html'],
  [join(release, handbook), handbook],
  ['docs/功能与限制.md', '功能与限制.md'],
]) {
  if (existsSync(from)) {
    copyFileSync(from, join(output, to))
    appFiles.push(join(output, to))
  }
}
copyFileSync('build/relay.cjs', join(service, 'relay.cjs'))
const assets = join(service, 'web', 'assets')
mkdirSync(assets, { recursive: true })
if (realpathSync(assets) !== assets) throw Error('Unexpected link in relay assets directory')
// Remove only previous generated Vite bundles. Keep operator files out of the archives.
for (const file of readdirSync(assets)) {
  const old = join(assets, file)
  if (
    /^(?:index|jsQR)-[\w-]{8}\.(css|js)$/.test(file) &&
    !existsSync(join(contents, 'web', 'assets', file)) &&
    dirname(old) === assets &&
    lstatSync(old).isFile()
  )
    unlinkSync(old)
}
for (const name of readdirSync(join(contents, 'web'), { recursive: true })) {
  const file = name.replaceAll('\\', '/')
  if (!relayAsset.test(file)) continue
  copyFileSync(join(contents, 'web', name), join(service, 'web', name))
  relayFiles.push(join(service, 'web', name))
}
copyFileSync(join(output, 'THIRD_PARTY_NOTICES.txt'), join(service, 'THIRD_PARTY_NOTICES.txt'))
for (const [from, to] of [
  [join(release, hosting), hosting],
  ['docs/自托管.md', '自托管说明.md'],
  ...['Dockerfile', 'compose.yaml', 'Caddyfile', 'example.env', '.dockerignore'].map((s) => [
    'deploy/' + s,
    s,
  ]),
]) {
  if (existsSync(from)) {
    copyFileSync(from, join(service, to))
    relayFiles.push(join(service, to))
  }
}
const verify = spawnSync(run, ['--verify-package', '--user-data-dir=' + join(temp, 'verify')], {
  windowsHide: true,
  encoding: 'utf8',
  timeout: 30000,
})
if (verify.status !== 0)
  throw Error(
    'Packaged startup check failed ' + verify.status + ' ' + verify.stderr + ' ' + (verify.error || ''),
  )
console.log('Preload, client, native module and ASAR integrity checks passed')
const outputFiles = [
  ...networkPaths,
  run,
  archive,
  join(resources, 'native', 'StarInput.exe'),
  join(service, 'relay.cjs'),
  join(release, handbook),
  join(release, hosting),
]
if (!process.argv.includes('--no-zip')) {
  for (const [files, packageName] of [
    [appFiles, 'Starferry-Windows-x64'],
    [relayFiles, 'Starferry-Relay'],
  ]) {
    const objects = {}
    for (const absolute of files) {
      if (!lstatSync(absolute).isFile() || realpathSync(absolute) !== absolute)
        throw Error('Unexpected output file: ' + absolute)
      objects[relative(release, absolute).replaceAll('\\', '/')] = readFileSync(absolute)
    }
    const name = join(release, packageName + '-' + version + '.zip')
    writeFileSync(name, zipSync(objects, { level: 5 }))
    outputFiles.push(name)
    console.log(basename(name), (statSync(name).size / 1048576).toFixed(1), 'MiB')
  }
  if (process.argv.includes('--assist')) outputFiles.push(...packageAssist())
  outputFiles.push(...includedAndroid)
  const source = join(release, 'Starferry-Source-' + version + '.zip')
  writeFileSync(source, sourceZip())
  outputFiles.push(source)
  console.log(basename(source), (statSync(source).size / 1048576).toFixed(1), 'MiB')
}
writeFileSync(
  join(release, 'SHA256SUMS.txt'),
  outputFiles
    .map((file) => hash(file) + '  ' + relative(release, file).replaceAll('\\', '/'))
    .join('\n') + '\n',
)
console.log('Ready', run)
