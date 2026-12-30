import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { openBrowser, collect } from './browser.mjs'

// Give the browser an isolated HTTPS origin. All resource loads here are
// fulfilled locally, without using an actual peer or the user's network.
const src = (
  await build({
    entryPoints: ['src/client/travel.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'StarVisits',
    target: 'es2022',
    write: false,
  })
).outputFiles[0].text
const browser = await openBrowser()
const errors = [],
  rows = []
try {
  const page = await browser.newPage()
  collect(page, 'visits', errors)
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (
      u.protocol !== 'https:' ||
      !['100.66.0.16', '100.66.0.17', '127.0.0.1', 'starferry.citrus.ts.net'].includes(u.hostname) ||
      u.port !== '43826'
    )
      return route.abort()
    if (u.pathname === '/app.js')
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: src })
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><script src="/app.js"></script>',
    })
  })
  const origin = 'https://100.66.0.16:43826'
  await page.goto(origin)
  const first = await page.evaluate(async () => {
    if (!isSecureContext) throw Error('secure fixture required')
    const dest = { origin: location.origin, id: '873401278', fingerprint: 'f'.repeat(64) }
    const enroll = await StarVisits.enrollPhone(dest)
    const id = enroll.device.id
    const info = {
      hostId: dest.id,
      remoteName: 'Office',
      mode: 'control',
      route: 'lan',
      mobile: true,
      travel: { id, expires: Date.now() + 3600000, returning: false },
    }
    const wrongHost = await enroll.save({ ...info, hostId: '111111111' })
    const before = await StarVisits.returnDevices()
    const original = IDBFactory.prototype.open
    let count = 0
    // Delay one database callback beyond the old 3-second timeout. The
    // actual read + write still run in one real browser transaction.
    IDBFactory.prototype.open = function (...args) {
      count++
      const open = original.apply(this, args)
      Object.defineProperty(open, 'onsuccess', {
        set(cb) {
          this.addEventListener('success', () => setTimeout(() => cb.call(open), 3700))
        },
      })
      return open
    }
    const start = performance.now()
    let persisted = false
    try {
      persisted = await enroll.save(info)
    } finally {
      IDBFactory.prototype.open = original
    }
    const elapsed = performance.now() - start
    const after = await StarVisits.returnDevices()
    return {
      before: before.length,
      wrongHost,
      after: after.length,
      count,
      persisted,
      elapsed: Math.round(elapsed),
      safe: !JSON.stringify(after).includes('privateKey'),
    }
  })
  rows.push(first)
  assert.ok(
    first.before === 0 &&
      !first.wrongHost &&
      first.after === 1 &&
      first.count === 1 &&
      first.elapsed >= 3600 &&
      first.persisted &&
      first.safe,
  )
  await page.goto('https://100.66.0.17:43826')
  assert.deepEqual(await page.evaluate(() => StarVisits.returnDevices()), [])
  await page.goto(origin)
  const restored = await page.evaluate(async () => {
    const [row] = await StarVisits.returnDevices()
    const question = { type: 'travelChallenge', id: row.id, hostId: row.dest.id, nonce: 'r'.repeat(43) }
    const response = await StarVisits.answerChallenge(row.dest, question)
    const blocked = []
    for (const dest of [
      { ...row.dest, fingerprint: 'd'.repeat(64) },
      { ...row.dest, origin: 'https://100.66.0.17:43826' },
      { ...row.dest, id: '111111111' },
    ]) {
      blocked.push(
        await StarVisits.answerChallenge(dest, question).then(
          () => false,
          () => true,
        ),
      )
    }
    await StarVisits.forgetReturn(row.id)
    const gone = await StarVisits.answerChallenge(row.dest, question).then(
      () => false,
      () => true,
    )
    const entries = (await StarVisits.returnDevices()).length
    return {
      proof: response.type === 'travelProof' && response.signature.length === 86,
      blocked,
      gone,
      entries,
    }
  })
  rows.push(restored)
  assert.ok(
    restored.proof && restored.blocked.every(Boolean) && restored.gone && restored.entries === 0,
  )
  await page.goto('https://starferry.citrus.ts.net:43826')
  const trusted = await page.evaluate(async () => {
    const dest = { origin: location.origin, id: '873401278', fingerprint: '' }
    if (await StarVisits.enrollPhone({ ...dest, fingerprint: 'a'.repeat(64) }))
      throw Error('unexpected fingerprint accepted')
    const approval = await StarVisits.enrollPhone(dest)
    return approval.save({
      hostId: dest.id,
      route: 'lan',
      mobile: true,
      mode: 'watch',
      remoteName: 'Office',
      travel: { id: approval.device.id, expires: Date.now() + 3600000, returning: false },
    })
  })
  assert.ok(trusted)
  await page.reload()
  assert.ok(
    await page.evaluate(async () => {
      const [saved] = await StarVisits.returnDevices()
      const proof = await StarVisits.answerChallenge(saved.dest, {
        id: saved.id,
        type: 'travelChallenge',
        hostId: saved.dest.id,
        nonce: 'n'.repeat(43),
      })
      await StarVisits.forgetReturn(saved.id)
      return !!proof && proof.signature.length === 86
    }),
  )
  rows.push({ systemTrustedSite: true })
  await page.goto('https://127.0.0.1:43826')
  assert.equal(
    await page.evaluate(
      async () =>
        !!(await StarVisits.enrollPhone({
          origin: location.origin,
          id: '873401278',
          fingerprint: 'f'.repeat(64),
        })),
    ),
    false,
  )
  assert.deepEqual(errors, [])
  writeFileSync('test-results/travel-storage.json', JSON.stringify({ state: 'passed', rows }, null, 2))
  console.log('PASS isolated phone storage', rows)
} finally {
  await browser.close()
}
