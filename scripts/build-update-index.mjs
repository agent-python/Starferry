import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { release, version } from './release-path.mjs'
import assert from 'node:assert/strict'
const proof = JSON.parse(readFileSync('test-results/windows-update.json'))
assert.equal(proof.state, 'passed')
const bases = readFileSync('native/OfflineUpgrade.cs', 'utf8')
  .split('ExeDigests={')[1]
  .split('};')[0]
  .match(/[\da-f]{64}/g)
assert.equal(new Set(bases).size, proof.verifiedBases)
const item = (file) => {
  const buf = readFileSync(join(release, file))
  return { version, file, size: buf.length, sha: createHash('sha256').update(buf).digest('hex') }
}
const full = item('Starferry-Windows-x64-' + version + '.zip'),
  delta = item('Starferry-Upgrade-x64-to-' + version + '.exe')
assert.equal(full.sha, proof.windows)
assert.equal(delta.sha, proof.products[delta.file].sha256)
for (const [name, entry] of [
  ['updates.json', full],
  ['updates-delta.json', { ...delta, full: full.sha, bases }],
]) {
  writeFileSync(join(release, name), JSON.stringify(entry, null, 2) + '\n')
}
console.log('Update index verified for', bases.length, 'base executables')
