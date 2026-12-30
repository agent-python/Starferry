export const MAX_CLIP_BYTES = 24 * 1024 * 1024
const maxArea = 24 * 1024 * 1024
const signature = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]
export function checkPng(header: Uint8Array, size: number) {
  if (size > MAX_CLIP_BYTES || !Number.isSafeInteger(size) || size < 33)
    throw Error('图片为空或超过 24 MiB')
  if (header.length < 24 || !signature.every((byte, i) => header[i] === byte))
    throw Error('请粘贴有效的 PNG 图片')
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const width = view.getUint32(16),
    height = view.getUint32(20)
  if (!width || !height || width > 12288 || height > 12288 || width * height > maxArea)
    throw Error('图片尺寸过大或无效，请裁剪后再发')
  return { width, height }
}
