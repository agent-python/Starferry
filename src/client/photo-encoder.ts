// Only one frame is in flight. A pause or source change terminates compression
// immediately, and late bitmap promises cannot publish into a new session.
export class PhotoEncoder {
  private worker?: Worker
  private cancel?: () => void
  private revision = 0
  private legacy = false

  reset() {
    this.revision++
    this.cancel?.()
    this.cancel = undefined
    this.worker?.terminate()
    this.worker = undefined
  }
  private start(bitmap: ImageBitmap, quality: number, maxBytes: number) {
    return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
      let worker: Worker | undefined
      let watchdog: ReturnType<typeof setTimeout> | undefined
      const end = (result?: ArrayBuffer, failure = false) => {
        clearTimeout(watchdog)
        if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null
        this.cancel = undefined
        if (failure) reject(Error('JPEG worker unavailable'))
        else resolve(result)
      }
      try {
        worker = this.worker ||= new Worker(new URL('./photo-worker.ts', import.meta.url), {
          type: 'module',
        })
        worker.onmessage = ({ data }) =>
          data instanceof ArrayBuffer ? end(data) : end(undefined, true)
        worker.onerror = (event) => {
          event.preventDefault()
          end(undefined, true)
        }
        worker.onmessageerror = () => end(undefined, true)
        this.cancel = () => end()
        watchdog = setTimeout(() => end(undefined, true), 3000)
        worker.postMessage({ bitmap, quality, maxBytes }, [bitmap])
      } catch {
        bitmap.close()
        end(undefined, true)
      }
    })
  }
  async encode(canvas: HTMLCanvasElement, quality: number, maxBytes: number) {
    const revision = this.revision
    if (
      !this.legacy &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap === 'function'
    ) {
      try {
        const bitmap = await createImageBitmap(canvas)
        if (revision !== this.revision) {
          bitmap.close()
          return
        }
        return await this.start(bitmap, quality, maxBytes)
      } catch {
        if (revision !== this.revision) return
        this.legacy = true
        this.worker?.terminate()
        this.worker = undefined
      }
    }
    while (revision === this.revision) {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality))
      if (!blob || blob.type !== 'image/jpeg' || !blob.size) throw Error('JPEG unavailable')
      if (blob.size <= maxBytes || quality <= 0.31) return blob.arrayBuffer()
      quality = Math.max(0.22, quality - 0.2)
    }
  }
}
