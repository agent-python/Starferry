import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exchange, syncFile } from '../src/desktop/folder-sync'
import { openBook } from '../src/client/book-vault'
import { queryHardware } from '../src/client/video-probe'
import { awayCheck } from '../src/shared/away-check'
import type { LocalInfo } from '../src/shared/config'
import { emptyShare } from '../src/shared/protocol'
const d = {
  id: '123456789',
  label: '工作电脑',
  origin: 'https://192.168.2.10:43826',
  favorite: true,
  last: 500,
  fingerprint: 'a'.repeat(64),
  mac: '02-00-00-00-00-01',
}
const pass = 'temporary vault password'
test('synchronize favorites additively, no key or MAC, no trust transfer', async (t) => {
  // CI can expose TEMP as an 8.3 alias. Use the actual path while leaving exchange's path guard intact.
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'star-sync-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, syncFile),
    ok = () => true
  const b = { ...d, id: '223456789', origin: 'https://192.168.2.11:43826', label: '客厅' }
  assert.equal((await exchange(dir, pass, [d, { ...b, favorite: false }], ok)).added, 1)
  const raw = await readFile(file)
  assert(!raw.includes(d.label))
  const plain = await openBook(new Blob([new Uint8Array(raw)]), pass)
  assert(!plain.includes(d.mac) && !plain.includes(d.fingerprint) && !plain.includes(b.label))
  await assert.rejects(exchange(dir, pass + 'wrong', [b], ok))
  assert.deepEqual(await readFile(file), raw)
  const result = await exchange(dir, pass, [b], ok)
  assert.equal(result.added, 1)
  assert.equal(result.fresh[0].fingerprint, '')
  assert.equal(result.fresh[0].mac, undefined)
  assert.equal((await exchange(dir, pass, [d], ok)).fresh[0].label, b.label)
  const after = await readFile(file)
  let count = 0
  await assert.rejects(exchange(dir, pass, [{ ...b, id: '333333333' }], () => ++count <= 2))
  assert.deepEqual(await readFile(file), after)
  await writeFile(file + '.lock', 'busy')
  await assert.rejects(exchange(dir, pass, [d], ok))
  assert.deepEqual(await readFile(file), after)
})
test('empty sync directory is not recreated during a poll', async (t) => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'star-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(exchange(dir, pass, [d], () => true, true))
})
test('hardware preference must be explicitly acknowledged', async () => {
  assert.equal(await queryHardware(async () => ({ supported: true })), '未确认')
  assert.equal(await queryHardware(async () => ({ supported: false })), '不支持')
  assert.equal(
    await queryHardware(async () => ({
      supported: true,
      config: { hardwareAcceleration: 'prefer-hardware' },
    })),
    '支持',
  )
  assert.equal(await queryHardware(() => new Promise(() => {}), 5), '未确认')
})
test('standby checklist does not treat stored sign-in as online', () => {
  const info = { mobileSaved: true, share: emptyShare() } as LocalInfo
  const now = Date.now()
  assert(!awayCheck(info, now).authorized)
  Object.assign(info.share, { status: 'ready', mobile: 'online', travel: { expires: now + 1 } })
  assert(awayCheck(info, now).authorized)
  assert(!awayCheck(info, now).rows[1].ok)
  assert(!awayCheck(info, now + 1).authorized)
  info.share.mobileChecking = true
  assert(!awayCheck(info, now).authorized)
})
