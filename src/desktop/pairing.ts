import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import {
  DEVICE_ID,
  FINGERPRINT,
  PAIR_DURATION,
  pairPass,
  title,
  type PairPass,
} from '../shared/protocol'
import { isLocalIp, validateOrigin, type Destination, type PairSummary } from '../shared/config'

// Pair passes are LAN-only, bound to a pinned TLS host on the controlling side.
// They identify a returning device at the door. They cannot approve a session.
const ref = z.string().regex(/^[a-f0-9]{32}$/)
const meta = {
  id: ref,
  name: title,
  created: z.number().int().positive(),
  expires: z.number().int().positive(),
}
const host = z.object({ ...meta, role: z.literal('host'), digest: z.string().regex(/^[0-9a-f]{64}$/) })
const viewer = z.object({
  ...meta,
  role: z.literal('viewer'),
  hostId: z.string().regex(DEVICE_ID),
  fingerprint: z.string().regex(FINGERPRINT),
  origin: z.string().max(320),
  key: pairPass.shape.key,
})
export const trustedList = z.array(z.discriminatedUnion('role', [host, viewer])).max(64)
export type PairRecord = z.infer<typeof trustedList>[number]
const hash = (key: string) => createHash('sha256').update(key).digest()
const randomRef = () => randomBytes(16).toString('hex')

export function issuePass(name: string, now = Date.now()) {
  const pass = { key: randomBytes(32).toString('base64url'), expires: now + PAIR_DURATION }
  const record = host.parse({
    name,
    role: 'host',
    id: randomRef(),
    created: now,
    expires: pass.expires,
    digest: hash(pass.key).toString('hex'),
  })
  return { record, pass }
}
export function acceptPass(
  pass: PairPass,
  origin: string,
  hostId: string,
  fingerprint: string,
  name: string,
  now = Date.now(),
) {
  if (validateOrigin(origin) !== origin || !isLocalIp(new URL(origin).hostname))
    throw Error('只能配对局域网直连设备')
  const expires = Math.min(pass.expires, now + PAIR_DURATION)
  if (expires <= now) throw Error('配对申请已失效')
  return viewer.parse({
    id: randomRef(),
    role: 'viewer',
    name,
    hostId,
    origin,
    fingerprint,
    key: pass.key,
    created: now,
    expires,
  })
}
export function publicPairs(list: PairRecord[], now = Date.now()): PairSummary[] {
  return list
    .filter((r) => r.expires > now)
    .map((r) => ({
      id: r.id,
      role: r.role,
      name: r.name,
      created: r.created,
      expires: r.expires,
      ...(r.role === 'viewer'
        ? { hostId: r.hostId, origin: r.origin, fingerprint: r.fingerprint }
        : {}),
    }))
}
export function mergePair(list: PairRecord[], next: PairRecord, now = Date.now()) {
  const alive = list.filter(
    (r) =>
      r.expires > now &&
      !(
        next.role === 'viewer' &&
        r.role === 'viewer' &&
        r.origin === next.origin &&
        r.hostId === next.hostId
      ),
  )
  if (alive.filter((r) => r.role === next.role).length >= 32)
    throw Error('局域网配对已满，请在安全设置中移除旧设备')
  return trustedList.parse([next, ...alive])
}
export function verifyPass(list: PairRecord[], token: string, now = Date.now()) {
  if (!pairPass.shape.key.safeParse(token).success) return
  const candidate = hash(token)
  const found = list.find(
    (r) =>
      r.role === 'host' && r.expires > now && timingSafeEqual(Buffer.from(r.digest, 'hex'), candidate),
  )
  if (found) return { id: found.id, name: found.name }
}
export function resolvePair(list: PairRecord[], dest: Destination, now = Date.now()) {
  const item = list.find((p) => p.id === dest.pairId && p.expires > now)
  if (
    !item ||
    item.role !== 'viewer' ||
    item.hostId !== dest.id ||
    item.origin !== dest.origin ||
    item.fingerprint !== dest.fingerprint ||
    !isLocalIp(new URL(item.origin).hostname)
  )
    throw Error('配对已失效或设备地址不匹配，请改用验证码')
  return item.key
}
