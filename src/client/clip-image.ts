import { checkPng } from '../shared/png'
export async function readClipboardPng(session: string) {
  if (window.star) {
    const data = await window.star.clipImage(session)
    return new Blob([new Uint8Array(data)], { type: 'image/png' })
  }
  if (!navigator.clipboard?.read) throw Error('浏览器不支持读取图片，可在下方输入框手动粘贴')
  const items = await navigator.clipboard.read()
  const item = items.find((i) => i.types.includes('image/png'))
  if (!item) throw Error('剪贴板里没有可用的 PNG 图片')
  return item.getType('image/png')
}

/** Restrict size before decoding, and re-encode only visible pixels in a new PNG.
 * Nothing is sent while the local preview is being prepared. */
export async function clipFile(blob: Blob) {
  const { width, height } = checkPng(new Uint8Array(await blob.slice(0, 24).arrayBuffer()), blob.size)
  const image = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  try {
    if (image.width !== width || image.height !== height) throw Error('图片尺寸异常，无法预览')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('无法创建本机预览')
    ctx.drawImage(image, 0, 0)
    const clean = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(Error('图片转换失败'))), 'image/png'),
    )
    checkPng(new Uint8Array(await clean.slice(0, 24).arrayBuffer()), clean.size)
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17)
    return {
      file: new File([clean], '剪贴板图片-' + stamp + '.png', { type: 'image/png' }),
      width,
      height,
    }
  } finally {
    image.close()
    canvas.width = 0
    canvas.height = 0
  }
}
