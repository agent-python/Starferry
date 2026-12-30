import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, LoaderCircle, Monitor, Radar, ShieldCheck, Tv } from 'lucide-react'
import { pocketNearby } from '../client/pocket'
import type { NearbyComputer } from '../shared/nearby'
import type { Destination } from '../shared/config'
import { formatId } from '../shared/protocol'
import { Brand, Modal, reason } from './common'
import { navigate } from './Tv'
import './pocket-nearby.css'

type Props = { tv?: boolean; choose: (dest: Destination) => void; close: () => void }
export function PocketNearby({ tv, choose, close }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const [busy, loading] = useState(false),
    [detail, show] = useState<NearbyComputer>()
  const [items, set] = useState<NearbyComputer[]>()
  const [error, fail] = useState('')
  const revision = useRef(0)
  const search = async () => {
    if (busy) return
    const token = ++revision.current
    show(undefined)
    loading(true)
    set(undefined)
    fail('')
    try {
      const devices = await pocketNearby()
      if (token === revision.current) set(devices)
    } catch (e) {
      if (token === revision.current) fail(reason(e))
    } finally {
      if (token === revision.current) loading(false)
    }
  }
  useEffect(
    () => () => {
      revision.current++
    },
    [],
  )
  useEffect(() => {
    if (busy) return
    const selected = root.current?.querySelector<HTMLButtonElement>('[data-near-focus]')
    if (selected) selected.focus()
  }, [items, detail, busy])
  useEffect(() => {
    if (!tv) return
    const press = (e: KeyboardEvent) => {
      if (!root.current || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]'))
        return
      if (['Escape', 'GoBack', 'BrowserBack', 'Backspace'].includes(e.key)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!e.repeat) detail ? show(undefined) : close()
        return
      }
      navigate(root.current, e)
    }
    const back = (e: Event) => {
      if (detail) {
        e.preventDefault()
        show(undefined)
      }
    }
    window.addEventListener('keydown', press, true)
    window.addEventListener('star-near-back', back)
    return () => {
      window.removeEventListener('keydown', press, true)
      window.removeEventListener('star-near-back', back)
    }
  }, [tv, detail, close])
  const body = detail ? (
    <div className="near-proof">
      <div className="near-heading">
        <ShieldCheck />
        <div>
          <strong>{detail.name}</strong>
          <small>
            {formatId(detail.id)} · {new URL(detail.origin).host}
          </small>
        </div>
      </div>
      <p>在电脑共享页点击「核对指纹」，逐组核对以下 SHA-256 指纹。无法确认时请返回。</p>
      <div className="near-digest" aria-label="证书指纹">
        {detail.fingerprint.match(/.{8}/g)?.map((part, i) => (
          <code key={i}>{part}</code>
        ))}
      </div>
      <div className="near-actions">
        <button className="secondary" data-near-focus onClick={() => show(undefined)}>
          返回列表
        </button>
        <button
          className="primary"
          onClick={() =>
            choose({ origin: detail.origin, id: detail.id, fingerprint: detail.fingerprint, pin: '' })
          }
        >
          指纹一致，继续
        </button>
      </div>
    </div>
  ) : (
    <div className="near-body">
      <div className="near-start">
        {tv && <h1>连接局域网电脑</h1>}
        <p>
          电脑和{tv ? '电视' : '手机'}接入同一网络。在电脑「设置 →
          网络」开启「允许附近设备发现」，保存后开启局域网共享。
        </p>
        <button
          className="primary near-search"
          data-near-focus={!items?.length || undefined}
          disabled={busy}
          onClick={() => void search()}
        >
          {busy ? <LoaderCircle className="spin" /> : <Radar />}
          {busy ? '正在查找…' : items ? '重新查找' : '查找附近电脑'}
        </button>
      </div>
      <div className="near-found">
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : items?.length ? (
          <>
            <div className="near-count">找到 {items.length} 台电脑　·　选择后核对指纹</div>
            <div className="near-list">
              {items.map((item, i) => (
                <button
                  key={item.origin}
                  className="near-row"
                  data-near-focus={i === 0 || undefined}
                  onClick={() => show(item)}
                >
                  <Monitor />
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {formatId(item.id)} · {new URL(item.origin).host}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
            </div>
          </>
        ) : items ? (
          <p role="status">
            没有发现可用电脑。请确认使用新版桌面端，同一子网的设备可以互访，路由器允许组播。
          </p>
        ) : (
          <div className="near-idle">
            <Monitor />
            <p>{busy ? '等待电脑回应' : '确认指纹后再输入验证码'}</p>
          </div>
        )}
      </div>
    </div>
  )
  if (tv)
    return (
      <div className="tv-home tv-surface near-tv" ref={root}>
        <div className="tv-inner">
          <div className="tv-nav">
            <Brand />
            <span>
              <Tv />
              安卓电视
            </span>
            <button onClick={close}>
              <ArrowLeft />
              标准模式
            </button>
          </div>
          <div className="near-content">{body}</div>
          <div className="tv-help">
            <span>方向键选择　·　确认键操作</span>
            <span>
              <ShieldCheck />
              每次连接都需对方确认
            </span>
          </div>
        </div>
      </div>
    )
  return (
    <Modal
      title={detail ? '核对电脑身份' : '附近的电脑'}
      icon={<Radar size={19} />}
      onClose={() => (detail ? show(undefined) : close())}
    >
      <div className="near-content" ref={root}>
        {body}
      </div>
    </Modal>
  )
}
