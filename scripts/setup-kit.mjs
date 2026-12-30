import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

export const relayAsset =
  /^(?:index\.html|screen\.(?:html|js)|star(?:-\d+)?\.(?:webmanifest|svg|png)|assets\/[\w-]+\.(?:js|css|svg|png|woff2))$/

export function notices() {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const source = existsSync('node_modules/fflate') ? '.' : '../..'
  const parts = []
  for (const [folder, pkg] of Object.entries(lock.packages)) {
    const absolute = join(source, folder)
    if (!folder || pkg.dev || !existsSync(absolute)) continue
    const file = readdirSync(absolute).find((f) => /^(license|licence|copying)(\..+)?$/i.test(f))
    parts.push(
      folder.split('node_modules/').at(-1) +
        ' ' +
        pkg.version +
        ' · ' +
        (pkg.license || '') +
        '\n' +
        (file ? readFileSync(join(absolute, file), 'utf8') : ''),
    )
  }
  if (!parts.some((part) => part.startsWith('fflate ')))
    throw Error('Production dependency notices missing')
  return parts.join('\n\n' + '='.repeat(72) + '\n\n')
}

export function buildKit() {
  // The template inside app.asar never contains user configuration.
  const files = {
    'relay.cjs': readFileSync('build/relay.cjs'),
    '自托管说明.md': readFileSync('docs/自托管.md'),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices()),
  }
  for (const name of ['Caddyfile', 'compose.yaml', 'Dockerfile', '.dockerignore']) {
    files[name] = readFileSync(join('deploy', name))
  }
  for (const name of readdirSync('build/web', { recursive: true })) {
    const file = name.replaceAll('\\', '/')
    if (relayAsset.test(file)) files['web/' + file] = readFileSync(join('build/web', name))
  }
  writeFileSync('build/setup.zip', zipSync(files, { level: 6 }))
}
