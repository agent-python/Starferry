import { useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  Gamepad2,
  MonitorCheck,
  MonitorPlay,
  Search,
  SearchX,
  X,
} from 'lucide-react'
import type { LocalInfo } from '../shared/config'
import { links, searchHelp, topics, type FilterTopic, type HelpLink } from '../client/help'
import { PadTest } from './PadTest'
import { SelfTest } from './SelfTest'
import { IconButton } from './common'
import './guide.css'
type Props = {
  info: LocalInfo
  onDemo: () => void
  prefs: (panel: string) => void
  navigate: (tab: 'activity' | 'devices') => void
}
const categories: FilterTopic[] = ['全部', ...topics]
export function Guide({ info, onDemo, prefs, navigate }: Props) {
  const [query, search] = useState('')
  const [topic, select] = useState<FilterTopic>('全部')
  const [tool, show] = useState<'test' | 'pads'>()
  const input = useRef<HTMLInputElement>(null)
  const results = searchHelp(query, topic)
  const close = () => show(undefined)
  function action(key: HelpLink) {
    if (key === 'demo') onDemo()
    else if (key === 'pads' || key === 'test') show(key)
    else if (key === 'devices' || key === 'activity') navigate(key)
    else prefs(key)
  }
  function clear(reset = false) {
    search('')
    if (reset) select('全部')
    input.current?.focus()
  }
  return (
    <div className="page-inner offline-guide">
      <section className="guide-start">
        <div>
          <h2>先在本机试一试</h2>
          <p>无需第二台设备，不会开启真实屏幕共享。</p>
        </div>
        <div>
          <button className="primary" onClick={onDemo}>
            <MonitorPlay size={18} />
            进入体验
          </button>
          <button className="secondary" onClick={() => show('test')}>
            <MonitorCheck size={17} />
            本机自检
          </button>
          <button className="secondary" onClick={() => show('pads')}>
            <Gamepad2 size={18} />
            手柄检测
          </button>
        </div>
      </section>
      <div className="guide-search input-combo">
        <Search size={19} />
        <input
          ref={input}
          maxLength={80}
          aria-label="搜索使用指南"
          placeholder="搜索用法和常见问题，如卡顿、断点续传、手柄"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) clear()
          }}
        />
        {query && (
          <IconButton title="清除搜索" onClick={() => clear()}>
            <X size={16} />
          </IconButton>
        )}
        <small aria-live="polite">{results.length} 条</small>
      </div>
      <div className="guide-categories" role="group" aria-label="指南分类">
        {categories.map((t) => (
          <button key={t} aria-pressed={t === topic} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </div>
      <section className="card help-topics" key={topic + ':' + query}>
        {results.length ? (
          results.map(({ name, body, link, topic: t }) => (
            <details key={name} open={results.length === 1}>
              <summary>
                <span>{name}</span>
                {topic === '全部' && <small>{t}</small>}
                <ChevronDown size={17} />
              </summary>
              <p>{body}</p>
              {link && (
                <button className="text-btn" onClick={() => action(link)}>
                  {links[link]}
                  <ArrowRight size={15} />
                </button>
              )}
            </details>
          ))
        ) : (
          <div className="help-empty">
            <SearchX size={30} />
            <strong>没有找到相关问题</strong>
            <p className="note">换一个关键词，或在全部分类中查看。</p>
            {topic !== '全部' && query.trim() && (
              <button className="secondary" onClick={() => select('全部')}>
                在全部分类中搜索
              </button>
            )}
            <button className="text-btn" onClick={() => clear(true)}>
              查看全部问题
            </button>
          </div>
        )}
      </section>
      {tool === 'test' && <SelfTest info={info} close={close} />}
      {tool === 'pads' && <PadTest close={close} />}
    </div>
  )
}
