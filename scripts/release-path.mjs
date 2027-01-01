import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
export const version = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version')
export const androidVersion = version + '-preview.1'
// A mobile patch can be built and checked without replacing an existing desktop release.
export const release = resolve(
  process.env.STAR_ANDROID_ONLY === '1' ? 'release-android-' + androidVersion : 'release-' + version,
)
