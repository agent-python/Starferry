import { createHmac, randomBytes } from 'node:crypto'
import { iceUri, type IceServer } from '../shared/protocol'

/** The long-lived coturn secret is held only on the operator's server.
 * Short-lived credentials are issued only to authenticated hosts. */
export const TURN_SECONDS = 7200
export const TURN_REFRESH_MS = 45 * 60_000
export type TurnIssuer = () => IceServer[]
export function turnIssuer(urls?: string, secret?: string, now = Date.now): TurnIssuer | undefined {
  if (!urls && !secret) return undefined
  if (!urls || !secret || !/^[\x21-\x7e]{32,256}$/.test(secret))
    throw Error('请同时设置 STAR_TURN_URLS 和至少 32 位的 STAR_TURN_SECRET')
  const uris = Array.from(new Set(urls.split(',').map((v) => v.trim())))
  if (uris.length > 4 || uris.some((url) => !iceUri.safeParse(url).success || !/^turns?:/.test(url)))
    throw Error('STAR_TURN_URLS 应为 1 至 4 个以逗号分隔的 TURN 地址')
  return () => {
    const username = Math.floor(now() / 1000) + TURN_SECONDS + ':' + randomBytes(12).toString('hex')
    // coturn REST API, draft-uberti-behave-turn-rest-00 section 2.2.
    const credential = createHmac('sha1', secret).update(username).digest('base64')
    return uris.map((urls) => ({ urls, username, credential }))
  }
}
