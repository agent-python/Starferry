import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { checkPng, MAX_CLIP_BYTES } from '../src/shared/png'
test('图片剪贴板限制解码前大小、像素数、边长和 PNG 文件头', () => {
  const head = Buffer.from('89504e470d0a1a0a0000000d494844520000078000000438', 'hex')
  assert.deepEqual(checkPng(head, 33000), { width: 1920, height: 1080 })
  assert.throws(() => checkPng(head, MAX_CLIP_BYTES + 1))
  assert.throws(() => checkPng(head.subarray(0, 21), 120))
  assert.throws(() => checkPng(head, 10))
  head.writeUInt32BE(12289, 16)
  assert.throws(() => checkPng(head, 900))
  head.writeUInt32BE(9000, 16)
  head.writeUInt32BE(8000, 20)
  assert.throws(() => checkPng(head, 4096))
  head.writeUInt32BE(0, 16)
  assert.throws(() => checkPng(head, 65535))
  assert.throws(() => checkPng(Buffer.alloc(24), 100))
})
