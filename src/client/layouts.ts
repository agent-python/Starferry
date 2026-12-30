import { z } from 'zod'
import { coords } from '../shared/protocol'
export const keyNames: Record<string, string> = {
  Space: '空格',
  Enter: '回车',
  Tab: 'Tab',
  Escape: 'Esc',
  Backspace: '退格',
  Delete: 'Del',
  ShiftLeft: 'Shift',
  ControlLeft: 'Ctrl',
  AltLeft: 'Alt',
  MetaLeft: 'Win',
  CapsLock: '大写',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Mouse0: '左键',
  Mouse1: '中键',
  Mouse2: '右键',
  Mouse3: '鼠标侧键 1',
  Mouse4: '鼠标侧键 2',
  ShiftRight: '右 Shift',
  ControlRight: '右 Ctrl',
  AltRight: '右 Alt',
  Insert: 'Ins',
  NumpadEnter: '小键盘回车',
  NumpadAdd: '小键盘 +',
  NumpadSubtract: '小键盘 -',
  NumpadMultiply: '小键盘 ×',
  NumpadDivide: '小键盘 ÷',
  NumpadDecimal: '小键盘 .',
  NumLock: 'NumLock',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
}
for (let i = 0; i < 26; i++) keyNames['Key' + String.fromCharCode(65 + i)] = String.fromCharCode(65 + i)
for (let i = 0; i < 10; i++) keyNames['Digit' + i] = String(i)
for (let i = 0; i < 10; i++) keyNames['Numpad' + i] = '小键盘 ' + i
for (let i = 1; i <= 24; i++) keyNames['F' + i] = 'F' + i
const readable = z.string().regex(/^[^\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]*$/)
const validKey = z.string().refine((v) => Object.hasOwn(keyNames, v))
const binding = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  x: coords,
  y: coords,
  size: z.number().int().min(30).max(115),
  label: readable.max(12),
  keys: z.array(validKey).min(1).max(12),
  action: z.enum(['hold', 'sequence']),
  holdMs: z.number().int().min(40).max(400).optional(),
  gapMs: z.number().int().min(30).max(700).optional(),
})
const stickPosition = z.object({
  x: coords,
  y: coords,
  size: z.number().int().min(72).max(210),
})
export const sticks = z.object({
  left: stickPosition.default({ x: 0.155, y: 0.72, size: 138 }),
  right: stickPosition.default({ x: 0.69, y: 0.65, size: 122 }),
  look: z.boolean().default(false),
  invertY: z.boolean().default(false),
  movement: z.enum(['wasd', 'arrows']).default('wasd'),
  deadZone: z.number().min(0.05).max(0.55).default(0.22),
  sensitivity: z.number().min(0.2).max(3).default(1),
})
export type StickSettings = z.infer<typeof sticks>
export type StickSide = 'left' | 'right'
export const layout = z
  .object({
    sticks: sticks.prefault({}),
    name: readable.trim().min(1).max(28),
    opacity: z.number().min(0.15).max(1),
    buttons: z.array(binding).max(36),
    stick: z.boolean(),
    physical: z.array(z.union([validKey, z.literal('')])).length(17),
  })
  .refine((v) => new Set(v.buttons.map((b) => b.id)).size === v.buttons.length)
