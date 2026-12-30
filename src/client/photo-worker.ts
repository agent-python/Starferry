// A worker keeps JPEG compression independent of the renderer's idle periods.
// Receive one bitmap at a time. No socket, frame history, or session identity.
type Request = { bitmap: ImageBitmap; quality: number; maxBytes: number }
let canvas: OffscreenCanvas | undefined
async function compress({ bitmap, quality, maxBytes }: Request) {
  const w = bitmap.width
  const h = bitmap.height
  try {
    if (!canvas || canvas.width !== w || canvas.height !== h) canvas = new OffscreenCanvas(w, h)
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw Error('Canvas unavailable')
    ctx.drawImage(bitmap, 0, 0)
  } finally {
    bitmap.close()
  }
  for (;;) {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality })
    if (blob.type !== 'image/jpeg' || !blob.size) throw Error('JPEG unavailable')
    if (blob.size <= maxBytes || quality <= 0.31) return blob.arrayBuffer()
    quality = Math.max(0.22, quality - 0.2)
  }
}
const port = self as unknown as {
  onmessage: (event: MessageEvent<Request>) => void
  postMessage(data: ArrayBuffer | null, transfers?: Transferable[]): void
}
port.onmessage = ({ data }) => {
  void compress(data).then(
    (bytes) => port.postMessage(bytes, [bytes]),
    () => port.postMessage(null),
  )
}
export {}
