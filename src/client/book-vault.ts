const tag = 'Starferry-book-1\n'
const encoder = new TextEncoder()
async function key(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (password.trim().length < 12 || password.length > 256) throw Error('请使用 12 至 256 位口令')
  const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function sealBook(text: string, password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(tag) },
    await key(password, salt),
    encoder.encode(text),
  )
  return new Blob([tag, salt, iv, data], { type: 'application/octet-stream' })
}
export async function openBook(file: Blob, password: string) {
  if (file.size > 1048576 + tag.length + 44 || (await file.slice(0, tag.length).text()) !== tag)
    throw Error('加密文件无效')
  const data = new Uint8Array(await file.slice(tag.length).arrayBuffer())
  const k = await key(password, data.slice(0, 16))
  try {
    const raw = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: data.slice(16, 28), additionalData: encoder.encode(tag) },
      k,
      data.slice(28),
    )
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    throw Error('口令不正确或文件已损坏')
  }
}
