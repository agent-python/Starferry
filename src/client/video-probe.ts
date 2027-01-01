export type VideoRow = { name: string; encoder: string; decoder: string; rtc: string }
export async function queryHardware(
  fn: () => Promise<{ supported?: boolean; config?: { hardwareAcceleration?: string } }>,
  limit = 1400,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const res = await Promise.race([
      fn(),
      new Promise<undefined>((ok) => {
        timer = setTimeout(() => ok(undefined), limit)
      }),
    ])
    return res?.supported && res.config?.hardwareAcceleration === 'prefer-hardware'
      ? '支持'
      : res?.supported === false
        ? '不支持'
        : '未确认'
  } catch {
    return '未确认'
  } finally {
    clearTimeout(timer)
  }
}
export async function probeVideo(): Promise<VideoRow[]> {
  let formats: string[] = []
  try {
    formats =
      RTCRtpSender.getCapabilities('video')?.codecs.map((c) =>
        c.mimeType.split('/')[1].toUpperCase(),
      ) || []
  } catch {}
  return Promise.all(
    [
      ['H.264', 'avc1.64002a', 'avc1.640034', 'H264'],
      ['H.265', 'hvc1.1.6.L123.B0', 'hvc1.1.6.L153.B0', 'H265'],
      ['AV1', 'av01.0.09M.08', 'av01.0.13M.08', 'AV1'],
    ].map(async ([name, codec, high, alias]) => {
      const rates = [60, 120, 144]
      const [decoder, ...results] = await Promise.all([
        queryHardware(() =>
          VideoDecoder.isConfigSupported({
            codec,
            codedWidth: 1920,
            codedHeight: 1080,
            hardwareAcceleration: 'prefer-hardware',
          }),
        ),
        ...rates.map((framerate) =>
          queryHardware(() =>
            VideoEncoder.isConfigSupported({
              codec: framerate === 60 ? codec : high,
              width: 1920,
              height: 1080,
              bitrate: framerate * 400000,
              framerate,
              latencyMode: 'realtime',
              hardwareAcceleration: 'prefer-hardware',
            }),
          ),
        ),
      ])
      const index = results.lastIndexOf('支持')
      return {
        name,
        decoder,
        encoder:
          index >= 0
            ? rates[index] + ' fps'
            : results.every((r) => r === '不支持')
              ? '不支持'
              : '未确认',
        rtc: formats.some(
          (f) => f === alias || (alias === 'H265' && f === 'HEVC') || (alias === 'AV1' && f === 'AV1X'),
        )
          ? '可协商'
          : '未列出',
      }
    }),
  )
}
