import { useState, useSyncExternalStore } from 'react'
import { FolderDown, Files } from 'lucide-react'
import { byteSize } from '../shared/protocol'
import { groupNames, permitGroup, sameOffer } from '../shared/receive'
import { pocket } from '../client/pocket'
import { inbox, inboxBytes, inboxCount } from '../client/inbox'
import type { Row, Transfers } from '../client/transfer'
import { Modal, Switch, Field } from './common'
import './group-receive.css'

type Props = { rows: Row[]; ok: boolean; files: Transfers; resumeFiles: boolean }
const available = (r: Row) => r.phase === 'offered' && !r.outgoing
export function GroupReceive({ rows, ok, files, resumeFiles }: Props) {
  const [snapshot, show] = useState<Row[]>()
  const candidates = rows.filter(available)
  return (
    <>
      {candidates.length >= 2 && (
        <button
          className="secondary full"
          disabled={!ok || !candidates.some((r) => permitGroup(r.name))}
          onClick={() => show(candidates.slice().reverse())}
        >
          <Files size={16} />
          批量接收 · {candidates.length} 项待选
        </button>
      )}
      {snapshot && (
        <Review
          rows={rows}
          ok={ok}
          files={files}
          resumeFiles={resumeFiles}
          offered={snapshot}
          close={() => show(undefined)}
        />
      )}
    </>
  )
}
function Review({
  rows,
  ok,
  files,
  resumeFiles,
  offered,
  close,
}: Props & { offered: Row[]; close: () => void }) {
  const [selected, check] = useState<string[]>([])
  const [resume, toggle] = useState(resumeFiles)
  const [busy, waiting] = useState(false)
  const [failed, fail] = useState(false)
  const cache = useSyncExternalStore(inbox.subscribe, inbox.snapshot)
  const alive = (item: Row) => rows.some((row) => available(row) && sameOffer(item, row))
  const eligible = offered.filter((row) => (busy || alive(row)) && permitGroup(row.name))
  const accepted = eligible.filter((row) => selected.includes(row.id))
  const total = accepted.reduce((sum, f) => sum + f.size, 0)
  const names = groupNames(accepted)
  const count = accepted.length
  const full =
    !busy &&
    !window.star &&
    (cache.bytes + total > inboxBytes || cache.files.length + cache.pending + count > inboxCount)
  const stale = selected.length !== accepted.length
  const unavailable = !ok || busy || !count || full || stale
  function change(ids: string[]) {
    fail(false)
    check(ids)
  }
  async function receive() {
    if (unavailable) return
    waiting(true)
    fail(false)
    try {
      if (await files.acceptGroup(accepted, resume)) close()
      else fail(true)
    } finally {
      waiting(false)
    }
  }
  return (
    <Modal
      title="批量接收"
      icon={<FolderDown size={20} />}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="stack group-receive">
        <p className="note">
          {window.star
            ? '将在所选位置新建接收文件夹，同名文件自动编号。'
            : pocket
              ? '所选文件将暂存在手机的应用私有缓存，校验后可逐一另存。'
              : '文件将暂存在本页，关闭或刷新页面后会清空。请及时保存到设备。'}
        </p>
        <div className="list-title">
          <strong>
            已选 {count} 项 · {byteSize(total)}
          </strong>
          {selected.length ? (
            <button className="text-btn" disabled={busy} onClick={() => change([])}>
              清空选择
            </button>
          ) : (
            <button
              className="text-btn"
              disabled={busy || !ok || !eligible.length}
              onClick={() => change(eligible.slice(0, 4).map((f) => f.id))}
            >
              全选可接收项
            </button>
          )}
        </div>
        <div className="receive-list">
          {offered.map((file) => {
            const allowed = permitGroup(file.name)
            const live = alive(file)
            const index = accepted.findIndex((f) => f.id === file.id)
            const picked = selected.includes(file.id)
            const shown = index >= 0 && names[index] !== file.name ? names[index] : undefined
            return (
              <label key={file.id}>
                <input
                  type="checkbox"
                  aria-label={'接收 ' + file.name}
                  checked={picked}
                  disabled={busy || !ok || !allowed || !live || (!picked && count >= 4)}
                  onChange={(e) =>
                    change(
                      e.target.checked ? [...selected, file.id] : selected.filter((v) => v !== file.id),
                    )
                  }
                />
                <span>
                  <b>{file.name}</b>
                  <small>
                    {byteSize(file.size)}
                    {shown ? ' · 保存为 ' + shown : ''}
                  </small>
                  {!allowed ? (
                    <small className="danger-text">可能含程序或配置，请回到队列单独核对</small>
                  ) : !live && !busy ? (
                    <small>此项已不再等待接收</small>
                  ) : null}
                </span>
              </label>
            )
          })}
        </div>
        {window.star && resumeFiles && offered.some((f) => f.sample) && (
          <Field label="使用已有断点" hint="匹配时从中断处继续，完成后校验完整文件。">
            <Switch checked={resume} label="使用已有断点" disabled={busy} onChange={toggle} />
          </Field>
        )}
        {!window.star && (
          <small className="note">
            暂存可用 {byteSize(Math.max(0, inboxBytes - cache.bytes))} · 剩余{' '}
            {Math.max(0, inboxCount - cache.files.length - cache.pending)} 项
          </small>
        )}
        {full && (
          <small className="error" role="alert">
            暂存空间不足，请减少所选文件或先清理暂存。
          </small>
        )}
        {!busy && (stale || !ok || failed) && (
          <small className="error" role="alert">
            {stale
              ? '所选文件已变化，请重新选择。'
              : !ok
                ? '连接已暂停或文件权限已关闭。'
                : '尚未开始接收，可重新选择或返回队列。'}
          </small>
        )}
        <small className="note">请核实来源。每批最多 4 项，新到的文件需另选。</small>
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={close}>
            返回队列
          </button>
          <button className="primary" disabled={unavailable} onClick={() => void receive()}>
            {busy ? '正在准备…' : window.star ? '选择目录并接收' : '确认暂存'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
