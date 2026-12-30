import { makeZip, predictLength } from 'client-zip'
import { safeName } from '../shared/files'

export type SelectedFile = { file: File; path: string }
export const selection = (files: File[]): SelectedFile[] =>
  files.map((file) => ({ file, path: file.webkitRelativePath || file.name }))
export const sensitivePath = (entry: SelectedFile) =>
  /(^|\/)(?:\.(?:git|svn|hg|aws|ssh|kube|gnupg|npmrc|netrc|env(?:\.[^/]*)?)|id_rsa|id_ed25519|credentials|[^/]+\.(?:pem|pfx|p12|key|kdbx))(?:\/|$)/i.test(
    entry.path,
  )
export function batchTitle(files: SelectedFile[]) {
  const first = files[0]?.path.split('/')[0]
  const root = first && files.every((f) => f.path.startsWith(first + '/')) ? first : '星渡文件'
  return safeName(safeName(root) + '.zip')
}
function uniqueName(name: string, used: Set<string>) {
  const boundary = name.lastIndexOf('.')
  const extension = boundary > name.lastIndexOf('/') + 1
  const base = extension ? name.slice(0, boundary) : name
  const suffix = extension ? name.slice(boundary) : ''
  let candidate = name,
    i = 2
  while (used.has(candidate.toLowerCase())) candidate = base + ' (' + i++ + ')' + suffix
  used.add(candidate.toLowerCase())
  return candidate
}
export function archiveEntries(files: SelectedFile[]) {
  const used = new Set<string>()
  const folders = new Map<string, string>()
  const entries = []
  for (const { path, file } of files) {
    const parts = path.split(/[\\/]/)
    if (
      !parts.length ||
      parts.length > 128 ||
      parts.some((s) => !s || s === '.' || s === '..') ||
      /^[a-zA-Z]:/.test(path)
    )
      throw Error('文件夹内包含无效路径，已取消打包')
    let prefix = '',
      original = ''
    let name = ''
    for (const [i, part] of parts.entries()) {
      const cleaned = safeName(part)
      const segment = part.startsWith('.') && !cleaned.startsWith('.') ? '.' + cleaned : cleaned
      original += '/' + part
      const previous = folders.get(original)
      if (i < parts.length - 1 && previous) {
        prefix = previous
        continue
      }
      // Keep colliding sanitized or case-insensitive names distinct. A directory
      // and a file must never occupy the same extraction destination.
      const full = uniqueName(prefix + segment, used)
      if (i < parts.length - 1) {
        prefix = full + '/'
        folders.set(original, prefix)
      } else name = full
    }
    if (!name || new TextEncoder().encode(name).byteLength > 65535)
      throw Error('文件路径过长，请缩短目录名称')
    entries.push({
      name,
      input: file,
      lastModified: new Date(Math.max(315532800000, Math.min(4354819199000, file.lastModified))),
    })
  }
  return entries
}
export async function bundle(
  files: SelectedFile[],
  signal: AbortSignal,
  progress: (fraction: number) => void,
) {
  if (!files.length) throw Error('没有选中可发送的文件')
  signal.throwIfAborted()
  const entries = archiveEntries(files)
  const total = Number(predictLength(entries))
  if (!Number.isSafeInteger(total) || total > 2 ** 44) throw Error('文件夹过大，请分批发送')
  let read = 0,
    last = 0
  const measure = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      read += chunk.byteLength
      const now = Date.now()
      if (now - last > 120) {
        progress(read / total)
        last = now
      }
      controller.enqueue(chunk)
    },
  })
  const stream = makeZip(entries).pipeThrough(measure, { signal })
  const blob = await new Response(stream).blob()
  signal.throwIfAborted()
  if (blob.size !== total || read !== total) throw Error('文件夹内容在打包时发生变化，请重新选择')
  progress(1)
  const lastModified = files.reduce((value, entry) => Math.max(value, entry.file.lastModified), 0)
  return new File([blob], batchTitle(files), { lastModified, type: 'application/zip' })
}

export async function droppedFiles(transfer: DataTransfer, signal: AbortSignal) {
  // Read handles synchronously during the drop event, then walk the selected
  // directory entries. No native filesystem paths cross into the session.
  const handles = Array.from(transfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => ({
      entry: item.webkitGetAsEntry?.(),
      file: item.getAsFile(),
    }))
  if (!handles.length) return selection(Array.from(transfer.files))
  const items: SelectedFile[] = []
  const walk = async (entry: FileSystemEntry, prefix: string, depth: number): Promise<void> => {
    signal.throwIfAborted()
    if (depth > 127) throw Error('文件夹层级太深，请分批发送')
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
      items.push({ file, path: prefix + file.name })
      return
    }
    if (!entry.isDirectory) return
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    while (true) {
      const group = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
      if (!group.length) return
      for (const next of group) await walk(next, prefix + entry.name + '/', depth + 1)
    }
  }
  for (const { entry, file } of handles) {
    if (entry) await walk(entry, '', 0)
    else if (file) items.push({ file, path: file.name })
  }
  return items
}
