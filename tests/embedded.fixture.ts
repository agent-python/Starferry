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
let inputs = 0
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
    input: (evt) => {
      if (evt.t !== 'reset' && evt.t !== 'pulse') inputs++
      screen?.handle(evt)
    },
  })
  await host.start()
}
Object.assign(window, {
  fixture: {
    start,
    stop,
    signal: (s: RtcSignal) => host?.acceptSignal(s),
    change: (state: Parameters<RemotePeer['change']>[0]) => host?.change(state),
    state: () => ({
      quality: host?.snapshot().quality,
      inputs,
      issues,
      ready: host?.snapshot().phase === 'ready',
      stream: host?.usingStream,
    }),
  },
})
