import { strict as assert } from 'node:assert'
import test, { type TestContext } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { phoneKit, verifiedApk } from '../src/desktop/phone-kit'

function sample(t: TestContext) {
  mkdirSync('.scratch', { recursive: true })
  const dir = mkdtempSync(resolve('.scratch', 'phone-kit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const box = join(dir, '安卓手机')
  mkdirSync(box)
  const version = '1.2.3'
  const name = 'Starferry-Android-Private-' + version + '-preview.1.apk'
  const bytes = Buffer.from('binary fixture only')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const info = { name, bytes: bytes.length, sha256 }
  const apk = join(box, name)
  writeFileSync(apk, bytes)
  const manifest = join(dir, 'phone-kit.json')
  writeFileSync(manifest, JSON.stringify({ private: info }))
  return { dir, box, apk, version, name, info, manifest }
}
test('only the current built-in Android variant can be selected', async (t) => {
  const { dir, version, apk, info } = sample(t)
  const kit = phoneKit(dir, version)
  assert.deepEqual(kit, { private: info })
  assert.equal(await verifiedApk(dir, kit, 'private'), apk)
  for (const bad of ['standard', 'toString', '__proto__', apk, '../private', false, null]) {
    await assert.rejects(verifiedApk(dir, kit, bad))
  }
  assert.deepEqual(phoneKit(dir, '1.2.4'), {})
})
test('both preview.2 packages in an updated phone kit are located and verified', async (t) => {
  const { dir, box, version, info, manifest } = sample(t)
  const standard = { ...info, name: 'Starferry-Android-' + version + '-preview.2.apk' }
  const bundled = { ...info, name: 'Starferry-Android-Private-' + version + '-preview.2.apk' }
  for (const item of [standard, bundled]) writeFileSync(join(box, item.name), 'binary fixture only')
  writeFileSync(manifest, JSON.stringify({ standard, private: bundled }))
  const kit = phoneKit(dir, version)
  assert.deepEqual(kit, { standard, private: bundled })
  assert.equal(await verifiedApk(dir, kit, 'standard'), join(box, standard.name))
  assert.equal(await verifiedApk(dir, kit, 'private'), join(box, bundled.name))
  writeFileSync(manifest, JSON.stringify({ private: standard, standard: bundled }))
  assert.deepEqual(phoneKit(dir, version), {})
})
test('matching name and length alone cannot pass Android package verification', async (t) => {
  const { dir, apk, version, info } = sample(t)
  const kit = phoneKit(dir, version)
  writeFileSync(apk, Buffer.alloc(info.bytes))
  await assert.rejects(verifiedApk(dir, kit, 'private'), /校验/)
  writeFileSync(apk, 'truncated')
  await assert.rejects(verifiedApk(dir, kit, 'private'), /校验/)
})
test('invalid file metadata never grants access to arbitrary paths', async (t) => {
  const { dir, version, info, manifest } = sample(t)
  for (const invalid of [
    { name: '../test.apk' },
    { name: info.name + '.exe' },
    ...['0', '02', '-1', '2a', '2/extra', '2\\other', '2.apk/../2', '2.3', '2\n', '99999999'].map(
      (n) => ({ name: info.name.replace('preview.1', 'preview.' + n) }),
    ),
    { sha256: 'unknown' },
    { bytes: 0 },
    { bytes: 2 ** 31 },
  ]) {
    writeFileSync(manifest, JSON.stringify({ private: { ...info, ...invalid } }))
    assert.deepEqual(phoneKit(dir, version), {})
  }
  writeFileSync(manifest, 'broken JSON')
  assert.deepEqual(phoneKit(dir, version), {})
})
