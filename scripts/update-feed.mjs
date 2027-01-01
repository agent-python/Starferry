// Publish /updates-v2.json only after /packages/vX.Y.Z/* has been transferred and checked.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, sign, verify, createPublicKey } from 'node:crypto'
import assert from 'node:assert/strict'
import { releaseKey } from './release-key.mjs'
import { version, release, androidVersion } from './release-path.mjs'
import { pocketName, privateName } from './pocket-package.mjs'
const manifest = join(release, 'SHA256SUMS.txt')
const sums = readFileSync(manifest, 'utf8')
const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const folder = join(release, 'packages', 'v' + version)
const android = readFileSync('android/AndroidManifest.xml', 'utf8')
const code = Number(android.match(/android:versionCode="(\d+)"/)?.[1])
assert(
  Number.isSafeInteger(code) &&
    code > 0 &&
    android.includes('android:versionName="' + androidVersion + '"'),
)
const records = []
function record(file) {
  const buf = readFileSync(join(release, file))
  const hash = sha(buf)
  assert(
    sums
      .trim()
      .split(/\r?\n/)
      .includes(hash + '  ' + file),
    file,
  )
  records.push(file)
  return { file, size: buf.length, sha: hash }
}
const feed = {
  schema: 2,
  version,
  windows: record('Starferry-Windows-x64-' + version + '.msi'),
  portable: record('Starferry-Windows-x64-' + version + '.zip'),
  android: { ...record(pocketName), id: 'app.starferry.pocket', code },
  private: { ...record(privateName), id: 'app.starferry.home', code },
}
const bytes = Buffer.from(JSON.stringify(feed))
const key = releaseKey()
const signature = sign('sha256', bytes, key)
assert(verify('sha256', bytes, createPublicKey(key), signature))
const out =
  JSON.stringify({ payload: bytes.toString('base64'), signature: signature.toString('base64') }) + '\n'
assert(Buffer.byteLength(out) < 8192)
const name = 'updates-v2.json'
if (process.argv.includes('--stage')) {
  mkdirSync(folder, { recursive: true })
  for (const file of records) {
    const dest = join(folder, file)
    if (!existsSync(dest)) copyFileSync(join(release, file), dest)
    assert.equal(sha(readFileSync(dest)), sha(readFileSync(join(release, file))))
  }
}
writeFileSync(join(release, name), out)
writeFileSync(
  manifest,
  sums
    .split(/\r?\n/)
    .filter((l) => l && !l.endsWith('  ' + name))
    .join('\n') +
    '\n' +
    sha(out) +
    '  ' +
    name +
    '\n',
)
console.log('Verified signed update feed', version, code, records.length)
