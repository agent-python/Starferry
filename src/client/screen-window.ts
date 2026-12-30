export {}
/** This static viewer never requests screen, microphone, network or desktop IPC access. */
const canvas = document.querySelector('canvas')!
const ctx = canvas.getContext('2d', { alpha: false })
const heading = document.querySelector('strong')!
const status = document.querySelector('p')!
const full = document.getElementById('full')!
const key = location.hash.slice(1)
try {
  history.replaceState(null, '', location.pathname)
} catch {}
let timer: ReturnType<typeof setInterval> | undefined
let channel: BroadcastChannel | undefined
let last = performance.now(),
  closed = false,
  initialized = false
function finish(attemptClose = true) {
  if (closed) return
  closed = true
  clearInterval(timer)
  canvas.width = canvas.height = 1
  document.body.classList.remove('live')
  status.hidden = false
  status.textContent = '分窗预览已结束'
  heading.textContent = '星渡远程'
  document.title = '星渡远程 · 预览已结束'
  channel?.postMessage({ type: 'closed' })
  channel?.close()
  channel = undefined
  if (attemptClose) window.close()
}
const fullscreen = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    full.textContent = '不可用'
  }
}
full.onclick = fullscreen
canvas.ondblclick = fullscreen
document.addEventListener('fullscreenchange', () => {
  full.textContent = document.fullscreenElement ? '退出全屏' : '全屏'
})
document.getElementById('close')!.onclick = () => (closed ? window.close() : finish())
window.addEventListener('pagehide', () => finish(false))
if (/^[0-9a-f]{32}$/.test(key) && ctx && 'BroadcastChannel' in window) {
  channel = new BroadcastChannel('star-screen-' + key)
  channel.onmessage = ({ data }) => {
    if (closed || !channel || !data) return
    if (data.type === 'end') {
      finish()
      return
    }
    if (data.type === 'title' && !initialized && typeof data.name === 'string') {
      initialized = true
      heading.textContent = data.name.slice(0, 120)
      document.title = heading.textContent + ' · 星渡远程'
      last = performance.now()
    }
    if (data.type === 'alive' && initialized) last = performance.now()
    if (data.type === 'frame' && initialized && data.image instanceof ImageBitmap) {
      const image = data.image
      try {
        if (image.width > 960 || image.height > 540 || !image.width || !image.height) {
          finish()
          return
        }
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width
          canvas.height = image.height
        }
        ctx.drawImage(image, 0, 0)
        status.hidden = true
        document.body.classList.add('live')
        last = performance.now()
        channel.postMessage({ type: 'drawn', seq: data.seq })
      } finally {
        image.close()
      }
    }
  }
  channel.onmessageerror = () => finish()
  channel.postMessage({ type: 'ready' })
  timer = setInterval(() => {
    const since = performance.now() - last
    if (since >= 8000) {
      finish()
      return
    }
    if (since > 3500 && initialized && status.hidden) {
      canvas.width = canvas.height = 1
      document.body.classList.remove('live')
      status.textContent = '等待主窗口恢复…'
      status.hidden = false
      channel?.postMessage({ type: 'request' })
    }
  }, 500)
} else finish(false)
