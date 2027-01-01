// Only the optional Android 14+ distribution includes a native tsnet node.
// Recreate and compare the exact JNI objects and notices from the pinned AAR.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { unzipSync } from 'fflate'

export const privateId = 'app.starferry.home'
export function privateManifest(source) {
  const result = source
    .replace('package="app.starferry.pocket"', 'package="' + privateId + '"')
    .replace('android:name=".PocketActivity"', 'android:name="app.starferry.pocket.PocketActivity"')
    .replace('android:minSdkVersion="28"', 'android:minSdkVersion="34"')
    .replace(
      'android:authorities="app.starferry.pocket.updates"',
      'android:authorities="app.starferry.home.updates"',
    )
    .replace(
      '<application android:label="@string/app_name"',
      '<application android:extractNativeLibs="true" android:label="星渡专网"',
    )
    .replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '$&\n    <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE" />',
    )
  for (const text of [
    privateId,
    'app.starferry.pocket.PocketActivity',
    'android:extractNativeLibs="true"',
    'android:label="星渡专网"',
    'android:minSdkVersion="34"',
    'android.permission.CHANGE_NETWORK_STATE',
  ])
    assert.ok(result.includes(text), text)
  return result
}
function verifyElf(view, machine) {
  assert.equal(view.readUInt32LE(0), 0x464c457f)
  assert.equal(view[4], 2)
  assert.equal(view[5], 1)
  assert.equal(view.readUInt16LE(16), 3)
  assert.equal(view.readUInt16LE(18), machine)
  const tables = Number(view.readBigUInt64LE(32)),
    rows = view.readUInt16LE(56),
    width = view.readUInt16LE(54)
  assert.equal(width, 56)
  assert.ok(rows > 0 && rows < 128 && tables >= 64 && tables + rows * width <= view.length)
  let segments = 0
  for (let i = 0; i < rows; i++) {
    const at = tables + i * width
    if (view.readUInt32LE(at) !== 1) continue
    const offset = view.readBigUInt64LE(at + 8),
      address = view.readBigUInt64LE(at + 16),
      align = view.readBigUInt64LE(at + 48)
    assert.ok(align >= 16384n, 'Expected 16 KiB pages')
    assert.equal(offset % 16384n, address % 16384n)
    assert.ok(offset + view.readBigUInt64LE(at + 32) <= BigInt(view.length))
    segments++
  }
  assert.ok(segments >= 2)
}
export function loadPrivate(lab) {
  const expected = JSON.parse(readFileSync('android/private-dependencies.json', 'utf8'))
  const pinned = {}
  for (const entry of expected) {
    assert.match(entry.name, /^(tsnet\.aar|jspecify\.jar|tsnet-license\.txt)$/)
    const data = readFileSync(join(lab, entry.name))
    assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256, entry.name)
    pinned[entry.name] = data
  }
  const parts = {},
    libs = unzipSync(pinned['tsnet.aar'])
  for (const [abi, cpu] of [
    ['arm64-v8a', 183],
    ['x86_64', 62],
  ]) {
    const name = abi + '/libklethron_tsnet.so'
    const data = Buffer.from(libs['jni/' + name])
    verifyElf(data, cpu)
    parts['lib/' + name] = data
  }
  const folder = 'assets/klethron-tsnet/licenses/'
  for (const [name, data] of Object.entries(libs)) {
    if (!name.startsWith(folder) || name.endsWith('/')) continue
    assert.ok(!name.split('/').includes('..') && !name.includes('\\') && !name.includes('\0'))
    parts[name] = data
  }
  for (const name of [
    'FILE-NOTICES',
    'GO-LICENSE',
    'GO-MODULES.tsv',
    'TAILSCALE-LICENSE',
    'TAILSCALE-MODIFICATIONS',
  ])
    assert.ok(parts[folder + name]?.length, name)
  const text =
    'Klethron tsnet 0.18.0 · Apache-2.0\nhttps://github.com/klethron-app/klethron-tsnet/tree/v0.18.0\n' +
    'JSpecify 1.0.1 · Apache-2.0\nhttps://github.com/jspecify/jspecify\n' +
    'Native dependencies and attribution: assets/klethron-tsnet/licenses/\n' +
    pinned['tsnet-license.txt'].toString('utf8')
  parts[folder + 'APACHE-2.0.txt'] = pinned['tsnet-license.txt']
  return { parts, classes: libs['classes.jar'], annotations: pinned['jspecify.jar'], text }
}
