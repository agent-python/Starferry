import { PracticeScreens } from '../src/client/demo'
import { RemotePeer } from '../src/client/peer'
import { defaults } from '../src/shared/config'
import { profiles, type StartInfo, type RtcSignal } from '../src/shared/protocol'

const local = window as typeof window & {
  relayPacket(id: string, signal: RtcSignal): Promise<void>
}
let screen: PracticeScreens | undefined
let host: RemotePeer | undefined
const issues: string[] = []
let moves = 0,
  buttons = 0,
  index = 0
let inputs = 0,
  inputChecks = 0
function stop() {
  host?.close()
  host = undefined
  screen?.close()
  screen = undefined
}
async function start(info: StartInfo) {
  stop()
  screen = new PracticeScreens()
  host = new RemotePeer({
    role: 'host',
    info,
    settings: { ...defaults(), quality: profiles.economy },
    source: screen.source,
    signal: (m) => void local.relayPacket(info.id, m),
    stop: (m) => issues.push(m),
    notice: () => {},
    inputCheck: async (epoch) => {
      inputChecks++
      return epoch === host?.snapshot().info.epoch
    },
    input: (evt) => {
      if (evt.t !== 'reset' && evt.t !== 'pulse') inputs++
      if (evt.t === 'move') {
        moves++
        index = Math.max(0, Math.min(255, Math.round((evt.x * 1024 - 128) / 3)))
      }
      if (evt.t === 'button') buttons++
      screen?.handle(evt)
    },
  })
  await host.start()
}
Object.assign(window, {
  fixture: {
    start,
    stop,
    pointerSamples: () => ({ moves, buttons, index }),
    offerWake: (permit: import('../src/shared/away-wake').WakePermit, expires: number) =>
      host?.wake.standby(permit, expires),
    signal: (s: RtcSignal) => host?.acceptSignal(s),
    change: (state: Parameters<RemotePeer['change']>[0]) => host?.change(state),
    state: () => ({
      quality: host?.snapshot().quality,
      inputs,
      inputChecks,
      issues,
      ready: host?.snapshot().phase === 'ready',
      stream: host?.usingStream,
    }),
  },
})
