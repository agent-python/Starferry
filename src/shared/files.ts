const invalid = /[<>:"/\\|?*\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069\uD800-\uDFFF]/gu
const reserved = /^(?:con(?:in\$|out\$)?|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:[.\s]|$)/i
const utf8 = new TextEncoder()
const risky =
  /\.(?:exe|msi|msp|msix|msixbundle|appx|appxbundle|scr|pif|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|hta|dll|lnk|url|reg|chm|iso|img|app|dmg|pkg|sh|command|desktop|com|cpl|scf|msc|docm|xlsm|pptm|apk|jar)$/i
function fitName(value: string, units: number, bytes: number) {
  if (value.length <= units && utf8.encode(value).length <= bytes) return value
  let out = '',
    used = 0
  for (const point of value) {
    const size = utf8.encode(point).length
    if (out.length + point.length > units || used + size > bytes) break
    used += size
    out += point
  }
  return out
}
export function safeName(name: string) {
  let base = name
    .normalize('NFC')
    .replace(invalid, '_')
    .replace(/^[\s.]+|[\s.]+$/gu, '')
  if (!base) return '星渡文件'
  if (reserved.test(base)) base = '_' + base
  // Keep the true final extension visible. Reserve space for de-duplication suffixes in ZIP files.
  const boundary = base.lastIndexOf('.')
  const ext = boundary > 0 && base.length - boundary <= 32 ? base.slice(boundary) : ''
  const stem = ext ? base.slice(0, boundary) : base
  const shortened = fitName(stem, 180 - ext.length, 232 - utf8.encode(ext).length).replace(
    /[\s.]+$/gu,
    '',
  )
  return (shortened || '星渡文件') + ext
}
export const riskyFile = (name: string) => risky.test(safeName(name))
