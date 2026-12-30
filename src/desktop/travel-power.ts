import type { TravelPowerState } from '../shared/travel'

type Power = {
  onBattery: () => boolean
  start: (type: 'prevent-app-suspension') => number
  stop: (id: number) => void
  isStarted: (id: number) => boolean
}

// The host can opt in only when approving an individual travel lease. No
// request from a remote viewer can change this setting or extend the lease.
export class TravelPower {
  private handle?: number
  constructor(private system: Power) {}
  private release() {
    const id = this.handle
    if (id === undefined) return
    this.system.stop(id)
    this.handle = undefined
  }
  get holding() {
    return this.handle !== undefined
  }
  sync(request: 'confirming' | 'enabled' | undefined): TravelPowerState | undefined {
    try {
      if (request !== 'enabled') {
        this.release()
        return request
      }
      if (this.system.onBattery()) {
        this.release()
        return 'battery'
      }
      if (this.handle !== undefined && !this.system.isStarted(this.handle)) this.handle = undefined
      this.handle ??= this.system.start('prevent-app-suspension')
      if (this.system.isStarted(this.handle)) return 'requested'
    } catch {
      // Stop an uncertain request as well. A failed release stays tracked
      // and will be retried by the main process until released or app exit.
    }
    try {
      this.release()
    } catch {}
    return 'unavailable'
  }
}
