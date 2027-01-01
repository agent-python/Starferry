import { makeScratch } from './scratch.mjs'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  realpathSync,
  existsSync,
} from 'node:fs'
import { join, resolve, delimiter } from 'node:path'
import { strict as assert } from 'node:assert'
import { unzipSync, zipSync } from 'fflate'
import { Resvg } from '@resvg/resvg-js'
import { loadPrivate, privateId, privateManifest } from './private-package.mjs'
import { pocketName, privateName, pocketPage, checkContents, digest } from './pocket-package.mjs'

if (process.platform !== 'win32') throw Error('Use the Windows build lab described in docs/安卓主控.md')
const lab = resolve(process.env.STAR_ANDROID_TOOLS || '.scratch/android-lab')
const jdk = resolve(process.env.JAVA_HOME || join(lab, 'jdk-21.0.13.1+2'))
const env = { ...process.env, JAVA_HOME: jdk, STAR_ANDROID_TOOLS: lab }
delete env.STAR_POCKET_PASSWORD
const dependencies = JSON.parse(readFileSync('android/dependencies.json', 'utf8'))
for (const entry of dependencies) {
  if (!entry.name.endsWith('.jar')) continue
  assert.match(entry.name, /^[a-z0-9-]+\.jar$/)
  const file = join(lab, entry.name)
  assert.ok(existsSync(file), 'Run android/prepare.ps1 in PowerShell 7 first')
  assert.equal(digest(readFileSync(file)), entry.sha256, entry.name)
}
const verifyOnly = process.argv.includes('--verify')
const source = 'android'
const embedded = process.argv.includes('--private')
const native = embedded ? loadPrivate(lab) : undefined
const minimum = embedded ? 34 : 28
const filename = embedded ? privateName : pocketName
import { release, androidVersion } from './release-path.mjs'
assert.ok(
  readFileSync('android/AndroidManifest.xml', 'utf8').includes(
    'android:versionName="' + androidVersion + '"',
  ),
)
for (const directory of ['.scratch', 'build', 'test-results', release])
  mkdirSync(directory, { recursive: true })
assert.equal(realpathSync('.scratch'), resolve('.scratch'))
const temp = makeScratch('pocket-build')
const path = (name) => join(temp, name)
const tool = (name) => join(jdk, 'bin', name + '.exe')
const aapt = path('aapt2.exe')
writeFileSync(aapt, unzipSync(readFileSync(join(lab, 'aapt2.jar')))['aapt2.exe'])
const platform = join(lab, 'android-36.jar'),
  apksig = join(lab, 'apksig.jar')
const jars = ['websocket.jar', 'slf4j-api.jar', 'slf4j-nop.jar'].map((name) => join(lab, name))
const addLibs = []
if (native) {
  for (const [name, bytes] of [
    ['tsnet.jar', native.classes],
    ['jspecify.jar', native.annotations],
  ]) {
    writeFileSync(path(name), bytes)
    addLibs.push(path(name))
  }
}
const libs = [platform, ...jars, ...addLibs].join(delimiter)
const classes = path('classes'),
  signer = path('builder')
mkdirSync(classes)
mkdirSync(signer)
const run = (file, args, options = {}) =>
  execFileSync(file, args, {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
    timeout: 150000,
    encoding: 'utf8',
    ...options,
  }).trim()
