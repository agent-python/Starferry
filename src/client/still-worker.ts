// This isolated worker performs one PNG encoding. Its input is already
// cropped by the host and the worker has no network or session state.
async function makePng(image: ImageBitmap) {
  const canvas = new OffscreenCanvas(image.width, image.height)
  try {
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!context) throw Error('Canvas unavailable')
    context.drawImage(image, 0, 0)
  } finally {
    image.close()
  }
  const result = await canvas.convertToBlob({ type: 'image/png' })
  if (result.type !== 'image/png' || !result.size) throw Error('PNG unavailable')
  return result
}
const port = self as unknown as {
  onmessage: (message: MessageEvent<ImageBitmap>) => void
  postMessage: (result: Blob | null) => void
}
port.onmessage = ({ data }) => {
  void makePng(data).then(
    (result) => port.postMessage(result),
    () => port.postMessage(null),
  )
}
export {}