export type Layout = z.infer<typeof layout>
export type Binding = z.infer<typeof binding>
export function keyAt(code: string, x: number, y: number, size = 52, label?: string): Binding {
  return {
    id: code + '-' + Math.round(x * 1000) + '-' + Math.round(y * 1000),
    x,
    y,
    size,
    label: label || keyNames[code] || code,
    keys: [code],
    action: 'hold',
  }
}
const physical = [
  'Space',
  'KeyC',
  'KeyR',
  'KeyE',
  'KeyQ',
  'KeyF',
  'Mouse2',
  'Mouse0',
  'Tab',
  'Escape',
  'ShiftLeft',
  'ControlLeft',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Escape',
]
export const gameButtons = [
  'A',
  'B',
  'X',
  'Y',
  'LB',
  'RB',
  'LT',
  'RT',
  '选择',
  '开始',
  '按下左摇杆',
  '按下右摇杆',
  '方向上',
  '方向下',
  '方向左',
  '方向右',
  '中心键',
]
function chord(label: string, x: number, y: number, ...keys: string[]) {
  return { ...keyAt(keys.at(-1)!, x, y, 51, label), keys }
}
function keypad() {
  const keys: Binding[] = []
  const codes = [
    'Numpad7',
    'Numpad8',
    'Numpad9',
    'Numpad4',
    'Numpad5',
    'Numpad6',
    'Numpad1',
    'Numpad2',
    'Numpad3',
    'Numpad0',
    'NumpadDecimal',
    'NumpadEnter',
  ]
  for (const [i, code] of codes.entries())
    keys.push(
      keyAt(code, 0.675 + 0.127 * (i % 3), 0.225 + 0.195 * Math.floor(i / 3), 47, '7894561230.↵'[i]),
    )
  return [
    ...keys,
    keyAt('NumLock', 0.12, 0.28, 52, '数字锁'),
    keyAt('Backspace', 0.12, 0.73, 58, '退格'),
  ]
}
export const templates: Layout[] = [
  {
    name: '动作游戏',
    opacity: 0.72,
    stick: true,
    physical,
    buttons: [
      keyAt('Space', 0.88, 0.73, 68, '跳跃'),
      keyAt('Mouse0', 0.76, 0.78, 62, '攻击'),
      keyAt('Mouse2', 0.84, 0.51, 54, '瞄准'),
      keyAt('KeyE', 0.94, 0.55, 49, '交互'),
      keyAt('ShiftLeft', 0.3, 0.82, 53, '冲刺'),
      keyAt('Escape', 0.07, 0.1, 43),
    ],
  },
  {
    name: '双摇杆射击',
    opacity: 0.78,
    stick: true,
    physical,
    sticks: { look: true, right: { x: 0.71, y: 0.65, size: 126 } },
    buttons: [
      keyAt('Mouse0', 0.902, 0.704, 72, '开火'),
      keyAt('Mouse2', 0.884, 0.414, 55, '瞄准'),
      keyAt('KeyR', 0.797, 0.316, 40, '换弹'),
      keyAt('Space', 0.333, 0.84, 51, '跳跃'),
      keyAt('ShiftLeft', 0.226, 0.435, 48, '冲刺'),
      keyAt('Escape', 0.075, 0.13, 41),
    ],
  },
  {
    name: '竞速驾驶',
    opacity: 0.72,
    stick: false,
    physical: ['Space', 'KeyB', 'KeyR', 'KeyE', 'KeyQ', 'KeyF', 'KeyS', 'KeyW', ...physical.slice(8)],
    buttons: [
      keyAt('KeyA', 0.09, 0.78, 64, '←'),
      keyAt('KeyD', 0.22, 0.78, 64, '→'),
      keyAt('KeyS', 0.76, 0.78, 63, '刹车'),
      keyAt('KeyW', 0.9, 0.72, 75, '油门'),
      keyAt('Space', 0.79, 0.54, 51, '手刹'),
      keyAt('ShiftLeft', 0.92, 0.48, 50, '加速'),
      keyAt('Escape', 0.08, 0.1, 43),
    ],
  },
  {
    name: '横版平台',
    opacity: 0.8,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      keyAt('ArrowLeft', 0.08, 0.7, 54),
      keyAt('ArrowRight', 0.23, 0.7, 54),
      keyAt('ArrowUp', 0.155, 0.54, 54),
      keyAt('ArrowDown', 0.155, 0.86, 54),
      keyAt('KeyJ', 0.76, 0.77, 60, 'J'),
      keyAt('KeyK', 0.88, 0.65, 60, 'K'),
      keyAt('Space', 0.91, 0.86, 56, '空格'),
    ],
  },
  {
    name: '办公快捷键',
    opacity: 0.73,
    stick: false,
    physical,
    buttons: [
      { ...keyAt('KeyC', 0.13, 0.86, 54, '复制'), keys: ['ControlLeft', 'KeyC'] },
      { ...keyAt('KeyV', 0.24, 0.86, 54, '粘贴'), keys: ['ControlLeft', 'KeyV'] },
      { ...keyAt('KeyZ', 0.35, 0.86, 54, '撤销'), keys: ['ControlLeft', 'KeyZ'] },
      { ...keyAt('KeyS', 0.46, 0.86, 54, '保存'), keys: ['ControlLeft', 'KeyS'] },
      keyAt('Enter', 0.78, 0.86),
      keyAt('Backspace', 0.9, 0.86),
    ],
  },
  {
    name: '角色冒险',
    opacity: 0.76,
    stick: true,
    physical,
    buttons: [
      keyAt('KeyJ', 0.865, 0.735, 68, '攻击'),
      keyAt('KeyK', 0.727, 0.79, 60, '闪避'),
      keyAt('KeyL', 0.918, 0.48, 51, '技能'),
      keyAt('KeyE', 0.782, 0.51, 51, '交互'),
      keyAt('KeyQ', 0.64, 0.59, 48, '道具'),
      keyAt('KeyM', 0.08, 0.12, 46, '地图'),
      keyAt('Tab', 0.912, 0.16, 45, '菜单'),
    ],
  },
  {
    name: '街机格斗',
    opacity: 0.81,
    stick: true,
    physical: ['KeyJ', 'KeyK', 'KeyU', 'KeyI', 'KeyL', 'KeyO', ...physical.slice(6)],
    sticks: { movement: 'arrows', deadZone: 0.16, left: { x: 0.174, y: 0.645, size: 154 } },
    buttons: [
      ...['KeyU', 'KeyI', 'KeyO', 'KeyJ', 'KeyK', 'KeyL'].map((k, i) =>
        keyAt(
          k,
          0.64 + 0.134 * (i % 3),
          i < 3 ? 0.43 : 0.72,
          52,
          ['轻拳', '中拳', '重拳', '轻腿', '中腿', '重腿'][i],
        ),
      ),
      keyAt('Enter', 0.92, 0.12, 43, '开始'),
      keyAt('Escape', 0.075, 0.12, 43),
    ],
  },
  {
    name: '即时策略',
    opacity: 0.69,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      ...['KeyQ', 'KeyW', 'KeyE', 'KeyR'].map((k, i) => keyAt(k, 0.08 + 0.124 * i, 0.828, 50)),
      keyAt('Mouse0', 0.907, 0.81, 62, '选择'),
      keyAt('Mouse2', 0.77, 0.8, 55, '命令'),
      keyAt('ShiftLeft', 0.89, 0.51, 52, '追加'),
      chord('编队 1', 0.08, 0.18, 'ControlLeft', 'Digit1'),
      keyAt('Digit1', 0.216, 0.18, 48, '队伍 1'),
    ],
  },
  {
    name: '四键节奏',
    opacity: 0.66,
    stick: false,
    physical: ['KeyD', 'KeyF', 'KeyJ', 'KeyK', ...physical.slice(4)],
    buttons: [
      ...['KeyD', 'KeyF', 'KeyJ', 'KeyK'].map((k, i) => keyAt(k, 0.14 + 0.24 * i, 0.76, 86)),
      keyAt('Enter', 0.91, 0.14, 48, '确认'),
      keyAt('Escape', 0.09, 0.14, 48, '返回'),
    ],
  },
  {
    name: '模拟飞行',
    opacity: 0.74,
    stick: true,
    physical,
    sticks: {
      look: true,
      invertY: true,
      sensitivity: 0.7,
      left: { x: 0.185, y: 0.645, size: 149 },
      right: { x: 0.739, y: 0.645, size: 139 },
    },
    buttons: [
      keyAt('KeyQ', 0.085, 0.18, 50, '左转'),
      keyAt('KeyE', 0.23, 0.18, 50, '右转'),
      keyAt('ShiftLeft', 0.91, 0.398, 52, '加速'),
      keyAt('ControlLeft', 0.91, 0.724, 52, '减速'),
      keyAt('KeyG', 0.73, 0.18, 52, '起落架'),
      keyAt('KeyV', 0.91, 0.14, 45, '视角'),
    ],
  },
  {
    name: '幻灯演示',
    opacity: 0.79,
    stick: false,
    physical: ['ArrowRight', 'Escape', 'ArrowLeft', 'KeyB', 'PageUp', 'PageDown', ...physical.slice(6)],
    sticks: { movement: 'arrows' },
    buttons: [
      keyAt('PageUp', 0.126, 0.74, 76, '上一页'),
      keyAt('PageDown', 0.875, 0.74, 76, '下一页'),
      keyAt('F5', 0.095, 0.157, 52, '放映'),
      chord('当前页', 0.241, 0.157, 'ShiftLeft', 'F5'),
      keyAt('KeyB', 0.77, 0.157, 50, '黑幕'),
      keyAt('Escape', 0.918, 0.157, 50, '退出'),
    ],
  },
  {
    name: '文档阅读',
    opacity: 0.66,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      keyAt('PageUp', 0.09, 0.39, 54, '向上'),
      keyAt('PageDown', 0.09, 0.69, 54, '向下'),
      chord('查找', 0.89, 0.17, 'ControlLeft', 'KeyF'),
      chord('放大', 0.89, 0.43, 'ControlLeft', 'Equal'),
      chord('缩小', 0.89, 0.68, 'ControlLeft', 'Minus'),
      chord('还原', 0.73, 0.81, 'ControlLeft', 'Digit0'),
    ],
  },
  {
    name: '视频剪辑',
    opacity: 0.72,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      keyAt('KeyJ', 0.078, 0.75, 54, '倒放'),
      keyAt('KeyK', 0.21, 0.75, 54, '暂停'),
      keyAt('KeyL', 0.342, 0.75, 54, '正放'),
      keyAt('KeyI', 0.076, 0.44, 46, '入点'),
      keyAt('KeyO', 0.21, 0.44, 46, '出点'),
      keyAt('ArrowLeft', 0.68, 0.75, 52, '前帧'),
      keyAt('ArrowRight', 0.81, 0.75, 52, '后帧'),
      keyAt('Space', 0.915, 0.46, 59, '播放'),
    ],
  },
  {
    name: '设计画板',
    opacity: 0.73,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      keyAt('KeyB', 0.08, 0.18, 48, '画笔'),
      keyAt('KeyE', 0.08, 0.41, 48, '橡皮'),
      keyAt('KeyI', 0.08, 0.64, 48, '取色'),
      keyAt('Space', 0.08, 0.86, 53, '抓手'),
      chord('撤销', 0.92, 0.18, 'ControlLeft', 'KeyZ'),
      chord('重做', 0.92, 0.41, 'ControlLeft', 'ShiftLeft', 'KeyZ'),
      keyAt('BracketLeft', 0.92, 0.64, 48, '笔尖 −'),
      keyAt('BracketRight', 0.92, 0.86, 48, '笔尖 +'),
    ],
  },
  {
    name: '表格处理',
    opacity: 0.74,
    stick: false,
    physical,
    sticks: { movement: 'arrows' },
    buttons: [
      chord('下填', 0.08, 0.73, 'ControlLeft', 'KeyD'),
      chord('右填', 0.21, 0.73, 'ControlLeft', 'KeyR'),
      chord('筛选', 0.08, 0.42, 'ControlLeft', 'ShiftLeft', 'KeyL'),
      keyAt('F2', 0.21, 0.42, 48, '编辑'),
      keyAt('Tab', 0.758, 0.73, 53, '下一格'),
      keyAt('Enter', 0.908, 0.73, 58, '换行'),
      chord('上张表', 0.758, 0.42, 'ControlLeft', 'PageUp'),
      chord('下张表', 0.908, 0.42, 'ControlLeft', 'PageDown'),
    ],
  },
  { name: '数字小键盘', opacity: 0.78, stick: false, physical, buttons: keypad() },
].map((source) => layout.parse(source))
export function exportLayout(data: Layout) {
  const value = JSON.stringify(layout.parse(data))
  const bytes = new TextEncoder().encode(value)
  return (
    'SF1.' +
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  )
}
export function importLayout(value: string) {
  if (value.length > 24000 || !/^SF1\.[\w-]+$/.test(value)) throw Error('分享码无效')
  const b64 = atob(value.slice(4).replaceAll('-', '+').replaceAll('_', '/'))
  const s = new TextDecoder().decode(Uint8Array.from(b64, (ch) => ch.charCodeAt(0)))
  return layout.parse(JSON.parse(s))
}
export function axisKeys(x: number, y: number, dead = 0.36, mode: StickSettings['movement'] = 'wasd') {
  const keys: string[] = []
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x, y) <= dead) return keys
  const [left, right, up, down] =
    mode === 'arrows'
      ? ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
      : ['KeyA', 'KeyD', 'KeyW', 'KeyS']
  // Select one of eight directions independent of how far the stick is tilted.
  const boundary = Math.tan(Math.PI / 8)
  if (Math.abs(x) > Math.abs(y) * boundary) keys.push(x < 0 ? left : right)
  if (Math.abs(y) > Math.abs(x) * boundary) keys.push(y < 0 ? up : down)
  return keys
}
