import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { zipSync } from 'fflate'

// Only project sources enter the source distribution. Never walk a user profile, build,
// installed dependencies, release folders, test output or runtime configuration.
const required = [
  'LICENSE',
  'PRIVACY.md',
  'SIGNING.md',
  '.github/workflows/windows.yml',
  '.gitignore',
  '.prettierrc.json',
  'README.md',
  'index.html',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'deploy/.dockerignore',
  'deploy/Caddyfile',
  'deploy/Dockerfile',
  'deploy/compose.yaml',
  'deploy/example.env',
  'native/InputBridge.cs',
  'native/OfflineUpgrade.cs',
  'scripts/windows_update.py',
  'public/assets/stream-audio.js',
  '.github/workflows/ios-preview.yml',
  'tests/window-command.fixture.mjs',
  'tests/turn-fixture/main.go',
  'tests/turn-fixture/go.mod',
  'tests/turn-fixture/go.sum',
  'tests/turn-fixture/conditions.go',
  'tests/turn-fixture/conditions_test.go',
  'docs/manual/reader.css',
  'docs/manual/reader.js',
  'docs/更新发布.md',
  'docs/manual/launcher.css',
  'docs/manual/launcher.js',
  'scripts/preview_archive.py',
]
const groups = [
  ['native/link', /^(?:[a-z0-9_]+\.go|go\.(?:mod|sum))$/],
  ['native/mobile', /^(?:[a-z0-9_]+\.go|go\.(?:mod|sum))$/],
  [
    'ios',
    /^(?:README\.md|first-use\.html|build\.sh|Info\.plist|Icon\.png|(?:feed|check_feed)\.py|(?:Starferry|checks)\.swift)$/,
  ],
  ['native/mac', /^(?:[a-z0-9_]+\.go|go\.(?:mod|sum))$/],
  ['native/linux', /^(?:[a-z0-9_]+\.go|go\.(?:mod|sum))$/],
  [
    'android',
    /^(?:AndroidManifest\.xml|(?:private-)?dependencies\.json|(?:prepare|sign-preview)\.ps1|(?:src|check|embedded|base)\/[A-Za-z]+\.java|res\/values(?:-night)?\/styles\.xml)$/,
  ],
  ['portable', /^(?:[a-z0-9_]+\.go|go\.(?:mod|sum)|site\/empty\.txt)$/],
  ['src', /^(?:client|desktop|service|shared|ui)\/[\w-]+\.(?:tsx?|css)$|^main\.tsx$/],
  ['tests', /^[\w.-]+\.ts$/],
  ['scripts', /^[\w-]+\.mjs$/],
  ['public', /^(?:layer\.html|bar\.html|screen\.html|star\.svg|star\.webmanifest)$/],
  [
    'docs',
    /^(?:PLAN|快速开始|使用手册|轻协助|安卓主控|其他桌面平台|功能与限制|自托管|迭代记录)\.md$|^images\/[a-z0-9-]+\.png$/,
  ],
]
export function projectFiles() {
  const approved = new Set(required)
  for (const [dir, allowed] of groups) {
    const list = readdirSync(dir, { recursive: true, withFileTypes: true })
    for (const item of list) {
      if (!item.isFile()) continue
      const file = resolve(item.parentPath, item.name)
        .slice(resolve(dir).length + 1)
        .replaceAll('\\', '/')
      if (allowed.test(file)) approved.add(dir + '/' + file)
    }
  }
  return [...approved].sort()
}
export function sourceZip() {
  const entries = {}
  for (const path of projectFiles()) {
    if (!lstatSync(path).isFile() || realpathSync(path) !== resolve(path))
      throw Error('Unexpected source file ' + path)
    entries['starferry/' + path] = readFileSync(path)
  }
  return zipSync(entries, { level: 6 })
}
