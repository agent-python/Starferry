import { execFile } from 'node:child_process'
import type { Bounds } from './input'
import type { Display } from '../shared/protocol'

type DisplayPath = Bounds & { technology: number }

export function parsePaths(raw: string): DisplayPath[] {
  if (raw.length > 16384 || !raw.trim()) return []
  const list: DisplayPath[] = []
  for (const row of raw.trim().split(/\r?\n/)) {
    if (!/^-?\d{1,7} -?\d{1,7} \d{1,5} \d{1,5} -?\d{1,10}$/.test(row)) return []
    const [x, y, width, height, technology] = row.split(' ').map(Number)
    if (technology < -2147483648 || technology > 2147483647) return []
    if (width < 1 || height < 1 || width > 65536 || height > 65536 || list.length >= 256) return []
    list.push({ x, y, width, height, technology })
  }
  return list
}

export function detectPath(all: DisplayPath[], bounds?: Bounds): Display['pathType'] {
  if (!bounds) return
  const matched = all.filter(
    (p) =>
      Math.abs(p.x - bounds.x) <= 2 &&
      Math.abs(p.y - bounds.y) <= 2 &&
      Math.abs(p.width - bounds.width) <= 2 &&
      Math.abs(p.height - bounds.height) <= 2,
  )
  if (matched.length > 1) return 'mirror'
  const tech = matched[0]?.technology
  // Indirect wired displays also include real USB screens. Only classify
  // technology 17, the Windows virtual output, as definitely virtual.
  if (tech === 17) return 'virtual'
  if (tech === 16) return 'indirect'
}

export function readPaths(executable: string) {
  return new Promise<DisplayPath[]>((resolve) => {
    if (process.platform !== 'win32') return resolve([])
    execFile(
      executable,
      ['--display-paths'],
      { windowsHide: true, timeout: 1400, maxBuffer: 16384, encoding: 'utf8' },
      (err, stdout) => resolve(err ? [] : parsePaths(stdout)),
    )
  })
}
