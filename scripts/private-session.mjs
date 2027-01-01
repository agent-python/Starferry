import { makeScratch } from './scratch.mjs'
import { spawnSync } from 'node:child_process'
import { join, delimiter } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

const runtime = process.env.JAVA_HOME
const android = process.env.STAR_ANDROID_TOOLS
if (!runtime || !android) throw Error('Set JAVA_HOME and STAR_ANDROID_TOOLS')
mkdirSync('.scratch', { recursive: true })
const out = makeScratch('private-session')
const jars = ['json-test.jar', 'websocket.jar', 'slf4j-api.jar', 'slf4j-nop.jar'].map((name) =>
  join(android, name),
)
const cp = [out, ...jars].join(delimiter)
const run = (name, args) => {
  const cmd = join(runtime, 'bin', name + (process.platform === 'win32' ? '.exe' : ''))
  const proc = spawnSync(cmd, args, { windowsHide: true, timeout: 45000, encoding: 'utf8' })
  if (proc.status !== 0) throw Error(proc.stderr || proc.error?.message || name + ' failed')
  return proc.stdout.trim()
}
run('javac', [
  '--release',
  '17',
  '-encoding',
  'UTF-8',
  '-Xlint:all',
  '-Werror',
  '-cp',
  cp,
  '-d',
  out,
  'android/src/SignalClient.java',
  'android/src/PairChannel.java',
  'android/src/PairVault.java',
  'android/embedded/PrivateSocket.java',
  'android/embedded/PrivateRecords.java',
  'android/embedded/PrivateSession.java',
  'android/src/RouteSample.java',
  'android/check/RouteCheck.java',
  'android/check/PrivateCheck.java',
  'android/check/PrivateSessionCheck.java',
])
const checks = run('java', [
  '-Dfile.encoding=UTF-8',
  '-cp',
  cp,
  'app.starferry.pocket.PrivateCheck',
]).split(/\r?\n/)
if (checks.length < 2 || checks.some((line) => !line.endsWith(' passed')))
  throw Error('Missing JVM checks')
mkdirSync('test-results', { recursive: true })
writeFileSync(
  'test-results/private-session.json',
  JSON.stringify(
    { state: 'passed', at: new Date(), scope: 'JVM with simulated identity and login', checks },
    null,
    2,
  ),
)
console.log(checks.join('\n'))
