import { useState } from 'react'
import { Check, FolderOpen, Search, Send } from 'lucide-react'
import { REQUEST_FILES, byteSize } from '../shared/protocol'
import type { SessionToolsProps } from './SessionTools'

function Browse({ snap, peer, notice }: SessionToolsProps) {
  const [query, filter] = useState(''),
    [indexes, select] = useState<number[]>([])
  const catalog = snap.catalog!,
    remote = catalog.remote!
  const [folder, open] = useState<string | null>(null),
    [large, sort] = useState(false)
  const matches = remote.items
    .map((item, i) => ({ ...item, i }))
    .filter((entry) => entry.path.toLowerCase().includes(query.trim().toLowerCase()))
  const prefix = folder ?? ''
  const files = matches.filter((v) => v.path.startsWith(prefix))
  const folders =
    folder === null
      ? []
      : [
          ...new Set(
            files
              .map((v) => v.path.slice(prefix.length).split('/'))
              .filter((v) => v.length > 1)
              .map((v) => v[0]),
          ),
        ].sort()
  const items =
    folder === null ? files : files.filter((v) => !v.path.slice(prefix.length).includes('/'))
  if (large) items.sort((a, b) => b.size - a.size)
  const request = () => {
    if (!peer.catalog.ask(remote.id, indexes)) notice('清单已变化或暂时无法申请，请重新选择')
    else select([])
  }
  return (
    <div className="stack catalog-box">
      <div className="list-title">
        <strong>对方共享的文件清单</strong>
        <small>{remote.items.length} 项</small>
      </div>
      {catalog.outgoing ? (
        <>
          <p className="note">已申请 {catalog.outgoing.indexes.length} 项，等待对方同意后逐个接收。</p>
          <button className="secondary" onClick={() => peer.catalog.cancel()}>
            取消申请
          </button>
        </>
      ) : (
        <>
          {remote.items.length > 5 && (
            <div className="input-combo catalog-search">
              <Search size={15} />
              <input
                placeholder="搜索文件名或文件夹"
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
            </div>
          )}
          <div className="inline">
            <button className="text-btn" onClick={() => open(folder === null ? '' : null)}>
              {folder === null ? '按目录查看' : '全部文件'}
            </button>
            <button className="text-btn" onClick={() => sort(!large)}>
              {large ? '恢复顺序' : '大文件优先'}
            </button>
          </div>
          {folder && (
            <button
              className="text-btn"
              style={{ overflowWrap: 'anywhere' }}
              onClick={() =>
                open(
                  folder
                    .split('/')
                    .slice(0, -2)
                    .map((v) => v + '/')
                    .join(''),
                )
              }
            >
              ↑ 返回上级 · {folder}
            </button>
          )}
          <div className="catalog-files">
            {folders.map((name) => (
              <button
                key={name}
                className="text-btn"
                style={{ overflowWrap: 'anywhere' }}
                onClick={() => open(prefix + name + '/')}
              >
                <FolderOpen size={16} /> {name}
              </button>
            ))}
            {items.map(({ i, path, size }) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={indexes.includes(i)}
                  disabled={indexes.length >= REQUEST_FILES && !indexes.includes(i)}
                  onChange={(e) =>
                    select(e.target.checked ? [...indexes, i] : indexes.filter((item) => item !== i))
                  }
                />
                <span>
                  {path}
                  <small>{byteSize(size)}</small>
                </span>
              </label>
            ))}
            {!folders.length && !items.length && <p className="note">没有匹配的文件</p>}
          </div>
          <div className="inline">
            <button
              className="text-btn"
              disabled={!items.length}
              onClick={() =>
                select([...new Set([...indexes, ...items.map((r) => r.i)])].slice(0, REQUEST_FILES))
              }
            >
              {items.length > REQUEST_FILES ? '选前 ' + REQUEST_FILES + ' 项' : '全选匹配项'}
            </button>
            <button className="text-btn push" disabled={!indexes.length} onClick={() => select([])}>
              清空选择
            </button>
          </div>
          <button className="primary" disabled={!indexes.length} onClick={request}>
            <Send size={15} />
            申请接收 {indexes.length} 项
          </button>
        </>
      )}
    </div>
  )
}
export function CatalogPanel(props: SessionToolsProps) {
  const { peer, snap } = props
  const { local, remote, incoming } = snap.catalog || {}
  return (
    <>
      {local && (
        <div className="stack catalog-box">
          <div className="inline">
            <FolderOpen size={17} />
            <strong>本机已列出 {local.items.length} 项</strong>
            <button className="text-btn push" onClick={() => peer.catalog.withdraw()}>
              撤回清单
            </button>
          </div>
          {incoming ? (
            <>
              <p className="note">对方申请下列文件。核对后点确认发送，按顺序逐个传输。</p>
              <ol className="catalog-files">
                {incoming.indexes.map((i) => (
                  <li key={i}>
                    <span>
                      {local.items[i].path}
                      <small>{byteSize(local.items[i].size)}</small>
                    </span>
                  </li>
                ))}
              </ol>
              <div className="inline">
                <button className="secondary" onClick={() => peer.catalog.answer(incoming.req, false)}>
                  拒绝申请
                </button>
                <button
                  className="primary push"
                  onClick={() => peer.catalog.answer(incoming.req, true)}
                >
                  <Check size={16} />
                  确认发送 {incoming.indexes.length} 项
                </button>
              </div>
            </>
          ) : (
            <details>
              <summary>查看本机清单</summary>
              <ol className="catalog-files">
                {local.items.map((item, i) => (
                  <li key={i}>
                    <span>
                      {item.path}
                      <small>{byteSize(item.size)}</small>
                    </span>
                  </li>
                ))}
              </ol>
              <p className="note">撤回清单不影响已同意发送的文件，可在传输队列中取消。</p>
            </details>
          )}
        </div>
      )}
      {remote && <Browse {...props} key={remote.id} />}
    </>
  )
}
