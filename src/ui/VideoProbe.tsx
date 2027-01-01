import { useState } from 'react'
import { probeVideo, type VideoRow } from '../client/video-probe'
export function VideoProbe() {
  const [busy, set] = useState(false),
    [rows, report] = useState<VideoRow[]>([])
  return (
    <div className="stack">
      <button
        className="secondary"
        disabled={busy}
        onClick={async () => {
          set(true)
          try {
            report(await probeVideo())
          } finally {
            set(false)
          }
        }}
      >
        {busy ? '检测中…' : '检测硬件编解码与高帧率'}
      </button>
      {rows.length > 0 && (
        <>
          <table className="probe-results">
            <thead>
              <tr>
                <th>1080p</th>
                <th>硬编</th>
                <th>硬解</th>
                <th>WebRTC 发送</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <th>{r.name}</th>
                  <td>{r.encoder}</td>
                  <td>{r.decoder}</td>
                  <td>{r.rtc}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            硬编栏按 60、120、144
            帧查询，显示驱动接受的最高请求。硬解只检查格式。“未确认”包括超时和驱动未报告。实际帧率取决于双方硬件、屏幕刷新率和网络。专网兼容画面仍最高
            60 帧。
          </p>
        </>
      )}
    </div>
  )
}
