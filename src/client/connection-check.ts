import type { RtcSignal, StartInfo } from '../shared/protocol'

// Retain only the presence of addresses. Never log or persist SDP, ICE addresses or credentials.
export class ConnectionCheck {
  private local = false
  private remote = false
  private answered = false
  private unreachable = false
  candidateError(code: number) {
    if (code === 701) this.unreachable = true
  }
  relayUnavailable(phase: RTCIceGatheringState, elapsed: number) {
    // There may be more than one adapter. A single failed attempt is
    // inconclusive until the current all-relay gathering round completes.
    return this.unreachable && !this.local && phase === 'complete' && elapsed >= 650
  }

  note(signal: RtcSignal, outgoing: boolean) {
    if (signal.kind === 'stream') return
    if (!outgoing && signal.kind === 'description') this.answered = true
    const address =
      signal.kind === 'ice' ? !!signal.candidate.trim() : /^a=candidate:\S+/im.test(signal.sdp)
    if (address) {
      if (outgoing) this.local = true
      else this.remote = true
    }
  }
  hint(info: Pick<StartInfo, 'route' | 'relayOnly'>, phase: RTCIceGatheringState, elapsed: number) {
    if (elapsed < 8000 || phase !== 'complete') return
    if (!this.local) {
      if (info.relayOnly) return '本机没有取得中继地址。请检查 TURN 服务、凭据和网络连通性。'
      if (info.route === 'relay') return '本机没有取得连接地址。请检查网络、默认网关和中继配置。'
      return '本机没有取得直连地址。请检查网卡和默认网关，或换到带路由器的局域网。'
    }
    // The remote side may still be gathering or waiting for a screen picker.
    if (!this.answered || this.remote || elapsed < 16000 || info.route === 'demo') return
    return info.relayOnly
      ? '还没有收到对方的中继地址。请对方检查 TURN 服务是否可用。'
      : '还没有收到对方的连接地址。请对方检查网卡、默认网关和网络权限。'
  }
}
