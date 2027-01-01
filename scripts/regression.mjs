import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

const label =
  process.argv.find((arg) => arg.startsWith('--label='))?.slice(8) ||
  new Date().toISOString().replace(/[-:.]/g, '')
if (!/^[a-zA-Z0-9_-]{1,42}$/.test(label)) throw Error('Invalid test folder')
const output = resolve('test-results', 'suite-' + label)
if (existsSync(output)) throw Error('Provide a new --label to keep previous test results')
mkdirSync(output, { recursive: true })
const flags = new Set(process.argv.slice(2))
const cases = []
const add = (name, argv, seconds = 155, env = {}) => cases.push({ name, argv, seconds, env })
const tsx = ['--import', 'tsx']
if (!flags.has('--skip-build')) add('build', ['scripts/build.mjs'])
if (flags.has('--with-bridges')) add('network-build', ['scripts/network-build.mjs'], 1200)
const typescript = createRequire(import.meta.url).resolve('typescript/package.json')
add('typecheck', [resolve(typescript, '../bin/tsc'), '--noEmit'])
add('unit', [
  ...tsx,
  '--test',
  ...readdirSync('tests')
    .filter((file) => file.endsWith('.test.ts'))
    .sort()
    .map((file) => 'tests/' + file),
])
add('ui', ['scripts/check-ui.mjs'])
add('desktop-web', ['scripts/e2e.mjs'], 310)
for (const name of [
  'capture',
  'recover',
  'safety',
  'launch',
  'book',
  'trust',
  'identity',
  'code',
  'join',
  'qr',
  'mobile',
  'tv',
  'game',
  'input-loss',
  'audio',
  'grid',
  'snapshot',
  'movie',
  'clip',
  'batch',
  'catalog',
  'resume',
  'diagnostic',
]) {
  add(name, ['scripts/' + name + '-check.mjs'], 195)
}
add('windows', ['scripts/windows-check.mjs'], 175)
add('board', ['scripts/board-check.mjs'], 175)
add('region', ['scripts/region-check.mjs'])
add('device-profile', ['scripts/device-profile-check.mjs'], 180)
add('wake', ['scripts/wake-check.mjs'], 160)
add('inbox', ['scripts/inbox-check.mjs'])
add('group', ['scripts/group-check.mjs'])
add('protection', ['scripts/protection-check.mjs'])
add('playout', ['scripts/playout-check.mjs'])
add('rtc-video', ['scripts/rtc-picture-check.mjs'])
add('rtc-player', ['scripts/rtc-picture-check.mjs', '--player'])
add('precision', ['scripts/precision-check.mjs'])
add('voice', ['scripts/voice-check.mjs'])
add('record-loss', ['scripts/record-loss-check.mjs'])
add('viewport', ['scripts/viewport-check.mjs'])
add('mouse', ['scripts/mouse-check.mjs'], 190)
add('desktop-tools', ['scripts/desktop-tools-check.mjs'], 195)
if (process.platform === 'win32') add('window-command', ['scripts/window-command-check.mjs'], 55)
add('virtual-screen', ['scripts/virtual-screen-check.mjs'], 175)
add('split', ['scripts/split-check.mjs'])
add('compact', ['scripts/compact-check.mjs'], 160)
add('cover', ['scripts/cover-check.mjs'])
add('layouts', [...tsx, 'scripts/layout-check.mjs'])
add('pads', ['scripts/pad-check.mjs'])
add('lifecycle', ['scripts/lifecycle-check.mjs'])
add('guide', ['scripts/guide-check.mjs'])
add('setup', ['scripts/setup-check.mjs'])
add('handbook', ['scripts/handbook-check.mjs'])
add('library', ['scripts/library-check.mjs'])
add('web-host', [...tsx, 'scripts/web-host-check.mjs'])
add('network', [...tsx, 'scripts/network-check.mjs'])
add('browser-rejoin', [...tsx, 'scripts/browser-rejoin.mjs'], 55)
add('browser-private', [...tsx, 'scripts/browser-private-check.mjs', '--slow-start'], 90)
add('relay', [...tsx, 'scripts/relay-check.mjs'])
if (flags.has('--with-bridges')) {
  add('paired-path', ['scripts/paired-check.mjs'], 345)
  add('stream-path', ['scripts/stream-check.mjs'], 545)
  add('handoff', ['scripts/handoff-check.mjs'], 240)
  add('path-switch', ['scripts/path-switch.mjs'], 140)
  add('frames', ['scripts/frame-check.mjs'], 120)
  add('frames-photos', ['scripts/frame-check.mjs', '--photos'], 100)
  add('frames-player', ['scripts/frame-check.mjs', '--player'], 120)
  if (flags.has('--with-avc')) add('frames-avc', ['scripts/frame-check.mjs', '--avc-stall'], 120)
  add('travel-storage', ['scripts/travel-storage.mjs'], 65)
  add('browser-setup', ['scripts/browser-setup.mjs'], 85)
  if (flags.has('--bench')) {
    add('stream-shaped', ['scripts/stream-conditions.mjs', '--label=shaped-' + label], 235)
    add('stream-photos', ['scripts/stream-conditions.mjs', '--label=photos-' + label, '--jpeg'], 235)
    if (flags.has('--with-avc'))
      add('stream-avc', ['scripts/stream-conditions.mjs', '--label=avc-' + label, '--avc'], 235)
  }
}
if (flags.has('--with-assist')) {
  add('mac-input', ['scripts/mac-input.mjs'], 300)
  add('linux-input', ['scripts/linux-input.mjs'], 300)
  add('assist-build', ['scripts/assist-build.mjs', '--test'], 310)
  add('assist', ['scripts/assist-check.mjs'], 180)
}
if (flags.has('--with-pocket')) {
  add('android-wire', [...tsx, 'scripts/android-transport.mjs'], 100)
  add(
    'android-storage',
    ['scripts/android-storage.mjs', ...(flags.has('--large') ? ['--large'] : [])],
    130,
  )
  add('android-build', ['scripts/android-build.mjs'], 150)
  add('android-verify', ['scripts/android-build.mjs', '--verify'], 90)
  add('android-client', [...tsx, 'scripts/android-check.mjs'], 220)
  add('android-errors', ['scripts/connect-help-check.mjs'], 80)
  add('android-path', [...tsx, 'scripts/android-path.mjs'], 190)
  add('android-tv', [...tsx, 'scripts/android-tv.mjs'], 145)
}
if (flags.has('--with-private')) {
  add('private-session', ['scripts/private-session.mjs'], 100)
  add('android-private', ['scripts/android-build.mjs', '--private'], 165)
  add('android-private-verify', ['scripts/android-build.mjs', '--private', '--verify'], 100)
  add('private-path', [...tsx, 'scripts/embedded-check.mjs'], 175)
  add(
    'private-profile',
    [...tsx, 'scripts/embedded-check.mjs', '--saved-profile', '--day', '--restart', '--video=avc'],
    205,
  )
  add(
    'private-wake',
    [...tsx, 'scripts/embedded-check.mjs', '--wake', '--day', '--restart', '--video=avc'],
    205,
  )
  if (flags.has('--with-avc')) {
    for (const variant of ['motion', 'slow-motion'])
      add(
        'private-pointer-' + variant,
        [...tsx, 'scripts/embedded-check.mjs', '--video=' + variant, '--pointer'],
        175,
      )
  }
  add('private-pair', [...tsx, 'scripts/embedded-check.mjs', '--pair', '--slow'], 225)
  add(
    'private-rejoin',
    [
      ...tsx,
      'scripts/embedded-check.mjs',
      '--pair',
      '--wait',
      '--day',
      '--switch',
      '--departure',
      '--restart',
      '--delayed-close',
      '--lost-wait',
      '--lost-first',
      '--route-gap',
    ],
    245,
  )
  if (flags.has('--with-avc'))
    for (const video of ['avc', 'encode', 'decode', 'legacy', 'decline', 'motion', 'slow-motion'])
      add('private-video-' + video, [...tsx, 'scripts/embedded-check.mjs', '--video=' + video], 160)
}
if (flags.has('--with-turn')) {
  add('proxy-turn', [...tsx, 'scripts/relay-check.mjs', '--proxy', '--turn'])
  add('conditions', [...tsx, 'scripts/relay-check.mjs', '--proxy', '--turn', '--conditions'], 200)
}
if (flags.has('--bench')) add('quality', ['scripts/quality-check.mjs'], 360)
if (flags.has('--large')) add('resume-384', ['scripts/resume-check.mjs'], 420, { MB: '384' })
const selected = process.argv
  .find((arg) => arg.startsWith('--only='))
  ?.slice(7)
  .split(',')
