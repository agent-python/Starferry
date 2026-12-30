import { maxText, type ChannelMessage, type Drawing, type Point } from '../shared/protocol'

// Accommodate compact SCTP messages, including JSON escapes for control characters.
// Control data is reliable and ordered. A new first segment discards an incomplete entry.
export type ClipPacket = ChannelMessage<'clip'> | ChannelMessage<'clipPart'>
const units = 2048
export function clipPackets(text: string): ClipPacket[] {
  if (!text || text.length > maxText) return []
  if (text.length <= units) return [{ t: 'clip', text }]
  const messages: ClipPacket[] = []
  for (let offset = 0; offset < text.length; offset += units)
    messages.push({
      t: 'clipPart',
      index: messages.length,
      last: offset + units >= text.length,
      text: text.slice(offset, offset + units),
    })
  return messages
}
export class ClipReader {
  private parts: string[] = []
  private deadline = 0
  reset() {
    this.parts = []
    this.deadline = 0
  }
  read(message: ClipPacket, now = Date.now()) {
    if (message.t === 'clip') {
      this.reset()
      return message.text
    }
    if (message.index === 0) {
      this.reset()
      this.deadline = now + 15000
    }
    if (
      now > this.deadline ||
      this.parts.length !== message.index ||
      message.index >= 32 ||
      (!message.last && message.text.length !== units) ||
      message.text.length > units
    ) {
      this.reset()
      return
    }
    this.parts.push(message.text)
    if (!message.last) return
    const text = this.parts.join('')
    this.reset()
    return text
  }
}
export function drawingPackets(stroke: Drawing) {
  const points = stroke.points.map(
    ([x, y]) => [Math.round(x * 100000) / 100000, Math.round(y * 100000) / 100000] as Point,
  )
  const messages: Drawing[] = []
  for (let i = 0; i < points.length; i += 650) {
    const part = points.slice(Math.max(0, i - 1), i + 650)
    messages.push({ ...stroke, points: part })
  }
  return messages
}
