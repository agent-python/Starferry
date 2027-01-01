import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { handbook, hosting, review, buildReview } from './handbook.mjs'
import { pocketName, privateName } from './pocket-package.mjs'
import { sourceZip } from './source.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const hash = (value, format = 'hex') => createHash('sha256').update(value).digest(format)
const esc = (s) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const root = realpathSync('.')
import { release } from './release-path.mjs'
export const startPage = '从这里开始.html'
const windows = 'Starferry-Windows-x64-' + version + '.zip'
const source = 'Starferry-Source-' + version + '.zip'
const relay = 'Starferry-Relay-' + version + '.zip'
const assist = 'Starferry-Assist-Windows-x64-' + version + '.zip'
const preview = (name, type = 'Desktop') =>
  '其他平台预览/Starferry-' + type + '-' + name + '-' + version + '.zip'
const extra = [
  ['macOS-AppleSilicon', 'Mac · Apple 芯片'],
  ['macOS-Intel', 'Mac · Intel'],
  ['Linux-x64', 'Linux · x64'],
  ['Linux-arm64', 'Linux · ARM64'],
]
const linkIcon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4"/></svg>'
export const libraries = [
  {
    id: 'windows',
    name: 'Windows',
    cards: [
      [
        'Starferry-Windows-x64-' + version + '.msi',
        '星渡远程安装版',
        'Windows x64 · MSI',
        '首次双击安装，之后在「设置 → 设备与更新」确认更新。保留旧便携目录。此包尚无 Windows 发布者签名。',
        '保存安装程序 MSI',
      ],
      [
        windows,
        '星渡远程便携版',
        'Windows x64',
        '完整解压后打开“星渡远程.exe”。手机用流量连接时，从首页选“手机流量远控”。当前版本没有商业代码签名。',
        '保存完整版 ZIP',
      ],
      [
        'Starferry-Upgrade-x64-to-' + version + '.exe',
        '便携版 1.5.2 至 1.5.4 升级',
        'Windows x64 · 仅限旧版完整目录',
        '选择旧版的星渡远程.exe 和一个输出位置。工具在新文件夹生成完整新版并逐一校验，保留旧文件。请先核对校验值，升级工具未签名。',
        '保存离线升级工具',
      ],
      [
        'Starferry-Windows-x64-' + version + '.7z',
        '完整高压缩包',
        'Windows x64 · 7z',
        '适合首次下载且已配备 7z 解压工具的电脑。与完整 ZIP 文件相同，含专网和两款安卓应用。',
        '保存完整版 7z',
      ],
      [
        assist,
        '星渡轻协助',
        'Windows x64',
        '临时给人看画面、传文件或对讲。解压后打开“星渡轻协助.exe”。使用本机浏览器，同一子网内有效，单次限两小时。',
        '保存轻协助 ZIP',
      ],
    ],
  },
  {
    id: 'android',
    name: '安卓与电视',
    cards: [
      [
        privateName,
        '星渡专网',
        '安卓 14+ · 内置专网预览版',
        '适合用流量回家。支持 64 位 ARM 与 x86 设备。在星渡内启用专网，登录电脑所用的 Tailscale 账号，再扫码。无需单独安装 VPN。与标准版可并存，配对记录独立。尚待真机验证。',
        '保存专网版 APK',
      ],
      [
        pocketName,
        '星渡标准版',
        '安卓 9+ · 标准预览版',
        '支持 Android 9 及以上和新版 WebView。使用流量时先连 Tailscale，再用星渡扫码。预览签名，尚未验证真机安装。',
        '保存 APK',
      ],
    ],
  },
  {
    id: 'desktop',
    name: 'Mac 与 Linux',
    note: '优先阅读使用手册中的“其他桌面平台”。桌面版和轻协助版都属于预览构建。',
    cards: [
      ...extra.map(([name, title]) => [
        preview(name),
        title,
        '桌面预览版',
        name.startsWith('mac')
          ? '需要 macOS 13 或更高版本。开发用临时签名，未经 Apple 公证或 Mac 实机验证。尊重系统安全提示。'
          : '需要启用沙箱和桌面密钥环。X11 单屏在满足条件时可选实验性键鼠。已在虚拟机验证，仍需实机确认。',
        '保存桌面版 ZIP',
      ]),
      ...extra.map(([name, title]) => [
        preview(name, 'Assist'),
        title,
        '轻协助预览版',
        '供同一子网内的临时观看与文件协作用。需要兼容的桌面浏览器，不提供远程键鼠。未做实机验证。',
        '保存轻协助 ZIP',
      ]),
    ],
  },
  {
    id: 'service',
    name: '服务与源码',
    cards: [
      [
        relay,
        '自托管信令服务',
        'Node.js',
        '可选的自建跨网服务。需要域名、HTTPS 和可达的媒体链路，部分网络还需 TURN。使用手机专网时无需部署。',
        '保存服务端 ZIP',
      ],
      [
        source,
        '完整项目源码',
        '开发与复核',
        '包含客户端、轻协助、信令服务、原生组件、构建脚本、测试和文档。从 README.md 开始。依赖和编译工具另行准备。',
        '保存源码 ZIP',
      ],
    ],
  },
]
export const downloads = libraries.flatMap((group) => group.cards.map(([file]) => file))
function plain(path) {
  const file = join(release, path)
  assert.equal(realpathSync(file), file)
  assert.ok(lstatSync(file).isFile())
  return file
}
function output(path, bytes) {
  const file = join(release, path)
  assert.equal(realpathSync(release), release)
  if (existsSync(file)) plain(path)
  writeFileSync(file, bytes)
  return hash(bytes)
}
export async function libraryHTML(files, hasReport) {
  mkdirSync('build', { recursive: true })
  const output = resolve('build', 'launcher-art.cjs')
  await build({
    entryPoints: ['src/ui/art.tsx'],
    platform: 'node',
    packages: 'external',
    format: 'cjs',
    jsx: 'automatic',
    bundle: true,
    outfile: output,
  })
  const { DevicesArt } = createRequire(import.meta.url)(output)
  const art = renderToStaticMarkup(createElement(DevicesArt))
  const script = (
    await build({
      entryPoints: ['docs/manual/launcher.js'],
      bundle: true,
      platform: 'browser',
      target: 'es2022',
      write: false,
      minify: true,
      format: 'iife',
      legalComments: 'inline',
    })
  ).outputFiles[0].text.trim()
  assert.ok(!script.includes('</script'))
  const css = readFileSync('docs/manual/launcher.css', 'utf8').replaceAll('\r\n', '\n')
  const icon = 'data:image/svg+xml;base64,' + readFileSync('public/star.svg').toString('base64')
  const card = ([file, name, badge, note, action]) => {
    const item = files.get(file)
    if (!item) return ''
    const { size, sha256 } = item
    assert.match(sha256, /^[a-f0-9]{64}$/)
    const units =
      size >= 1048576 ? (size / 1048576).toFixed(1) + ' MiB' : Math.ceil(size / 1024) + ' KiB'
    return `<article>
      <div class="line"><h2>${esc(name)}</h2><span class="badge">${esc(badge)}</span></div>
      <p>${esc(note)}</p>
      <div class="summary"><a class="take" data-hash="${sha256}" data-bytes="${size}" href="${esc(file)}" download="${esc(file.split('/').at(-1))}">${linkIcon}${esc(action)}</a><small>${units}</small></div>
      <details><summary>查看 SHA-256</summary><div class="line"><code>${sha256}</code><button type="button" data-clipboard>复制</button></div></details>
    </article>`
  }
  const groups = libraries.filter((s) => s.cards.some(([name]) => files.has(name)))
  assert.ok(groups.some((g) => g.id === 'windows'))
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash(script, 'base64')}'; style-src 'sha256-${hash(css, 'base64')}'; img-src data:; base-uri 'none'; form-action 'none'">
<title>星渡远程 · 从这里开始</title><link rel="icon" href="${icon}"><style>${css}</style></head>
<body><header><div class="logo"><img src="${icon}" width="37" height="37" alt="">星渡远程<small>v${esc(version)}</small></div><div>
<a href="${handbook}">使用手册</a><a href="iOS-首次使用.html">iOS 入门</a><a href="${hosting}">自托管说明</a>${hasReport ? '<a href="' + review + '">验证与迭代</a>' : ''}<a href="SHA256SUMS.txt">校验清单</a></div></header>
<main><div class="hero"><div><small>离线发行包</small><h1>从一台电脑开始体验</h1><p>Windows 首次使用可选择 MSI 安装版，之后在设置中确认更新。安卓请按原渠道覆盖升级。使用 iPhone 或 iPad，请先阅读上方的 iOS 入门。</p></div>${art}</div>
<nav aria-label="选择版本">${groups.map((group) => '<button type="button" data-page="' + group.id + '">' + group.name + '</button>').join('')}</nav>
${groups.map((group) => '<section data-panel="' + group.id + '" aria-label="' + group.name + '">' + (group.note ? '<p class="notes">' + group.note + '</p>' : '') + '<div class="grid">' + group.cards.map(card).join('') + '</div></section>').join('')}
<aside><h3>校验手里的安装包</h3><p>选择一份发行包，在本机比对本版的 SHA-256。文件不会上传。校验一致不能证明发布者身份，请从可信渠道获取文件和清单。</p>
<div class="check"><label class="pick">选择文件<input id="file" type="file" accept=".zip,.7z,.apk,.exe,.msi"></label><progress max="1" value="0" aria-label="校验进度" hidden></progress><button id="stop" type="button" hidden>停止</button><span role="status" id="result">等待选择文件</span></div></aside></main>
<footer>星渡远程为独立项目，与网易账号和服务不互通。此页依赖同一发行目录里的文件，转交软件时请发送对应的完整包。</footer>
<script>${script}</script></body></html>`
}

export async function assemble(refresh = false) {
  const sums = 'SHA256SUMS.txt'
  const manifest = new Map(
    readFileSync(plain(sums), 'utf8')
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => {
        const match = line.match(/^([a-f0-9]{64})  (.+)$/)
        assert.ok(match)
        return [match[2], match[1]]
      }),
  )
  for (const file of [windows, source, relay, handbook, hosting]) assert.ok(manifest.has(file), file)
  if (refresh) {
    buildReview()
    manifest.set(review, hash(readFileSync(plain(review))))
    manifest.set(source, output(source, sourceZip()))
  }
  const files = new Map()
  for (const file of downloads) {
    if (!manifest.has(file)) continue
    const path = plain(file)
    const sha256 = hash(readFileSync(path))
    assert.equal(sha256, manifest.get(file), 'Rebuild package before generating index for ' + file)
    files.set(file, { size: statSync(path).size, sha256 })
  }
  manifest.set('iOS-首次使用.html', output('iOS-首次使用.html', readFileSync('ios/first-use.html')))
  manifest.set(startPage, output(startPage, await libraryHTML(files, manifest.has(review))))
  output(sums, [...manifest].map(([file, digest]) => digest + '  ' + file + '\n').join(''))
  console.log('Offline library ready. ' + files.size + ' packages.')
}
if (process.argv[1] && resolve(process.argv[1]) === resolve('scripts/library.mjs'))
  await assemble(process.argv.includes('--refresh-review'))