const plan = selected ? cases.filter((c) => selected.includes(c.name)) : cases
if (!plan.length || (selected && selected.some((id) => !plan.some((c) => c.name === id))))
  throw Error('No such test')
const started = Date.now(),
  rows = []
let state = 'running',
  current = '',
  nativeDigest = '',
  webVersion = ''
const report = () => {
  writeFileSync(
    join(output, 'summary.json'),
    JSON.stringify(
      {
        label,
        state,
        started: new Date(started),
        at: new Date(),
        durationSec: Math.round((Date.now() - started) / 1000),
        plan: plan.map((x) => x.name),
        current,
        successful: rows.filter((r) => r.pass).length,
        failures: rows.filter((r) => !r.pass).map((r) => r.name),
        nativeDigest,
        webVersion,
        rows,
      },
      null,
      2,
    ),
  )
}
for (const { name, argv, seconds, env } of plan) {
  current = name
  report()
  const mark = Date.now()
  const logPath = join(output, name + '.log')
  const log = openSync(logPath, 'wx')
  const options = {
    env: { ...process.env, MB: '48', ...env },
    windowsHide: true,
    stdio: ['ignore', log, log],
    timeout: seconds * 1000,
  }
  console.log(new Date().toISOString(), name, '…')
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, argv, options)
    child.once('error', (error) => resolve({ error: error.message }))
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  closeSync(log)
  const duration = (Date.now() - mark) / 1000
  const row = { name, pass: result.code === 0, duration, ...result }
  if (name === 'unit') {
    const text = readFileSync(logPath, 'utf8')
    for (const key of ['tests', 'pass', 'fail', 'skipped', 'cancelled'])
      row['unit_' + key] = Number(text.match(new RegExp('# ' + key + ' (\\d+)'))?.[1] || 0)
    row.pass = row.pass && row.unit_tests > 0 && row.unit_tests === row.unit_pass
  }
  if (
    (!nativeDigest || name === 'build') &&
    existsSync('build/desktop/main.cjs') &&
    existsSync('build/web/index.html')
  ) {
    nativeDigest = createHash('sha256').update(readFileSync('build/desktop/main.cjs')).digest('hex')
    webVersion =
      readFileSync('build/web/index.html', 'utf8').match(/assets\/index-[\w-]+\.js/)?.[0] || ''
  }
  rows.push(row)
  current = ''
  report()
  console.log(row.pass ? 'PASS' : 'FAILED', name, duration + 's')
  if (!row.pass) {
    process.exitCode = 1
    console.log('Review log', logPath)
    if (name === 'build') break
  }
}
state = rows.length === plan.length && rows.every((row) => row.pass) ? 'passed' : 'failed'
report()
console.log(state, rows.filter((r) => r.pass).length + '/' + plan.length, join(output, 'summary.json'))
