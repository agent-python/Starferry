import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { boardDisplays, boardSize, boardPixels, imageShape } from '../src/shared/board'
import { canCombine, noGrants } from '../src/shared/protocol'
import { normalizedGrant } from '../src/service/room'

const make = (digit: number) => ({ id: 'board:' + String(digit).repeat(32), width: 1920, height: 1080 })
test('presentation pages are anonymous and never control or desktop audio sources', () => {
  const pages = boardDisplays([make(3), make(2), make(1)])
  assert.deepEqual(
    pages.map((d) => d.name),
    ['资料页 1', '资料页 2', '资料页 3'],
  )
  assert.equal(pages[0].id, make(3).id)
  assert.ok(pages.every((d) => !d.canInput && d.kind === 'board'))
  const attempted = { ...noGrants(), control: true, systemAudio: true, voice: true }
  assert.deepEqual(normalizedGrant('control', attempted, pages), { ...noGrants(), voice: true })
  assert.ok(canCombine(pages))
  assert.equal(canCombine([pages[0], { ...pages[1], kind: 'screen' }]), false)
})
test('approval allowlist bounds the count, identity, dimensions and metadata', () => {
  const page = make(2)
  assert.ok(canCombine(boardDisplays([0, 1, 2, 3].map(make))))
  for (const bad of [
    [],
    null,
    [page, page],
    [1, 2, 3, 4, 5].map(make),
    [{ ...page, id: 'screen:000' }],
    [{ ...page, name: 'file' }],
    [{ ...page, path: 'x' }],
    [{ ...page, width: 33 }],
    [{ ...page, height: 3841 }],
    [{ ...page, width: 3840, height: 2161 }],
    [{ ...page, width: 950.2 }],
    [{ ...page, canInput: true }],
  ]) {
    assert.throws(() => boardDisplays(bad))
  }
})
test('bounded output has an even shape, including narrow, EXIF-rotated and near-aspect-boundary images', () => {
  for (const [w, h] of [
    [4032, 3024],
    [2145, 4001],
    [132, 33],
    [32, 32],
    [3000, 4096],
    [4000, 1000],
    [10000, 2500],
  ]) {
    const { width, height } = boardSize(w, h)
    assert.ok(
      width * height <= boardPixels && width % 2 === 0 && height % 2 === 0 && w >= width && h >= height,
    )
    assert.ok(boardDisplays([{ ...make(1), width, height }]).length)
  }
  for (const [w, h] of [
    [31, 100],
    [10000, 10000],
    [1000, 4001],
    [Infinity, 100],
    [999.1, 400],
  ])
    assert.throws(() => boardSize(w, h))
})
test('PNG or JPEG header dimensions are validated before a browser image decode', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  assert.deepEqual(imageShape(png), { width: 1024, height: 768, mime: 'image/png' })
  const jpeg = Buffer.from('ffd8ffe00008010203040506ffffc2000b0802d0050001011100ffd9', 'hex')
  assert.deepEqual(imageShape(jpeg), { width: 1280, height: 720, mime: 'image/jpeg' })
  png.writeUInt32BE(100000, 16)
  for (const data of [
    png,
    Buffer.from('<svg width="200" height="200"/>'),
    Buffer.alloc(200),
    jpeg.subarray(0, 24),
    Buffer.from('ffd8' + 'ff'.repeat(408), 'hex'),
  ]) {
    assert.throws(() => imageShape(data))
  }
})
