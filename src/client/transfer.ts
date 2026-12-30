import type { SessionChannel } from './stream-channel'
import { inbox, InboxFull } from './inbox'
import { pocket, savePocket, exportPocket } from './pocket'
import { pocketSink, privateItem } from './pocket-inbox'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { safeName, riskyFile } from '../shared/files'
import { sameOffer, groupNames } from '../shared/receive'
import type { ChannelMessage, DataMessage, FileMeta } from '../shared/protocol'

type Phase =
  | 'offered'
  | 'selecting'
  | 'sending'
  | 'receiving'
  | 'paused'
  | 'checking'
  | 'completed'
  | 'declined'
  | 'failed'
  | 'cancelled'
export type Row = FileMeta & {
  outgoing: boolean
  phase: Phase
  progress: number
  speed: number
  error?: string
  url?: string
  hash?: string
  resumed?: number
  location?: string
}
export const phaseName: Record<Phase, string> = {
  offered: '等待接收',
  selecting: '选择位置',
  sending: '发送中',
  receiving: '接收中',
  paused: '已暂停',
  checking: '正在校验',
  completed: '已完成',
  declined: '已拒绝',
  failed: '失败',
  cancelled: '已取消',
}
export const finished = (phase: Phase) =>
  ['completed', 'failed', 'cancelled', 'declined'].includes(phase)
export type Sink = {
  offset?: number
  write: (offset: number, bytes: Uint8Array<ArrayBuffer>) => Promise<void>
  close: (ok: boolean, hash?: string, interrupted?: boolean) => Promise<string | undefined>
}
type Job = {
  row: Row
  hasher: ReturnType<typeof sha256.create>
  source?: File
  sink?: Sink
  sent: number
  lastTime: number
  lastBytes: number
  pumping: boolean
  generation: number
  cursor?: { requested: number; tries: number }
  replay?: number
  serial: Promise<void>
}
export type TransferEnv = {
  send: (m: DataMessage) => void
  wire: () => SessionChannel | undefined
  change: (rows: Row[]) => void
  notify: (message: string) => void
  destination?: (file: FileMeta) => Promise<Sink | undefined>
  complete?: (file: Row) => void
}
const SIZE = 16 * 1024 - 40,
  WINDOW = 1024 * 1024
const decoder = new TextDecoder(),
  encoder = new TextEncoder()
