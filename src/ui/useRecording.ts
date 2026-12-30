import { useEffect, useRef, useState } from 'react'
import { longAvailable, longRecord, record, type MovieSession } from '../client/record'
import type { RemotePeer, PeerSnapshot } from '../client/peer'
import { reason, type Notify } from './common'

export function useRecording(peer: RemotePeer, snap: PeerSnapshot, notice: Notify) {
  const [selecting, setSelecting] = useState(false)
  const [mode, setMode] = useState<'off' | 'short' | 'long'>('off')
  const [bytes, saved] = useState(0)
  const [started, setStarted] = useState(0)
  const active = useRef<MovieSession | undefined>(undefined)
  const version = useRef(0)
  const allowed = () => {
    const s = peer.snapshot()
    return (
      peer.role === 'viewer' &&
      s.phase === 'ready' &&
      !s.surface &&
      !s.info.paused &&
      s.info.grants.record
    )
  }
  const stop = async () => {
    const job = active.current
    if (job && job.recorder.state !== 'inactive') job.recorder.stop()
    if (peer.role === 'viewer') peer.recording.end()
    await job?.done
  }
  useEffect(() => {
    if (!allowed()) {
      if (!active.current) {
        version.current++
        setSelecting(false)
      }
      void stop()
    }
  }, [snap.info.grants.record, snap.info.paused, snap.phase, snap.surface])
  useEffect(
    () => () => {
      version.current++
      void stop()
    },
    [peer],
  )
  async function start(long = false) {
    if (selecting || active.current) return
    if (snap.surface || !snap.inbound?.getVideoTracks().some((t) => t.readyState === 'live'))
      return notice('当前浏览器无法录制兼容画面，可使用源画面截图')
    if (!allowed()) return
    setSelecting(true)
    saved(0)
    const attempt = ++version.current
    let interrupted = false
    const ready = () => attempt === version.current && allowed() && peer.recording.active
    const begin = async () => {
      if (attempt !== version.current || !allowed()) throw Error('录制授权已改变，请重新选择')
      const confirmed = await peer.recording.open(() => {
        interrupted = true
        void stop()
      })
      if (!confirmed || !ready()) throw Error('未收到共享端的录制提示确认，未开始录制')
    }
    function complete(message: string) {
      if (attempt !== version.current) return
      active.current = undefined
      setMode('off')
      peer.recording.end()
      notice((interrupted ? '录制授权或连接中断。' : '') + message)
    }
    try {
      if (long) {
        const job = await longRecord(snap.inbound, peer.id, ready, saved, complete, begin)
        if (!job) return
        if (!ready()) {
          if (job.recorder.state !== 'inactive') job.recorder.stop()
          if (attempt === version.current) peer.recording.end()
          return
        }
        active.current = job
      } else {
        await begin()
        if (!ready()) throw Error('录制授权已结束')
        let stop!: () => void
        const done = new Promise<void>((resolve) => {
          stop = resolve
        })
        const recorder = record(snap.inbound, () => {
          stop()
          complete('录制已结束，已请求保存视频')
        })
        active.current = { recorder, done }
      }
      setMode(long ? 'long' : 'short')
      setStarted(Date.now())
      notice(long ? '正在录制到文件，结束前请勿关闭程序' : '已开始录制，单段达到 256 MiB 时自动保存')
    } catch (e) {
      if (attempt === version.current) {
        peer.recording.end()
        if ((e as Error).name !== 'AbortError') notice(reason(e))
      }
    } finally {
      if (attempt === version.current) setSelecting(false)
    }
  }
  return {
    recording: mode !== 'off',
    long: mode === 'long',
    bytes,
    started,
    selecting,
    canStream: snap.info.route !== 'demo' && longAvailable(),
    start,
    stop,
  }
}
