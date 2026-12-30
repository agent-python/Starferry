export type PadChoice = { index: number; id: string }
export type AttachedPad = { key: PadChoice; pad: Gamepad }
export const samePad = (a: PadChoice | undefined, b: PadChoice | undefined) =>
  !!a && !!b && a.index === b.index && a.id === b.id
export function attached(list: readonly (Gamepad | null)[]) {
  const pads: AttachedPad[] = []
  for (const [i, pad] of list.entries()) {
    if (!pad?.connected) continue
    pads.push({
      key: { index: Number.isSafeInteger(pad.index) ? pad.index : i, id: pad.id || '游戏手柄' },
      pad,
    })
  }
  return pads
}
export function atRest(pad: Pick<Gamepad, 'axes' | 'buttons'>, dead: number) {
  const axes = pad.axes
  const center = (n: number) => axes.length < n + 2 || Math.hypot(axes[n], axes[n + 1]) <= dead
  return !pad.buttons.some((button) => button.pressed) && center(0) && center(2)
}
export function deviation(axes: readonly number[]) {
  return Math.min(1, Math.max(...[0, 2].map((i) => Math.hypot(axes[i] || 0, axes[i + 1] || 0))))
}
export function recommendedZone(peak: number) {
  if (!Number.isFinite(peak) || peak < 0 || peak > 0.5) return
  return Math.max(0.05, Math.min(0.55, Math.ceil(peak * 100 + 3) / 100))
}

/** Bind to a specific device. Never route a second pad's held controls after a disconnect. */
export class PadBinding {
  private selected?: PadChoice
  private waitForNeutral = false
  get choice() {
    return this.selected
  }
  choose(key?: PadChoice) {
    this.selected = key
    this.waitForNeutral = !!key
  }
  wait() {
    if (this.selected) this.waitForNeutral = true
  }
  current(pads: AttachedPad[], dead: number): { pad?: Gamepad; status: string } {
    if (!this.selected && pads[0]) this.selected = pads[0].key
    const selected = this.selected
    if (!selected) return { status: '' }
    const entry = pads.find((p) => samePad(p.key, selected))
    if (!entry) {
      this.wait()
      return { status: '所选手柄已断开，请重新连接或选择其他手柄' }
    }
    if (this.waitForNeutral && !atRest(entry.pad, dead)) return { status: '请先松开按键并将摇杆归中' }
    this.waitForNeutral = false
    return { pad: entry.pad, status: selected.index + 1 + ' · ' + selected.id }
  }
}
