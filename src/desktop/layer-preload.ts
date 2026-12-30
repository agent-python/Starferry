import { ipcRenderer } from 'electron'
import type { Drawing } from '../shared/protocol'

// One-way display. No navigation, input forwarding or invokable bridge.
window.addEventListener('DOMContentLoaded', () => {
  const svg = document.getElementById('ink')!
  document.body.dataset.mode =
    process.argv.find((v) => v.startsWith('--star-layer='))?.split('=')[1] || 'dark'
  if (document.body.dataset.mode !== 'ink') {
    ipcRenderer.once('local-note', (_event, { note, until }: { note: string; until: number }) => {
      const text = document.getElementById('note')!,
        timer = document.getElementById('timer')!
      if (note) {
        text.textContent = note
        text.hidden = false
      }
      if (!until) return
      const tick = () => {
        const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000))
        timer.textContent =
          '本机将在 ' +
          Math.floor(seconds / 60) +
          ' 分 ' +
          String(seconds % 60).padStart(2, '0') +
          ' 秒后恢复显示'
      }
      tick()
      timer.hidden = false
      setInterval(tick, 500)
    })
    return
  }
  ipcRenderer.on('stroke', (_event, value: Drawing | null) => {
    if (!value) {
      svg.replaceChildren()
      return
    }
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
    line.setAttribute('points', value.points.map(([x, y]) => x * 1000 + ',' + y * 1000).join(' '))
    line.setAttribute('stroke', value.color)
    line.setAttribute('stroke-width', String(value.width))
    line.setAttribute('fill', 'none')
    line.setAttribute('stroke-linejoin', 'round')
    line.setAttribute('stroke-linecap', 'round')
    line.setAttribute('vector-effect', 'non-scaling-stroke')
    svg.appendChild(line)
    while (svg.childElementCount > 20) svg.firstElementChild?.remove()
    setTimeout(() => line.remove(), 12_000)
  })
})
