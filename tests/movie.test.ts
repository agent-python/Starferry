import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { join, resolve } from 'node:path'
import { mkdtemp, mkdir, readFile, writeFile, stat, unlink, rmdir } from 'node:fs/promises'
import { WebMStart } from '../src/client/webm'
import { MovieWriter } from '../src/desktop/movie'
const prefix = Buffer.from('1a45dfa3', 'hex')
test('WebM 文件头允许跨多个事件，空块不写入，后续数据不重复、不拼接', async () => {
  for (const ends of [[4], [1, 4], [2, 4], [3, 4], [1, 2, 3, 4], [1, 3, 4], [1, 2, 4]]) {
    let pos = 0
    const header = new WebMStart()
    const result: Blob[] = []
    for (const end of ends) {
      assert.equal(header.add(new Blob()), undefined)
      const blob = header.add(new Blob([prefix.subarray(pos, end)]))
      if (blob) result.push(blob)
      else assert.ok(end < 4)
      pos = end
    }
    assert.equal(result.length, 1)
    assert.deepEqual(Buffer.from(await result[0].arrayBuffer()), prefix)
    const rest = new Blob(['x'])
    assert.equal(header.add(rest), rest)
  }
  const large = new Blob([new Uint8Array(545000)])
  const header = new WebMStart()
  assert.equal(header.add(new Blob([prefix.subarray(0, 3)])), undefined)
  assert.equal(header.add(large)?.size, large.size + 3)
})
test('录制只写新建的 WebM 文件，拒绝错误会话、乱序、过量数据与文件名冲突', async (t) => {
  const writer = new MovieWriter()
  await mkdir('.scratch', { recursive: true })
  const dir = await mkdtemp(resolve('.scratch', 'movie-write-'))
  const path = join(dir, 'clip.webm')
  t.after(async () => {
    await writer.finish()
    await unlink(path)
    await rmdir(dir)
  })
  await assert.rejects(writer.prepare('session', join(dir, 'clip.exe')), /webm/)
  const key = await writer.prepare('session', path)
  await assert.rejects(writer.append('another', key, 0, prefix))
  await assert.rejects(writer.append('session', key, 10, prefix))
  await assert.rejects(writer.append('session', 'different', 0, prefix))
  await assert.rejects(writer.append('session', key, 0, new Uint8Array(1024 * 512 + 1)))
  await assert.rejects(writer.append('session', key, 0, Buffer.from('test')), /格式/)
  assert.equal(await writer.append('session', key, 0, prefix), 4)
  assert.equal(await writer.append('session', key, 4, new Uint8Array(2600)), 2604)
  assert.equal(await writer.finish('incorrect'), 0)
  assert.equal(await writer.finish(key), 2604)
  assert.equal((await stat(path)).size, 2604)
  await assert.rejects(writer.append('session', key, 2604, prefix))
  await assert.rejects(writer.prepare('session', path), /已存在/)
  await unlink(path)
  const second = await writer.prepare('session', path)
  await writeFile(path, 'existing-data', { flag: 'wx' })
  await assert.rejects(writer.append('session', second, 0, prefix))
  await writer.finish(second)
  assert.equal(await readFile(path, 'utf8'), 'existing-data')
})
