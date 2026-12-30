import { useState, useSyncExternalStore } from 'react'
import { Archive, ChevronRight, Download, Trash2 } from 'lucide-react'
import { inbox, inboxBytes, inboxCount } from '../client/inbox'
import { download } from '../client/transfer'
import { pocket, pocketExport } from '../client/pocket'
import { privateItem } from '../client/pocket-inbox'
import { byteSize } from '../shared/protocol'
import { riskyFile } from '../shared/files'
import { Modal, Progress, copy, type Notify } from './common'
import './inbox.css'

const useInbox = () => useSyncExternalStore(inbox.subscribe, inbox.snapshot)
export function InboxSave({ url }: { url: string }) {
  const file = useInbox().files.find((f) => f.url === url)
  const saving = useSyncExternalStore(pocketExport.subscribe, pocketExport.snapshot)
  if (!file) return <small className="push">暂存已移除</small>
  if (saving && url === privateItem + saving.key) {
    return (
      <div className="inline push">
        <small role="status">
          {saving.position
            ? '正在保存 ' + Math.min(99, Math.floor((saving.position * 100) / saving.size)) + '%'
            : '等待保存'}
        </small>
        <button type="button" className="text-btn" onClick={pocketExport.cancel}>
          取消保存
        </button>
      </div>
    )
  }
  return (
    <button
      type="button"
      className="primary push"
      disabled={!!saving}
      onClick={() => {
        if (!inbox.holds(file.url)) return
        void download(file.url, file.name).then((ok) => {
          if (ok && inbox.holds(file.url)) inbox.mark(file.url)
        })
      }}
    >
      <Download size={15} />
      {file.downloaded ? '再次保存' : '保存到设备'}
    </button>
  )
}
export function WebInbox({ notice }: { notice: Notify }) {
  const { bytes, pending, files } = useInbox()
  const saving = useSyncExternalStore(pocketExport.subscribe, pocketExport.snapshot)
  const label = pocket ? '手机暂存' : '网页暂存'
  const [open, show] = useState(false)
  const [removing, confirm] = useState<string[]>([])
  const dismiss = () => {
    show(false)
    confirm([])
  }
  if (window.star || (!open && !files.length && !pending)) return null
  const removingFiles = files.filter((f) => removing.includes(f.url))
  const neverSaved = removingFiles.filter((f) => !f.downloaded).length
  const unsaved = files.filter((f) => !f.downloaded).length
  const remove = () => {
    if (saving) return
    // Only discard the items present at confirmation time, even if more files arrive.
    for (const file of removingFiles) inbox.remove(file.url)
    confirm([])
    if (!inbox.snapshot().files.length && !inbox.snapshot().pending) dismiss()
  }
  return (
    <>
      <button type="button" className="web-inbox" onClick={() => show(true)}>
        <Archive size={20} />
        <span>
          <b>
            {label} · {files.length} 个文件
          </b>
          <small>
            {unsaved ? unsaved + ' 个待保存 · ' : ''}
            {pending ? pending + ' 个接收中 · ' : ''}已占用 {byteSize(bytes)}
          </small>
        </span>
        <strong>管理暂存</strong>
        <ChevronRight size={15} />
      </button>
      {open && (
        <Modal
          title={removingFiles.length ? '移除暂存文件' : pocket ? '手机暂存' : '本页暂存'}
          icon={<Archive size={21} />}
          wide
          onClose={removingFiles.length ? () => confirm([]) : dismiss}
        >
          {removingFiles.length ? (
            <div className="stack">
              <p className="inbox-filename">
                即将移除
                {removingFiles.length === 1
                  ? '“' + removingFiles[0].name + '”'
                  : '选中的 ' + removingFiles.length + ' 个文件'}
                ，移除后无法从暂存恢复。
              </p>
              <p className="note">
                {neverSaved ? '其中 ' + neverSaved + ' 个文件还没有点过保存。' : ''}
                请先确认需要的文件已成功另存到设备。
              </p>
              <div className="actions">
                <button type="button" className="secondary" onClick={() => confirm([])}>
                  取消
                </button>
                <button type="button" className="danger" disabled={!!saving} onClick={remove}>
                  确认移除
                </button>
              </div>
            </div>
          ) : (
            <div className="stack inbox-list">
              <div className="inbox-summary">
                <div className="inline wrap">
                  <strong>
                    {byteSize(bytes)} / {byteSize(inboxBytes)}
                  </strong>
                  <small className="push">
                    {files.length + pending} / {inboxCount} 项
                  </small>
                </div>
                <Progress value={bytes / inboxBytes} />
                {pending > 0 && <small>含 {pending} 个接收中文件的预留空间</small>}
                <p className="note">
                  {pocket
                    ? '断开后仍可保存。应用退出或系统回收缓存时文件会被清除，请尽快另存。'
                    : '断开会话后仍可保存。刷新、离开或关闭本页会清空暂存。点保存后请在浏览器下载列表中确认结果。'}
                </p>
              </div>
              {!!files.length && (
                <div className="inline wrap">
                  <h4>已校验文件</h4>
                  <button
                    type="button"
                    className="text-btn push"
                    disabled={!!saving}
                    onClick={() => confirm(files.map((f) => f.url))}
                  >
                    <Trash2 size={15} />
                    清空暂存
                  </button>
                </div>
              )}
              {files.map((file) => (
                <article className="inbox-item" key={file.url}>
                  <strong className="inbox-filename" dir="auto">
                    {file.name}
                  </strong>
                  <div className="inline wrap">
                    <small>
                      {byteSize(file.size)} · {new Date(file.at).toLocaleTimeString()}
                    </small>
                    <button
                      type="button"
                      className="text-btn push"
                      onClick={() => copy(file.hash, notice, '文件 SHA-256 已复制')}
                    >
                      复制 SHA-256
                    </button>
                  </div>
                  {riskyFile(file.name) && (
                    <p className="warning">此文件可能执行程序，请先确认来源。</p>
                  )}
                  <div className="inline wrap">
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!saving}
                      onClick={() => confirm([file.url])}
                    >
                      移除
                    </button>
                    <InboxSave url={file.url} />
                  </div>
                </article>
              ))}
              {!files.length && (
                <p className="note centered">
                  {pending ? '接收并校验完成后即可保存。' : '暂存已清空。'}
                </p>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  )
}
