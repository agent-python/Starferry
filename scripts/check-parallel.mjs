import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { projectFiles } from './source.mjs'
import assert from 'node:assert/strict'
if (!existsSync('upstream.json')) throw Error('请在本地合并工作目录运行检查')
const baseline = JSON.parse(readFileSync('upstream.json'))
for (const [file, needle] of Object.entries({
  'src/ui/Session.tsx': '<PhoneDock',
  'src/ui/Mobile.tsx': 'coarse',
  'src/desktop/main.ts': 'restoreStandby',
  'src/ui/Companion.tsx': '<WakeGuide',
  'src/ui/Travel.tsx': '<StandbyWake',
  'src/client/avc.ts': 'canPreferHardware',
  'scripts/windows_update.py': 'Starferry-1.5.3-merged-test',
}))
  assert(readFileSync(file, 'utf8').includes(needle), '功能缺失 ' + file)
const prev = process.cwd()
process.chdir('../next154-touch')
const all = projectFiles()
const changed = [...new Set([...all, ...Object.keys(baseline)])].filter(
  (f) =>
    !all.includes(f) ||
    !existsSync(f) ||
    createHash('sha256').update(readFileSync(f)).digest('hex') !== baseline[f],
)
process.chdir(prev)
if (changed.length) {
  console.error('另一个窗口有待复核的修改', changed)
  process.exitCode = 1
} else console.log('Matched', all.length, 'files and integration checks')
