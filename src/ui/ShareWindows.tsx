import { useState } from 'react'
import { AppWindow, RefreshCw, Search, X } from 'lucide-react'
import type { Display } from '../shared/protocol'
import { IconButton } from './common'
import './window-list.css'

type Props = { items: Display[]; picked: string[]; set: (ids: string[]) => void; refresh: () => void }
export function ShareWindows({ items, picked, set, refresh }: Props) {
  const [query, filter] = useState('')
  const visible = items.filter((d) => d.name.toLowerCase().includes(query.trim().toLowerCase()))
  const toggle = (id: string) => {
    if (picked.includes(id)) set(picked.filter((value) => value !== id))
    else if (picked.length < 4) set([...picked, id])
  }
  return (
    <section className="share-windows" aria-label="选择共享窗口">
      <div className="inline">
        <strong>勾选要共享的窗口</strong>
        <small className="push">{picked.length} / 4</small>
        <IconButton
          title="重新获取窗口"
          onClick={() => {
            filter('')
            refresh()
          }}
        >
          <RefreshCw size={15} />
        </IconButton>
      </div>
      {items.length > 5 && (
        <div className="input-combo">
          <Search size={15} />
          <input
            type="search"
            placeholder="搜索本机窗口"
            maxLength={120}
            aria-label="搜索本机窗口"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        </div>
      )}
      <div className="window-options">
        {visible.map((d) => {
          const chosen = picked.includes(d.id)
          return (
            <label key={d.id} className={'app-choice' + (chosen ? ' chosen' : '')}>
              <input
                type="checkbox"
                aria-label={d.name}
                checked={chosen}
                disabled={!chosen && picked.length >= 4}
                onChange={() => toggle(d.id)}
              />
              <AppWindow size={17} />
              <span title={d.name} dir="auto">
                {d.name}
              </span>
              {chosen && <b>{picked.indexOf(d.id) + 1}</b>}
            </label>
          )
        })}
        {!visible.length && (
          <p className="note">{items.length ? '没有匹配的窗口' : '请先打开要共享的应用，再刷新列表'}</p>
        )}
      </div>
      {!!picked.length && (
        <div className="window-tags">
          {picked.map((id, i) => {
            const name = items.find((d) => d.id === id)?.name
            return (
              <button
                type="button"
                title={name}
                aria-label={'取消共享 ' + name}
                key={id}
                onClick={() => toggle(id)}
              >
                <b>{i + 1}</b>
                <span>{name}</span>
                <X size={12} />
              </button>
            )
          })}
        </div>
      )}
      <small>先显示第一个窗口。对方可按编号切换，窗口内的标题和内容仍然可见。刷新会清空选择。</small>
    </section>
  )
}
