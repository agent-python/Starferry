import type { FileMeta } from '../shared/protocol'
import type { Sink } from './transfer'
import { safeName } from '../shared/files'
import { pocket } from './pocket'

export const inboxBytes = pocket ? 2 * 1024 ** 3 : 256 * 1024 ** 2
export const inboxCount = 40
export type CollectedFile = {
  url: string
  name: string
  size: number
  hash: string
  at: number
  downloaded: boolean
}
type InboxState = { files: readonly CollectedFile[]; bytes: number; pending: number }
export class InboxFull extends Error {}

/** A tab, not a connection, owns completed memory downloads. Shutdown of a remote
 * peer must never make an accepted, verified download vanish under the user. */
export class DownloadInbox {
  private releases = new Map<string, () => void>()
  private slots = new Map<symbol, { bytes: number; stop: () => void }>()
  private state: InboxState = { files: [], bytes: 0, pending: 0 }
  private listeners = new Set<() => void>()
  constructor(
    private limit = inboxBytes,
    private count = inboxCount,
  ) {}
  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private update(files = this.state.files) {
    let bytes = files.reduce((total, file) => total + file.size, 0)
    for (const slot of this.slots.values()) bytes += slot.bytes
    this.state = { files, bytes, pending: this.slots.size }
    this.listeners.forEach((callback) => callback())
  }
  holds(url: string) {
    return this.state.files.some((file) => file.url === url)
  }
  mark(url: string) {
    this.update(
      this.state.files.map((item) => (item.url === url ? { ...item, downloaded: true } : item)),
    )
  }
  remove(url: string) {
    if (!this.holds(url)) return
    this.releases.get(url)?.()
    this.releases.delete(url)
    this.update(this.state.files.filter((item) => item.url !== url))
  }
  clear() {
    for (const release of this.releases.values()) release()
    this.releases.clear()
    this.update([])
  }
  reset() {
    for (const slot of this.slots.values()) slot.stop()
    this.slots.clear()
    this.clear()
  }
  reserve(file: FileMeta, stop: () => void) {
    const { size } = file
    if (!Number.isSafeInteger(size) || size < 0 || size > this.limit)
      throw Error(
        pocket ? '文件超过安卓 2 GiB 暂存上限' : '文件超过本页 256 MiB 暂存上限，请改用桌面端接收',
      )
    if (this.state.bytes + size > this.limit || this.state.files.length + this.slots.size >= this.count)
      throw new InboxFull('暂存空间不足。请先保存并移除暂存文件，再点接收。')
    const key = Symbol()
    this.slots.set(key, { bytes: size, stop })
    this.update()
    const cancel = () => {
      if (!this.slots.delete(key)) return
      stop()
      this.update()
    }
    const commit = (url: string, hash: string, release: () => void) => {
      if (!this.slots.has(key) || this.releases.has(url) || !/^[a-f0-9]{64}$/i.test(hash)) {
        release()
        cancel()
        throw Error('暂存已失效，无法保存')
      }
      const item = { name: safeName(file.name), url, hash, at: Date.now(), downloaded: false, size }
      this.slots.delete(key)
      this.releases.set(url, release)
      this.update([item, ...this.state.files])
      return url
    }
    return { cancel, commit }
  }
  accept(file: FileMeta): Sink {
    const { size } = file
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let position = 0,
      active = true
    const slot = this.reserve(file, () => {
      active = false
      chunks.length = 0
    })
    return {
      write: async (offset, data) => {
        if (!active || offset !== position || offset + data.byteLength > size)
          throw Error('暂存数据不完整')
        chunks.push(data)
        position += data.byteLength
      },
      close: async (ok, hash) => {
        if (!active) return undefined
        active = false
        try {
          if (!ok) return undefined
          if (!hash || !/^[a-f0-9]{64}$/i.test(hash) || position !== size)
            throw Error('未通过校验，无法保存')
          const url = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }))
          return slot.commit(url, hash, () => URL.revokeObjectURL(url))
        } finally {
          chunks.length = 0
          slot.cancel()
        }
      },
    }
  }
}
export const inbox = new DownloadInbox()
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => inbox.reset())
