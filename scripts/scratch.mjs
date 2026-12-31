import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// A process can own several profiles, including one reused across app restarts.
// Record only directories we actually created. Never sweep siblings by age or name.
const owned = new Map()

function identity(path) {
  const entry = lstatSync(path, { bigint: true })
  if (!entry.isDirectory() || entry.isSymbolicLink() || realpathSync(path) !== path)
    throw Error('Unexpected scratch directory: ' + path)
  return [entry.dev, entry.ino, entry.birthtimeNs].join(':')
}

function cleanup() {
  for (const [path, id] of owned) {
    try {
      if (identity(path) !== id) throw Error('directory replaced')
      rmSync(path, { recursive: true, maxRetries: 4, retryDelay: 100 })
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Temporary folder retained:', path, error.message)
    }
  }
}

export function makeScratch(label) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(label)) throw Error('Invalid scratch label')
  const root = join(realpathSync('.'), '.scratch')
  mkdirSync(root, { recursive: true })
  identity(root)
  const path = mkdtempSync(join(root, label + '-'))
  if (process.env.STARFERRY_KEEP_TEMP === '1') {
    console.warn('Keeping temporary folder:', path)
    return path
  }
  if (!owned.size) {
    process.once('exit', cleanup)
    for (const [signal, code] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
    ]) {
      if (!process.listenerCount(signal)) process.once(signal, () => process.exit(code))
    }
  }
  owned.set(path, identity(path))
  return path
}
