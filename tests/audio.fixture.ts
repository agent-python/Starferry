import { bindVideo } from './video-binding'
import { RemotePeer } from '../src/client/peer'
import { PracticeDesktop } from '../src/client/demo'
import { record, still } from '../src/client/record'
import { defaults } from '../src/shared/config'
import { suggestedGrant, type Grant, type RemoteInput, type StartInfo } from '../src/shared/protocol'

const errors: string[] = [],
  notices: string[] = [],
  events: RemoteInput[] = []
const video = document.body.appendChild(document.createElement('video'))
video.muted = true
video.autoplay = true
video.playsInline = true
video.style.maxWidth = '900px'
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const scene = new PracticeDesktop()
const ctx = new AudioContext()
// Non-musical test noise travels directly from a buffer to a stream destination.
// No physical media input or speaker output is used in this fixture.
const noise = ctx.createBuffer(1, 48000, 48000)
const samples = noise.getChannelData(0)
for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - 0.5) * 0.23
const audioTracks: MediaStreamTrack[] = []
function synth() {
  const node = ctx.createBufferSource()
  node.buffer = noise
  node.loop = true
  const destination = ctx.createMediaStreamDestination()
  node.connect(destination)
  node.start()
  const track = destination.stream.getAudioTracks()[0]
  audioTracks.push(track)
  return track
}
Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
  value: async () => {
    await wait(150)
    return new MediaStream([synth()])
  },
})
let first = true
const source = async (id: string, sound: boolean) => {
  if (sound && first) {
    first = false
    throw new DOMException('No loopback device', 'NotReadableError')
  }
  const stream = await scene.source(id)
  if (sound) stream.addTrack(synth())
  return stream
}
const info: StartInfo = {
  id: 'fixture-session',
  mode: 'control',
  hostId: '111222333',
  remoteName: '本机测试',
  paused: false,
  epoch: 1,
  route: 'lan',
  since: Date.now(),
  ice: [],
  selected: 'demo-1',
  displays: [
    {
      id: 'demo-1',
      kind: 'screen',
      name: '模拟',
      width: 1280,
      height: 720,
      primary: true,
      canInput: true,
    },
  ],
  grants: {
    ...suggestedGrant('control'),
    clipboard: true,
    record: true,
    systemAudio: true,
    voice: true,
  },
}
const base = {
  settings: defaults(),
  info,
  notice: (v: string) => notices.push(v),
  stop: (v: string) => errors.push(v),
}
const host: RemotePeer = new RemotePeer({
  ...base,
  role: 'host',
  source,
  input: (e) => events.push(e),
  signal: (m) => void viewer.acceptSignal(m),
})
const viewer: RemotePeer = new RemotePeer({
  ...base,
  role: 'viewer',
  signal: (m) => void host.acceptSignal(m),
})
const unbind = bindVideo(viewer, video)
// Consume decoded frames through Web Audio and a silent local stream, never a speaker.
// Chromium may not compute playback energy for an unconsumed or muted <video>.
const analysers: AnalyserNode[] = []
const observers: MediaStreamAudioSourceNode[] = []
for (const peer of [host, viewer]) {
  const meter = ctx.createAnalyser()
  meter.fftSize = 2048
  const sink = ctx.createMediaStreamDestination()
  meter.connect(sink)
  analysers.push(meter)
  let seen: MediaStreamTrack | undefined
  peer.subscribe(() => {
    const track = peer.snapshot().inbound?.getAudioTracks()[0]
    if (!track || track === seen) return
    seen = track
    const tap = ctx.createMediaStreamSource(new MediaStream([track]))
    tap.connect(meter)
    observers.push(tap)
  })
}
function samplesAtReceiver() {
  return analysers.map((analyser) => {
    const values = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(values)
    return Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length)
  })
}
void viewer.start()
void host.start()
let recorder: MediaRecorder | undefined
function change(part: Partial<Grant>, paused = false) {
  info.grants = { ...info.grants, ...part }
  info.paused = paused
  info.epoch = (info.epoch || 0) + 1
  const event = {
    type: 'state' as const,
    id: info.id,
    selected: info.selected,
    grants: info.grants,
    paused,
    epoch: info.epoch,
  }
  host.change(event)
  viewer.change(event)
}
async function energy(peer: RemotePeer) {
  const stats = await peer.pc.getStats()
  const audio = [...stats.values()].find((item) => item.type === 'inbound-rtp' && item.kind === 'audio')
  return audio?.totalAudioEnergy || 0
}
const payload = '星'.repeat(2047) + '🖥️' + '数'.repeat(63486)
function state() {
  const h = host.snapshot(),
    v = viewer.snapshot()
  return {
    phase: v.phase,
    waitingFrame: !!v.waitingFrame,
    frames: video.getVideoPlaybackQuality().totalVideoFrames,
    ready: video.readyState,
    errors,
    notices,
    voice: [h.mic, v.mic],
    remoteVoice: [h.remoteMic, v.remoteMic],
    recording: h.remoteRecording,
    active: audioTracks.filter((t) => t.readyState === 'live').length,
    terminated: audioTracks.filter((t) => t.readyState === 'ended').length,
    received: h.messages.at(-1)?.text === payload,
    clipLength: payload.length,
    keys: events.filter((e) => e.t === 'key').map((e) => e.code),
  }
}
const capture = () => still(video)
const start = async () => {
  if (
    !(await viewer.recording.open(() => {
      if (recorder?.state === 'recording') recorder.stop()
    }))
  )
    throw Error('No recording acknowledgement')
  const stream = viewer.snapshot().inbound
  if (!stream) throw Error('Missing media stream')
  recorder = record(stream, () => viewer.recording.end())
}
const stop = () => recorder?.stop()
const teardown = () => {
  unbind()
  viewer.close()
  host.close()
  scene.close()
  void ctx.close()
}
const sendKeys = () => {
  const channel = (viewer as unknown as { control: RTCDataChannel }).control
  channel.send(JSON.stringify({ t: 'input', event: { t: 'key', code: 'KeyX', down: true }, epoch: 1 }))
  viewer.input({ t: 'key', code: 'KeyA', down: true })
  viewer.input({ t: 'key', code: 'KeyA', down: false })
}
const diagnostics = async () => {
  const endpoints = []
  for (const target of [host, viewer]) {
    const stats = await target.pc.getStats()
    const trx = target.pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio')
    endpoints.push({
      tx: [trx?.sender.track?.enabled, trx?.sender.track?.readyState, trx?.sender.track?.muted],
      rx: [trx?.receiver.track.enabled, trx?.receiver.track.readyState, trx?.receiver.track.muted],
      direction: trx?.currentDirection,
      source: ctx.state,
      audio: [...stats.values()]
        .filter((v) => v.kind === 'audio')
        .map((v) => ({
          type: v.type,
          bytes: v.bytesReceived || v.bytesSent,
          packets: v.packetsReceived || v.packetsSent,
          energy: v.totalAudioEnergy,
          duration: v.totalSamplesDuration,
          level: v.audioLevel,
        })),
    })
  }
  return JSON.stringify({ endpoints, samples: samplesAtReceiver() })
}
const tools = {
  diagnostics,
  samples: samplesAtReceiver,
  state,
  change,
  energy: async () => [await energy(host), await energy(viewer)],
  capture,
  start,
  stop,
  teardown,
  sendKeys,
  send: () => viewer.text('clip', payload),
  talk: () => Promise.all([host.microphone(true), viewer.microphone(true)]),
  late: async () => {
    const waitForMic = viewer.microphone(true)
    change({ voice: false })
    await waitForMic
  },
}
Object.assign(window, { tools })
