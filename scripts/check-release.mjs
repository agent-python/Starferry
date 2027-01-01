import { readFileSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join, delimiter } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { decodeRelease } from '../src/desktop/signed-release.ts'
import { release, version } from './release-path.mjs'
const feed = decodeRelease(JSON.parse(readFileSync(join(release, 'updates-v2.json'), 'utf8')))
for (const asset of [feed.installer, feed.portable]) {
  const path = join(release, asset.file)
  assert.equal(asset.version, version)
  assert.equal(statSync(path).size, asset.size)
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), asset.sha)
}
const tmp = mkdtempSync('.scratch/check-updates-')
const tool = (s) => join(process.env.JAVA_HOME, 'bin', s + '.exe')
const json = join(process.env.STAR_ANDROID_TOOLS, 'json-test.jar')
const code = readFileSync('android/AndroidManifest.xml', 'utf8').match(/android:versionCode="(\d+)"/)[1]
try {
  execFileSync(
    tool('javac'),
    [
      '--release',
      '11',
      '-encoding',
      'UTF-8',
      '-cp',
      json,
      '-d',
      tmp,
      'android/src/ReleaseIdentity.java',
      'android/src/UpdateFeed.java',
      'android/check/UpdateFeedCheck.java',
    ],
    { stdio: 'inherit', windowsHide: true },
  )
  execFileSync(
    tool('java'),
    ['-cp', tmp + delimiter + json, 'app.starferry.pocket.UpdateFeedCheck', release, code],
    { stdio: 'inherit', windowsHide: true },
  )
  console.log('Windows and Android verified', version)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
