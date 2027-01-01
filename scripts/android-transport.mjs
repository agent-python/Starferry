import { makeScratch } from './scratch.mjs'
import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve, delimiter } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { WebSocketServer } from 'ws'
import { identity, fingerprint } from '../src/service/certificate.ts'
import { announce } from '../src/service/discovery.ts'

const runtime = process.env.JAVA_HOME
const android = process.env.STAR_ANDROID_TOOLS
if (!runtime || !android) throw Error('Set JAVA_HOME and STAR_ANDROID_TOOLS')
const program = (name) => join(runtime, 'bin', name + (process.platform === 'win32' ? '.exe' : ''))
const main = 'app.starferry.pocket.BridgeCheck'
const compileArgs = ['-encoding', 'UTF-8', '--release', '11']
const jars = ['websocket.jar', 'slf4j-api.jar', 'slf4j-nop.jar', 'json-test.jar'].map((f) =>
  join(android, f),
)
const options = { windowsHide: true, timeout: 30000, encoding: 'utf8' }
mkdirSync('.scratch', { recursive: true })
const out = makeScratch('android-check')
const cp = [out, ...jars].join(delimiter)
const displayCp = [cp, join(android, 'android-36.jar')].join(delimiter)
const compiled = spawnSync(
  program('javac'),
  [
    ...compileArgs,
    '-cp',
    displayCp,
    '-d',
    out,
    'android/src/SignalClient.java',
    'android/src/DisplayRecovery.java',
    'android/src/RendererCheck.java',
    'android/check/DisplayCheck.java',
    'android/embedded/PrivateSocket.java',
    'android/src/Nearby.java',
    'android/src/LanWake.java',
    'android/check/LanWakeCheck.java',
    'android/src/PairChannel.java',
    'android/src/PairVault.java',
    'android/check/NearbyCheck.java',
    'android/check/PairCheck.java',
    'android/check/BridgeCheck.java',
  ],
  options,
)
if (compiled.status !== 0) throw Error(compiled.stderr || compiled.error?.message)
const display = spawnSync(
  program('java'),
  ['-cp', displayCp, 'app.starferry.pocket.DisplayCheck'],
  options,
)
assert.equal(display.stdout?.trim(), 'display checked', display.stderr)
const args = [
  '-Dfile.encoding=UTF-8',
  '-Dstdout.encoding=UTF-8',
  '-Dstderr.encoding=UTF-8',
  '-cp',
  cp,
  main,
]
const smoke = spawnSync(program('java'), [...args, '--check'], options)
assert.equal(smoke.stdout?.trim(), 'checked', smoke.stderr)