const empty = async () => undefined
export function randomId() {
  return crypto.randomUUID().replace(/-/g, '')
}
export async function download(url: string, name: string) {
  if (pocket && url.startsWith(privateItem)) {
    const local = inbox.snapshot().files.find((f) => f.url === url)
    return local ? exportPocket(url.slice(privateItem.length), local.name, local.size) : false
  }
  if (pocket) return savePocket(url, name)
  const a = document.createElement('a')
  a.href = url
  a.download = safeName(name)
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return true
}
export function objectDownload(data: Blob, name: string) {
  if (pocket) {
    void savePocket(data, name)
    return
  }
  const url = URL.createObjectURL(data)
  download(url, name)
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
function desktopSink(id: string, offset: number): Sink {
  return {
    offset,
    write: (at, bytes) => window.star!.save(id, at, bytes),
    close: async (ok, hash, interrupted) => {
      await window.star!.finish(id, ok, hash, interrupted)
      return undefined
    },
  }
}
export async function chooseSink(file: FileMeta): Promise<Sink | undefined> {
  if (pocket) return pocketSink(file)
  if (window.star) {
    const result = await window.star.receive(file)
    if (!result) return
    return desktopSink(file.id, result.offset)
  }
  const picker = (
    window as Window & {
      showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<FileSystemFileHandle>
    }
  ).showSaveFilePicker
  if (picker) {
    const handle = await picker.call(window, { suggestedName: safeName(file.name) })
    const dest = await handle.createWritable()
    return {
      write: async (_, data) => dest.write(data),
      close: async (ok) => {
        if (ok) await dest.close()
        else await dest.abort()
        return undefined
      },
    }
  }
  return inbox.accept(file)
}
export function encodeChunk(id: string, offset: number, payload: ArrayBuffer) {
  const frame = new Uint8Array(payload.byteLength + 40)
  frame.set(encoder.encode(id))
  new DataView(frame.buffer).setFloat64(32, offset)
  frame.set(new Uint8Array(payload), 40)
  return frame.buffer
}
export function decodeChunk(frame: ArrayBuffer) {
  if (frame.byteLength <= 40 || frame.byteLength > SIZE + 40) return
  const id = decoder.decode(new Uint8Array(frame, 0, 32)),
    offset = new DataView(frame).getFloat64(32)
  if (!Number.isSafeInteger(offset) || offset < 0) return
  return { id, offset, bytes: new Uint8Array(frame, 40) }
}

export class Transfers {
  private jobs = new Map<string, Job>()
  private closed = false
  private flush?: ReturnType<typeof setTimeout>
  private queuedBytes = 0
  private generation = 0
  private pending: File[] = []
  private offering = false
  get queued() {
    return this.pending.length
  }
  private gate?: Promise<void>
  private resumeGate?: () => void
  constructor(private env: TransferEnv) {}
  private emit(soon = false) {
    if (this.closed || (this.flush && soon)) return
    if (soon) {
      this.flush = setTimeout(() => this.emit(), 140)
      return
    }
    if (this.flush) clearTimeout(this.flush)
    this.flush = undefined
    this.env.change([...this.jobs.values()].reverse().map((j) => ({ ...j.row })))
  }
  private packet(
    job: Job,
    action: ChannelMessage<'transfer'>['action'],
    offset?: number,
    hash?: string,
  ) {
    this.env.send({ t: 'transfer', id: job.row.id, action, offset, hash })
  }
  private change(job: Job, phase: Phase, message?: string) {
    const { row } = job
    if (finished(row.phase)) return
    row.phase = phase
    row.error = message
    if (finished(phase)) {
      row.speed = 0
      job.cursor = undefined
      job.replay = undefined
      job.source = undefined
      if (job.sink) {
        void job.sink.close(false).catch(empty)
        job.sink = undefined
      }
      if (phase === 'completed') this.env.complete?.({ ...row })
      if (this.pending.length) queueMicrotask(() => void this.dispatch())
    }
    this.emit()
  }
  private fail(job: Job, error: unknown) {
    if (finished(job.row.phase) || this.closed) return
    this.packet(job, 'fail')
    this.change(job, 'failed', error instanceof Error ? error.message : '文件传输失败')
  }
  private add(file: FileMeta, source?: File) {
    if (this.closed || this.jobs.has(file.id) || !/^[0-9a-f]{32}$/.test(file.id)) return
    if ([...this.jobs.values()].filter((j) => !finished(j.row.phase)).length >= 8) {
      this.env.notify('同时最多传输 8 个文件，请稍后再试')
      if (!source) this.env.send({ t: 'transfer', id: file.id, action: 'deny' })
      return
    }
    while (this.jobs.size >= 48) {
      const old = [...this.jobs.values()].find((j) => finished(j.row.phase))
      if (!old) break
      if (old.row.url && !inbox.holds(old.row.url)) URL.revokeObjectURL(old.row.url)
      this.jobs.delete(old.row.id)
    }
    const job: Job = {
      row: {
        ...file,
        name: safeName(file.name),
        outgoing: !!source,
        phase: 'offered',
        progress: 0,
        speed: 0,
      },
      source,
      sent: 0,
      hasher: sha256.create(),
      lastBytes: 0,
      lastTime: Date.now(),
      pumping: false,
      generation: 0,
      serial: Promise.resolve(),
    }
    this.jobs.set(file.id, job)
    this.emit()
    return job
  }
  suspend(value: boolean) {
    if (value === !!this.gate) return
    if (value) {
      this.gate = new Promise((resolve) => {
        this.resumeGate = resolve
      })
      for (const { row } of this.jobs.values()) row.speed = 0
    } else {
      this.resumeGate?.()
      this.gate = undefined
      this.resumeGate = undefined
      for (const job of this.jobs.values()) {
        job.lastTime = Date.now()
        job.lastBytes = job.row.progress
      }
      this.writable()
      void this.dispatch()
    }
    this.emit()
  }
  offer(file: File) {
    return this.offerAll([file])
  }
  async offerAll(files: File[]) {
    if (this.closed || this.gate) return
    for (const file of files) this.pending.push(file)
    this.emit()
    await this.dispatch()
  }
  cancelQueued() {
    this.generation++
    this.pending.length = 0
    this.emit()
  }
  private async dispatch() {
    if (this.offering || this.closed || this.gate || !this.pending.length) return
    this.offering = true
    try {
      while (this.pending.length && !this.closed && !this.gate) {
        // Reserve four slots in each direction so simultaneous batches cannot
        // fill both sides with offers and deadlock the incoming queue.
        const active = [...this.jobs.values()].filter((j) => !finished(j.row.phase))
        if (active.length >= 8 || active.filter((j) => j.row.outgoing).length >= 4) break
        const file = this.pending[0],
          version = this.generation
        const meta: FileMeta = {
          id: randomId(),
          name: safeName(file.name),
          size: file.size,
          modified: Math.max(0, file.lastModified),
        }
        try {
          if (file.size > 2 ** 44) throw Error('单文件超出支持范围')
          // A bounded sample locates interrupted jobs. Final verification still
          // uses the full SHA-256 digest of the source and the saved file.
          if (file.size >= 1024 * 1024) {
            const sample = sha256.create()
            for (const chunk of [file.slice(0, 65536), file.slice(-65536)])
              sample.update(new Uint8Array(await chunk.arrayBuffer()))
            meta.sample = bytesToHex(sample.digest())
          }
        } catch (e) {
          if (version === this.generation) {
            this.pending.shift()
            this.env.notify('无法发送“' + meta.name + '”，请检查源文件及大小')
          }
          continue
        }
        if (this.closed || this.gate) break
        if (version !== this.generation) continue
        this.pending.shift()
        if (this.add(meta, file)) this.env.send({ t: 'file', file: meta })
      }
    } finally {
      this.offering = false
      this.emit()
    }
  }
  incoming(file: FileMeta) {
    if (this.add(file))
      this.env.notify(
        (riskyFile(file.name) ? '请谨慎接收可执行内容 · ' : '收到文件 · ') + safeName(file.name),
      )
  }
  async accept(id: string, temporary = false) {
    const job = this.jobs.get(id)
    if (this.gate || !job || job.row.outgoing || job.row.phase !== 'offered') return
    this.change(job, 'selecting')
    try {
      const { name, size, modified, sample } = job.row
      const meta = { id, name, size, modified, sample }
      const sink =
        temporary && !pocket && !this.env.destination && !window.star
          ? inbox.accept(meta)
          : await (this.env.destination || chooseSink)(meta)
      while (this.gate && !this.closed && !finished(job.row.phase)) await this.gate
      if (this.closed || finished(job.row.phase)) {
        await sink?.close(false)
        return
      }
      if (!sink) {
        this.change(job, 'offered')
        return
      }
      const offset = sink.offset || 0
      job.sink = sink
      job.lastTime = Date.now()
      job.lastBytes = offset
      job.row.progress = offset
      job.row.resumed = offset
      this.change(job, 'receiving')
      this.packet(job, 'accept', offset)
    } catch (e) {
      if (e instanceof InboxFull) {
        this.change(job, 'offered')
        this.env.notify(e.message)
      } else if ((e as Error).name === 'AbortError') this.change(job, 'offered')
      else this.fail(job, e)
    }
  }
  async acceptGroup(selection: FileMeta[], resume: boolean) {
    if (
      this.gate ||
      this.closed ||
      !selection.length ||
      selection.length > 4 ||
      new Set(selection.map((f) => f.id)).size !== selection.length
    )
      return false
    const jobs: Job[] = [],
      files: FileMeta[] = []
    const prepared: { sink: Sink; location?: string }[] = []
    for (const item of selection) {
      const job = this.jobs.get(item.id)
      if (!job || job.row.outgoing || job.row.phase !== 'offered' || !sameOffer(item, job.row))
        return false
      jobs.push(job)
      const { id, name, size, modified, sample } = job.row
      files.push({ id, name, size, modified, sample })
    }
    const valid = () =>
      !this.closed &&
      !this.gate &&
      jobs.every((job) => this.jobs.get(job.row.id) === job && job.row.phase === 'selecting')
    let attached = false
    try {
      const names = groupNames(files)
      for (const job of jobs) this.change(job, 'selecting')
      if (!this.env.destination && window.star) {
        const result = await window.star.receiveGroup(files, resume)
        if (!result) return false
        for (const item of result.items)
          prepared.push({
            sink: desktopSink(item.id, item.offset),
            location: result.directory + '/' + item.name,
          })
        if (
          result.items.length !== files.length ||
          result.items.some((item, index) => item.id !== files[index].id || item.name !== names[index])
        )
          throw Error('保存清单已变化')
      } else {
        for (let i = 0; i < files.length; i++) {
          if (!valid()) return false
          const file = { ...files[i], name: names[i] }
          const sink = this.env.destination
            ? await this.env.destination(file)
            : pocket
              ? await pocketSink(file)
              : inbox.accept(file)
          if (!sink) return false
          prepared.push({ sink, location: names[i] === files[i].name ? undefined : names[i] })
        }
      }
      if (!valid()) return false
      // Nothing may start arriving until every selected item has a valid local destination.
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i],
          { sink, location } = prepared[i]
        const offset = sink.offset || 0
        job.sink = sink
        job.lastTime = Date.now()
        job.lastBytes = offset
        job.row.progress = offset
        job.row.resumed = offset
        job.row.location = location
        job.row.phase = 'receiving'
      }
      attached = true
      this.emit()
      for (const job of jobs) this.packet(job, 'accept', job.row.progress)
      return true
    } catch (e) {
      if (!this.closed && e instanceof Error && e.name !== 'AbortError') this.env.notify(e.message)
      return false
    } finally {
      if (!attached) {
        await Promise.allSettled(prepared.map((item) => item.sink.close(false, undefined, true)))
        for (const job of jobs) if (job.row.phase === 'selecting') this.change(job, 'offered')
      }
    }
  }
  action(id: string, action: 'pause' | 'resume' | 'cancel' | 'deny') {
    const job = this.jobs.get(id)
    if (!job || finished(job.row.phase)) return
    this.packet(job, action, job.row.progress)
    this.localAction(job, action)
  }
  private localAction(job: Job, action: string) {
    if (action === 'cancel' || action === 'deny')
      this.change(job, action === 'deny' ? 'declined' : 'cancelled')
    if (action === 'pause' && ['sending', 'receiving'].includes(job.row.phase))
      this.change(job, 'paused')
    if (action === 'resume' && job.row.phase === 'paused') {
      this.change(job, job.row.outgoing ? 'sending' : 'receiving')
      if (job.row.outgoing) void this.pump(job)
    }
  }
  private progress(job: Job, offset: number) {
    const now = Date.now()
    if (now - job.lastTime >= 500) {
      job.row.speed = (1000 * (offset - job.lastBytes)) / (now - job.lastTime)
      job.lastTime = now
      job.lastBytes = offset
    }
    job.row.progress = offset
    this.emit(true)
  }
  // Only approved file payloads have resumable offsets. After WSS changes
  // epoch, wait until the receiver's asynchronous writes have drained. Resend
  // at most the old unacknowledged window; it was already hashed at the source.
  resynchronize() {
    if (this.closed || this.gate) return
    for (const job of this.jobs.values()) {
      const { row } = job
      if (!row.outgoing || !job.source || finished(row.phase)) continue
      if (row.phase === 'offered') {
        this.packet(job, 'cursor')
        continue
      }
      if (row.phase === 'checking' && !row.hash) continue
      job.generation++
      job.replay = undefined
      job.cursor = { requested: Date.now(), tries: 1 }
      this.packet(job, 'cursor')
    }
  }
  checkCursors(now: number) {
    if (this.closed || this.gate) return
    for (const job of this.jobs.values()) {
      if (!job.cursor || now - job.cursor.requested < 5000) continue
      if (job.cursor.tries >= 5) {
        this.fail(job, Error('等待文件接收进度超时，请重新发送同一文件'))
        continue
      }
      job.cursor.tries++
      job.cursor.requested = now
      this.packet(job, 'cursor')
    }
  }
  private async syncCursor(job: Job, offset?: number) {
    const { row } = job
    if (!row.outgoing && offset === undefined) {
      await job.serial
      if (this.closed || this.gate) return
      if (row.phase === 'completed' && row.hash) this.packet(job, 'done', row.size, row.hash)
      else if (row.phase === 'receiving' || row.phase === 'paused')
        this.packet(job, 'cursor', row.progress)
      else if (finished(row.phase)) this.packet(job, 'fail')
      return
    }
    if (!row.outgoing || offset === undefined || !job.source) return
    if (row.phase === 'offered') {
      if (offset === 0 || row.sample)
        await this.handle({ t: 'transfer', id: row.id, action: 'accept', offset })
      return
    }
    if (!job.cursor || this.gate) return
    if (offset < row.progress || offset > job.sent || job.sent - offset > WINDOW + SIZE) {
      this.fail(job, Error('文件接收进度不匹配，请重新发送'))
      return
    }
    job.cursor = undefined
    if (row.phase === 'checking' && row.hash) {
      this.packet(job, 'done', row.size, row.hash)
      return
    }
    this.progress(job, offset)
    job.replay = offset < job.sent ? offset : undefined
    void this.pump(job)
  }
  async handle(msg: ChannelMessage<'transfer'>) {
    const job = this.jobs.get(msg.id)
    if (!job) return
    if (msg.action === 'cursor') return this.syncCursor(job, msg.offset)
    if (finished(job.row.phase)) return
    const { row } = job,
      { action, offset, hash } = msg
    try {
      if (action === 'fail') {
        this.change(job, 'failed', '对方未能完成接收或校验')
        return
      }
      if (
        action === 'accept' &&
        row.outgoing &&
        row.phase === 'offered' &&
        offset !== undefined &&
        offset <= row.size
      ) {
        if (offset > 0) {
          if (!row.sample || !job.source) throw Error('此文件不支持续传')
          this.change(job, 'checking')
          // Reconstruct the digest state locally. The receiver is never asked
          // to read a path or to send cached file contents back to the sender.
          for (let pos = 0; pos < offset; pos += 1024 * 1024) {
            while (this.gate && !this.closed && !finished(row.phase)) await this.gate
            if (this.closed || finished(row.phase) || !job.source) return
            const bytes = new Uint8Array(
              await job.source.slice(pos, Math.min(offset, pos + 1024 * 1024)).arrayBuffer(),
            )
            if (bytes.length !== Math.min(1024 * 1024, offset - pos)) throw Error('源文件发生变化')
            job.hasher.update(bytes)
          }
          job.sent = offset
          row.progress = offset
          row.resumed = offset
          job.lastBytes = offset
        }
        job.lastTime = Date.now()
        this.change(job, 'sending')
        void this.pump(job)
      } else if (
        action === 'ack' &&
        row.outgoing &&
        offset !== undefined &&
        offset >= row.progress &&
        offset <= job.sent
      ) {
        this.progress(job, offset)
        void this.pump(job)
      } else if (action === 'done' && hash) {
        if (row.outgoing) {
          if (row.phase === 'checking' && row.hash === hash) this.change(job, 'completed')
          return
        }
        if (!job.sink || row.progress !== row.size || !['receiving', 'paused'].includes(row.phase))
          throw Error('接收未完成')
        this.change(job, 'checking')
        // Resumed native files are verified using the full file on disk.
        row.hash = row.resumed ? hash : bytesToHex(job.hasher.digest())
        if (row.hash !== hash) throw Error('文件校验不一致，已取消保存')
        const dest = job.sink
        job.sink = undefined
        row.url = await dest.close(true, hash)
        this.packet(job, 'done', row.size, hash)
        this.change(job, 'completed')
      } else this.localAction(job, action)
    } catch (e) {
      this.fail(job, e)
    }
  }
  private async pump(job: Job) {
    if (job.pumping || this.closed || this.gate || job.cursor) return
    const generation = job.generation
    job.pumping = true
    try {
      const row = job.row
      while (
        row.phase === 'sending' &&
        job.source &&
        (job.replay !== undefined || job.sent < row.size) &&
        !this.closed
      ) {
        const ch = this.env.wire()
        if (
          !ch ||
          ch.readyState !== 'open' ||
          (job.replay ?? job.sent) - row.progress >= WINDOW ||
          ch.bufferedAmount > WINDOW
        )
          return
        const pos = job.replay ?? job.sent
        const end = Math.min(pos + SIZE, job.replay !== undefined ? job.sent : row.size)
        const data = await job.source.slice(pos, end).arrayBuffer()
        if (
          row.phase !== 'sending' ||
          this.closed ||
          this.gate ||
          generation !== job.generation ||
          job.cursor
        )
          return
        if (!data.byteLength || data.byteLength !== end - pos) throw Error('源文件已变更或无法读取')
        if (job.replay === undefined) job.hasher.update(new Uint8Array(data))
        ch.send(encodeChunk(row.id, pos, data))
        if (job.replay !== undefined) job.replay = end < job.sent ? end : undefined
        else job.sent = end
      }
      if (row.phase === 'sending' && job.sent === row.size && row.progress === row.size) {
        row.hash = bytesToHex(job.hasher.digest())
        this.change(job, 'checking')
        this.packet(job, 'done', row.size, row.hash)
      }
    } catch (err) {
      this.fail(job, err)
    } finally {
      job.pumping = false
      if (generation !== job.generation && !this.closed && !this.gate && !job.cursor)
        void this.pump(job)
    }
  }
  writable() {
    for (const job of this.jobs.values()) if (job.row.phase === 'sending') void this.pump(job)
  }
  receive(raw: ArrayBuffer) {
    const part = decodeChunk(raw)
    if (!part || this.closed) return
    const job = this.jobs.get(part.id)
    if (!job || job.row.outgoing || !job.sink) return
    if (this.queuedBytes > 16 * WINDOW) {
      this.fail(job, Error('接收缓存已满'))
      return
    }
    const { offset, bytes } = part
    this.queuedBytes += bytes.byteLength
    job.serial = job.serial
      .then(async () => {
        while (this.gate && !this.closed && !finished(job.row.phase)) await this.gate
        if (this.closed || !job.sink || finished(job.row.phase)) return
        if (offset !== job.row.progress || offset + bytes.length > job.row.size)
          throw Error('数据块顺序不正确')
        await job.sink.write(offset, bytes)
        if (this.closed || finished(job.row.phase)) return
        job.hasher.update(bytes)
        this.progress(job, offset + bytes.length)
        if (
          offset + bytes.length === job.row.size ||
          Math.floor(offset / 131072) !== Math.floor((offset + bytes.length) / 131072)
        )
          this.packet(job, 'ack', job.row.progress)
      })
      .catch((e) => this.fail(job, e))
      .finally(() => {
        this.queuedBytes -= bytes.length
      })
  }
  revoke() {
    this.cancelQueued()
    for (const job of this.jobs.values())
      if (!finished(job.row.phase)) this.change(job, 'cancelled', '权限已关闭')
    this.suspend(false)
  }
  interrupt() {
    for (const job of this.jobs.values())
      if (job.sink) {
        void job.sink.close(false, undefined, true).catch(empty)
        job.sink = undefined
      }
    this.revoke()
  }
  dispose() {
    this.closed = true
    if (this.flush) clearTimeout(this.flush)
    this.interrupt()
    for (const { row } of this.jobs.values())
      if (row.url && !inbox.holds(row.url)) URL.revokeObjectURL(row.url)
    this.jobs.clear()
  }
}
