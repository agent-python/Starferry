import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileImage,
  ImagePlus,
  LoaderCircle,
  NotebookPen,
  Presentation,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react'
import { board, imageCanvas, noteCanvas, type Material, type Tone } from '../client/board'
import { IconButton, Modal, reason, Segments } from './common'
import './board.css'

export const useBoard = () => useSyncExternalStore(board.subscribe, board.snapshot)
function titleOf(item: Material, index: number) {
  return (item.kind === 'photo' ? '图片 ' : '便签 ') + (index + 1)
}
function Enlarge({ page, close }: { page: Material; close: () => void }) {
  return (
    <Modal title="资料预览" wide onClose={close}>
      <div className="material-lightbox">
        <img alt="资料完整内容" src={page.url} />
        <button className="secondary" onClick={close}>
          返回资料页
        </button>
      </div>
    </Modal>
  )
}
function NotePreview({ title, text, tone }: { title: string; text: string; tone: Tone }) {
  const target = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = target.current
    if (!root) return
    try {
      const canvas = noteCanvas(title, text, tone)
      canvas.setAttribute('aria-label', '便签预览')
      root.replaceChildren(canvas)
      return () => {
        canvas.width = canvas.height = 1
        canvas.remove()
      }
    } catch (e) {
      root.textContent = reason(e)
    }
  }, [title, text, tone])
  return <div ref={target} className="board-note-preview" />
}
export function PrepareBoard({ close }: { close: () => void }) {
  const pages = useBoard()
  const [mode, setMode] = useState<'image' | 'note'>(board.draft ? 'note' : 'image')
  const [text, write] = useState(board.draft?.text || ''),
    [title, name] = useState(board.draft?.title || '')
  const [tone, color] = useState<Tone>(board.draft?.tone || 'paper')
  const [unfinished, ask] = useState(false)
  const finish = () => {
    if (text.trim() || title.trim()) ask(true)
    else close()
  }
  useEffect(() => {
    board.draft = text.trim() || title.trim() ? { title, text, tone } : undefined
  }, [title, text, tone])
  const [busy, setBusy] = useState(false),
    [message, notify] = useState('')
  const [zoom, view] = useState<Material>()
  const input = useRef<HTMLInputElement>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const add = async (
    make: (() => Promise<HTMLCanvasElement> | HTMLCanvasElement)[],
    kind: Material['kind'],
    done = false,
  ) => {
    if (busy) return
    setBusy(true)
    notify('')
    try {
      if ((await board.add(make, kind, () => live.current)) && kind === 'note') {
        board.draft = undefined
        write('')
        name('')
        if (done) close()
      }
    } catch (e) {
      if (live.current) notify(reason(e))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  const images = (files: FileList | null) => {
    if (!files?.length) return
    if (files.length + pages.length > 4) return notify('一次最多准备 4 页，请减少所选图片')
    void add(
      Array.from(files, (file) => () => imageCanvas(file)),
      'photo',
    )
  }
  return (
    <Modal wide title="准备资料副屏" icon={<Presentation size={20} />} onClose={finish}>
      <div className="board-editor stack">
        <p className="note">
          把参考图或便签放在另一台设备上，电脑可以继续工作。只共享确认过的资料，不采集桌面。结束共享后清空。
        </p>
        <Segments
          label="添加资料"
          value={mode}
          items={[
            { id: 'image', icon: <FileImage size={16} />, label: '选择图片' },
            { id: 'note', icon: <NotebookPen size={16} />, label: '写便签' },
          ]}
          onChange={(v) => {
            notify('')
            setMode(v)
          }}
        />
        {mode === 'image' ? (
          <>
            <button
              type="button"
              className="material-drop"
              disabled={busy || pages.length >= 4}
              onClick={() => input.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                images(e.dataTransfer.files)
              }}
            >
              {busy ? <LoaderCircle className="spin" /> : <ImagePlus />}
              <strong>
                {pages.length >= 4 ? '资料页已满' : busy ? '正在准备图片…' : '点选或拖入图片'}
              </strong>
              <small>PNG、JPEG　·　单张不超过 32 MiB　·　最多 4 页</small>
            </button>
            <input
              hidden
              type="file"
              accept="image/png,image/jpeg"
              multiple
              aria-label="资料图片"
              ref={input}
              onChange={(e) => {
                images(e.target.files)
                e.target.value = ''
              }}
            />
          </>
        ) : (
          <div className="make-note">
            <div>
              <input
                aria-label="便签标题"
                placeholder="标题，可选"
                maxLength={36}
                value={title}
                onChange={(e) => {
                  name(e.target.value)
                  notify('')
                }}
              />
              <textarea
                aria-label="便签正文"
                placeholder="输入参考资料、提纲或待办事项"
                rows={5}
                value={text}
                maxLength={650}
                onChange={(e) => {
                  write(e.target.value)
                  notify('')
                }}
              />
              <div className="inline">
                <select
                  value={tone}
                  onChange={(e) => color(e.target.value as Tone)}
                  aria-label="便签配色"
                >
                  <option value="paper">暖白</option>
                  <option value="night">深蓝</option>
                  <option value="mint">薄荷</option>
                </select>
                <button
                  className="secondary"
                  disabled={busy || !text.trim() || pages.length >= 4}
                  onClick={() => void add([() => noteCanvas(title, text, tone)], 'note')}
                >
                  添加便签
                </button>
              </div>
            </div>
            <NotePreview tone={tone} title={title} text={text} />
          </div>
        )}
        {message && (
          <div className="error" role="alert">
            {message}
          </div>
        )}
        <div className="board-list-head">
          <strong>已准备 {pages.length} / 4 页</strong>
          {pages.length > 0 && (
            <button
              className="text-btn"
              disabled={busy}
              onClick={() => {
                board.keep([])
                notify('')
              }}
            >
              <Trash2 size={15} />
              清空资料
            </button>
          )}
        </div>
        {pages.length > 0 ? (
          <div className="board-cards">
            {pages.map((m, i) => (
              <div className="board-card" key={m.page.id}>
                <button
                  className="board-zoom"
                  aria-label={'预览' + titleOf(m, i)}
                  onClick={() => view(m)}
                >
                  <img src={m.url} alt="" />
                  <ZoomIn size={16} />
                </button>
                <b>{titleOf(m, i)}</b>
                <div className="inline">
                  <IconButton
                    title={'前移第 ' + (i + 1) + ' 页'}
                    disabled={busy || i === 0}
                    onClick={() => board.move(m.page.id, -1)}
                  >
                    <ArrowLeft size={14} />
                  </IconButton>
                  <IconButton
                    title={'后移第 ' + (i + 1) + ' 页'}
                    disabled={busy || i === pages.length - 1}
                    onClick={() => board.move(m.page.id, 1)}
                  >
                    <ArrowRight size={14} />
                  </IconButton>
                  <IconButton
                    title={'移除第 ' + (i + 1) + ' 页'}
                    disabled={busy}
                    onClick={() => board.keep(pages.filter((v) => v !== m).map((v) => v.page.id))}
                  >
                    <X size={14} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="note">
            准备好后开启共享，让另一台设备申请连接。在申请窗口选择“资料副屏”，勾选要展示的页面。
          </p>
        )}
        <div className="actions">
          <span className="note">电脑不会新增系统显示器</span>
          <button className="primary" disabled={busy} onClick={finish}>
            <Check size={16} />
            完成准备
          </button>
        </div>
      </div>
      {zoom && pages.includes(zoom) && <Enlarge page={zoom} close={() => view(undefined)} />}
      {unfinished && (
        <Modal title="便签尚未添加" onClose={() => ask(false)}>
          <div className="stack">
            <p className="note">
              {pages.length >= 4
                ? '已准备 4 页，请先移除一页再添加便签。'
                : !text.trim()
                  ? '还没有填写正文。'
                  : '刚刚编辑的便签还没有放入资料页。'}{' '}
              放弃后将丢失这张便签。
            </p>
            <div className="actions wrap">
              <button
                className="text-btn danger-text"
                onClick={() => {
                  board.draft = undefined
                  close()
                }}
              >
                放弃便签
              </button>
              <button
                className="secondary"
                onClick={() => {
                  ask(false)
                  setMode('note')
                }}
              >
                继续编辑
              </button>
              {pages.length < 4 && text.trim() && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    ask(false)
                    setMode('note')
                    void add([() => noteCanvas(title, text, tone)], 'note', true)
                  }}
                >
                  添加并完成
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  )
}
export function BoardSelect({
  items,
  picked,
  set,
}: {
  items: readonly Material[]
  picked: string[]
  set: (ids: string[]) => void
}) {
  const [editing, edit] = useState(false)
  const [zoom, view] = useState<Material>()
  return (
    <section className="board-choice" aria-label="选择资料副屏内容">
      <div className="board-list-head">
        <strong>选择允许查看的资料页</strong>
        <button
          className="text-btn"
          onClick={() => {
            set([])
            edit(true)
          }}
        >
          编辑资料
        </button>
      </div>
      {items.length ? (
        <div className="board-cards">
          {items.map((m, i) => {
            const position = picked.indexOf(m.page.id)
            return (
              <div key={m.page.id} className={'board-card' + (position >= 0 ? ' picked' : '')}>
                <button
                  className="board-zoom"
                  aria-label={'放大第 ' + (i + 1) + ' 页'}
                  onClick={() => view(m)}
                >
                  <img alt="" src={m.url} />
                  <ZoomIn size={16} />
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={position >= 0}
                    aria-label={'共享第 ' + (i + 1) + ' 页'}
                    onChange={() =>
                      set(
                        position >= 0
                          ? picked.filter((id) => id !== m.page.id)
                          : [...picked, m.page.id],
                      )
                    }
                  />
                  {titleOf(m, i)}
                  {position >= 0 && <b>{position + 1}</b>}
                </label>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="note">先点“编辑资料”，选择本机图片或编写便签。也可以稍后从首页准备好再连接。</p>
      )}
      <small>按勾选顺序展示。双方均可切页，不能操作本机键鼠或获取电脑声音。</small>
      {editing && <PrepareBoard close={() => edit(false)} />}
      {zoom && items.includes(zoom) && <Enlarge page={zoom} close={() => view(undefined)} />}
    </section>
  )
}
