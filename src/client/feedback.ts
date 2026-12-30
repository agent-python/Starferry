// Local input feedback only. Effects are short, initiated on this device and
// belong to the currently selected controller. No packet can request an effect.
export type HapticDevice = {
  vibrationActuator?: Pick<GamepadHapticActuator, 'playEffect' | 'reset'> | null
}
export class PadEffect {
  private current?: HapticDevice['vibrationActuator']
  private last = -Infinity
  private version = 0
  async play(pad: HapticDevice | undefined, now: number, preview = false) {
    if (now - this.last < (preview ? 450 : 95) || !Number.isFinite(now)) return false
    const version = ++this.version
    try {
      const actuator = pad?.vibrationActuator
      if (!actuator || typeof actuator.playEffect !== 'function') return false
      this.current = actuator
      this.last = now
      const result = await actuator.playEffect('dual-rumble', {
        startDelay: 0,
        duration: preview ? 165 : 32,
        weakMagnitude: preview ? 0.48 : 0.24,
        strongMagnitude: preview ? 0.24 : 0.08,
      })
      return version === this.version && result === 'complete'
    } catch {
      return false
    } finally {
      if (version === this.version) this.current = undefined
    }
  }
  stop() {
    this.version++
    const actuator = this.current
    this.current = undefined
    if (actuator)
      try {
        void Promise.resolve(actuator.reset()).catch(() => {})
      } catch {}
  }
}
export class LocalFeedback {
  touch = false
  controller = false
  private lastTap = -Infinity
  private pad = new PadEffect()
  tap(now: number, effect: () => void) {
    if (!this.touch || !Number.isFinite(now) || now - this.lastTap < 65) return
    this.lastTap = now
    try {
      effect()
    } catch {}
  }
  press(pad: HapticDevice, now: number) {
    if (this.controller) void this.pad.play(pad, now)
  }
  release() {
    this.pad.stop()
  }
}
