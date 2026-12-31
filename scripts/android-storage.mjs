import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'

const runtime = process.env.JAVA_HOME
if (!runtime) throw Error('Specify a JDK in JAVA_HOME')
const program = (name) => join(runtime, 'bin', name + (process.platform === 'win32' ? '.exe' : ''))
const options = { windowsHide: true, timeout: 65000, encoding: 'utf8' }
mkdirSync('.scratch', { recursive: true })
const out = makeScratch('storage-jvm')
const dir = mkdtempSync(join(out, 'test-'))
const compiled = spawnSync(
  program('javac'),
  [
    '-encoding',
    'UTF-8',
    '--release',
    '11',
    '-d',
    out,
    'android/src/PrivateInbox.java',
    'android/check/InboxCheck.java',
  ],
  options,
)
if (compiled.status !== 0) throw Error(compiled.stderr || compiled.error?.message)
const args = ['-Xmx24m', '-Dfile.encoding=UTF-8', '-cp', out, 'app.starferry.pocket.InboxCheck']

export async function openTestInbox(seconds = 200) {
  assert.ok(Number.isSafeInteger(seconds) && seconds >= 200 && seconds <= 14400)
  const child = spawn(program('java'), [...args, 'serve', dir], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: seconds * 1000,
  })
  const done = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  assert.equal((await lines.next()).value, 'ready')
  let current = Promise.resolve()
  function message({ type, key = '-', offset, size, hash, raw }) {
    const result = current.then(async () => {
      assert.ok(['reserve', 'append', 'verify', 'drop', 'export', 'end'].includes(type))
      assert.match(key, /^[0-9a-f-]{1,36}$/)
      const n = offset ?? size ?? 0
      assert.ok(Number.isSafeInteger(n))
      const data = hash ?? raw ?? ''
      assert.match(data, /^[a-zA-Z0-9+/=]*$/)
      child.stdin.write([type, key, n, data].join(' ') + '\n')
      const response = (await lines.next()).value
      if (!response || response === 'error') throw Error('JVM inbox operation failed: ' + type)
      return response.startsWith('data ') ? Buffer.from(response.slice(5), 'base64') : Number(response)
    })
    current = result.then(
      () => {},
      () => {},
    )
    return result
  }
  return {
    message,
    async close() {
      await current
      child.stdin.end('exit\n')
      const [code] = await done
      assert.equal(code, 0)
    },
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const large = process.argv.includes('--large')
  const result = spawnSync(program('java'), [...args, large ? 'large' : 'basic', dir], options)
  const bytes = large ? 270 * 1024 * 1024 + 319 : 0
  assert.equal(result.status, 0, result.stderr || String(result.error))
  assert.equal(result.stdout.trim(), 'passed ' + bytes)
  const report = {
    state: 'passed',
    at: new Date(),
    scope: 'PrivateInbox on JVM with isolated directory, no device',
    maxHeapMiB: 24,
    bytes,
    verifiedExport: true,
    cleanup: true,
    fullDiskSimulation: true,
    corruptionDetected: true,
    exportRetry: true,
    stopOnCancel: true,
  }
  mkdirSync('test-results', { recursive: true })
  writeFileSync(
    'test-results/android-storage' + (large ? '-large' : '') + '.json',
    JSON.stringify(report, null, 2),
  )
  console.log(report)
}
