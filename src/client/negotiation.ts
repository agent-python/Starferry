// ICE from a new round can arrive while setLocalDescription is still pending.
// Keep a bounded queue until the matching ufrag is in the remote SDP. Never put
// addresses, credentials or SDP in a status event or persistent log.
export class CandidateInbox {
  private fresh: RTCIceCandidateInit[] = []
  private current = new Set<string>()
  private previous = new Set<string>()
  private matches(candidate: RTCIceCandidateInit) {
    const key = candidate.usernameFragment
    return !key || !this.current.size || this.current.has(key)
  }
  async add(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
    const key = candidate.usernameFragment
    if (pc.remoteDescription && this.matches(candidate)) {
      await pc.addIceCandidate(candidate).catch(() => {})
      return
    }
    if (key && this.previous.has(key)) return
    if (this.fresh.length >= 96) this.fresh.shift()
    this.fresh.push(candidate)
  }
  async changed(pc: RTCPeerConnection) {
    const sdp = pc.remoteDescription?.sdp || ''
    this.previous = this.current
    this.current = new Set(Array.from(sdp.matchAll(/^a=ice-ufrag:([^\s]{1,256})\s*$/gm), (m) => m[1]))
    for (const c of this.fresh.splice(0))
      if (this.matches(c)) await pc.addIceCandidate(c).catch(() => {})
  }
  clear() {
    this.fresh.length = 0
    this.current.clear()
    this.previous.clear()
  }
}

export type NextOffer = 'wait' | 'resend' | 'restart' | 'paired'
export function nextOffer(state: {
  signaling: RTCSignalingState
  initial: boolean
  waitingForSignal: boolean
  sinceRound: number
  sinceLoss: number
  sinceRetry: number
  canPair: boolean
  failed: boolean
}): NextOffer {
  const { signaling, initial, waitingForSignal, sinceRound, sinceLoss, sinceRetry, canPair, failed } =
    state
  if (waitingForSignal || sinceRound < 0 || sinceRetry < 3500) return 'wait'
  if (signaling === 'have-local-offer') return sinceRound >= 4500 ? 'resend' : 'wait'
  if (signaling !== 'stable') return 'wait'
  if (initial) {
    if (canPair && sinceRound >= (failed ? 700 : 4000)) return 'paired'
    return sinceRound >= 11000 ? 'restart' : 'wait'
  }
  if (sinceLoss < 1800 || sinceRetry < 6500) return 'wait'
  return canPair ? 'paired' : 'restart'
}
