import { DEVICE_ID, intent, type Intent } from './protocol'
import { isLocalIp, parseDestination } from './config'

export const pages = ['home', 'devices', 'activity', 'guide', 'prefs'] as const
export type LaunchRequest =
  | { kind: 'practice' }
  | { kind: 'page'; page: (typeof pages)[number]; search?: string }
  | { kind: 'connect'; address: string; mode: Intent }
  | { kind: 'invalid'; message: string }

function option(args: string[], key: string) {
  const prefix = '--' + key
  const values = args.flatMap((v, i) =>
    v === prefix ? [args[i + 1] || ''] : v.startsWith(prefix + '=') ? [v.slice(prefix.length + 1)] : [],
  )
  if (!values.length) return
  if (values.length !== 1 || !values[0] || values[0].startsWith('--'))
    throw Error('命令行参数不完整或重复')
  return values[0].trim()
}

/** Handles navigation only. A shortcut never starts a server, changes settings
 * or submits a connection. Secrets must stay out of the OS command line. */
export function parseLaunch(args: string[]): LaunchRequest | undefined {
  try {
    if (
      args.some((a) =>
        /^--(?:pin|code|key|secret|password|token|invite|share|allow|execute|run|unattended)(?:=|$)/i.test(
          a,
        ),
      )
    )
      throw Error('请勿通过命令行传递凭证或开启共享')
    const practice = args.includes('--practice'),
      find = option(args, 'find'),
      page = option(args, 'page')
    const target = option(args, 'connect'),
      mode = option(args, 'mode')
    const count = [practice, find, page, target].filter(Boolean).length
    if (count > 1 || (mode && !target)) throw Error('请只指定一个入口，连接模式要与设备地址一起使用')
    if (practice) return { kind: 'practice' }
    if (page) {
      const selected = pages.find((key) => key === page)
      if (!selected) throw Error('无法识别页面，支持 home、devices、activity、guide 和 prefs')
      return { kind: 'page', page: selected }
    }
    if (find) {
      if (find.length > 80 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069#?&=]/.test(find))
        throw Error('请输入设备名称或设备码')
      return { kind: 'page', page: 'devices', search: find }
    }
    if (target) {
      const type = intent.safeParse(mode || 'control')
      if (!type.success) throw Error('连接模式可选 control、watch 或 files')
      const code = target.replace(/\s/g, '')
      if (DEVICE_ID.test(code)) return { kind: 'connect', address: code, mode: type.data }
      if (/[\s#!$?&=@\\%]/.test(target) || target.length > 320)
        throw Error('命令行只接受设备码或地址，请在界面内粘贴邀请')
      const dest = parseDestination(target)
      const local = isLocalIp(new URL(dest.origin).hostname)
      if (!local && !target.toLowerCase().startsWith('https://'))
        throw Error('远程服务器请使用完整 HTTPS 地址')
      return { kind: 'connect', address: dest.origin, mode: type.data }
    }
  } catch (e) {
    return { kind: 'invalid', message: e instanceof Error ? e.message : '命令行格式不正确' }
  }
}
