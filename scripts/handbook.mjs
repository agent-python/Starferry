import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { Marked } from 'marked'

const text = (path) => readFileSync(path, 'utf8')
const { version } = JSON.parse(text('package.json'))
const icon = 'data:image/svg+xml;base64,' + readFileSync('public/star.svg').toString('base64')
const css = text('docs/manual/reader.css').replaceAll('\r\n', '\n')
const js = text('docs/manual/reader.js').replaceAll('\r\n', '\n')
const digest = (s) => createHash('sha256').update(s, 'utf8').digest('base64')
const escape = (s) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const renderer = {
  html() {
    throw Error('Raw HTML is not allowed in the manual')
  },
  image({ href, text }) {
    if (!/^images\/[a-z0-9-]+\.png$/.test(href)) throw Error('Unexpected manual image')
    const raw = readFileSync(join('docs', href))
    if (raw.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      throw Error('Manual needs a PNG image')
    const name = escape(text)
    return (
      '<button class="screen' +
      (raw.readUInt32BE(20) > raw.readUInt32BE(16) ? ' portrait' : '') +
      '" aria-label="放大插图　' +
      name +
      '"><img alt="' +
      name +
      '" src="data:image/png;base64,' +
      raw.toString('base64') +
      '" width="' +
      raw.readUInt32BE(16) +
      '" height="' +
      raw.readUInt32BE(20) +
      '" decoding="async"></button><span class="caption">' +
      name +
      '</span>'
    )
  },
  link({ href, tokens }) {
    const url = new URL(href)
    if (url.protocol !== 'https:' || url.username || url.password)
      throw Error('Only public HTTPS citations can be used')
    return (
      '<a href="' +
      escape(url.href) +
      '" target="_blank" rel="noreferrer noopener">' +
      this.parser.parseInline(tokens) +
      '</a>'
    )
  },
}
const md = new Marked({ renderer, gfm: true })
import { release as out } from './release-path.mjs'
mkdirSync(out, { recursive: true })
export const handbook = '星渡使用手册.html'
export const hosting = '自托管说明.html'
export const review = '验证与迭代.html'
const manual = { id: 'use', name: '使用手册', file: '使用手册' }
const android = { id: 'android', name: '安卓主控', file: '安卓主控' }
const preview = { id: 'preview', name: '其他桌面平台', file: '其他桌面平台' }
const limits = { id: 'scope', name: '功能与限制', file: '功能与限制' }
const server = { id: 'deploy', name: '自托管部署', file: '自托管' }
const log = { id: 'test', name: '验证与迭代', file: '迭代记录' }
function produce(output, title, chapters) {
  let body = '',
    contents = '',
    count = 0
  for (const { id, name, file } of chapters) {
    const parts = text('docs/' + file + '.md')
      .replaceAll('\r\n', '\n')
      .trim()
      .split(/\n(?=## )/g)
    contents += '<div class="nav-group"><strong>' + name + '</strong>'
    for (const [i, part] of parts.entries()) {
      const lines = part.split('\n')
      const heading = lines
        .shift()
        .replace(/^#{1,2} /, '')
        .trim()
      if (!heading || /^[#]/.test(heading)) throw Error('Missing section heading')
      const key = i ? id + '-' + i : id
      const tag = i ? 'h2' : 'h1'
      const text = md.parse(lines.join('\n').trim())
      const wrapped = text
        .replaceAll(
          '<table>',
          '<div class="table-wrap" tabindex="0" role="region" aria-label="可横向滚动的表格"><table>',
        )
        .replaceAll('</table>', '</table></div>')
      const number = String(i).padStart(2, '0')
      body +=
        '<section id="' +
        key +
        '" class="' +
        (i ? 'chapter' : 'intro') +
        '" tabindex="-1">' +
        (i ? '' : '<div class="label">星渡远程　/　' + name + '</div>') +
        '<' +
        tag +
        '>' +
        (i ? '<span>' + number + '</span>' : '') +
        escape(heading) +
        '</' +
        tag +
        '>' +
        wrapped +
        '</section>'
      contents +=
        '<a href="#' +
        key +
        '">' +
        (i ? '<span>' + number + '</span>' : '') +
        escape(i ? heading : '概览') +
        '</a>'
      count++
    }
    contents += '</div>'
  }
  const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'sha256-${digest(css)}'; script-src 'sha256-${digest(js)}'; base-uri 'none'; object-src 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escape(title)} · 星渡远程 ${version}</title>
<link rel="icon" href="${icon}"><style>${css}</style>
</head><body>
<a class="skip" href="#content">跳到正文</a>
<header>
  <a class="brand" href="#${chapters[0].id}"><img alt="" src="${icon}" width="34" height="34">星渡远程</a>
  <span class="book-name">${escape(title)}</span>
  <span class="edition">v${version} · 离线版</span>
  <button id="print">打印</button>
  <button id="open" aria-expanded="false" aria-controls="index">目录</button>
</header>
<div class="layout">
  <aside id="index">
    <div class="search"><input type="search" id="find" maxlength="90" placeholder="搜索章节与正文" aria-label="搜索手册"><kbd>/</kbd></div>
    <div id="results" aria-live="polite"></div>
    <nav aria-label="目录">${contents}</nav>
  </aside>
  <main id="content" tabindex="-1">${body}<footer>星渡远程　·　v${version}<a href="#${chapters[0].id}">回到开头 ↑</a></footer></main>
</div>
<button id="shade" hidden aria-label="收起目录"></button>
<dialog aria-label="插图预览">
  <div class="panel"><strong>插图预览</strong><button id="scale">原始大小</button><button id="close">关闭</button></div>
  <div class="photo" tabindex="0"><img alt=""></div>
  <p id="caption"></p>
</dialog>
<script>${js}</script>
</body></html>`
  writeFileSync(join(out, output), html)
  console.log(output, count + ' sections', Math.round(Buffer.byteLength(html) / 1024) + ' KiB')
}
export function buildManual() {
  produce(handbook, '离线使用手册', [manual, android, preview, limits, server])
  produce(hosting, '信令服务部署', [server])
}
export function buildReview() {
  produce(review, '验证与迭代', [log])
}
if (
  process.argv[1] &&
  new URL(import.meta.url).pathname.endsWith('/scripts/handbook.mjs') &&
  resolve(process.argv[1]) === resolve('scripts/handbook.mjs')
) {
  if (process.argv.includes('--review')) buildReview()
  else buildManual()
}
