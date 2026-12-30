import { useEffect, useRef, useState } from 'react'
import { Gauge, RotateCcw } from 'lucide-react'
import type { Quality } from '../shared/protocol'
import { dataNotice, type Settings } from '../shared/config'
import { reachedNotice, trafficText, type TrafficReading } from '../client/traffic'
import type { Notify } from './common'
import './mobile-traffic.css'

export function NoticeChoice({
  value,
  change,
}: {
  value: Settings['mobileNotice']
  change: (n: Settings['mobileNotice']) => void
}) {
  return (
    <select
      aria-label="专网用量提醒"
      value={value}
      onChange={(event) => {
        const next = dataNotice.safeParse(Number(event.target.value))
        if (next.success) change(next.data)
      }}
    >
      <option value="0">关闭</option>
      <option value="100">100 MB</option>
      <option value="300">300 MB</option>
      <option value="500">500 MB</option>
      <option value="1000">1 GB</option>
      <option value="2000">2 GB</option>
    </select>
  )
}

export function useMobileTraffic(props: {
  active: boolean
  privateLink: boolean
  settings: Settings
  save: (v: Settings) => Promise<boolean>
  stats: TrafficReading
  notice: Notify
  quality: Quality
  change: (q: Quality) => void
}) {
  const { active, privateLink, settings, save, stats, notice, quality, change } = props
  const { sessionBytes, hourBytes } = stats
  const limit = privateLink ? settings.mobileNotice : 0
  const notified = useRef(new Set<number>())
  const [restore, setRestore] = useState<Quality>()
  const saving = useRef(false)
  const reached = reachedNotice(sessionBytes, limit)
  const low = quality.height <= 540 && quality.fps <= 15 && quality.mbps <= 1
  useEffect(() => {
    if (!active || !reached || notified.current.has(limit)) return
    notified.current.add(limit)
    notice(
      '本次专网连接已用约 ' +
        trafficText(sessionBytes) +
        (low ? '，正在省流' : '。可在画面与声音中切换省流'),
    )
  }, [active, reached, limit, sessionBytes, low, notice])
  useEffect(() => {
    if (!low) setRestore(undefined)
  }, [low])
  if (!active) return null
  return (
    <section className="mobile-traffic" aria-label="本次连接用量">
      <div className="traffic-read">
        <span>
          本次已用<strong>{trafficText(sessionBytes)}</strong>
        </span>
        <span>
          预计每小时<strong>{hourBytes == null ? '采样中' : trafficText(hourBytes)}</strong>
        </span>
      </div>
      {privateLink && (
        <>
          {limit > 0 && (
            <progress
              aria-label="流量提醒进度"
              max={limit * 1e6}
              value={Math.min(limit * 1e6, sessionBytes || 0)}
            />
          )}
          <label>
            专网用量提醒
            <NoticeChoice
              value={limit}
              change={async (mobileNotice) => {
                if (saving.current) return
                saving.current = true
                try {
                  await save({ ...settings, mobileNotice })
                } finally {
                  saving.current = false
                }
              }}
            />
          </label>
        </>
      )}
      <p>
        按本次会话收发量估算，含 Wi-Fi 和文件传输，未计网络开销。实际用量以运营商为准。
        {limit > 0 && (reached ? '已达提醒值，连接继续。' : '达到提醒值时只提示一次。')}
      </p>
      {low ? (
        restore ? (
          <button
            className="secondary"
            onClick={() => {
              change(restore)
              setRestore(undefined)
            }}
          >
            <RotateCcw size={15} />
            恢复之前的画质
          </button>
        ) : (
          <span className="traffic-low">已启用省流画质</span>
        )
      ) : (
        <button
          className="secondary"
          onClick={() => {
            setRestore({ ...quality })
            change({
              height: 540,
              fps: Math.min(15, quality.fps),
              mbps: 1,
              adaptive: true,
              detail: false,
            })
          }}
        >
          <Gauge size={15} />
          本次省流 · 540p / 1 Mbps
        </button>
      )}
    </section>
  )
}
