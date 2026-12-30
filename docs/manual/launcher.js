import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

const select = document.querySelectorAll('button[data-page]')
const panes = [...document.querySelectorAll('section[data-panel]')]
function choose(name) {
  if (!panes.some((p) => p.dataset.panel === name)) name = 'windows'
  select.forEach((tab) => tab.setAttribute('aria-pressed', String(name === tab.dataset.page)))
  panes.forEach((p) => (p.hidden = p.dataset.panel !== name))
}
function go(name) {
  choose(name)
  try {
    history.replaceState(null, '', '#' + name)
  } catch {}
}
select.forEach((tab) => tab.addEventListener('click', () => go(tab.dataset.page)))
choose(location.hash.substring(1))
window.addEventListener('hashchange', () => choose(location.hash.substring(1)))
document.querySelectorAll('button[data-clipboard]').forEach((button) => {
  let timer
  button.addEventListener('click', async () => {
    clearTimeout(timer)
    const code = button.previousElementSibling
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.textContent = '已复制'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      const selected = window.getSelection()
      selected.removeAllRanges()
      selected.addRange(range)
      button.textContent = '请手动复制'
    }
    timer = setTimeout(() => (button.textContent = '复制'), 2200)
  })
})

const fileBox = document.getElementById('file')
const result = document.getElementById('result')
const stop = document.getElementById('stop')
const progress = document.querySelector('progress')
const links = [...document.querySelectorAll('a[data-hash]')]
let version = 0
const message = (text, kind = '') => {
  result.textContent = text
  result.dataset.kind = kind
}
stop.addEventListener('click', () => {
  version++
  stop.hidden = progress.hidden = true
  message('已停止校验。可以再选一个文件。')
})
fileBox.addEventListener('change', async () => {
  const file = fileBox.files[0]
  if (!file) return
  const job = ++version
  fileBox.value = ''
  stop.hidden = progress.hidden = true
  const candidates = links.filter((a) => Number(a.dataset.bytes) === file.size)
  if (!candidates.length) {
    message('大小不符。请选择原始 ZIP 或 APK，确认文件完整且版本一致。', 'bad')
    return
  }
  progress.value = 0
  progress.hidden = stop.hidden = false
  message('正在本机核对文件内容…')
  const hash = sha256.create()
  const block = 1024 * 1024
  try {
    for (let pos = 0; pos < file.size; pos += block) {
      if (job !== version) return
      const raw = await file.slice(pos, pos + block).arrayBuffer()
      if (job !== version) return
      hash.update(new Uint8Array(raw))
      progress.value = Math.min(1, (pos + block) / file.size)
    }
    const digest = bytesToHex(hash.digest())
    const known = candidates.find((a) => a.dataset.hash === digest)
    if (!known) {
      message('文件摘要不匹配。请暂停使用，从可信来源重新取得原包。', 'bad')
      return
    }
    message('SHA-256 一致，匹配 ' + known.getAttribute('download') + '。', 'ok')
  } catch {
    if (job === version) message('浏览器无法读取该文件。可以对照 SHA256SUMS.txt 手动核对。', 'bad')
  } finally {
    hash.destroy()
    if (job === version) stop.hidden = progress.hidden = true
  }
})
