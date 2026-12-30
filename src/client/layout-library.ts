import { z } from 'zod'
import { templates, layout, type Layout } from './layouts'

export const libraryLimit = 48
export const libraryMaxBytes = 1024 * 1024
const format = 'starferry-layouts/1'
const schema = z.strictObject({
  format: z.literal(format),
  layouts: z.array(layout).min(1).max(libraryLimit),
})
export function parseBackup(text: string) {
  try {
    if (new TextEncoder().encode(text).length > libraryMaxBytes) throw Error()
    return schema.parse(JSON.parse(text.replace(/^\uFEFF/, ''))).layouts
  } catch {
    throw Error('备份无效，请选择星渡导出的按键方案 JSON 文件')
  }
}
export function backupLayouts(items: Layout[]) {
  const text = JSON.stringify(schema.parse({ format, layouts: items }))
  if (new TextEncoder().encode(text).length > libraryMaxBytes) throw Error('方案备份超过 1 MiB')
  return text
}
const match = (name: string) => name.normalize('NFC').toLowerCase()
const differentName = (name: string, n: number) => {
  const suffix = ' · ' + n
  let prefix = name.slice(0, 28 - suffix.length)
  if (/[\ud800-\udbff]$/.test(prefix)) prefix = prefix.slice(0, -1)
  return prefix.trimEnd() + suffix
}
const content = (l: Layout) => JSON.stringify({ ...l, name: '' })
export function mergeLibrary(current: Layout[], incoming: Layout[]) {
  const result = current.slice(),
    added: Layout[] = []
  let duplicates = 0,
    renamed = 0
  const byName = new Map([...templates, ...result].map((l) => [match(l.name), l]))
  for (const value of incoming) {
    const parsed = layout.parse(value)
    const original = parsed.name
    let suffix = 1
    while (byName.has(match(parsed.name))) {
      if (content(byName.get(match(parsed.name))!) === content(parsed)) break
      parsed.name = differentName(original, ++suffix)
    }
    if (byName.has(match(parsed.name))) {
      duplicates++
      continue
    }
    if (result.length >= libraryLimit)
      throw Error('本地最多保存 ' + libraryLimit + ' 套自定义方案，请先备份和整理。原方案未更改。')
    if (parsed.name !== original) renamed++
    added.push(parsed)
    byName.set(match(parsed.name), parsed)
    result.push(parsed)
  }
  return { result, added, duplicates, renamed }
}
export function storedLayouts(source: unknown) {
  if (!Array.isArray(source)) return []
  const items = source.slice(0, libraryLimit).flatMap((l) => {
    const v = layout.safeParse(l)
    return v.success ? [v.data] : []
  })
  return mergeLibrary([], items).result
}
