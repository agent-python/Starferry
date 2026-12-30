/** Accept only one public DNS name. No URL credentials, path, port or Compose syntax. */
export function setupDomain(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 320 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return
  const input = value
    .trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/$/, '')
  if (!/^[\p{L}\p{N}\p{M}.\-]+$/u.test(input) || !input.includes('.')) return
  try {
    const { hostname } = new URL('https://' + input)
    const parts = hostname.split('.')
    const tld = parts.at(-1)!
    if (hostname.length > 253 || parts.length < 2 || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(tld))
      return
    if (
      [
        'localhost',
        'local',
        'test',
        'invalid',
        'home',
        'internal',
        'onion',
        'arpa',
        'lan',
        'example',
      ].includes(tld)
    )
      return
    if (parts.some((label) => !/^[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?$/.test(label))) return
    return hostname
  } catch {
    return
  }
}
export type SetupDraft = { relay: string; token: string }
