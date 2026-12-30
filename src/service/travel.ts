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
import type { Display, Grant, StartInfo } from '../shared/protocol'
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
// Exists only in the running sharing process, on an authenticated private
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
    this.expires = now + minutes * 60_000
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
  status(returning: boolean) {
    return { id: this.device.id, expires: this.expires, returning }
  }
  valid(now: number) {
    return now < this.expires && performance.now() < this.deadline
  }
  matchesSource(channel: Channel) {
    return channel.source === this.saved.source
  }
  challenge(c: Channel, id: string, target: string, now: number) {
    if (
      !this.valid(now) ||
      !this.matchesSource(c) ||
      id !== this.device.id ||
      target !== this.saved.hostId
    )
      return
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
      screen.name !== expected.name
    )
      throw Error('外出授权过期或显示器已变化，请回到电脑重新授权')
  }
}
