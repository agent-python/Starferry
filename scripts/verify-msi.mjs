// Extract the real package without registering the application in the Windows profile.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { release, version } from './release-path.mjs'
const output = mkdtempSync(resolve('.scratch/msi-image-'))
const msi = join(release, 'Starferry-Windows-x64-' + version + '.msi')
const log = resolve('test-results/msi-image.log')
let total = 0
const sum = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
try {
  execFileSync(
    join(process.env.SystemRoot, 'System32/msiexec.exe'),
    ['/a', msi, 'TARGETDIR=' + output, '/qn', '/norestart', '/L*V', log],
    { windowsHide: true, timeout: 120000 },
  )
  const view = readdirSync(output, { recursive: true, withFileTypes: true })
  const exe = view.filter((f) => f.isFile() && f.name === '星渡远程.exe')
  assert.equal(exe.length, 1)
  const dir = exe[0].parentPath
  const source = join(release, '星渡远程')
  for (const rel of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!rel.isFile()) continue
    const path = join(rel.parentPath, rel.name)
    assert.equal(sum(path), sum(join(dir, path.slice(source.length + 1))), rel.name)
    total++
  }
  assert(total > 20)
  assert.equal(view.filter((f) => f.isFile() && !f.name.endsWith('.msi')).length, total)
  console.log('MSI administrative image matched', total, 'files')
} finally {
  rmSync(output, { recursive: true, force: true })
}
