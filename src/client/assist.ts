import { z } from 'zod'
import { isLocalIp } from '../shared/config'

export function quickAssist() {
  return (
    !window.star &&
    location.protocol === 'http:' &&
    location.hostname === '127.0.0.1' &&
    !!location.port &&
    location.pathname === '/assist'
  )
}
const networks = z.object({
  adapters: z
    .array(
      z.object({
        name: z.string().max(512),
        address: z.ipv4().refine(isLocalIp),
      }),
    )
    .max(32),
})
export type AssistAdapter = z.infer<typeof networks>['adapters'][number]

export async function localNetworks(token: string, signal: AbortSignal) {
  if (!quickAssist()) throw Error('只在轻协助启动页可用')
  const response = await fetch('/v1/local-info', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  })
  if (!response.ok) throw Error('启动凭证已使用或失效，请重新运行轻协助')
  const { adapters } = networks.parse(await response.json())
  return adapters
}

export function abandonLocal(token: string) {
  if (!quickAssist() || !token) return
  void fetch('/v1/local-close', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store',
    keepalive: true,
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  }).catch(() => {})
}
export function checkLanSource(origin: string, address: string) {
  try {
    const url = new URL(origin)
    return (
      url.origin === origin &&
      url.protocol === 'https:' &&
      url.hostname === address &&
      isLocalIp(address) &&
      Number(url.port) >= 1024
    )
  } catch {
    return false
  }
}
