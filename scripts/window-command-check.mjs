// Run the real Electron window transitions on a dedicated empty window only.
// No star session, screen capture, input events, remote peers or OS power calls.
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import electron from 'electron'
import { build } from 'esbuild'
import { makeScratch } from './scratch.mjs'

if (process.platform !== 'win32') {
  console.log('Windows window-state check unavailable on this platform')
  process.exit(0)
}
const root = makeScratch('windows-state'),
  entry = join(root, 'test.cjs')
await build({
  entryPoints: ['tests/window-command.fixture.mjs'],
  outfile: entry,
  platform: 'node',
  bundle: true,
  external: ['electron'],
  format: 'cjs',
  target: 'node22',
  plugins: [
    {
      name: 'no-system-actions',
      setup(b) {
        b.onResolve({ filter: /^(?:node:)?child_process$/ }, () => ({
          path: 'unused',
          namespace: 'guard',
        }))
        b.onLoad({ filter: /.*/, namespace: 'guard' }, () => ({
          contents: "export function execFile(){ throw Error('system actions disabled in this test') }",
        }))
      },
    },
  ],
})
const x = spawnSync(
  electron,
  [
    entry,
    '--user-data-dir=' + join(root, 'data'),
    '--disable-background-networking',
    '--no-first-run',
    '--mute-audio',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
  {
    cwd: process.cwd(),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  },
)
assert.equal(x.status, 0, String(x.error || '') + ' ' + (x.stderr || '').slice(-480))
const result = JSON.parse(readFileSync(join(root, 'result.json'), 'utf8'))
assert.equal(result.state, 'passed')
assert.equal(result.transitions.length, 6)
writeFileSync('test-results/window-command.json', JSON.stringify(result, null, 2))
console.log(result)
