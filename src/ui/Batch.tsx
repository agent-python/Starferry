import { useEffect, useRef, useState } from 'react'
import { Archive, FolderOpen, LoaderCircle, TriangleAlert } from 'lucide-react'
import {
  batchTitle,
  bundle,
  droppedFiles,
  selection,
  sensitivePath,
  type SelectedFile,
} from '../client/bundle'
import { CATALOG_LIMIT, byteSize } from '../shared/protocol'
import type { RemotePeer } from '../client/peer'
import { Field, Modal, Progress, Switch, reason, type Notify } from './common'

type Review = { items: SelectedFile[]; sensitive: SelectedFile[]; folder: boolean }
export function useBatch(peer: RemotePeer, enabled: boolean, notice: Notify) {
  const op = useRef<AbortController | undefined>(undefined)
  const [reading, setReading] = useState(false)
  const [review, setReview] = useState<Review>()
  const [include, allowSensitive] = useState(false)
  const [fraction, setFraction] = useState<number>()
  const packing = fraction !== undefined
  const reset = () => {
    op.current?.abort()
    op.current = undefined
    setReview(undefined)
    setFraction(undefined)
    setReading(false)
    allowSensitive(false)
  }
  useEffect(() => () => op.current?.abort(), [peer])
  useEffect(() => {
    if (!enabled) reset()
  }, [enabled])
  const check = (items: SelectedFile[]) => {
    reset()
    if (!enabled) return
    if (!items.length) {
      notice('没有找到文件，空文件夹不会发送')
      return
    }
    const sensitive = items.filter(sensitivePath)
    const folder = items.some((item) => item.path.includes('/'))
    if (items.length === 1 && !folder && !sensitive.length) {
      void peer.files.offer(items[0].file)
      return
    }
    setReview({ items, sensitive, folder })
  }
  const pick = (files: File[]) => {
    if (files.length) check(selection(files))
  }
  const drop = async (data: DataTransfer) => {
    if (!enabled || reading || packing || review) return
    const token = new AbortController()
    op.current = token
    setReading(true)
    try {
      const items = await droppedFiles(data, token.signal)
      if (!token.signal.aborted) check(items)
    } catch (e) {
      if (!token.signal.aborted) {
        reset()
        notice(reason(e))
      }
    }
  }
  const selected =
    review && (include ? review.items : review.items.filter((item) => !sensitivePath(item)))
  const total = selected?.reduce((sum, item) => sum + item.file.size, 0) || 0
  function list() {
    if (!selected || !enabled || packing) return
    try {
      peer.catalog.publish(selected)
      reset()
      notice('已共享清单，收到申请后请核对文件再发送')
    } catch (e) {
      notice(reason(e))
    }
  }
  const send = async (zip: boolean) => {
    if (!enabled || !selected?.length || packing) return
    if (!zip) {
      void peer.files.offerAll(selected.map((item) => item.file))
      reset()
      return
    }
    const token = new AbortController()
    op.current = token
    setFraction(0)
    try {
      const file = await bundle(selected, token.signal, setFraction)
      if (!token.signal.aborted) {
        void peer.files.offer(file)
        reset()
      }
    } catch (e) {
      if (!token.signal.aborted) {
        setFraction(undefined)
        notice('打包未完成，请检查文件和本机可用空间。' + reason(e))
      }
    }
  }
  const modal = reading ? (
    <Modal title="正在读取目录" onClose={reset}>
      <div className="stack">
        <p className="note">
          <LoaderCircle size={16} className="spin" /> 正在整理所选目录中的文件…
        </p>
        <button className="secondary" onClick={reset}>
          取消
        </button>
      </div>
    </Modal>
  ) : review && selected ? (
    <Modal
      title={packing ? '正在打包' : review.folder ? '发送文件夹' : '批量发送'}
      icon={<FolderOpen size={21} />}
      onClose={reset}
    >
      <div className="stack batch-review">
        <div className="list-title">
          <strong>准备发送 {selected.length} 项</strong>
          <span>{byteSize(total)}</span>
        </div>
        {packing ? (
          <>
            <Progress value={fraction} />
            <p className="note">正在生成 ZIP · {Math.floor(fraction * 100)}%</p>
          </>
        ) : (
          <>
            {review.sensitive.length > 0 && (
              <div className="batch-sensitive">
                <div className="warning">
                  <TriangleAlert size={16} /> 检测到 {review.sensitive.length}{' '}
                  个可能包含凭证或配置的文件。
                  {include ? '这些文件将一起发送。' : '已从本次选择中排除。'}
                </div>
                <details>
                  <summary>核对文件名</summary>
                  <ol>
                    {review.sensitive.map((entry, i) => (
                      <li key={i}>{entry.path}</li>
                    ))}
                  </ol>
                </details>
                <Field label="仍然包含这些文件">
                  <Switch checked={include} label="包含敏感文件" onChange={allowSensitive} />
                </Field>
              </div>
            )}
            <ol>
              {selected.slice(0, 60).map((item, i) => (
                <li key={i}>
                  <span>{item.path}</span>
                  <small>{byteSize(item.file.size)}</small>
                </li>
              ))}
              {selected.length > 60 && <li>另有 {selected.length - 60} 项</li>}
            </ol>
            <p className="note">
              {review.folder
                ? '保留文件层级，忽略空文件夹。'
                : '分开发送时自动排队，最多同时发出 4 项。'}
              合成 ZIP 时会在本机暂存一份未压缩的归档，接收方确认一次即可。
              {selected.length > 0 && (
                <>
                  文件名为 <strong>{batchTitle(selected)}</strong>。
                </>
              )}
            </p>
            {peer.snapshot().info.route !== 'demo' &&
              !include &&
              selected.length > 0 &&
              selected.length <= CATALOG_LIMIT && (
                <div className="catalog-offer">
                  <button className="secondary" onClick={list}>
                    <FolderOpen size={16} />
                    仅共享文件清单
                  </button>
                  <p className="note">
                    对方能看到上方所选文件的相对路径和大小。收到申请后，由你确认发送。新的清单会取代上一次共享。
                  </p>
                </div>
              )}
          </>
        )}
        <div className="actions">
          <button className="secondary" onClick={reset}>
            {packing ? '取消打包' : '取消'}
          </button>
          {!packing && !review.folder && (
            <button className="secondary" disabled={!selected.length} onClick={() => void send(false)}>
              逐个发送
            </button>
          )}
          {!packing && (
            <button className="primary" disabled={!selected.length} onClick={() => void send(true)}>
              <Archive size={16} />
              合成 ZIP 发送
            </button>
          )}
        </div>
      </div>
    </Modal>
  ) : null
  return { pick, drop, modal }
}
