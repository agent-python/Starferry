import { bufferSupported } from '../client/playout'
import { bufferDelay, type BufferDelay } from '../shared/config'
import { Field } from './common'

type Props = {
  value: BufferDelay
  change: (ms: BufferDelay) => void
  unavailable?: boolean
  actual?: number
  stream?: boolean
}
export function Playout({ value, change, unavailable, actual, stream }: Props) {
  const supported = bufferSupported()
  const note = stream
    ? '当前兼容通道会自动调整。此选项仅用于 WebRTC 连接，可随画质偏好保存。'
    : !supported || unavailable
      ? '此设备未接受缓冲设置，继续使用浏览器自动调节。'
      : value === null
        ? '由浏览器自动折中延迟与流畅度。'
        : value === 0
          ? '请求尽快播放，网络波动时可能更卡。实际延迟不会降至零。'
          : '增加缓冲能减少抖动，也会延后看到画面。'
  return (
    <Field
      label="播放缓冲"
      hint={note + (actual != null ? ' 最近每帧约 ' + Math.round(actual) + ' ms。' : '')}
    >
      <select
        aria-label="播放缓冲"
        value={value === null ? 'auto' : String(value)}
        disabled={!supported}
        onChange={(e) =>
          change(bufferDelay.parse(e.target.value === 'auto' ? null : Number(e.target.value)))
        }
      >
        <option value="auto">自动</option>
        <option value="0">低延迟</option>
        <option value="30">30 ms</option>
        <option value="75">75 ms</option>
        <option value="150">150 ms</option>
      </select>
    </Field>
  )
}
