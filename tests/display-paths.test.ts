import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { parsePaths, detectPath } from '../src/desktop/display-paths'

test('Display path parsing keeps negative monitor positions and compares physical pixels, not CSS sizes', () => {
  const paths = parsePaths('0 0 1920 1080 5\r\n-2880 -200 2880 1800 17\r\n0 1080 1920 1080 16\r\n')
  assert.equal(paths.length, 3)
  assert.equal(detectPath(paths, paths[0]), undefined)
  assert.equal(detectPath(paths, paths[1]), 'virtual')
  assert.equal(detectPath(paths, { x: -2881, y: -199, width: 2879, height: 1802 }), 'virtual')
  assert.equal(detectPath(paths, { x: -1920, y: -133, width: 1920, height: 1200 }), undefined)
  assert.equal(detectPath(paths, paths[2]), 'indirect')
  assert.equal(detectPath(paths), undefined)
})

test('Mirrored virtual outputs and ordinary USB displays never qualify as an independent virtual screen', () => {
  const raw = '0 0 1920 1080 17'
  for (const tech of [5, 16, 17, -2147483648]) {
    const mirrored = parsePaths(raw + '\n0 0 1920 1080 ' + tech)
    assert.equal(detectPath(mirrored, mirrored[1]), 'mirror')
  }
  const other = parsePaths('0 0 1080 1920 18')
  assert.equal(detectPath(other, other[0]), undefined)
})

test('Conflicting or incomplete native output is discarded as a unit', () => {
  for (const bad of [
    '',
    'garbage',
    '0 0 800 600',
    '0 0 0 900 17',
    '0 -1 -400 600 17',
    '0 0 800 600 17\n0 0 800 600 -',
    '0 0 65537 600 17',
    '0 0 800 600 9999999999',
    '0 0 800 600 17\n'.repeat(257),
    ' '.repeat(16385),
  ]) {
    assert.deepEqual(parsePaths(bad), [])
  }
})
