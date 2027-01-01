import test from 'node:test'
import assert from 'node:assert/strict'
import { matchingDelta } from '../src/shared/companion'
const full = {
  version: '1.5.4',
  size: 500,
  file: 'Starferry-Windows-x64-1.5.4.zip',
  sha: 'a'.repeat(64),
}
const exe = 'b'.repeat(64),
  ok = {
    version: full.version,
    size: 100,
    file: 'Starferry-Upgrade-x64-to-1.5.4.exe',
    sha: 'c'.repeat(64),
    full: full.sha,
    bases: [exe],
  }
test('offline delta must match both running EXE and full release', () => {
  assert.equal(matchingDelta(ok, full, exe)?.size, 100)
  assert(!matchingDelta(ok, full, 'd'.repeat(64)))
  for (const patch of [
    { size: 500 },
    { file: '../upgrade.exe' },
    { full: exe },
    { version: '1.5.5' },
    { sha: 'bad' },
    { bases: [] },
  ])
    assert(!matchingDelta({ ...ok, ...patch }, full, exe))
})
