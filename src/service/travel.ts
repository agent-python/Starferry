import { createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto'
import {
  signedTravelBytes,
  travelMinutes,
  type TravelChallenge,
  type TravelProof,
  type TravelDevice,
  type TravelSummary,
} from '../shared/travel'
import { isMeshIp, type Approval } from '../shared/config'
import { display, type Display, type Grant, type StartInfo, noGrants } from '../shared/protocol'
import { z } from 'zod'
import { travelDevice, MAX_TRAVEL_MS } from '../shared/travel'
const standbySchema = z
  .object({
    version: z.literal(1),
    device: travelDevice,
    hostId: z.string().regex(/^[0-9]{9}$/),
    name: z.string().max(128),
    source: z.string().refine(isMeshIp),
    screen: display,
    control: z.boolean(),
    savedAt: z.number().int().positive(),
    expires: z.number().int().positive(),
  })
  .strict()
import type { Channel } from './room'

export function enrollment(device: TravelDevice | undefined) {
  if (!device) return
  try {
    const raw = Buffer.from(device.publicKey, 'base64url')
    if (raw.byteLength !== 91 || raw.toString('base64url') !== device.publicKey) return
    const key = createPublicKey({ key: raw, format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return
    if (!key.export({ format: 'der', type: 'spki' }).equals(raw)) return
    return { id: device.id, key }
  } catch {
    return
  }
}
export type Enrollment = { id: string; key: KeyObject }

type Saved = {
  hostId: string
  name: string
  source: string
  mode: 'control' | 'watch'
  screen: Display
  grants: Grant
}
type PendingProof = { question: TravelChallenge; expires: number }
// A local owner can save a single-use, reduced grant for this authenticated private
// network. Each device must answer a fresh one-use challenge on its own socket.
export class TravelLease {
  private challenges = new WeakMap<Channel, PendingProof>()
  private readonly deadline: number
  readonly expires: number
  private constructor(
    private device: Enrollment,
    private saved: Saved,
    now: number,
    minutes: number,
    readonly keepAwake: boolean,
  ) {
    this.expires = now + Math.round(minutes * 60_000)
    this.deadline = performance.now() + minutes * 60_000
  }
  static grant(
    device: Enrollment | undefined,
    source: string,
    state: StartInfo,
    minutes: unknown,
    now: number,
    keepAwake = false,
  ) {
    const [screen] = state.displays
    const length = travelMinutes.safeParse(minutes)
    if (
      !device ||
      !length.success ||
      state.route !== 'lan' ||
      !state.mobile ||
      !state.stream ||
      !isMeshIp(source) ||
      state.mode === 'files' ||
      state.displays.length !== 1 ||
      screen.kind !== 'screen' ||
      state.selected !== screen.id ||
      state.paused
    )
      throw Error('外出访问只能授权给当前专网手机和一个已选显示器')
    return new TravelLease(
      device,
      {
        hostId: state.hostId,
        name: state.remoteName,
        mode: state.mode,
        source,
        screen: { ...screen },
        grants: { ...state.grants, record: false, voice: false },
      },
      now,
      length.data,
      keepAwake === true,
    )
  }
  checkpoint(now: number) {
    if (!this.valid(now)) throw Error('外出授权已到期')
    const { hostId, name, source, screen, grants, mode } = this.saved
    return standbySchema.parse({
      version: 1,
      device: {
        id: this.device.id,
        publicKey: this.device.key.export({ format: 'der', type: 'spki' }).toString('base64url'),
      },
      hostId,
      name,
      source,
      screen,
      control: mode === 'control' && grants.control && screen.canInput,
      savedAt: now,
      expires: Math.min(this.expires, now + Math.floor(this.deadline - performance.now())),
    })
  }
  static restore(value: unknown, hostId: string, now: number) {
    const saved = standbySchema.parse(value)
    const device = enrollment(saved.device)
    if (
      !device ||
      saved.hostId !== hostId ||
      saved.screen.kind !== 'screen' ||
      (saved.control && !saved.screen.canInput) ||
      !Number.isSafeInteger(now) ||
      now < saved.savedAt ||
      saved.expires <= now ||
      saved.expires - saved.savedAt > MAX_TRAVEL_MS
    )
      throw Error('恢复凭据过期或设备不匹配')
    return new TravelLease(
      device,
      {
        hostId,
        name: saved.name,
        source: saved.source,
        screen: saved.screen,
        mode: saved.control ? 'control' : 'watch',
        grants: { ...noGrants(), control: saved.control },
      },
      now,
      (saved.expires - now) / 60000,
      false,
    )
  }
  get mode() {
    return this.saved.mode
  }
  get name() {
    return this.saved.name
  }
  summary(): TravelSummary {
    const { name, grants, screen } = this.saved
    return { name, expires: this.expires, control: grants.control, screen: screen.name }
  }
  status(returning: boolean, now: number) {
    const remainingMs = Math.max(
      0,
      Math.ceil(Math.min(this.expires - now, this.deadline - performance.now())),
    )
    return { id: this.device.id, expires: this.expires, returning, remainingMs }
  }
  valid(now: number) {
    return now < this.expires && performance.now() < this.deadline
  }
  matchesSource(channel: Channel) {
    return channel.source === this.saved.source
  }
  matchesReturn(c: Channel, id: string, target: string, now: number) {
    return (
      this.valid(now) && this.matchesSource(c) && id === this.device.id && target === this.saved.hostId
    )
  }
  challenge(c: Channel, id: string, target: string, now: number) {
    if (!this.matchesReturn(c, id, target, now)) return
    const question: TravelChallenge = {
      type: 'travelChallenge',
      id,
      hostId: target,
      nonce: randomBytes(32).toString('base64url'),
    }
    this.challenges.set(c, { question, expires: now + 12000 })
    return question
  }
  prove(c: Channel, response: TravelProof, now: number) {
    const row = this.challenges.get(c)
    this.challenges.delete(c)
    if (
      !row ||
      now >= row.expires ||
      !this.valid(now) ||
      response.id !== this.device.id ||
      !this.matchesSource(c)
    )
      return false
    try {
      const signature = Buffer.from(response.signature, 'base64url')
      if (signature.length !== 64 || signature.toString('base64url') !== response.signature)
        return false
      return verify(
        'sha256',
        signedTravelBytes(row.question),
        { key: this.device.key, dsaEncoding: 'ieee-p1363' },
        signature,
      )
    } catch {
      return false
    }
  }
  forgetChallenge(c: Channel) {
    this.challenges.delete(c)
  }
  narrow(grants: Grant) {
    const allowed = this.saved.grants
    for (const key of Object.keys(allowed) as Array<keyof Grant>)
      allowed[key] = allowed[key] && grants[key]
  }
  approval(id: string): Approval {
    const { grants, screen } = this.saved
    return { id, grants: { ...grants }, selected: screen.id, displays: [screen.id] }
  }
  check(screen: Display | undefined, now: number) {
    const expected = this.saved.screen
    if (
      !screen ||
      screen.kind !== 'screen' ||
      !this.valid(now) ||
      screen.id !== expected.id ||
      screen.width !== expected.width ||
      screen.height !== expected.height ||
      screen.primary !== expected.primary ||
      screen.pathType !== expected.pathType ||
      screen.name !== expected.name
    )
      throw Error('外出授权过期或显示器已变化，请回到电脑重新授权')
  }
}
