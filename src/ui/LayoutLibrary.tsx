import { useRef, useState } from 'react'
import { ArrowLeft, Check, Download, Gamepad2, Keyboard, Search, Trash2, Upload } from 'lucide-react'
import { gameButtons, importLayout, keyNames, templates, type Layout } from '../client/layouts'
import {
  backupLayouts,
  libraryLimit,
  libraryMaxBytes,
  mergeLibrary,
  parseBackup,
  type storedLayouts,
} from '../client/layout-library'
import { objectDownload } from '../client/transfer'
import { IconButton, Modal, Segments, reason, type Notify } from './common'
import './library.css'

type Props = { close: () => void; apply: (value: Layout) => void; notice: Notify }
function Mappings({ item }: { item: Layout }) {
  return (
    <div className="layout-detail">
      <div className="layout-title">
        <strong>{item.name}</strong>
        <small>{item.buttons.length} 个按键</small>
      </div>
      <div className="mini-pad" role="img" aria-label="布局位置示意">
        {item.stick && (
          <i
            className="mini-stick"
            style={{ left: item.sticks.left.x * 100 + '%', top: item.sticks.left.y * 100 + '%' }}
          >
            方向
          </i>
        )}
        {item.sticks.look && (
          <i
            className="mini-stick"
            style={{ left: item.sticks.right.x * 100 + '%', top: item.sticks.right.y * 100 + '%' }}
          >
            视角
          </i>
        )}
        {item.buttons.map((b, i) => (
          <i key={b.id} style={{ left: b.x * 100 + '%', top: b.y * 100 + '%' }}>
            {i + 1}
          </i>
        ))}
      </div>
      <div className="map-list">
        {item.buttons.map((b, i) => (
          <div key={b.id}>
            <b>{i + 1}</b>
            <span>{b.label || keyNames[b.keys[0]]}</span>
            <span>
              {b.keys.map((k) => keyNames[k]).join(b.action === 'sequence' ? ' → ' : ' + ')}
              {b.action === 'sequence' && (
                <small>
                  每步按住 {b.holdMs ?? 70} ms · 间隔 {b.gapMs ?? 50} ms
                </small>
              )}
            </span>
          </div>
        ))}
      </div>
      <details>
        <summary>实体手柄与摇杆设置</summary>
        <p className="note">
          移动 {item.sticks.movement === 'wasd' ? 'WASD' : '方向键'} · 死区{' '}
          {Math.round(item.sticks.deadZone * 100)}% · 转向 {item.sticks.sensitivity.toFixed(1)}×{' '}
          {item.sticks.invertY ? '· 反转上下' : ''}
        </p>
        <div className="map-list physical-map">
          {item.physical.map((code, i) => (
            <div key={i}>
              <span>{gameButtons[i]}</span>
              <span>{keyNames[code] || '未映射'}</span>
            </div>
          ))}
        </div>
      </details>
    </div>
  )
}
export function PasteLayout({ close, apply, notice }: Props) {
  const [code, setCode] = useState('')
  const [pick, choose] = useState<Layout>()
  return (
    <Modal title="导入按键方案" wide={!!pick} onClose={close}>
      {pick ? (
        <div className="stack library">
          <p className="note">请核对每个按钮实际会发送的按键。载入后先进入编辑状态。</p>
          <Mappings item={pick} />
          <div className="actions">
            <button className="secondary" onClick={() => choose(undefined)}>
              返回
            </button>
            <button className="primary" onClick={() => apply(pick)}>
              载入编辑
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            rows={5}
            placeholder="粘贴 SF1 分享码"
            maxLength={24000}
          />
          <button
            className="primary"
            disabled={!code.trim()}
            onClick={() => {
              try {
                choose(importLayout(code.trim()))
              } catch {
                notice('无法识别此分享码')
              }
            }}
          >
            预览方案
          </button>
        </div>
      )}
    </Modal>
  )
}

