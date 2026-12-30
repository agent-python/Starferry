import { useEffect, useRef, useState } from 'react'
import {
  BadgeCheck,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  Download,
  FileCheck2,
  MessagesSquare,
  MonitorCheck,
  MonitorPlay,
  Network,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react'
import { blankCheck, verifyLocal, type CheckState } from '../client/self-test'
import type { LocalInfo } from '../shared/config'
import { objectDownload } from '../client/transfer'
import { Modal, Progress } from './common'

export function SelfTest({ info, close }: { info: LocalInfo; close: () => void }) {
  const [data, setData] = useState<CheckState>()
  const video = useRef<HTMLVideoElement>(null)
  const cleanup = useRef<(() => void) | undefined>(undefined)
  const running = data?.state === 'running',
    passed = data?.state === 'passed',
    failed = data?.state === 'failed'
  const link = info.settings.network.address
  const adapter = info.interfaces.some((v) => !link || v.address === link)
  function stop() {
    cleanup.current?.()
    cleanup.current = undefined
    setData(undefined)
  }
  function run() {
    stop()
    if (!video.current) return
    setData(blankCheck())
    cleanup.current = verifyLocal(info.settings, video.current, setData)
  }
  useEffect(() => () => cleanup.current?.(), [])
  const save = () => {
    if (!data || running) return
    const {
      state,
      elapsed,
      connected,
      video,
      echo,
      transfer,
      width,
      height,
      frames,
      fps,
      codec,
      bytes,
    } = data
    const health = {
      test: 'local-loopback',
      time: new Date(),
      version: info.version,
      adapter,
      inputHelper: info.inputSupported,
      state,
      elapsed,
      connected,
      video,
      echo,
      transfer,
      width,
      height,
      frames,
      fps,
      codec,
      bytes,
    }
    objectDownload(
      new Blob([JSON.stringify(health, null, 2)], { type: 'application/json' }),
      '星渡本机自检-' + Date.now() + '.json',
    )
  }
  const results = [
    { icon: Network, label: '本机 WebRTC', ok: data?.connected, detail: '连接已建立' },
    { icon: MonitorPlay, label: '画面编解码', ok: data?.video, detail: data?.codec || '可以播放' },
    { icon: MessagesSquare, label: '消息往返', ok: data?.echo, detail: '收到回信' },
    { icon: FileCheck2, label: '文件校验', ok: data?.transfer, detail: 'SHA-256 一致' },
  ]
  return (
    <Modal title="本机自检" icon={<MonitorCheck size={22} />} onClose={close} wide>
      <div className="stack self-check">
        <p className="note">
          使用模拟画面和内存中的 64 KiB
          测试文件。不会开启共享、采集真实屏幕和麦克风，也不会向桌面发送按键。
        </p>
        <div className="check-live">
          <div className="check-preview">
            <video ref={video} muted playsInline autoPlay hidden={!running} />
            {!running && (
              <div>
                {passed ? (
                  <BadgeCheck size={36} />
                ) : failed ? (
                  <CircleAlert size={36} />
                ) : (
                  <MonitorPlay size={36} />
                )}
                <strong>{passed ? '本机回环通过' : failed ? '部分检查未完成' : '准备就绪'}</strong>
                <small>
                  {passed
                    ? data.width + ' × ' + data.height + ' · ' + data.frames + ' 帧'
                    : '模拟 720p 串流'}
                </small>
              </div>
            )}
          </div>
          <div className="check-items">
            {results.map((item) => (
              <div key={item.label} data-status={item.ok ? 'ok' : failed ? 'fail' : 'wait'}>
                <item.icon size={16} />
                <span>{item.label}</span>
                <small>
                  {item.ok ? item.detail : running ? '检测中' : failed ? '未完成' : '待检查'}
                </small>
                {item.ok ? (
                  <CheckCircle2 size={15} />
                ) : failed ? (
                  <CircleAlert size={15} />
                ) : (
                  <CircleDashed size={15} className={running ? 'spin' : ''} />
                )}
              </div>
            ))}
          </div>
        </div>
        {running && <Progress value={Math.min(0.95, data.elapsed / 4700)} />}
        {data && (
          <p role="status" className={failed ? 'error' : 'note'}>
            {failed
              ? data.message
              : passed
                ? '耗时 ' +
                  (data.elapsed / 1000).toFixed(1) +
                  ' 秒。实际连接还受另一台设备、网络和系统权限影响。'
                : '检测中 · ' + (data.elapsed / 1000).toFixed(1) + ' 秒'}
          </p>
        )}
        <div className="check-extra">
          <span>局域网网卡</span>
          <strong>{adapter ? '有可用地址' : '请检查网卡设置'}</strong>
          <span>键鼠组件</span>
          <strong>{info.inputSupported ? '已找到' : '仅观看'}</strong>
        </div>
        <div className="actions">
          {data && !running && (
            <button className="secondary" onClick={save}>
              <Download size={16} />
              导出自检结果
            </button>
          )}
          {running ? (
            <button className="secondary" onClick={stop}>
              <Square size={15} />
              停止检测
            </button>
          ) : (
            <button className="primary" onClick={run}>
              {data ? <RotateCcw size={16} /> : <Play size={16} />}
              {data ? '重新检测' : '开始检测'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
