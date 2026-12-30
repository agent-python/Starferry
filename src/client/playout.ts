import type { BufferDelay } from '../shared/config'

type Receiver = Pick<RTCRtpReceiver, 'jitterBufferTarget'>
export const bufferSupported = () =>
  typeof RTCRtpReceiver !== 'undefined' && 'jitterBufferTarget' in RTCRtpReceiver.prototype
// The browser may choose a longer delay. Request the same target for synchronized
// audio and video. Avoid leaving tracks at mismatched targets on a partial error.
export function setReceiverDelay(receivers: readonly Receiver[], delay: BufferDelay) {
  const list = [...new Set(receivers)]
  if (!list.length) return delay == null
  const previous: [Receiver, BufferDelay | number][] = []
  try {
    for (const receiver of list) {
      if (!('jitterBufferTarget' in receiver)) {
        if (delay != null) throw Error('unsupported')
        continue
      }
      if (receiver.jitterBufferTarget === delay) continue
      previous.push([receiver, receiver.jitterBufferTarget])
      receiver.jitterBufferTarget = delay
      if (receiver.jitterBufferTarget !== delay) throw Error('ignored')
    }
    return true
  } catch {
    for (const [r, prev] of previous.reverse())
      try {
        r.jitterBufferTarget = prev
      } catch {}
    return false
  }
}
