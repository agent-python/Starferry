import { SlidersHorizontal } from 'lucide-react'
import type { DeviceProfile } from '../shared/config'
import { codec, type Codec } from '../shared/protocol'
import { Field, Modes, Switch } from './common'
import { QualityPanel } from './Preferences'
import { Playout } from './Playout'
import './device-profile.css'

export function ProfileSummary({ value }: { value: DeviceProfile }) {
  return (
    <div className="profile-summary">
      <SlidersHorizontal size={16} />
      <span>
        独立设置 · {value.quality.height}p · {value.quality.fps} FPS · {value.quality.mbps} Mbps
      </span>
    </div>
  )
}
export function ProfileEditor({
  value,
  change,
}: {
  value: DeviceProfile
  change: (v: DeviceProfile) => void
}) {
  const set = (patch: Partial<DeviceProfile>) => change({ ...value, ...patch })
  return (
    <div className="stack profile-editor">
      <h4>默认连接方式</h4>
      <Modes value={value.mode} onChange={(mode) => set({ mode })} />
      <p className="note">可在每次申请前更改。权限由被控端当次批准。</p>
      <details>
        <summary>画质与输入偏好</summary>
        <div className="stack">
          <QualityPanel value={value.quality} onChange={(quality) => set({ quality })} />
          <Playout value={value.playout} change={(playout) => set({ playout })} />
          <Field label="偏好视频编码">
            <select
              aria-label="偏好视频编码"
              value={value.codec}
              onChange={(e) => set({ codec: e.target.value as Codec })}
            >
              {codec.options.map((k) => (
                <option value={k} key={k}>
                  {k === 'auto' ? '自动协商' : k}
                </option>
              ))}
            </select>
          </Field>
          <Field label="画面适配">
            <select
              aria-label="画面适配"
              value={value.fit}
              onChange={(e) => set({ fit: e.target.value as DeviceProfile['fit'] })}
            >
              <option value="contain">完整显示</option>
              <option value="cover">铺满窗口</option>
              <option value="native">原始尺寸</option>
            </select>
          </Field>
          <Field label="弱网保护">
            <Switch
              label="弱网保护"
              checked={value.protectVideo}
              onChange={(protectVideo) => set({ protectVideo })}
            />
          </Field>
          <Field label="播放远端声音" hint="仍需远端允许共享相应声音">
            <Switch
              label="播放远端声音"
              checked={value.computerSound}
              onChange={(computerSound) => set({ computerSound })}
            />
          </Field>
          <div className="range-line">
            <Field label="指针速度">
              <strong>{Math.round(value.cursorSpeed * 100)}%</strong>
            </Field>
            <input
              type="range"
              aria-label="指针速度"
              min={0.2}
              max={3}
              step={0.05}
              value={value.cursorSpeed}
              onChange={(e) => set({ cursorSpeed: Number(e.target.value) })}
            />
          </div>
        </div>
      </details>
      <ProfileSummary value={value} />
    </div>
  )
}
