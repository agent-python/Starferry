import { mkdtemp, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { groupNames, receiveList, type GroupReservation } from '../shared/receive'
import { safeName } from '../shared/files'
import { Receivers } from './receiver'

export function validateGroup(raw: unknown) {
  const result = receiveList.safeParse(raw)
  if (
    !result.success ||
    new Set(result.data.map((f) => f.id)).size !== result.data.length ||
    result.data.some((f) => !/^[a-f0-9]{32}$/.test(f.id))
  )
    throw Error('接收清单已无效')
  const files = result.data.map((f) => ({ ...f, name: safeName(f.name) }))
  return { files, names: groupNames(files) }
}

/** Reserve destinations under one new child directory, never under a sender-supplied path. */
export async function reserveGroup(
  readers: Receivers,
  parent: string,
  raw: unknown,
  resume: boolean,
  valid: () => boolean,
) {
  const { files, names } = validateGroup(raw)
  if (!valid()) throw Error('文件权限或会话已变化')
  const date = new Date()
  const stamp = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('')
  const root = await mkdtemp(join(parent, '星渡接收-' + stamp + '-')).catch(() => {
    throw Error('无法创建接收文件夹，请选择可写入的位置')
  })
  const result: GroupReservation = { directory: basename(root), items: [] }
  const partials = new Set<string>()
  try {
    for (let i = 0; i < files.length; i++) {
      if (!valid()) throw Error('文件权限或会话已变化')
      const file = files[i]
      const key = JSON.stringify([file.name, file.size, file.sample])
      const retain = resume && !!file.sample && !partials.has(key)
      partials.add(key)
      const offset = await readers.create(
        file.id,
        join(root, names[i]),
        file.size,
        retain ? file : undefined,
        retain,
      )
      result.items.push({ id: file.id, name: names[i], offset })
    }
    if (!valid()) throw Error('文件权限或会话已变化')
    return result
  } catch (e) {
    await Promise.allSettled(
      result.items.map((item) => readers.finish(item.id, false, undefined, true)),
    )
    await rmdir(root).catch(() => {})
    throw e
  }
}
