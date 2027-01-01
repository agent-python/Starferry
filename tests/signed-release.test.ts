import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { decodeRelease, releasePath } from '../src/desktop/signed-release'
import { action, newer, officialUpdates } from '../src/shared/companion'
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const record = (file: string) => ({ file, sha: 'b'.repeat(64), size: 1024 })
function data() {
  return {
    schema: 2,
    version: '1.6.0',
    windows: record('Starferry-Windows-x64-1.6.0.msi'),
    portable: record('Starferry-Windows-x64-1.6.0.zip'),
    android: {
      ...record('Starferry-Android-1.6.0-preview.1.apk'),
      code: 10600,
      id: 'app.starferry.pocket',
    },
    private: {
      ...record('Starferry-Android-Private-1.6.0-preview.1.apk'),
      code: 10600,
      id: 'app.starferry.home',
    },
  }
}
function wrap(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value))
  return {
    payload: bytes.toString('base64'),
    signature: sign('sha256', bytes, privateKey).toString('base64'),
  }
}
test('signed releases bind MSI, both APKs and portable archive to the same release', () => {
  const v = decodeRelease(wrap(data()), key)
  assert(newer('1.5.5', v.installer.version))
  assert(!newer('1.6.0', v.installer.version))
  assert(!newer('1.6.1', v.installer.version))
  assert.equal(
    releasePath(officialUpdates, v.installer),
    'https://starferry.bruceai.cn/packages/v1.6.0/Starferry-Windows-x64-1.6.0.msi',
  )
  assert.equal(v.portable.file, data().portable.file)
})
test('official identity is pinned and a modified or unsigned feed cannot trigger an update', () => {
  const msg = wrap(data())
  assert.throws(() => decodeRelease(msg))
  assert.throws(() =>
    decodeRelease({ ...msg, payload: wrap({ ...data(), version: '3.0.0' }).payload }, key),
  )
  assert.throws(() => decodeRelease({ ...msg, signature: '' }, key))
  assert.throws(() => decodeRelease({ ...msg, url: 'https://example.org/' }, key))
  assert.throws(() => decodeRelease(data(), key))
})
test('reject mismatched packages, cross-channel Android updates and malformed sizes', () => {
  for (const change of [
    { windows: record('../bad.msi') },
    { portable: record('other.zip') },
    { schema: 3 },
    { windows: { ...data().windows, size: 0 } },
    { private: { ...data().private, id: data().android.id } },
    { android: { ...data().android, code: 1 } },
    { windows: { ...data().windows, sha: 'x'.repeat(64) } },
    { windows: { ...data().windows, file: 'https://example.org/win.msi' } },
  ])
    assert.throws(() => decodeRelease(wrap({ ...data(), ...change }), key))
})
test('the renderer cannot select an MSI file, command, arguments or download server', () => {
  const v = { type: 'install', version: '1.6.0' }
  assert(action.safeParse(v).success)
  for (const field of ['origin', 'file', 'code', 'args', 'silent', 'url'])
    assert(!action.safeParse({ ...v, [field]: 'x' }).success)
})
