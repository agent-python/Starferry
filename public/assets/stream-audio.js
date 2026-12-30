// A small, bounded capture processor for the encrypted compatibility stream.
// Two 20 ms channels, one transfer per block. Outputs remain silent.
class StarferrySound extends AudioWorkletProcessor {
  constructor() {
    super()
    this.index = 0
    this.buffer = new Float32Array(1920)
  }
  process(inputs) {
    const channels = inputs[0]
    if (!channels || !channels[0]) return true
    const left = channels[0]
    const right = channels[1] || left
    for (let i = 0; i < left.length; i++) {
      this.buffer[this.index++] = left[i]
      this.buffer[this.index++] = right[i]
      if (this.index === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(1920)
        this.index = 0
      }
    }
    return true
  }
}
registerProcessor('starferry-sound', StarferrySound)
