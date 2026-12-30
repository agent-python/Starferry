import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { unzipSync } from 'fflate'

import { androidVersion } from './release-path.mjs'
export const privateName = 'Starferry-Android-Private-' + androidVersion + '.apk'
export const pocketName = 'Starferry-Android-' + androidVersion + '.apk'
export const digest = (data) => createHash('sha256').update(data).digest('hex')
export function pocketPage(webRoot = 'build/web') {
  const files = {}
  for (const path of readdirSync(webRoot, { recursive: true })) {
    const relative = path.replaceAll('\\', '/')
    if (
      !/^(?:index\.html|star(?:-\d+)?\.(?:webmanifest|svg|png)|assets\/[\w-]+\.(?:js|css|svg|png|woff2))$/.test(
        relative,
      )
    )
      continue
    const source = readFileSync(join(webRoot, path))
    let data = source
    if (relative === 'index.html') {
      const html = source
        .toString('utf8')
        .replace('<head>', '<head><meta name="starferry-native" content="android"/>')
        .replace("connect-src 'self' wss:", "connect-src 'self' blob:")
      assert.ok(html.includes('content="android"') && !html.includes('wss:'))
      data = Buffer.from(html, 'utf8')
    }
    files['assets/site/' + relative] = data
  }
  assert.ok(files['assets/site/index.html'])
  assert.ok(files['assets/site/assets/stream-audio.js'])
  return files
}
export function checkContents(filename, privateFiles) {
  const data = readFileSync(filename)
  const files = unzipSync(data)
  const names = Object.keys(files)
  const expected = { ...pocketPage(), ...privateFiles }
  for (const [name, source] of Object.entries(expected))
    assert.equal(digest(files[name]), digest(source), name)
  for (const name of names) {
    assert.ok(
      Object.hasOwn(expected, name) ||
        /^(AndroidManifest\.xml|classes\.dex|resources\.arsc|res\/mipmap[^/]*\/ic_launcher\.png|res\/drawable-xhdpi[^/]*\/tv_banner\.png|assets\/THIRD_PARTY_NOTICES\.txt|META-INF\/services\/org\.slf4j\.spi\.SLF4JServiceProvider)$/.test(
          name,
        ),
      'Unexpected APK component ' + name,
    )
  }
  const dex = Buffer.from(files['classes.dex'])
  assert.ok(
    dex.subarray(0, 4).toString() === 'dex\n' && dex.includes('Lapp/starferry/pocket/PocketActivity;'),
  )
  assert.ok(
    !dex.includes('BridgeCheck') &&
      !dex.includes('PackageTool') &&
      !dex.includes('addJavascriptInterface') &&
      !dex.includes('STAR_POCKET_PASSWORD'),
  )
  assert.ok(!dex.includes('PairCheck') && !dex.includes('InboxCheck') && !dex.includes('NearbyCheck'))
  assert.equal(dex.includes('Lcom/klethron/tsnet/TailnetNode;'), !!privateFiles)
  assert.equal(dex.includes('Lapp/starferry/pocket/PrivateSession;'), !!privateFiles)
  assert.ok(
    !dex.includes('Lapp/starferry/pocket/PrivateCheck;') &&
      !dex.includes('Lapp/starferry/pocket/PrivateSessionCheck;'),
  )
  if (privateFiles) {
    assert.ok(dex.includes('Lapp/starferry/pocket/AndroidNetwork;'))
    assert.ok(dex.includes('Lapp/starferry/pocket/PrivateSocket;'))
    assert.equal(names.filter((n) => n.startsWith('lib/')).length, 2)
    assert.ok(Buffer.from(files['assets/THIRD_PARTY_NOTICES.txt']).includes('Klethron tsnet 0.18.0'))
  }
  const banner = Buffer.from(files[names.find((name) => name.endsWith('/tv_banner.png'))])
  assert.equal(banner.readUInt32BE(16), 320)
  assert.equal(banner.readUInt32BE(20), 180)
  assert.ok(dex.includes('Lapp/starferry/pocket/Nearby;'))
  for (const part of ['PairVault', 'DeviceKey', 'PairChannel'])
    assert.ok(dex.includes('Lapp/starferry/pocket/' + part + ';'))
  assert.ok(files['assets/THIRD_PARTY_NOTICES.txt'].length > 2000)
  assert.ok(files['resources.arsc'] && files['AndroidManifest.xml'])
  let cursor = 0,
    aligned = 0
  while (cursor + 30 <= data.length && data.readUInt32LE(cursor) === 0x04034b50) {
    const size = data.readUInt32LE(cursor + 18),
      nameLength = data.readUInt16LE(cursor + 26)
    const name = data.toString('utf8', cursor + 30, cursor + 30 + nameLength)
    const start = cursor + 30 + nameLength + data.readUInt16LE(cursor + 28)
    assert.ok(!(data.readUInt16LE(cursor + 6) & 8), 'Unsupported descriptor')
    const plain = data.readUInt16LE(cursor + 8) === 0
    if (name === 'resources.arsc') assert.ok(plain)
    if (name.endsWith('.so'))
      assert.equal(
        data.readUInt16LE(cursor + 8),
        8,
        'Compressed native libraries required for extraction',
      )
    if (plain) {
      assert.equal(start % 4, 0, 'Unaligned ' + name)
      aligned++
    }
    cursor = start + size
  }
  assert.ok(aligned > 0)
  return {
    bytes: data.length,
    sha256: digest(data),
    components: names.length,
    aligned,
    webFiles: Object.keys(expected).filter((f) => f.startsWith('assets/site/')).length,
  }
}
