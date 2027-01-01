import { randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { z } from 'zod'
import { canUseTools } from '../shared/desktop-tools'
import { wakeAddress, wakeMac } from '../shared/lan-wake'
import { DEVICE_ID, ID, title, type StartInfo } from '../shared/protocol'
import type { Device, NetworkDevice } from '../shared/config'
import type { TravelWakeCommand, TravelWakeResult, WakePermit } from '../shared/away-wake'

type Grant = { id: string; expires: number }
type Choice = Pick<Device, 'id' | 'origin' | 'label' | 'fingerprint'> & {
  mac: string
  broadcast: string
  adapter: NetworkDevice
}
type Approved = { grant: Grant; target: Choice; permit: WakePermit }
type Context = {
  grant: () => Grant | undefined
  current: () => StartInfo | undefined
  available: () => boolean
  idle: () => boolean
  devices: () => Device[]
  adapters: () => NetworkDevice[]
  release: () => void
  notify: () => void
  confirm: (
    label: string,
    mac: string,
    adapter: NetworkDevice,
    expires: number,
    signal: AbortSignal,
  ) => Promise<boolean>
  deliver: (mac: string, adapter: NetworkDevice) => Promise<'sent' | 'simulated'>
}

const command = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('allow'),
      id: z.string().regex(DEVICE_ID),
      origin: z.string().min(1).max(512),
    })
    .strict(),
  z.object({ op: z.literal('revoke') }).strict(),
  z
    .object({
      op: z.literal('use'),
      session: ID,
      epoch: z.number().int().positive().safe(),
      receipt: ID,
    })
    .strict(),
])

function ipNumber(ip: string) {
  return ip.split('.').reduce((v, b) => ((v << 8) | Number(b)) >>> 0, 0)
}

export function selectWakeTarget(
  devices: Device[],
  adapters: NetworkDevice[],
  id: string,
  origin: string,
): Choice | undefined {
  const items = devices.filter((d) => d.id === id && d.origin === origin)
  const target = items[0]
  const mac = wakeMac(target?.mac)
  if (items.length !== 1 || !target?.broadcast || !mac || !title.safeParse(target.label).success) return
  const { label, fingerprint, broadcast } = target
  if (!isIPv4(broadcast)) return
  const choices = adapters.filter((item) => item.broadcast === broadcast)
  if (choices.length !== 1) return
  const adapter = choices[0]
  if (
    !wakeAddress('https://' + adapter.address) ||
    !isIPv4(adapter.netmask) ||
    !wakeMac(adapter.mac) ||
    wakeMac(adapter.mac) === mac
  )
    return
  const mask = ipNumber(adapter.netmask),
    ip = ipNumber(adapter.address),
    network = (mask & ip) >>> 0
  const bits = mask.toString(2)
  if (!/^1{8,30}0+$/.test(bits) || bits.length !== 32 || ip === network || ip === ipNumber(broadcast))
    return
  if (ipNumber(broadcast) !== (network | ~mask) >>> 0) return
  // Keep even very large subnets inside a private RFC 1918 block.
  const [a, b] = adapter.address.split('.').map(Number)
  if ((a === 192 && b === 168 && mask < 0xffff0000) || (a === 172 && mask < 0xfff00000)) return
  const known = wakeAddress(origin)
  if (known) {
    const other = ipNumber(known)
    if (
      (other & mask) >>> 0 !== network ||
      other === network ||
      known === adapter.address ||
      known === broadcast
    )
      return
  }
  return { id, origin, label, fingerprint, mac, broadcast, adapter: { ...adapter } }
}

function sameGrant(a: Grant, b?: Grant) {
  return !!b && a.id === b.id && a.expires === b.expires && Date.now() < b.expires
}
function sameChoice(a: Choice, b?: Choice) {
  if (
    !b ||
    a.id !== b.id ||
    a.origin !== b.origin ||
    a.fingerprint !== b.fingerprint ||
    a.mac !== b.mac ||
    a.broadcast !== b.broadcast ||
    a.label !== b.label
  )
    return false
  return (['address', 'broadcast', 'netmask', 'name', 'mac'] as const).every(
    (key) => a.adapter[key] === b.adapter[key],
  )
}

