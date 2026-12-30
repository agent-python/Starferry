import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { pocketPair } from '../client/pocket'
import type { Destination } from '../shared/config'
import { Modal, Switch, reason, type Notify } from './common'

type Target = Pick<Destination, 'origin' | 'id' | 'fingerprint'>
type RecordState = { device: string; expires: number; use: boolean; request: boolean }
export function usePocketPair(dest: Target, canQuery: boolean, notice: Notify) {
  const device = canQuery ? [dest.origin, dest.id, dest.fingerprint].join(' ') : ''
  const [record, set] = useState<RecordState>()
  const [remove, ask] = useState<'one' | 'all'>()
  const [deleting, busy] = useState(false)
  const [failure, fail] = useState('')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    let active = true
    set(undefined)
    ask(undefined)
    fail('')
    if (!device) return
    void pocketPair('pair-check', dest)
      .then((expires) => {
        if (active) set({ device, expires, use: expires > Date.now(), request: false })
      })
      .catch((e) => {
        if (active) fail(reason(e))
      })
    return () => {
      active = false
    }
  }, [device, refresh])
  useEffect(() => {
    if (!record?.expires) return
    const timer = setInterval(() => {
      if (record.expires <= Date.now()) reload((v) => v + 1)
    }, 15000)
    return () => clearInterval(timer)
  }, [record])
  const state = device && record?.device === device ? record : undefined
  const valid = !!state && state.expires > Date.now()
  const clear = async () => {
    if (!remove || deleting) return
    busy(true)
    try {
      await pocketPair(
        remove === 'all' ? 'pair-clear' : 'pair-forget',
        remove === 'all' ? undefined : dest,
      )
      ask(undefined)
      reload((v) => v + 1)
      notice('已清除本机配对，电脑端可在安全设置中移除记录')
    } catch (e) {
      notice(reason(e))
    } finally {
      busy(false)
    }
  }
  const panel = device ? (
    failure ? (
      <div className="pocket-pair">
        <small>{failure}</small>
        <button className="text-btn" onClick={() => ask('one')}>
          清除本机配对
        </button>
      </div>
    ) : !state ? (
      <small className="note">正在检查本机配对…</small>
    ) : (
      <div className="pocket-pair">
        {valid ? (
          <>
            <div className="row">
              <strong>使用已保存的配对</strong>
              <Switch
                label="使用已保存的配对"
                checked={state.use}
                onChange={(use) => set({ ...state, use })}
              />
            </div>
            <small>
              有效至 {new Date(state.expires).toLocaleDateString()}，每次仍由电脑端确认。
              {state.use ? '若电脑已撤销配对，请关闭后用验证码连接。' : ''}
            </small>
            <button className="text-btn" onClick={() => ask('one')}>
              移除本机配对
            </button>
          </>
        ) : (
          <>
            <div className="row">
              <strong>申请局域网配对</strong>
              <Switch
                label="申请局域网配对"
                checked={state.request}
                onChange={(request) => set({ ...state, request })}
              />
            </div>
            <small>需 Windows 完整版同意，30 天内可免输验证码。每次仍由对方确认。</small>
          </>
        )}
      </div>
    )
  ) : null
  const confirm = remove ? (
    <Modal
      title={remove === 'all' ? '清除手机上的所有配对' : '移除本机配对'}
      onClose={() => {
        if (!deleting) ask(undefined)
      }}
      icon={<ShieldCheck size={18} />}
    >
      <div className="stack">
        <p>
          收藏保留。下次连接{remove === 'all' ? '这些电脑' : '此设备'}
          需使用新邀请或输入验证码。电脑上的记录需在该电脑的安全设置中另行撤销。
        </p>
        <div className="actions">
          <button className="secondary" disabled={deleting} onClick={() => ask(undefined)}>
            取消
          </button>
          <button className="danger" disabled={deleting} onClick={() => void clear()}>
            确认清除配对
          </button>
        </div>
      </div>
    </Modal>
  ) : null
  return {
    panel,
    confirm,
    clearAll: () => ask('all'),
    paired: valid && !!state?.use,
    request: !valid && !!state?.request,
  }
}
