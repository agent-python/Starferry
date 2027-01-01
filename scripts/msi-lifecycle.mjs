// Local Windows integration test. Only two text-only fixtures with a fresh identity are registered.
// No executable from the product, desktop shortcut, shared directory or remote access service.
import { buildMSI } from './build-msi.mjs'
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const nonce = randomBytes(6).toString('hex')
const testPath = join(process.env.LOCALAPPDATA, 'Starferry-Test-' + nonce)
assert(!fs.existsSync(testPath))
const work = fs.mkdtempSync(resolve('.scratch/msi-lifecycle-'))
const app = join(work, 'fixture')
fs.mkdirSync(app)
const products = []
let n = 0
function runMSI(...args) {
  const log = join(work, String(++n) + '.log')
  const result = spawnSync(
    join(process.env.SystemRoot, 'System32', 'msiexec.exe'),
    [...args, '/qn', '/norestart', '/L*V', log],
    { windowsHide: true, timeout: 90000 },
  )
  console.log('Fixture process', n, result.status)
  if (result.status !== 0 && result.status !== 1605) console.log('Diagnostic log:', log)
  return result.status
}
try {
  for (const version of ['1.0.0', '1.1.0']) {
    fs.writeFileSync(join(app, '星渡远程.exe'), 'MSI fixture text ' + version)
    if (!products.length) fs.writeFileSync(join(app, 'retired.txt'), 'old')
    else fs.unlinkSync(join(app, 'retired.txt'))
    const msi = join(work, version + '.msi')
    const { product } = buildMSI(app, msi, version, nonce)
    products.push({ product, msi })
    assert.equal(runMSI('/i', msi), 0)
    assert.equal(fs.readFileSync(join(testPath, '星渡远程.exe'), 'utf8'), 'MSI fixture text ' + version)
    assert.equal(fs.existsSync(join(testPath, 'retired.txt')), version === '1.0.0')
  }
  assert.equal(runMSI('/i', products[0].msi), 1603)
  assert.equal(fs.readFileSync(join(testPath, '星渡远程.exe'), 'utf8'), 'MSI fixture text 1.1.0')
} finally {
  for (const p of products.reverse()) assert([0, 1605].includes(runMSI('/x', '{' + p.product + '}')))
  assert(!fs.existsSync(testPath))
}
console.log('Install, major upgrade, removal of old content, downgrade block, uninstall verified')
fs.rmSync(work, { recursive: true, force: true })
