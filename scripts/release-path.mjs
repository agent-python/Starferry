import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
export const version = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version')
export const release = resolve('release-' + version)
export const androidVersion = version + '-preview.1'
