import { build as bundle } from 'esbuild'
import { build as web } from 'vite'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { buildKit } from './setup-kit.mjs'

const base = process.cwd()
mkdirSync('build/native', { recursive: true })
if (process.platform === 'win32') {
  const csc = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  if (!existsSync(csc)) throw Error('Missing .NET Framework 4 compiler')
  const built = spawnSync(
    csc,
    [
      '/nologo',
      '/optimize+',
      '/target:exe',
      '/platform:x64',
      '/out:' + join(base, 'build/native/StarInput.exe'),
      join(base, 'native/InputBridge.cs'),
    ],
    { stdio: 'inherit', windowsHide: true },
  )
  if (built.status !== 0) throw Error('Native input component did not compile')
}
const svg = readFileSync('public/star.svg', 'utf8')
const pictures = [16, 24, 32, 48, 64, 128, 256].map((size) => {
  const image = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
  return { image, size }
})
const header = Buffer.alloc(6 + 16 * pictures.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(pictures.length, 4)
let offset = header.length
pictures.forEach(({ size, image }, i) => {
  const p = 6 + 16 * i
  header[p] = header[p + 1] = size % 256
  header.writeUInt16LE(1, p + 4)
  header.writeUInt16LE(32, p + 6)
  header.writeUInt32LE(image.length, p + 8)
  header.writeUInt32LE(offset, p + 12)
  offset += image.length
})
writeFileSync('build/star.ico', Buffer.concat([header, ...pictures.map((e) => e.image)]))
writeFileSync('build/star.png', pictures.at(-1).image)
if (process.argv.includes('--native')) process.exit(0)
const prod = process.argv.includes('--production')
const options = {
  platform: 'node',
  target: 'node22',
  bundle: true,
  format: 'cjs',
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
  minify: prod,
  define: { __TEST_ENABLED__: prod ? 'false' : 'true' },
}
await bundle({
  ...options,
  entryPoints: [
    'src/desktop/main.ts',
    'src/desktop/preload.ts',
    'src/desktop/bar-preload.ts',
    'src/desktop/layer-preload.ts',
  ],
  outdir: prod ? 'build/prod' : 'build/desktop',
  outExtension: { '.js': '.cjs' },
})
await bundle({ ...options, entryPoints: ['src/service/relay.ts'], outfile: 'build/relay.cjs' })
await web({
  root: base,
  configFile: false,
  base: './',
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'build/web',
    target: 'es2022',
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 850,
  },
})
await bundle({
  entryPoints: ['src/client/screen-window.ts'],
  outfile: 'build/web/screen.js',
  target: 'es2022',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  minify: prod,
})
for (const size of [180, 192, 512]) {
  const image = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
  writeFileSync('build/web/star-' + size + '.png', image)
}
buildKit()
console.log('Starferry build complete.')
