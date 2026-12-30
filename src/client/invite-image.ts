import { parseDestination, isLocalIp } from '../shared/config'
import { SECRET } from '../shared/protocol'
import { checkPng } from '../shared/png'

export function invitationText(text: string) {
  if (!/^https:\/\//i.test(text) || /[\s\\]/.test(text) || text.length > 1024)
    throw Error('图片中没有有效的星渡邀请')
  const dest = parseDestination(text)
  if (!dest.id || !SECRET.test(dest.pin)) throw Error('请使用含一次性邀请的二维码')
  if (isLocalIp(new URL(dest.origin).hostname) && !dest.fingerprint)
    throw Error('局域网二维码缺少证书指纹，请重新获取')
  return dest
}

/** Decodes a local user-selected still image only. The result is previewed, never opened here. */
export async function readInvitation(file: File) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size < 24 ||
    file.size > 12 * 1024 * 1024
  )
    throw Error('请选择不超过 12 MiB 的 PNG、JPEG 或 WebP 图片')
  if (file.type === 'image/png')
    checkPng(new Uint8Array(await file.slice(0, 24).arrayBuffer()), file.size)
  const source = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  try {
    if (
      source.width * source.height > 24 * 1024 * 1024 ||
      Math.max(source.width, source.height) > 12288
    )
      throw Error('图片过大，请只保留二维码附近的区域')
    const ratio = Math.min(1, 1600 / Math.max(source.width, source.height))
    canvas.width = Math.floor(source.width * ratio)
    canvas.height = Math.floor(source.height * ratio)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context || canvas.width < 64 || canvas.height < 64) throw Error('请使用清晰的二维码图片')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
    const decode = (await import('jsqr')).default
    const found = decode(pixels.data, pixels.width, pixels.height)
    if (!found?.data) throw Error('没有识别到二维码，请换一张清晰图片')
    const dest = invitationText(found.data)
    return { dest, text: found.data }
  } finally {
    source.close()
    canvas.width = canvas.height = 0
  }
}