type Mode = 'all' | 'built' | 'local'
type LibraryProps = Props & {
  custom: ReturnType<typeof storedLayouts>
  commit: (items: Layout[]) => boolean
}
export function LayoutLibrary({ close, apply, notice, custom, commit }: LibraryProps) {
  const [mode, change] = useState<Mode>(custom.length ? 'local' : 'all')
  const [search, type] = useState('')
  const [chosen, view] = useState<Layout>()
  const [deleting, remove] = useState<Layout>()
  const [incoming, review] = useState<ReturnType<typeof mergeLibrary>>()
  const input = useRef<HTMLInputElement>(null)
  const visible = (
    mode === 'built' ? templates : mode === 'local' ? custom : [...custom, ...templates]
  ).filter((l) =>
    [l.name, ...l.buttons.map((b) => b.label)]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  function exportAll() {
    try {
      const text = backupLayouts(custom)
      objectDownload(
        new Blob([text], { type: 'application/json' }),
        '星渡按键方案-' + new Date().toISOString().slice(0, 10) + '.json',
      )
    } catch (e) {
      notice(reason(e))
    }
  }
  async function read(file?: File) {
    if (!file) return
    try {
      if (file.size > libraryMaxBytes) throw Error('按键方案备份请限制在 1 MiB 内')
      const plan = mergeLibrary(custom, parseBackup(await file.text()))
      if (!plan.added.length) return notice('备份中的方案均已存在')
      review(plan)
    } catch (e) {
      notice(reason(e))
    }
  }
  function back() {
    view(undefined)
    remove(undefined)
  }
  return (
    <Modal
      title="按键方案库"
      wide
      onClose={chosen || deleting ? back : incoming ? () => review(undefined) : close}
      icon={<Gamepad2 size={22} />}
    >
      <div className="stack library">
        {chosen ? (
          <>
            <Mappings item={chosen} />
            <div className="actions">
              <button className="secondary" onClick={back}>
                <ArrowLeft size={15} />
                返回
              </button>
              {!incoming && (
                <button className="primary" onClick={() => apply(chosen)}>
                  <Check size={16} />
                  使用此方案
                </button>
              )}
            </div>
          </>
        ) : deleting ? (
          <>
            <p className="break">确认从本机移除「{deleting.name}」？尚未备份的方案移除后无法恢复。</p>
            <div className="actions">
              <button className="secondary" onClick={back}>
                取消
              </button>
              <button
                className="danger"
                onClick={() => {
                  if (commit(custom.filter((v) => v !== deleting))) back()
                }}
              >
                确认移除
              </button>
            </div>
          </>
        ) : incoming ? (
          <>
            <h3>将新增 {incoming.added.length} 套方案</h3>
            <p className="note">
              点击查看具体映射。保留已有方案，重名自动改名 {incoming.renamed} 套，跳过重复{' '}
              {incoming.duplicates} 套。导入后需手动选择才能使用。
            </p>
            <div className="library-list">
              {incoming.added.map((item) => (
                <button className="layout-row" key={item.name} onClick={() => view(item)}>
                  <Keyboard size={16} />
                  <span>{item.name}</span>
                  <small>{item.buttons.length} 按键</small>
                </button>
              ))}
            </div>
            <div className="actions">
              <button className="secondary" onClick={() => review(undefined)}>
                取消
              </button>
              <button
                className="primary"
                onClick={() => {
                  if (commit(incoming.result)) {
                    change('local')
                    type('')
                    review(undefined)
                    notice('备份已导入，当前布局未更改')
                  }
                }}
              >
                确认导入
              </button>
            </div>
          </>
        ) : (
          <>
            <Segments
              label="方案来源"
              value={mode}
              onChange={change}
              items={[
                { id: 'all', label: '全部' },
                { id: 'built', label: '内置 ' + templates.length },
                { id: 'local', label: '我的 ' + custom.length },
              ]}
            />
            <div className="input-combo">
              <Search size={17} />
              <input
                value={search}
                onChange={(e) => type(e.target.value)}
                placeholder="搜索方案或按键名称"
                maxLength={60}
              />
            </div>
            <div className="library-list">
              {visible.map((item) => (
                <div className="layout-option" key={item.name}>
                  <button
                    className="layout-row"
                    aria-label={'查看方案 ' + item.name}
                    onClick={() => view(item)}
                  >
                    <Keyboard size={17} />
                    <span>{item.name}</span>
                    <small>{item.buttons.length} 按键</small>
                  </button>
                  {custom.includes(item) && (
                    <IconButton title={'移除方案 ' + item.name} onClick={() => remove(item)}>
                      <Trash2 size={15} />
                    </IconButton>
                  )}
                </div>
              ))}
              {!visible.length && (
                <p className="note centered">
                  {search ? '未找到匹配的按键方案' : '编辑并保存后，自定义方案会出现在这里。'}
                </p>
              )}
            </div>
            <p className="note">
              本机已保存 {custom.length} / {libraryLimit} 套自定义方案。清除浏览器数据前请先备份。
            </p>
            <div className="inline library-actions">
              <input
                ref={input}
                type="file"
                aria-label="选择按键备份"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  void read(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <button className="secondary" onClick={() => input.current?.click()}>
                <Upload size={15} />
                导入备份
              </button>
              <button className="primary" disabled={!custom.length} onClick={exportAll}>
                <Download size={15} />
                备份我的方案
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
