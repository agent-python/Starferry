import { z } from 'zod'
import type { StartInfo } from './protocol'

export const screenTool = z.enum(['minimize', 'restore', 'maximize', 'privacy', 'restart'])
export type ScreenTool = z.infer<typeof screenTool>
const token = z.number().int().positive().max(2147483647)
export const toolOutcome = z.enum([
  'applied',
  'otherScreen',
  'cancelled',
  'expired',
  'unavailable',
  'busy',
  'failed',
  'simulated',
  'restarting',
])
export type ToolOutcome = z.infer<typeof toolOutcome>
export const toolRequest = z.object({ op: z.literal('request'), n: token, tool: screenTool }).strict()
export const toolMessage = z.discriminatedUnion('op', [
  z.object({ op: z.literal('check') }).strict(),
  z.object({ op: z.literal('supported') }).strict(),
  toolRequest,
  z.object({ op: z.literal('cancel'), n: token }).strict(),
  z.object({ op: z.literal('prompt'), n: token }).strict(),
  z.object({ op: z.literal('countdown'), n: token }).strict(),
  z.object({ op: z.literal('commit'), n: token }).strict(),
  z.object({ op: z.literal('result'), n: token, result: toolOutcome }).strict(),
])
export type ToolMessage = z.infer<typeof toolMessage>
export const restartDelay = 15000
export const approvalLimit = 45000
export const commitLimit = 30000
export const deskCommand = z
  .object({
    id: z.string().min(1).max(128),
    epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    n: token,
    tool: screenTool,
    stage: z.enum(['apply', 'cancel', 'commit']),
  })
  .strict()
export type DeskCommand = z.infer<typeof deskCommand>
export type DeskResult = ToolOutcome | 'countdown'
export type DeskApi = (command: DeskCommand) => Promise<DeskResult>
export function canUseTools(info?: StartInfo): info is StartInfo & { epoch: number } {
  return (
    !!info &&
    info.route !== 'demo' &&
    info.mode === 'control' &&
    info.grants.control &&
    !info.paused &&
    !info.recoveringUntil &&
    !!info.epoch &&
    info.displays.some((d) => d.id === info.selected && d.kind === 'screen' && d.canInput)
  )
}
export function sensitive(tool: ScreenTool) {
  return tool === 'restart' || tool === 'privacy'
}

export const toolNames: Record<ScreenTool, string> = {
  minimize: '最小化星渡窗口',
  restore: '还原星渡窗口',
  maximize: '最大化星渡窗口',
  privacy: '开启隐私屏',
  restart: '重启电脑',
}
export const toolResults: Record<ToolOutcome, string> = {
  applied: '已执行',
  otherScreen: '星渡窗口在其他显示器上，请先切换到对应的已授权屏幕',
  cancelled: '已取消',
  expired: '未及时完成，操作已过期',
  unavailable: '当前会话或系统不支持这项操作',
  busy: '电脑正在处理其他操作，请稍后再试',
  failed: '操作失败，请在电脑上检查权限或窗口状态',
  simulated: '模拟完成，未改变真实电脑',
  restarting: '已向 Windows 提交重启，未保存的应用可能阻止重启',
}
