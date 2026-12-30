import { ipcRenderer } from 'electron'
window.addEventListener('DOMContentLoaded', () => {
  const find = (id: string) => document.getElementById(id)!
  for (const id of ['focus', 'pause', 'stop', 'restore'])
    find(id).addEventListener('click', () => ipcRenderer.send('bar-action', id))
  ipcRenderer.on('update', (_, model) => {
    find('status').textContent =
      (model.paused ? '共享暂停' : model.control ? '允许控制' : '正在共享') +
      (model.recording ? ' · 录制中' : '') +
      (model.mic ? ' · 麦克风' : '')
    find('who').textContent = model.name
    find('pause').textContent = model.paused ? '继续' : '暂停'
    find('restore').hidden = !model.layer || model.layer === 'off'
    find('restore').textContent = model.layer === 'ink' ? '关闭标注' : '显示本机'
    document.body.dataset.paused = String(Boolean(model.paused))
  })
})
