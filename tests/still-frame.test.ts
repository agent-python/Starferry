import { strict as assert } from 'node:assert'
import test from 'node:test'
import { stillBitmap } from '../src/client/snapshot'

test('approved track bitmap avoids extra acquisition and disposes unusable or late frames', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'ImageCapture')
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'ImageCapture', old)
    else Reflect.deleteProperty(globalThis, 'ImageCapture')
  })
  let finish: (v: ImageBitmap) => void = () => {}
  let opened = 0,
    closed = 0
  const track = { enabled: true, readyState: 'live' }
  const get = (ms = 1200) => stillBitmap(track as unknown as MediaStreamTrack, ms)
  const mock = (width = 1200) =>
    ({
      width,
      height: 720,
      close() {
        closed++
      },
    }) as unknown as ImageBitmap
  Object.defineProperty(globalThis, 'ImageCapture', {
    configurable: true,
    value: class {
      constructor(value: unknown) {
        assert.equal(value, track)
        opened++
      }
      grabFrame() {
        return new Promise<ImageBitmap>((resolve) => {
          finish = resolve
        })
      }
    },
  })
  const live = get(),
    expected = mock()
  finish(expected)
  assert.equal(await live, expected)
  assert.equal(closed, 0)
  const revoking = get()
  track.enabled = false
  finish(mock())
  assert.equal(await revoking, undefined)
  assert.equal(closed, 1)
  assert.equal(await get(), undefined)
  assert.equal(opened, 2)
  track.enabled = true
  const empty = get()
  finish(mock(0))
  assert.equal(await empty, undefined)
  assert.equal(closed, 2)
  assert.equal(await get(12), undefined)
  finish(mock())
  await Promise.resolve()
  assert.equal(closed, 3)
  Object.defineProperty(globalThis, 'ImageCapture', {
    configurable: true,
    value: class {
      grabFrame() {
        throw Error('unavailable')
      }
    },
  })
  assert.equal(await get(), undefined)
  Reflect.deleteProperty(globalThis, 'ImageCapture')
  assert.equal(await get(), undefined)
})