/**
 * The owner can pre-authorize one LAN wake only while the helper is idle
 * between visits. The approval never survives this exact phone grant,
 * a target change or a restart. Neither MAC nor network data goes on the wire.
 */
export class TravelWake {
  private approved?: Approved
  private prompt?: { abort: AbortController; grant: Grant }
  constructor(private ctx: Context) {}
  get busy() {
    return !!this.prompt
  }
  reset() {
    this.approved = undefined
    const old = this.prompt
    this.prompt = undefined
    old?.abort.abort()
  }
  private target(id: string, origin: string) {
    return selectWakeTarget(this.ctx.devices(), this.ctx.adapters(), id, origin)
  }
  sync(checkBook = false) {
    if (!this.prompt && !this.approved) return
    const grant = this.ctx.grant()
    if (this.prompt && (!sameGrant(this.prompt.grant, grant) || !this.ctx.idle())) this.reset()
    const a = this.approved
    if (!a) return
    if (
      !sameGrant(a.grant, grant) ||
      (checkBook && !sameChoice(a.target, this.target(a.target.id, a.target.origin)))
    ) {
      this.reset()
      return
    }
    return { ...a.permit }
  }
  async run(raw: TravelWakeCommand): Promise<TravelWakeResult> {
    const result = command.safeParse(raw)
    if (!result.success) return 'unavailable'
    const request = result.data
    if (request.op === 'revoke') {
      this.reset()
      this.ctx.notify()
      return 'revoked'
    }
    this.sync()
    const grant = this.ctx.grant()
    if (!grant || !sameGrant(grant, grant) || this.prompt || !this.ctx.available()) return 'unavailable'
    if (request.op === 'allow') {
      if (this.approved || !this.ctx.idle() || this.ctx.current()) return 'unavailable'
      const target = this.target(request.id, request.origin)
      if (!target) return 'changed'
      const abort = new AbortController()
      this.prompt = { abort, grant }
      const timeout = setTimeout(() => abort.abort(), Math.min(grant.expires - Date.now(), 45000))
      this.ctx.release()
      try {
        const yes = await this.ctx.confirm(
          target.label,
          target.mac,
          target.adapter,
          grant.expires,
          abort.signal,
        )
        if (
          !yes ||
          abort.signal.aborted ||
          this.prompt?.abort !== abort ||
          !sameGrant(grant, this.ctx.grant()) ||
          !this.ctx.available() ||
          !this.ctx.idle() ||
          this.ctx.current()
        )
          return 'cancelled'
        if (!sameChoice(target, this.target(target.id, target.origin))) return 'changed'
        this.approved = {
          grant,
          target,
          permit: { label: target.label, receipt: randomBytes(18).toString('base64url') },
        }
        this.ctx.notify()
        return 'allowed'
      } catch {
        return 'cancelled'
      } finally {
        clearTimeout(timeout)
        if (this.prompt?.abort === abort) this.prompt = undefined
      }
    }
    const active = this.ctx.current(),
      a = this.approved
    if (
      !a ||
      a.permit.receipt !== request.receipt ||
      !sameGrant(a.grant, grant) ||
      !canUseTools(active) ||
      !active.mobile ||
      active.route !== 'lan' ||
      active.id !== request.session ||
      active.epoch !== request.epoch ||
      !active.travel?.returning ||
      !sameGrant(grant, active.travel)
    )
      return 'unavailable'
    const { target } = a
    // Consume atomically, even if the network changed or the OS reports an
    // error. Never retry a packet that may have reached a network adapter.
    this.approved = undefined
    this.ctx.notify()
    if (!sameChoice(target, this.target(target.id, target.origin))) return 'changed'
    try {
      return await this.ctx.deliver(target.mac, target.adapter)
    } catch {
      return 'failed'
    }
  }
}
