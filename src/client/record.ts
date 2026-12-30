import { WebMStart } from './webm'
import { objectDownload } from './transfer'
const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-')
export function still(video: HTMLVideoElement | HTMLCanvasElement) {
  const width = 'videoWidth' in video ? video.videoWidth : video.width
  const height = 'videoHeight' in video ? video.videoHeight : video.height
  if (!width || !height) throw Error('暂时没有可用画面')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const c = canvas.getContext('2d')
  if (!c) throw Error('无法创建截图')
  c.drawImage(video, 0, 0)
  canvas.toBlob((blob) => {
    if (blob) objectDownload(blob, '星渡截图-' + stamp() + '.png')
  }, 'image/png')
}
export function record(stream: MediaStream, onStop: () => void) {
  if (!stream.getVideoTracks().length) throw Error('请等待画面加载')
  const type = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ].find((m) => MediaRecorder.isTypeSupported(m))
  if (!type) throw Error('此浏览器不支持会话录制')
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 })
  let chunks: Blob[] = [],
    size = 0
  const save = () => {
    if (!chunks.length) return
    const blob = new Blob(chunks, { type: recorder.mimeType })
    objectDownload(blob, '星渡录制-' + stamp() + '.' + (type.includes('mp4') ? 'mp4' : 'webm'))
    chunks = []
    size = 0
  }
  recorder.ondataavailable = (e) => {
    if (e.data.size) {
      chunks.push(e.data)
      size += e.data.size
    }
    if (size >= 256 * 1024 * 1024 && recorder.state !== 'inactive') recorder.stop()
  }
  recorder.onstop = () => {
    save()
    onStop()
  }
  recorder.start(1500)
  return recorder
}

type FileWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<FileSystemFileHandle>
}
type MovieSink = {
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>
  finish: (empty: boolean) => Promise<void>
}
export type MovieSession = { recorder: MediaRecorder; done: Promise<void> }
const webm = () =>
  typeof MediaRecorder !== 'undefined' &&
  ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  )
export const longAvailable = () =>
  !!webm() && (!!window.star || !!(window as FileWindow).showSaveFilePicker)
async function chooseMovie(session: string): Promise<MovieSink | undefined> {
  if (window.star) {
    const key = await window.star.movieOpen(session)
    if (!key) return
    let offset = 0
    return {
      async write(bytes) {
        const next = await window.star!.movieAppend(session, key, offset, bytes)
        if (next < 0) throw Error('授权已结束，已保留此前写入的画面')
        if (next !== offset + bytes.length) throw Error('写入进度异常')
        offset = next
      },
      async finish() {
        await window.star!.movieEnd(key)
      },
    }
  }
  const picker = (window as FileWindow).showSaveFilePicker
  if (!picker) throw Error('此浏览器不支持录制到文件')
  const handle = await picker.call(window, {
    suggestedName: '星渡长录制-' + stamp() + '.webm',
    types: [{ description: 'WebM 视频', accept: { 'video/webm': ['.webm'] } }],
  })
  if (!handle.name.toLowerCase().endsWith('.webm') || (await handle.getFile()).size > 0)
    throw Error('请选择新的 .webm 文件')
  const stream = await handle.createWritable()
  return {
    write: (data) => stream.write(data),
    finish: (empty) => (empty ? stream.abort() : stream.close()),
  }
}

/** MediaRecorder emits successive segments of one WebM. Writing them in order keeps a single valid file. */
export async function longRecord(
  stream: MediaStream,
  session: string,
  allowed: () => boolean,
  progress: (bytes: number) => void,
  complete: (message: string) => void,
  begin: () => Promise<void>,
): Promise<MovieSession | undefined> {
  const mimeType = webm()
  if (!mimeType || !stream.getVideoTracks().some((t) => t.readyState === 'live'))
    throw Error('当前无法录制，请等待画面加载或改用短录制')
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
  const sink = await chooseMovie(session)
  if (!sink) return
  try {
    await begin()
    if (!allowed() || !stream.getVideoTracks().some((t) => t.readyState === 'live'))
      throw Error('录制授权或画面已改变，请重新选择')
  } catch (e) {
    await sink.finish(true)
    throw e
  }
  let bytes = 0,
    queued = 0,
    serial = Promise.resolve(),
    failure = ''
  let resolve!: () => void
  const done = new Promise<void>((fn) => {
    resolve = fn
  })
  const stop = () => {
    if (recorder.state !== 'inactive') recorder.stop()
  }
  recorder.onerror = () => {
    failure = '浏览器录制中断，已尝试保留此前的画面'
    stop()
  }
  const header = new WebMStart()
  recorder.ondataavailable = (e) => {
    if (failure) return
    const blob = header.add(e.data)
    if (!blob) return
    queued += blob.size
    if (queued > 32 * 1024 * 1024) {
      failure = '磁盘写入过慢，录制已停止'
      stop()
      return
    }
    serial = serial
      .then(async () => {
        if (failure) return
        for (let i = 0; i < blob.size; i += 512 * 1024) {
          const chunk = new Uint8Array(await blob.slice(i, i + 512 * 1024).arrayBuffer())
          await sink.write(chunk)
          bytes += chunk.length
          queued -= chunk.length
        }
        progress(bytes)
      })
      .catch((e) => {
        failure =
          e instanceof Error && e.message.includes('授权已结束')
            ? '录制授权结束，已保留此前写入的画面'
            : e instanceof Error && e.message.includes('录制格式无效')
              ? '没有收到有效的 WebM 文件头，录制未保存，请重试'
              : '无法继续写入录制，请检查剩余空间和文件位置'
        stop()
      })
  }
  recorder.onstop = async () => {
    try {
      await serial
      await sink.finish(bytes === 0)
    } catch {
      failure = '文件未能完整保存，请检查录制位置及剩余空间'
    } finally {
      resolve()
      complete(failure || (bytes ? '已完成长录制并保存 WebM 文件' : '未录到可保存的画面'))
    }
  }
  try {
    recorder.start(1000)
  } catch (e) {
    await sink.finish(true)
    throw e
  }
  return { recorder, done }
}