const root = join(out, 'test-vault')
const key = randomBytes(32).toString('base64url')
export function queryPair({ origin, fp, target, type }) {
  assert.ok(['pair-check', 'pair-forget', 'pair-clear'].includes(type))
  const input = JSON.stringify({ root, key, origin, fp, target, type }) + '\n'
  const run = spawnSync(program('java'), [...args, '--query'], { ...options, input })
  if (run.status !== 0 || !/^\d+$/.test(run.stdout.trim())) throw Error('Pair status test failed')
  return Number(run.stdout.trim())
}
export function openTestWire(
  origin,
  fp,
  handle,
  { target = '', pair = 'none', seconds = 125, channel = false } = {},
) {
  assert.ok(Number.isSafeInteger(seconds) && seconds >= 125 && seconds <= 14400)
  assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/)
  assert.match(fp, /^[a-f0-9]{64}$/)
  const child = spawn(program('java'), args, {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: seconds * 1000 + 10000,
  })
  child.stdin.on('error', () => {})
  const lines = createInterface({ input: child.stdout })
  let done = false,
    stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (s) => {
    stderr += s.slice(0, 200)
  })
  const emit = (type, raw) => {
    if (done) return
    if (type === 'closed' || type === 'fail') done = true
    handle(type, raw)
  }
  lines.on('line', (line) => (line.startsWith('data ') ? emit('data', line.slice(5)) : emit(line)))
  const finished = new Promise((resolve) =>
    child.once('close', (code) => {
      if (!done) emit('closed')
      resolve({ code, stderr })
    }),
  )
  child.stdin.write(
    JSON.stringify({ root, key, target, pair, seconds, channel }) + '\n' + origin + '\n' + fp + '\n',
  )
  return {
    send: (raw) => {
      assert.ok(!/[\n\r]/.test(raw))
      if (!done) child.stdin.write('send ' + raw + '\n')
    },
    close: () => {
      done = true
      child.stdin.end('quit\n')
    },
    finished,
  }
}
export async function findTestHost({ name, id, origin, fp }) {
  const nic = {
    name: 'Test',
    address: '127.0.0.1',
    netmask: '255.255.255.0',
    mac: '02:04:06:08:00:01',
    broadcast: '127.0.0.255',
  }
  assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/)
  const server = await announce(nic, { name, id, port: Number(new URL(origin).port) }, true, fp)
  try {
    const child = spawn(
      program('java'),
      [...args.slice(0, -1), 'app.starferry.pocket.NearbyCheck', String(server.port)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 16000 },
    )
    let data = '',
      errors = ''
    child.stdout.setEncoding('utf8').on('data', (v) => (data += v))
    child.stderr.setEncoding('utf8').on('data', (v) => (errors += v))
    const [exit] = await once(child, 'close')
    assert.equal(exit, 0, errors)
    const result = JSON.parse(data)
    assert.deepEqual(result, [{ name, id, origin, fingerprint: fp }])
    return result
  } finally {
    server.close()
  }
}
async function loopback(address, correct, channel = false, closeCode = 0) {
  const tls = await identity(address)
  const server = createServer({ ...tls, minVersion: 'TLSv1.2' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'https://127.0.0.1:' + server.address().port
  const wss = new WebSocketServer({ server, path: '/v1/peer', maxPayload: 96 * 1024 })
  let upgrades = 0,
    received = ''
  wss.on('connection', (socket, req) => {
    upgrades++
    assert.equal(req.headers.origin, channel ? 'https://100.96.40.11:43826' : origin)
    socket.once('message', (text) => {
      received = String(text)
      if (closeCode) return socket.close(closeCode)
      socket.send('{"reply":"星渡已连接🌐"}')
    })
  })
  const events = []
  const wire = openTestWire(
    origin,
    correct ? fingerprint(tls.cert) : '0'.repeat(64),
    (type, data) => {
      events.push(type)
      if (type === 'open') setTimeout(() => wire.send('{"type":"测试连接"}'), channel ? 175 : 0)
      if (type === 'data') {
        assert.deepEqual(JSON.parse(data), { reply: '星渡已连接🌐' })
        wire.close()
      }
    },
    { channel },
  )
  const timer = setTimeout(() => wire.close(), 14000)
  try {
    const result = await wire.finished
    assert.equal(result.code, 0, result.stderr)
    const allowed = correct && address === (channel ? '100.96.40.11' : '127.0.0.1')
    const expected = closeCode === 1008 ? 'fail' : closeCode ? 'closed' : 'data'
    assert.deepEqual(events, allowed ? ['open', expected] : ['fail'])
    assert.equal(upgrades, allowed ? 1 : 0)
    assert.equal(received, allowed ? '{"type":"测试连接"}' : '')
  } finally {
    clearTimeout(timer)
    wire.close()
    for (const socket of wss.clients) socket.terminate()
    wss.close()
    server.close()
    server.closeAllConnections()
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = spawnSync(program('java'), [...args, '--pairs', join(out, 'pair-check')], options)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'passed')
  await loopback('127.0.0.1', false)
  await loopback('127.0.0.2', true)
  await loopback('127.0.0.1', true)
  await loopback('100.96.40.11', false, true)
  await loopback('100.96.40.12', true, true)
  await loopback('100.96.40.11', true, true)
  await loopback('100.96.40.11', true, true, 1008)
  await loopback('100.96.40.11', true, true, 1012)
  await findTestHost({
    name: '书房电脑',
    id: '123456789',
    origin: 'https://127.0.0.1:43826',
    fp: '78'.repeat(32),
  })
  const report = {
    state: 'passed',
    at: new Date(),
    validAccepted: true,
    invalidPinPreventedUpgrade: true,
    wrongIpPreventedUpgrade: true,
    unicodeRoundtrip: true,
    isolatedJvmPairing: true,
    discoveryLoopback: true,
    lanWakePacketAndSubnet: true,
    realWakeDatagrams: 0,
    privateSocketRoundtrip: true,
    privateSocketPinAndAddressChecked: true,
    privatePolicyRejectedAndRestartRetryable: true,
    deviceKeystore: false,
  }
  mkdirSync('test-results', { recursive: true })
  writeFileSync('test-results/android-transport.json', JSON.stringify(report, null, 2))
  console.log(report)
}
