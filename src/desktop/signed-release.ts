import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { version, release } from '../shared/companion'
import { releaseSpki } from '../shared/release-identity'
import { readIndex } from './download'
const encoded = z
  .string()
  .max(6144)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
const envelope = z.object({ payload: encoded, signature: encoded }).strict()
const asset = z
  .object({
    file: z.string().max(100),
    sha: z.string().regex(/^[0-9a-f]{64}$/),
    size: z
      .number()
      .int()
      .positive()
      .max(1024 ** 3),
  })
  .strict()
const apk = asset.extend({ code: z.number().int().positive().max(2100000000), id: z.string() })
const schema = z
  .object({
    schema: z.literal(2),
    version,
    windows: asset,
    portable: asset,
    android: apk,
    private: apk,
  })
  .strict()
export function decodeRelease(raw: unknown, spki = releaseSpki) {
  const env = envelope.parse(raw)
  const body = Buffer.from(env.payload, 'base64')
  const signature = Buffer.from(env.signature, 'base64')
  if (
    body.toString('base64') !== env.payload ||
    signature.toString('base64') !== env.signature ||
    !verify(
      'sha256',
      body,
      createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' }),
      signature,
    )
  )
    throw Error('更新清单签名不正确')
  const data = schema.parse(JSON.parse(body.toString('utf8')))
  const v = data.version
  const file = 'Starferry-Windows-x64-' + v
  if (
    data.windows.file !== file + '.msi' ||
    data.android.id !== 'app.starferry.pocket' ||
    data.private.id !== 'app.starferry.home' ||
    data.android.code !== data.private.code ||
    data.android.file !== 'Starferry-Android-' + v + '-preview.1.apk' ||
    data.private.file !== 'Starferry-Android-Private-' + v + '-preview.1.apk'
  )
    throw Error('更新包不适用于当前产品')
  return {
    installer: { ...data.windows, version: v },
    portable: release.parse({ ...data.portable, version: v }),
  }
}
export async function signedRelease(origin: string) {
  return decodeRelease(await readIndex(origin, 'updates-v2.json'))
}
export const releasePath = (origin: string, item: { version: string; file: string }) =>
  origin + '/packages/v' + item.version + '/' + item.file
