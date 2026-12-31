import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const helper = new URL('../scripts/scratch.mjs', import.meta.url).href
test('scratch cleanup is per process and preserves output, even on failure', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'starferry-cleanup-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const scratch = join(cwd, '.scratch')
  mkdirSync(join(scratch, 'verify-archive-ABC123'), { recursive: true })
  const run = (end: string, keep = false) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { makeScratch } from ${JSON.stringify(helper)}
      import { writeFileSync, renameSync, mkdirSync } from 'node:fs'
      import { join } from 'node:path'
      import { strict as assert } from 'node:assert'
      assert.throws(() => makeScratch('../escape'))
      const dir = makeScratch('verify-archive')
      writeFileSync(join(dir, 'sample.bin'), 'fixture')
      makeScratch('host')
      writeFileSync('result.json', '{}')
      ${end}
    `,
      ],
      { cwd, encoding: 'utf8', env: { ...process.env, STARFERRY_KEEP_TEMP: keep ? '1' : '0' } },
    )
  for (const code of [0, 9]) {
    const child = run('process.exitCode = ' + code)
    assert.equal(child.status, code, child.stderr)
    assert.deepEqual(readdirSync(scratch), ['verify-archive-ABC123'])
    assert.ok(existsSync(join(cwd, 'result.json')))
  }
  const swapped = run("renameSync(dir, 'moved'); mkdirSync(dir)")
  assert.equal(swapped.status, 0, swapped.stderr)
  assert.match(swapped.stderr, /directory replaced/)
  assert.equal(readdirSync(scratch).length, 2)
  const kept = run('', true)
  assert.equal(kept.status, 0, kept.stderr)
  assert.equal(readdirSync(scratch).length, 4)
})
