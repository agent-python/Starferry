import type { Quality, Intent } from '../shared/protocol'
import type { Reading } from './stats'
import { pictureReport, type PictureIncident } from './picture-health'

const percentile = (numbers: number[], p: number) => {
  const sorted = numbers.filter((v) => v >= 0 && Number.isFinite(v)).sort((a, b) => a - b)
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] : undefined
}
export function summarize(samples: readonly Reading[]) {
  const rows = samples.filter((r) => r.playing)
  const count = rows.reduce((acc, v) => acc + v.packets, 0)
  const missing = rows.reduce((acc, v) => acc + v.missing, 0)
  return {
    availableSamples: rows.length,
    medianRttMs: percentile(
      rows.map((m) => m.latency),
      0.5,
    ),
    p95RttMs: percentile(
      rows.map((m) => m.latency),
      0.95,
    ),
    medianCaptureMs: percentile(
      rows.map((m) => m.captureToDisplay ?? -1),
      0.5,
    ),
    p95CaptureMs: percentile(
      rows.map((m) => m.captureToDisplay ?? -1),
      0.95,
    ),
    p95JitterMs: percentile(
      rows.map((m) => m.jitter),
      0.95,
    ),
    medianProcessingMs: percentile(
      rows.map((m) => m.processing ?? -1),
      0.5,
    ),
    packetLossPercent: count ? Math.round((missing / count) * 10000) / 100 : undefined,
    packets: count,
  }
}
export function advice(rows: readonly Reading[], q: Quality, mode: Intent) {
  // A transport switch, a pause or a long sampling gap starts a new window.
  // One late frame can dominate p95 in a short window. Keep it in the report
  // but require several fresh observations before recommending a lower rate.
  let start = rows.length
  const path = rows.at(-1)?.network
  while (start > Math.max(0, rows.length - 20)) {
    const row = rows[start - 1],
      next = rows[start]
    if (!row.playing || row.network !== path || (next && next.at - row.at > 4500)) break
    start--
  }
  const tail = rows.slice(start)
  const s = summarize(tail)
  const repeated = (test: (m: Reading) => boolean, required: number) =>
    tail.slice(-5).some(test) && tail.filter(test).length >= required
  const highDelay =
    ((s.medianRttMs || 0) >= 160 && repeated((m) => m.latency >= 160, 3)) ||
    repeated((m) => m.latency >= 240, 3)
  const loss =
    (s.packetLossPercent || 0) >= 2 &&
    s.packets >= 80 &&
    repeated((m) => m.packets >= 5 && m.missing > 0 && m.missing / m.packets >= 0.01, 2)
  const cpu =
    repeated((m) => m.qualityReason === 'cpu', 4) ||
    ((s.medianProcessingMs || 0) > (1000 / q.fps) * 0.85 &&
      repeated((m) => (m.processing || 0) > (1000 / q.fps) * 0.85, 3))
  const delayed = repeated((m) => m.jitter >= 40 && m.packets >= 5, 3)
  const bandwidth = repeated((m) => m.qualityReason === 'bandwidth' && m.packets >= 5, 5)
  const unstable = loss || (!cpu && (delayed || bandwidth))
  const overloaded = cpu
  if (s.availableSamples < 5) return { title: '正在采样', note: '连接稳定后会显示近期链路建议。' }
  if (mode === 'files')
    return {
      title: highDelay ? '往返时间偏长' : '文件通道在线',
      note: '文件会话只测量连接状态和延迟，不采集视频。',
    }
  const now = tail.at(-1)
  const stream = !!now?.playing && now.network.includes('WSS')
  const backlog = tail.filter(
    (m) =>
      m.playing && m.network.includes('WSS') && Math.max(m.queueMs ?? 0, m.hostQueueMs ?? 0) >= 180,
  )
  if (
    stream &&
    backlog.length >= 4 &&
    backlog.length * 2 >= s.availableSamples &&
    Math.max(now.queueMs ?? 0, now.hostQueueMs ?? 0) >= 120
  ) {
    return {
      title: '发送数据正在排队',
      note: '兼容通道会随积压自动限速。可先暂停大文件传输，或在画面与声音中切换省流画质。',
    }
  }
  const automatic = tail.filter(
    (m) => m.playing && m.network.includes('WSS') && (m.hostFlowStep || 0) > 0,
  )
  if (
    stream &&
    automatic.length >= 4 &&
    automatic.length * 2 >= s.availableSamples &&
    (now.hostFlowStep || 0) > 0
  )
    return {
      title: '兼容通道已自动限速',
      note: '电脑已降低画面数据量，优先传送新画面和操作。链路恢复后会自动调高。',
    }
  if (
    stream &&
    now.hostEncodeHeight &&
    now.hostEncodeHeight < Math.min(q.height, 1080) &&
    tail.filter(
      (m) =>
        m.playing &&
        m.network.includes('WSS') &&
        (m.hostEncodeHeight ?? 1080) < Math.min(q.height, 1080),
    ).length >= 4
  )
    return {
      title: '电脑编码速度偏慢',
      note: '电脑已暂时降低编码分辨率。可关闭占用处理器的其他应用，或选择更低的帧率。',
    }
  if (unstable || overloaded) {
    const fps = q.fps > 60 ? 60 : Math.min(q.fps, 30)
    const height: Quality['height'] = q.height > 1080 ? 1080 : q.height > 720 ? 720 : q.height
    const mbps = unstable ? Math.max(1, Math.floor(q.mbps * 0.7)) : q.mbps
    const target: Quality = { height, fps, mbps, adaptive: true, detail: q.detail }
    return {
      title: unstable ? '近期网络有波动' : '视频处理耗时偏高',
      note: unstable
        ? loss
          ? '近期丢包约 ' + s.packetLossPercent + '%。可降低码率和帧率，暂停大文件传输。'
          : delayed
            ? '多次测到视频抖动超过 40 毫秒。先用省流画质，或检查两端的无线信号。'
            : '发送端持续受到可用带宽限制，可降低码率并暂停大文件传输。'
        : q.height >= 1440
          ? '先降至 1080p，或在两端的画质设置中选择 H264 后重连。'
          : '可降低分辨率或帧率，关闭占用显卡的其他应用。',
      target: fps < q.fps || height < q.height || mbps < q.mbps ? target : undefined,
    }
  }
  if (highDelay)
    return {
      title: '往返时间偏长',
      note: '检查 Wi-Fi 信号、后台下载和中继距离。长距离网络延迟不会因提高画质而缩短。',
    }
  return { title: '近期链路平稳', note: '静止画面会自动减少发帧。可在画面变化时观察实际帧率。' }
}
export function diagnosticReport(
  samples: readonly Reading[],
  role: 'viewer' | 'host',
  route: 'demo' | 'relay' | 'lan',
  mode: Intent,
  q: Quality,
  events: readonly PictureIncident[] = [],
) {
  const list = samples.slice(-120)
  const base = list[0]?.at ?? 0
  // Allowlist numeric observations. Never serialize peer.getStats() or the session object directly.
  const fields = [
    'latency',
    'transportRtt',
    'jitter',
    'loss',
    'packets',
    'missing',
    'fps',
    'width',
    'height',
    'mbps',
    'dropped',
    'frames',
    'processing',
    'captureToDisplay',
    'receiveToDisplay',
    'timedFrames',
    'buffer',
    'bufferTarget',
    'bufferMinimum',
    'available',
    'freezeCount',
    'freezeSeconds',
    'sessionBytes',
    'hourBytes',
    'hostQueueMs',
    'hostFlowStep',
    'hostEncodeHeight',
    'flowStep',
    'queueMs',
    'receivedMB',
    'sentMB',
    'retransmissions',
    'audioKbps',
    'audioJitter',
  ] as const
  return {
    format: 'starferry-diagnostics-v1',
    created: new Date().toISOString(),
    role,
    route,
    mode,
    target:
      mode === 'files'
        ? undefined
        : { height: q.height, fps: q.fps, mbps: q.mbps, detail: q.detail, adaptive: q.adaptive },
    unit: {
      time: 'ms',
      available: 'Mbps',
      receivedMB: 'MiB',
      sessionBytes: 'bytes',
      hourBytes: 'bytes/hour',
      queueMs: 'ms',
      hostQueueMs: 'ms',
      hostEncodeHeight: 'pixels',
      sentMB: 'MiB',
      loss: 'percent',
      freezeSeconds: 's',
    },
    summary: summarize(list),
    pictureEvents: pictureReport(events),
    samples: list.map((row) => ({
      elapsedMs: row.at - base,
      playing: row.playing,
      path: row.network.includes('WSS')
        ? 'websocket'
        : row.network.startsWith('手机专网')
          ? 'mobile'
          : row.network.startsWith('兼容通道')
            ? 'paired'
            : row.network.startsWith('TURN')
              ? 'relay'
              : row.network.startsWith('点对点')
                ? 'direct'
                : 'unknown',
      codec: /^(H264|H265|VP8|VP9|AV1|AV1X|HEVC|JPEG)$/i.test(row.codec) ? row.codec : undefined,
      ...(Object.fromEntries(
        fields.filter((f) => Number.isFinite(row[f])).map((f) => [f, row[f]]),
      ) as Partial<Record<(typeof fields)[number], number>>),
    })),
  }
}
