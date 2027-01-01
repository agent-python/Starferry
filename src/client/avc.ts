// WebCodecs AVC registration, Annex B. Parameter sets are in each key
// access unit. The decoder never accepts an arbitrary remote config object.
export const AVC = 'avc1.42E028'
export function avcEncoder(
  width: number,
  height: number,
  bitrate: number,
  framerate: number,
): VideoEncoderConfig {
  return {
    codec: AVC,
    width,
    height,
    bitrate,
    framerate,
    latencyMode: 'realtime',
    avc: { format: 'annexb' },
  }
}

// Only prefer a device implementation when this browser explicitly supports it.
// A late probe affects future streams only. Never hold up codec negotiation.
const accelerated = [false, false]
const generations = [0, 0]
export function canPreferHardware(host: boolean) {
  return accelerated[Number(host)]
}
async function detectHardware(host: boolean) {
  const index = Number(host),
    generation = ++generations[index]
  accelerated[index] = false
  try {
    const result = host
      ? await VideoEncoder.isConfigSupported({
          ...avcEncoder(1280, 720, 4000000, 60),
          hardwareAcceleration: 'prefer-hardware',
        })
      : await VideoDecoder.isConfigSupported({
          codec: AVC,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
        })
    if (generation === generations[index])
      accelerated[index] =
        !!result.supported && result.config?.hardwareAcceleration === 'prefer-hardware'
  } catch {
    /* use the browser default */
  }
}
export async function supportsAvc(host: boolean, limit = host ? 1250 : 540): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // An optional codec probe must not hold up a connection on a phone.
    void detectHardware(host)
    const probe = host
      ? VideoEncoder.isConfigSupported(avcEncoder(1280, 720, 2_000_000, 30)).then(
          (v) => !!v.supported && v.config?.avc?.format === 'annexb',
        )
      : VideoDecoder.isConfigSupported({ codec: AVC, optimizeForLatency: true }).then(
          (v) => !!v.supported,
        )
    return await Promise.race([
      probe,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), limit)
      }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// Cold hardware discovery can take hundreds of milliseconds. Start this
// capability query while a user is reviewing the request, without a track,
// camera, encoder instance or media. Never reuse it as permission to capture.
export class AvcPreflight {
  private current?: { at: number; result: Promise<boolean> }
  constructor(
    private query: () => Promise<boolean>,
    private clock = () => performance.now(),
  ) {}
  check() {
    const now = this.clock()
    if (!this.current || now < this.current.at || now - this.current.at >= 30000) {
      this.current = { at: now, result: this.query().catch(() => false) }
    }
    return this.current.result
  }
}
export const avcEncodeSupport = new AvcPreflight(() => supportsAvc(true))
export const avcDecodeSupport = new AvcPreflight(() => supportsAvc(false))

// Only the short, bounded section of an SPS that describes the picture
// geometry is needed. H.264 7.3.2.1.1, constrained baseline, progressive 4:2:0.
function sequence(bytes: Uint8Array) {
  if (bytes.length < 5 || bytes.length > 1024 || bytes[0] !== 66 || bytes[2] > 42) return false
  const data = new Uint8Array(bytes.length)
  let count = 0,
    zeros = 0
  for (let i = 0; i < bytes.length; i++) {
    const value = bytes[i]
    if (zeros >= 2 && value === 3) {
      if (i + 1 === bytes.length || bytes[i + 1] > 3) return false
      zeros = 0
      continue
    }
    data[count++] = value
    zeros = value === 0 ? zeros + 1 : 0
  }
  let pos = 24
  const bit = () => {
    if (pos >= count * 8) throw Error('Incomplete parameter set')
    const current = pos++
    return (data[current >>> 3] >>> (7 - (current & 7))) & 1
  }
  const ue = () => {
    let n = 0
    while (!bit()) if (++n > 20) throw Error('Invalid parameter')
    let value = 1
    for (let i = 0; i < n; i++) value = 2 * value + bit()
    return value - 1
  }
  if (ue() > 31 || ue() > 12) return false // sps id and log2_max_frame_num_minus4
  const order = ue()
  if (order === 0) {
    if (ue() > 12) return false
  } else if (order === 1) {
    bit()
    ue()
    ue()
    const cycle = ue()
    if (cycle > 255) return false
    for (let i = 0; i < cycle; i++) ue()
  } else if (order !== 2) return false
  const refs = ue()
  bit()
  const wide = ue() + 1,
    high = ue() + 1
  if (!bit() || wide > 120 || high > 68 || refs > 16 || wide * high * refs > 34816) return false
  bit()
  let width = wide * 16,
    height = high * 16
  if (bit()) {
    width -= 2 * (ue() + ue())
    height -= 2 * (ue() + ue())
  }
  return width >= 2 && height >= 2 && width <= 1920 && height <= 1080
}

// Check every NAL unit, including any late in-band parameter set which
// might otherwise resize the decoder before the display check. Do not let
// a delta replace the picture geometry, or an incomplete IDR unlock input.
export function isAvcFrame(data: Uint8Array, key: boolean) {
  if (data.length < 5 || data.length > 24 * 24576) return false
  let sequenceHeader = false,
    pictureHeader = false,
    slices = 0,
    units = 0
  function next(from: number) {
    for (let i = from; i < data.length - 2; i++) {
      if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) return i
    }
    return data.length
  }
  try {
    let start = next(0)
    if (start > 1 || (start === 1 && data[0] !== 0)) return false
    while (start < data.length) {
      if (++units > 192) return false
      const header = start + 3
      start = next(header)
      let end = start
      while (end > header && data[end - 1] === 0) end--
      if (end - header < 2 || data[header] & 128) return false
      const kind = data[header] & 31
      if (kind === 7) {
        if (
          !key ||
          slices ||
          pictureHeader ||
          sequenceHeader ||
          !sequence(data.subarray(header + 1, end))
        )
          return false
        sequenceHeader = true
      } else if (kind === 8) {
        if (!key || slices || pictureHeader || !sequenceHeader || end - header > 1024) return false
        pictureHeader = true
      } else if (kind === 1 || kind === 5) {
        if (key !== (kind === 5) || (key && !pictureHeader)) return false
        slices++
      } else if (kind !== 9 && kind !== 6 && kind !== 12) return false // AUD, SEI, filler
    }
    return slices > 0
  } catch {
    return false
  }
}