const javac = (args) => run(tool('javac'), ['-J-Duser.language=en', '-encoding', 'UTF-8', ...args])
assert.equal(realpathSync(release), release)
const apk = resolve(release, filename)
const helper = 'app.starferry.pocket.check.PackageTool'
const command = ['-Duser.language=en', '-cp', signer + delimiter + apksig, helper]
javac(['-cp', apksig, '-d', signer, 'android/check/PackageTool.java'])
const artifact = verifyOnly ? apk : path('signed.apk')
if (!verifyOnly) {
  const java = ['src', embedded ? 'embedded' : 'base'].flatMap((dir) =>
    readdirSync(join(source, dir))
      .filter((name) => /^\w+\.java$/.test(name))
      .map((name) => join(source, dir, name)),
  )
  javac([
    '--release',
    embedded ? '17' : '11',
    '-Xlint:all',
    '-Werror',
    '-cp',
    libs,
    '-d',
    classes,
    ...java,
  ])
  const code = path('app.jar')
  run(tool('jar'), ['cf', code, '-C', classes, '.'])
  const dex = path('dex')
  mkdirSync(dex)
  const libJars = [...jars, ...addLibs].map((file, i) => {
    const data = unzipSync(readFileSync(file), {
      filter: (item) =>
        item.name.endsWith('.class') &&
        item.name !== 'module-info.class' &&
        !item.name.startsWith('META-INF/'),
    })
    const out = path('lib' + i + '.jar')
    writeFileSync(out, zipSync(data))
    return out
  })
  console.log('Compiling Android client with D8')
  run(tool('java'), [
    '-Duser.language=en',
    '-Xmx800m',
    '-XX:ActiveProcessorCount=3',
    '-cp',
    join(lab, 'r8.jar'),
    'com.android.tools.r8.D8',
    '--release',
    '--min-api',
    String(minimum),
    '--lib',
    platform,
    '--output',
    dex,
    code,
    ...libJars,
  ])
  const res = path('res')
  for (const folder of ['values', 'values-night']) {
    mkdirSync(join(res, folder), { recursive: true })
    copyFileSync(join(source, 'res', folder, 'styles.xml'), join(res, folder, 'styles.xml'))
  }
  mkdirSync(join(res, 'drawable-xhdpi'))
  const mark = readFileSync('public/star.svg', 'utf8')
    .replace(/^[^>]+>/, '')
    .replace('</svg>', '')
  const banner =
    '<svg width="320" height="180" xmlns="http://www.w3.org/2000/svg">' +
    '<defs><linearGradient id="night" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#101b38"/><stop offset=".6" stop-color="#192e5e"/><stop offset="1" stop-color="#2e5698"/></linearGradient></defs>' +
    '<rect width="320" height="180" fill="url(#night)"/><circle fill="none" stroke="#4975c0" stroke-width=".8" opacity=".4" r="196" cx="238" cy="205"/>' +
    '<g transform="translate(34 53) scale(.74)">' +
    mark +
    '</g>' +
    '<text x="126" y="97" font-family="Microsoft YaHei, SimHei, sans-serif" font-size="38" font-weight="bold" fill="white">星渡远程</text>' +
    '<text x="129" y="122" font-family="Arial, sans-serif" letter-spacing="5" font-weight="bold" font-size="14" fill="#9dcaff">STARFERRY</text></svg>'
  const png = new Resvg(banner).render().asPng()
  writeFileSync(join(res, 'drawable-xhdpi', 'tv_banner.png'), png)
  writeFileSync('test-results/android-banner.png', png)
  mkdirSync(join(res, 'mipmap-xxxhdpi'))
  copyFileSync('build/web/star-192.png', join(res, 'mipmap-xxxhdpi', 'ic_launcher.png'))
  run(aapt, ['compile', '--dir', res, '-o', path('resources.zip')])
  const manifest = embedded ? path('AndroidManifest.xml') : 'android/AndroidManifest.xml'
  if (embedded)
    writeFileSync(manifest, privateManifest(readFileSync('android/AndroidManifest.xml', 'utf8')))
  run(aapt, [
    'link',
    '--manifest',
    manifest,
    '-I',
    platform,
    '-o',
    path('resources.apk'),
    path('resources.zip'),
  ])
  const parts = unzipSync(readFileSync(path('resources.apk')))
  const notices = []
  if (native) {
    notices.push(native.text)
    Object.assign(parts, native.parts)
  }
  const webPackages = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
  for (const [folder, pkg] of Object.entries(webPackages)) {
    if (!folder || pkg.dev || !existsSync(folder)) continue
    const name = readdirSync(folder).find((f) => /^(license|licence|copying)(\..+)?$/i.test(f))
    notices.push(
      folder.split('node_modules/').at(-1) +
        ' ' +
        pkg.version +
        ' · ' +
        (pkg.license || '') +
        '\n' +
        (name ? readFileSync(join(folder, name), 'utf8') : ''),
    )
  }
  const ws = unzipSync(readFileSync(join(lab, 'ws-src.jar')))
  const license =
    Buffer.from(ws['org/java_websocket/client/WebSocketClient.java']).toString('utf8').split('*/')[0] +
    '*/'
  assert.ok(license.includes('Permission is hereby granted'))
  notices.push('Java-WebSocket 1.6.1 · MIT\n' + license)
  for (const file of jars.slice(1)) {
    const data = unzipSync(readFileSync(file))
    notices.push('SLF4J 2.0.20\n' + Buffer.from(data['META-INF/LICENSE.txt']).toString('utf8'))
    const provider = 'META-INF/services/org.slf4j.spi.SLF4JServiceProvider'
    if (data[provider]) parts[provider] = data[provider]
  }
  parts['assets/THIRD_PARTY_NOTICES.txt'] = Buffer.from(notices.join('\n\n' + '='.repeat(70) + '\n\n'))
  parts['resources.arsc'] = [parts['resources.arsc'], { level: 0 }]
  parts['classes.dex'] = readFileSync(join(dex, 'classes.dex'))
  Object.assign(parts, pocketPage())
  const uns = path('unsigned.apk')
  const signed = artifact
  writeFileSync(uns, zipSync(parts, { level: 6 }))
  let result
  if (process.env.STAR_POCKET_KEYSTORE) {
    if (!process.env.STAR_POCKET_PASSWORD || !process.env.STAR_POCKET_ALIAS)
      throw Error('Custom PKCS12 requires alias and password')
    result = run(
      tool('java'),
      [
        ...command,
        'sign',
        resolve(process.env.STAR_POCKET_KEYSTORE),
        process.env.STAR_POCKET_ALIAS,
        uns,
        signed,
      ],
      { env: process.env },
    )
  } else {
    result = run('pwsh.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      resolve('android/sign-preview.ps1'),
      '-Classes',
      signer,
      '-Unsigned',
      uns,
      '-OutputApk',
      signed,
    ])
  }
  assert.ok(result.includes('APK v2/v3 verified'))
}
const signed = run(tool('java'), [...command, 'verify', artifact])
assert.match(signed, /APK v2\/v3 verified [a-f0-9]{64}/)
const details = run(aapt, ['dump', 'badging', artifact])
assert.ok(
  details.includes("name='" + (embedded ? privateId : 'app.starferry.pocket') + "'") &&
    details.includes("minSdkVersion:'" + minimum + "'") &&
    details.includes("targetSdkVersion:'36'"),
)
assert.ok(
  details.includes('app.starferry.pocket.PocketActivity') &&
    !details.includes('application-debuggable'),
)
assert.ok(
  details.includes('leanback-launchable-activity') && details.includes('android.software.leanback'),
  'TV launcher missing',
)
const permissions = [...details.matchAll(/uses-permission: name='android.permission.(\w+)'/g)]
  .map((m) => m[1])
  .sort()
assert.deepEqual(permissions, [
  'ACCESS_NETWORK_STATE',
  'CAMERA',
  ...(embedded ? ['CHANGE_NETWORK_STATE'] : []),
  'INTERNET',
  'POST_NOTIFICATIONS',
  'RECORD_AUDIO',
  'REQUEST_INSTALL_PACKAGES',
])
if (embedded) assert.ok(details.includes("native-code: 'arm64-v8a' 'x86_64'"))
const info = checkContents(artifact, native?.parts)
if (!verifyOnly) copyFileSync(artifact, apk)
const report = {
  state: 'passed',
  at: new Date(),
  artifact: filename,
  platform: 36,
  minimum,
  embedded,
  permissions,
  ...info,
  signature: 'v2/v3',
  certSHA256: signed.split(' ').at(-1),
  realDevice: false,
}
writeFileSync(
  embedded ? 'test-results/android-private-package.json' : 'test-results/android-package.json',
  JSON.stringify(report, null, 2),
)
console.log(report)
