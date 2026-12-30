import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { PanelsTopLeft, X } from 'lucide-react'
import { DetachedDisplays } from '../client/detach'
import type { RemotePeer } from '../client/peer'
import type { Notify } from './common'

export function useDetached(
  peer: RemotePeer,
  video: RefObject<HTMLVideoElement | null>,
  notice: Notify,
) {
  const [slots, change] = useState<number[]>([])
  const notify = useRef(notice)
  notify.current = notice
  const windows = useMemo(
    () =>
      new DetachedDisplays(peer, {
        video: () => video.current,
        notice: (s) => notify.current(s),
        change,
      }),
    [peer, video],
  )
  useEffect(() => windows.bind(), [windows])
  return { slots, windows, peer }
}
export function SplitPanel({ slots, windows, peer }: ReturnType<typeof useDetached>) {
  const { info, phase } = peer.snapshot()
  return (
    <section className="split-panel">
      <div className="inline">
        <h4>分窗观看</h4>
        {slots.length > 0 && (
          <button className="text-btn push" onClick={() => windows.clear()}>
            全部收回
          </button>
        )}
      </div>
      <p className="note">每个分窗只显示一路画面，声音留在主窗口。暂停或切换画面会自动收回。</p>
      {info.displays.map((d, i) => {
        const open = slots.includes(i)
        return (
          <button
            className={'screen-detach ' + (open ? 'active' : '')}
            key={d.id}
            disabled={info.paused || phase !== 'ready'}
            aria-label={(open ? '收回 ' : '分窗查看 ') + d.name}
            onClick={() => windows.toggle(i)}
          >
            {open ? <X size={16} /> : <PanelsTopLeft size={16} />}
            <span>{d.name}</span>
            <small>{open ? '收回' : '分窗'}</small>
          </button>
        )
      })}
    </section>
  )
}
