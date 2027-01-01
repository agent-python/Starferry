import { z } from 'zod'
export const viewer = z
  .object({
    type: z.literal('viewer'),
    client: z.enum(['RDP', 'TigerVNC', 'RustDesk']),
    target: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535).optional(),
  })
  .strict()
export function viewerArgs(raw: z.infer<typeof viewer>) {
  const { client, target, port } = viewer.parse(raw)
  if (client === 'RustDesk') {
    if (port !== undefined || !/^\d{6,16}$/.test(target)) throw Error('请填写数字设备 ID')
    return ['--connect', target]
  }
  if (
    !target.split('.').every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) ||
    (/^([0-9.]+)$/.test(target) &&
      (target.split('.').length !== 4 || target.split('.').some((x) => +x > 255 || String(+x) !== x)))
  )
    throw Error('请填写主机名或 IPv4 地址')
  return client === 'RDP'
    ? ['/v:' + target + ':' + (port ?? 3389), '/prompt']
    : [target + '::' + (port ?? 5900)]
}
