import { useEffect, useRef, useState, type PointerEvent as ReactPointer } from 'react'
import {
  ArrowDownToLine,
  Copy,
  Crosshair,
  Library,
  Move,
  Edit3,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import {
  axisKeys,
  exportLayout,
  gameButtons,
  keyAt,
  keyNames,
  layout,
  templates,
  type Binding,
  type Layout,
  type StickSettings,
  type StickSide,
} from '../client/layouts'
import { clamped, normalized, StickMotion, type KeyController } from '../client/control'
import { Field, IconButton, Segments, Switch, copy, readLocal, writeLocal, type Notify } from './common'
import type { PointerMode } from './Stage'
import { LayoutLibrary, PasteLayout } from './LayoutLibrary'
import { PadTest } from './PadTest'
import { pocket, pocketView } from '../client/pocket'
import { libraryLimit, storedLayouts } from '../client/layout-library'
export function startLayout() {
  const parsed = layout.safeParse(readLocal('layout', null))
  return parsed.success ? parsed.data : structuredClone(templates[0])
}
function localTap(keys: KeyController) {
  if (document.hidden || !document.hasFocus()) return
  keys.feedback.tap(performance.now(), () => {
    if (pocket) pocketView('tap', true)
    else navigator.vibrate?.(14)
  })
}
function allLayouts() {
  return [...templates, ...storedLayouts(readLocal<unknown>('custom', []))]
}
function locationStyle(x: number, y: number, size: number, stick = false) {
  const length = 'min(' + size + 'px,' + (stick ? '26cqw,38cqh' : '13cqw,19cqh') + ')'
  const inside = (p: number) =>
    'clamp(calc(' + length + ' / 2 + 2px),' + p * 100 + '%,calc(100% - ' + length + ' / 2 - 2px))'
  return { left: inside(x), top: inside(y), width: length, height: length }
}
type StickProps = {
  keys: KeyController
  side: StickSide
  prefs: StickSettings
  editing: boolean
  selected: boolean
  select: () => void
  move: (event: ReactPointer<HTMLDivElement>) => void
}
function Stick({ keys, side, prefs, editing, selected, select, move }: StickProps) {
  const [pos, set] = useState([0, 0])
  const current = useRef([0, 0])
  const pid = useRef(-1)
  const frame = useRef(0)
  const motion = useRef(new StickMotion())
  const left = side === 'left'
  const display = prefs[side]
  const label = left ? '方向摇杆' : '视角摇杆'
  const cancel = () => {
    pid.current = -1
    cancelAnimationFrame(frame.current)
    motion.current.reset()
    if (left) keys.set('touch:stick', [])
    current.current = [0, 0]
  }
  const release = () => {
    cancel()
    set([0, 0])
  }
  useEffect(() => {
    const unsubscribe = keys.onReset(release)
    return () => {
      unsubscribe()
      cancel()
    }
  }, [keys, side, editing])
  function update(e: ReactPointer<HTMLDivElement>) {
    if (e.pointerId !== pid.current) return
    e.preventDefault()
    if (editing) {
      move(e)
      return
    }
    const r = e.currentTarget.getBoundingClientRect(),
      x = ((e.clientX - r.left) / Math.max(r.width, 1)) * 2 - 1,
      y = ((e.clientY - r.top) / Math.max(r.height, 1)) * 2 - 1
    const scale = Math.max(1, Math.hypot(x, y))
    current.current = [x / scale, y / scale]
    set(current.current)
    if (left) keys.set('touch:stick', axisKeys(x / scale, y / scale, prefs.deadZone, prefs.movement))
  }
  function loop(ts: number) {
    if (pid.current < 0 || document.hidden) {
      release()
      return
    }
    const event = motion.current.step(current.current[0], current.current[1], ts, prefs)
    if (event) keys.peer.input(event)
    frame.current = requestAnimationFrame(loop)
  }
  function down(e: ReactPointer<HTMLDivElement>) {
    e.preventDefault()
    if (pid.current !== -1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pid.current = e.pointerId
    if (editing) {
      select()
      return
    }
    if (e.pointerType !== 'mouse') localTap(keys)
    update(e)
    if (!left) frame.current = requestAnimationFrame(loop)
  }
  function finish(e: ReactPointer<HTMLDivElement>) {
    if (e.pointerId === pid.current) release()
  }
  return (
    <div
      role="group"
      aria-label={label}
      className={'stick stick-' + side + (selected && editing ? ' pressed' : '')}
      style={locationStyle(display.x, display.y, display.size, true)}
      onPointerDown={down}
      onPointerMove={update}
      onLostPointerCapture={finish}
      onPointerCancel={finish}
      onPointerUp={finish}
    >
      <span style={{ transform: 'translate(' + pos[0] * 64 + '%,' + pos[1] * 64 + '%)' }}>
        {left ? <Move size="46%" /> : <Crosshair size="46%" />}
      </span>
      {editing && <small>{label}</small>}
    </div>
  )
}
export function TouchKeys({
  keys,
  value,
  editing,
  change,
  select,
  selected,
}: {
  keys: KeyController
  value: Layout
  editing: boolean
  change: (v: Layout) => void
  select: (id: string) => void
  selected: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; p: number } | undefined>(undefined)
  const [held, setHeld] = useState<string[]>([])
  useEffect(() => {
    const remove = keys.onReset(() => {
      drag.current = undefined
      setHeld([])
    })
    return () => {
      remove()
      keys.clearGroup('touch:')
    }
  }, [editing, keys, value.name])
  function moveStick(side: StickSide, e: ReactPointer<HTMLDivElement>) {
    if (!editing || !root.current) return
    const { x, y } = normalized(e.clientX, e.clientY, root.current.getBoundingClientRect())
    change({
      ...value,
      sticks: {
        ...value.sticks,
        [side]: { ...value.sticks[side], x: clamped(x, 0.055, 0.945), y: clamped(y, 0.08, 0.92) },
      },
    })
  }
  function begin(e: ReactPointer<HTMLButtonElement>, b: Binding) {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    if (editing) {
      drag.current = { id: b.id, p: e.pointerId }
      select(b.id)
    } else {
      keys.press('touch:' + e.pointerId, b)
      setHeld((old) => [...old, b.id])
      if (e.pointerType !== 'mouse') localTap(keys)
    }
  }
  function move(e: ReactPointer<HTMLButtonElement>, b: Binding) {
    if (!editing || !root.current || drag.current?.id !== b.id || drag.current.p !== e.pointerId) return
    const { x, y } = normalized(e.clientX, e.clientY, root.current.getBoundingClientRect())
    change({
      ...value,
      buttons: value.buttons.map((k) =>
        k.id === b.id ? { ...k, x: clamped(x, 0.04, 0.96), y: clamped(y, 0.07, 0.93) } : k,
      ),
    })
  }
  function end(e: ReactPointer<HTMLButtonElement>, b: Binding) {
    drag.current = undefined
    if (!editing) {
      keys.set('touch:' + e.pointerId, [])
      setHeld((old) => old.filter((id) => id !== b.id))
    }
  }
  return (
    <div
      className={'touch-overlay ' + (editing ? 'editing' : '')}
      ref={root}
      style={{ opacity: editing ? 1 : value.opacity }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {(['left', 'right'] as const).map(
        (side) =>
          (side === 'left' ? value.stick : value.sticks.look) && (
            <Stick
              key={side}
              keys={keys}
              side={side}
              prefs={value.sticks}
              editing={editing}
              selected={selected === 'stick:' + side}
              select={() => select('stick:' + side)}
              move={(e) => moveStick(side, e)}
            />
          ),
      )}
      {value.buttons.map((b) => (
        <button
          type="button"
          key={b.id}
          className={
            'touch-key ' + (held.includes(b.id) || (editing && selected === b.id) ? 'pressed' : '')
          }
          style={locationStyle(b.x, b.y, b.size)}
          onPointerDown={(e) => begin(e, b)}
          onPointerMove={(e) => move(e, b)}
          onPointerCancel={(e) => end(e, b)}
          onLostPointerCapture={(e) => end(e, b)}
          onPointerUp={(e) => end(e, b)}
        >
          {b.label || keyNames[b.keys[0]]}
        </button>
      ))}
    </div>
  )
}

const keyOptions = Object.entries(keyNames).map(([id, name]) => (
  <option key={id} value={id}>
    {name}
  </option>
))
type GameProps = {
  keys: KeyController
  value: Layout
  change: (l: Layout) => void
  editing: boolean
  setEditing: (v: boolean) => void
  selected: string
  select: (id: string) => void
  touch: boolean
  setTouch: (v: boolean) => void
  physical: boolean
  setPhysical: (v: boolean) => void
  pad: string
  notice: Notify
}
export function GameTools({
  keys,
  value,
  change,
  editing,
  setEditing,
  selected,
  select,
  touch,
  setTouch,
  physical,
  setPhysical,
  pad,
  notice,
}: GameProps) {
  const [list, setList] = useState(allLayouts)
  const [touchFeedback, setTouchFeedback] = useState(keys.feedback.touch)
  const [padFeedback, setPadFeedback] = useState(keys.feedback.controller)
  const [library, setLibrary] = useState(false)
  const custom = list.slice(templates.length)
  const commit = (items: Layout[]) => {
    if (items.length > libraryLimit) {
      notice('方案库已满，请先备份或移除不再使用的方案')
      return false
    }
    if (!writeLocal('custom', items)) {
      notice('本地存储空间不足')
      return false
    }
    if (custom.some((v) => v.name === value.name) && !items.some((v) => v.name === value.name)) {
      keys.release()
      change(structuredClone(templates[0]))
      setEditing(false)
      select('')
    }
    setList([...templates, ...items])
    return true
  }
  const [showImport, setImport] = useState(false)
  const [physicalId, setPhysicalId] = useState(0)
  const [testPad, showTest] = useState(false)
  const [newKey, setNewKey] = useState('KeyF')
  const b = value.buttons.find((b) => b.id === selected)
  const apply = (v: Partial<Layout>) => change({ ...value, ...v })
  const update = (v: Partial<Binding>) =>
    apply({ buttons: value.buttons.map((k) => (k.id === selected ? { ...k, ...v } : k)) })
  const stickSide =
    selected === 'stick:left' ? 'left' : selected === 'stick:right' ? 'right' : undefined
  const prefs = value.sticks
  const joystick = (patch: Partial<StickSettings>) => apply({ sticks: { ...prefs, ...patch } })
  const save = () => {
    const name = value.name.trim().normalize('NFC')
    const named = {
      ...value,
      name: templates.some((t) => t.name === name) ? (name + ' · 我的').slice(0, 28) : name,
    }
    const result = layout.safeParse(named)
    if (!result.success) return notice('请填写方案名称并检查按键与尺寸')
    const saved = result.data
    if (
      !commit([
        saved,
        ...custom.filter((v) => v.name.normalize('NFC').toLowerCase() !== saved.name.toLowerCase()),
      ])
    )
      return
    change(saved)
    setEditing(false)
    notice('按键方案已保存')
  }
  function choose(value: Layout) {
    change(structuredClone(value))
    select(value.buttons[0]?.id || '')
    setTouch(true)
    keys.release()
  }
  return (
    <div className="stack game-tools">
      <Field label="屏幕按键">
        <Switch
          label="屏幕按键"
          checked={touch}
          onChange={(v) => {
            if (!v) setEditing(false)
            setTouch(v)
          }}
        />
      </Field>
      <select
        aria-label="按键方案"
        value={list.findIndex((v) => v.name === value.name)}
        onChange={(e) => choose(list[Number(e.target.value)])}
      >
        {!list.some((v) => v.name === value.name) && <option value={-1}>自定义方案</option>}
        {list.map((v, i) => (
          <option key={i} value={i}>
            {v.name}
          </option>
        ))}
      </select>
      <div className="inline">
        <button
          className={editing ? 'primary' : 'secondary'}
          onClick={() => {
            setTouch(true)
            setEditing(!editing)
            if (!selected) select(value.buttons[0]?.id || '')
          }}
        >
          <Edit3 size={15} />
          {editing ? '结束编辑' : '编辑布局'}
        </button>
        <IconButton title="保存为本地方案" onClick={save}>
          <Save size={17} />
        </IconButton>
        <IconButton
          title="复制方案分享码"
          onClick={() => {
            try {
              void copy(exportLayout(value), notice, '分享码已复制')
            } catch {
              notice('请先完成编辑')
            }
          }}
        >
          <Copy size={17} />
        </IconButton>
        <IconButton title="导入方案" onClick={() => setImport(true)}>
          <ArrowDownToLine size={17} />
        </IconButton>
      </div>
      <button
        className="manage-layouts"
        aria-label="按键方案库"
        onClick={() => {
          keys.release()
          setLibrary(true)
        }}
      >
        <Library size={16} />
        按键方案库
        <small>
          {templates.length} 内置 · {custom.length} 自定义
        </small>
      </button>
      {editing && (
        <div className="stack inset-block">
          <p className="note">在画面上拖动按键或摇杆，点选后可在此调整。</p>
          <input
            value={value.name}
            onChange={(e) => apply({ name: e.target.value })}
            placeholder="方案名称"
            maxLength={28}
          />
          <div className="inline">
            <select aria-label="新增按键" value={newKey} onChange={(e) => setNewKey(e.target.value)}>
              {keyOptions}
            </select>
            <button
              className="secondary"
              disabled={value.buttons.length >= 36}
              onClick={() => {
                const fresh = { ...keyAt(newKey, 0.5, 0.5), id: crypto.randomUUID() }
                apply({ buttons: [...value.buttons, fresh] })
                select(fresh.id)
              }}
            >
              <Plus size={15} />
              新增
            </button>
          </div>
          {stickSide && (stickSide === 'left' ? value.stick : prefs.look) && (
            <label>
              {stickSide === 'left' ? '方向' : '视角'}摇杆大小 · {prefs[stickSide].size} px
              <input
                type="range"
                min="72"
                max="210"
                value={prefs[stickSide].size}
                onChange={(e) =>
                  joystick({ [stickSide]: { ...prefs[stickSide], size: Number(e.target.value) } })
                }
              />
            </label>
          )}
          {b && (
            <>
              <div className="inline">
                <input
                  placeholder="按键名称"
                  maxLength={12}
                  value={b.label}
                  onChange={(e) => update({ label: e.target.value })}
                />
                <IconButton
                  title="删除按键"
                  onClick={() => {
                    apply({ buttons: value.buttons.filter((k) => k.id !== b.id) })
                    select('')
                  }}
                >
                  <Trash2 size={16} />
                </IconButton>
              </div>
              <label>
                大小 · {b.size} px
                <input
                  type="range"
                  min="30"
                  max="115"
                  value={b.size}
                  onChange={(e) => update({ size: Number(e.target.value) })}
                />
              </label>
              <Segments
                value={b.action}
                items={[
                  { id: 'hold', label: '同时按住' },
                  { id: 'sequence', label: '顺序点按' },
                ]}
                onChange={(action) => update({ action })}
              />
              {b.action === 'sequence' && (
                <>
                  <label>
                    按下时长 · {b.holdMs ?? 70} ms
                    <input
                      type="range"
                      aria-label="按下时长"
                      min="40"
                      max="400"
                      step="10"
                      value={b.holdMs ?? 70}
                      onChange={(e) => update({ holdMs: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    两次间隔 · {b.gapMs ?? 50} ms
                    <input
                      type="range"
                      aria-label="两次间隔"
                      min="30"
                      max="700"
                      step="10"
                      value={b.gapMs ?? 50}
                      onChange={(e) => update({ gapMs: Number(e.target.value) })}
                    />
                  </label>
                  <p className="note">
                    每次点击只执行一轮，最多 12 步。可点画面下方按钮中止，离开窗口也会停止。
                  </p>
                </>
              )}
              <div className="key-chips">
                {b.keys.map((code, i) => (
                  <button
                    key={i}
                    disabled={b.keys.length === 1}
                    onClick={() => update({ keys: b.keys.filter((_, n) => n !== i) })}
                  >
                    {keyNames[code]}
                    <X size={12} />
                  </button>
                ))}
              </div>
              <div className="inline">
                <button
                  className="text-btn"
                  onClick={() => update({ keys: [newKey], label: keyNames[newKey] })}
                >
                  替换为 {keyNames[newKey]}
                </button>
                <button
                  className="text-btn push"
                  disabled={b.keys.length >= 12}
                  onClick={() => update({ keys: [...b.keys, newKey] })}
                >
                  追加 {keyNames[newKey]}
                </button>
              </div>
            </>
          )}
          <button className="primary" onClick={save}>
            保存方案
          </button>
        </div>
      )}
      <label>
        按键透明度 · {Math.round(value.opacity * 100)}%
        <input
          type="range"
          min=".15"
          step=".05"
          max="1"
          value={value.opacity}
          onChange={(e) => apply({ opacity: Number(e.target.value) })}
        />
      </label>
      {touch &&
        (pocket || (navigator.maxTouchPoints > 0 && typeof navigator.vibrate === 'function')) && (
          <Field label="按键触感" hint="本次会话触碰按键或摇杆时轻振，需系统支持">
            <Switch
              label="按键触感"
              checked={touchFeedback}
              onChange={(on) => {
                keys.feedback.touch = on
                setTouchFeedback(on)
                if (on) localTap(keys)
              }}
            />
          </Field>
        )}
      <Field label="虚拟方向摇杆" hint={prefs.movement === 'wasd' ? '映射 W、A、S、D' : '映射方向键'}>
        <Switch label="虚拟方向摇杆" checked={value.stick} onChange={(stick) => apply({ stick })} />
      </Field>
      <Field label="虚拟视角摇杆" hint="按住并拨动，持续移动鼠标">
        <Switch label="虚拟视角摇杆" checked={prefs.look} onChange={(look) => joystick({ look })} />
      </Field>
      {(value.stick || prefs.look || physical) && (
        <details className="stick-tune">
          <summary>摇杆设置</summary>
          <div className="stack">
            <Segments
              value={prefs.movement}
              items={[
                { id: 'wasd', label: 'WASD' },
                { id: 'arrows', label: '方向键' },
              ]}
              onChange={(movement) => joystick({ movement })}
            />
            <label>
              中心死区 · {Math.round(prefs.deadZone * 100)}%
              <input
                type="range"
                min=".05"
                max=".55"
                step=".01"
                value={prefs.deadZone}
                onChange={(e) => joystick({ deadZone: Number(e.target.value) })}
              />
            </label>
            <label>
              转向速度 · {prefs.sensitivity.toFixed(1)}×
              <input
                type="range"
                min=".2"
                max="3"
                step=".1"
                value={prefs.sensitivity}
                onChange={(e) => joystick({ sensitivity: Number(e.target.value) })}
              />
            </label>
            <Field label="反转上下视角">
              <Switch
                label="反转上下视角"
                checked={prefs.invertY}
                onChange={(invertY) => joystick({ invertY })}
              />
            </Field>
            <p className="note">同时作用于虚拟和实体摇杆。出现漂移时可调大死区。</p>
          </div>
        </details>
      )}
      <Field
        label="实体手柄映射"
        hint={physical ? pad || '接入手柄后按下任一按键' : '通过系统连接蓝牙或 USB 手柄'}
      >
        <Switch
          label="实体手柄映射"
          checked={physical}
          onChange={(enabled) => {
            if (!enabled) keys.assignPad()
            setPhysical(enabled)
          }}
        />
      </Field>
      <button
        className="secondary"
        onClick={() => {
          keys.release()
          showTest(true)
        }}
      >
        <Crosshair size={16} />
        选择与检测手柄
      </button>
      {testPad && (
        <PadTest
          current={keys.selectedPad}
          layout={value}
          close={() => {
            keys.waitForPad()
            showTest(false)
          }}
          use={(key, dead) => {
            keys.assignPad(key)
            if (dead !== undefined) joystick({ deadZone: dead })
            setPhysical(true)
            showTest(false)
            notice('已选择手柄，请松开按键并将摇杆归中')
          }}
        />
      )}
      {physical && (
        <>
          <Field label="手柄按键振动" hint="按下已映射按钮时本机轻振，需手柄支持。可在手柄检测中试振。">
            <Switch
              label="手柄按键振动"
              checked={padFeedback}
              onChange={(on) => {
                keys.feedback.controller = on
                setPadFeedback(on)
                if (!on) keys.feedback.release()
              }}
            />
          </Field>
          <div className="inline">
            <select
              aria-label="手柄按钮"
              value={physicalId}
              onChange={(e) => setPhysicalId(Number(e.target.value))}
            >
              {gameButtons.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </select>
            <span>→</span>
            <select
              aria-label="映射到"
              value={value.physical[physicalId]}
              onChange={(e) =>
                apply({
                  physical: value.physical.map((v, i) => (i === physicalId ? e.target.value : v)),
                })
              }
            >
              <option value="">不映射</option>
              {keyOptions}
            </select>
          </div>
          <p className="note">左摇杆移动，右摇杆控制视角。此模式将手柄按键映射为键盘和鼠标。</p>
        </>
      )}
      {showImport && (
        <PasteLayout
          notice={notice}
          close={() => setImport(false)}
          apply={(picked) => {
            choose(picked)
            setImport(false)
            setEditing(true)
            notice('已载入，核对按键后保存')
          }}
        />
      )}
      {library && (
        <LayoutLibrary
          custom={custom}
          commit={commit}
          notice={notice}
          close={() => setLibrary(false)}
          apply={(picked) => {
            choose(picked)
            setLibrary(false)
            setEditing(false)
          }}
        />
      )}
    </div>
  )
}

const rows = [
  ['Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Delete'],
  [
    'Backquote',
    'Digit1',
    'Digit2',
    'Digit3',
    'Digit4',
    'Digit5',
    'Digit6',
    'Digit7',
    'Digit8',
    'Digit9',
    'Digit0',
    'Minus',
    'Equal',
    'Backspace',
  ],
  [
    'Tab',
    'KeyQ',
    'KeyW',
    'KeyE',
    'KeyR',
    'KeyT',
    'KeyY',
    'KeyU',
    'KeyI',
    'KeyO',
    'KeyP',
    'BracketLeft',
    'BracketRight',
    'Backslash',
  ],
  [
    'CapsLock',
    'KeyA',
    'KeyS',
    'KeyD',
    'KeyF',
    'KeyG',
    'KeyH',
    'KeyJ',
    'KeyK',
    'KeyL',
    'Semicolon',
    'Quote',
    'Enter',
  ],
  [
    'ShiftLeft',
    'KeyZ',
    'KeyX',
    'KeyC',
    'KeyV',
    'KeyB',
    'KeyN',
    'KeyM',
    'Comma',
    'Period',
    'Slash',
    'ArrowUp',
  ],
  [
    'ControlLeft',
    'MetaLeft',
    'AltLeft',
    'Space',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'ArrowLeft',
    'ArrowDown',
    'ArrowRight',
  ],
]
const combos = [
  ['切换窗口', ['AltLeft', 'Tab']],
  ['桌面', ['MetaLeft', 'KeyD']],
  ['资源管理器', ['MetaLeft', 'KeyE']],
  ['复制', ['ControlLeft', 'KeyC']],
  ['粘贴', ['ControlLeft', 'KeyV']],
  ['全选', ['ControlLeft', 'KeyA']],
  ['任务管理器', ['ControlLeft', 'ShiftLeft', 'Escape']],
  ['全屏', ['F11']],
  ['撤销', ['ControlLeft', 'KeyZ']],
] as const
export function KeyboardTools({
  keys,
  textInput,
  pointing,
  setPointing,
  unlock,
  speed,
  onSpeed,
  notice,
}: {
  keys: KeyController
  textInput: boolean
  pointing: PointerMode
  setPointing: (v: PointerMode) => void
  unlock: () => void
  speed: number
  onSpeed: (s: number) => void
  notice: Notify
}) {
  const [text, setText] = useState('')
  const [mods, setMods] = useState<string[]>([])
  const tap = (code: string) => {
    if (['ShiftLeft', 'MetaLeft', 'AltLeft', 'ControlLeft'].includes(code))
      setMods((v) => (v.includes(code) ? v.filter((k) => k !== code) : [...v, code]))
    else {
      keys.tap([...mods, code])
      setMods([])
    }
  }
  return (
    <div className="stack keyboard-tools">
      <Segments
        value={pointing}
        onChange={(v) => {
          unlock()
          setPointing(v)
          keys.release()
        }}
        items={[
          { id: 'safe', label: '仅移动' },
          { id: 'direct', label: '直接触控' },
          { id: 'trackpad', label: '触控板' },
          { id: 'precision', label: '精细指针' },
          { id: 'look', label: '视角模式' },
        ]}
      />
      <p className="note">
        {pointing === 'safe'
          ? '点按或滑动只移动指针。收起面板后按左键或右键点击，按住左键再用另一根手指拖动。双指缩放或平移，上下滑动滚轮翻页。'
          : pointing === 'direct'
            ? '单点左键，长按右键，拖动移动对象。双指滚动或捏合缩放。'
            : pointing === 'precision'
              ? '收起面板，按住目标看放大镜，再滑动微调。松手后从浮动条选择点击或拖动。此模式会关闭手柄和虚拟按键。'
              : pointing === 'trackpad'
                ? '滑动控制指针，轻触点击。用下方鼠标按钮辅助操作。'
                : '点击画面后锁定鼠标，移动控制视角，按 Esc 解除锁定。触屏可直接滑动转向。'}
      </p>
      <label>
        鼠标灵敏度 · {speed.toFixed(1)}×
        <input
          type="range"
          min=".2"
          max="3"
          step=".1"
          value={speed}
          onChange={(e) => onSpeed(Number(e.target.value))}
        />
      </label>
      <div className="key-chips">
        {pointing !== 'safe' &&
          ['Mouse0', 'Mouse1', 'Mouse2'].map((k) => (
            <button
              key={k}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                keys.set('mouse:' + k, [k])
              }}
              onLostPointerCapture={() => keys.set('mouse:' + k, [])}
            >
              {keyNames[k]}
            </button>
          ))}
        <button
          onClick={() => {
            keys.release()
            unlock()
            setMods([])
            notice('已松开按键并释放鼠标')
          }}
        >
          <RotateCcw size={14} />
          复位
        </button>
      </div>
      {textInput ? (
        <>
          <label>
            输入中文和文字
            <textarea
              rows={3}
              maxLength={1200}
              placeholder="直接输入到远程焦点窗口"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <button
            className="secondary"
            disabled={!text}
            onClick={() => {
              keys.peer.input({ t: 'text', value: text })
              setText('')
            }}
          >
            <Send size={15} />
            发送文字
          </button>
        </>
      ) : (
        <p className="note">
          该设备仅支持按键输入，无法直接输入整段文字。可以用消息或手动剪贴板交换中文。
        </p>
      )}
      <h4>快捷操作</h4>
      <div className="key-chips">
        {combos.map(([name, codes]) => (
          <button key={name} onClick={() => keys.tap([...codes])}>
            {name}
          </button>
        ))}
      </div>
      <details className="keyboard-grid">
        <summary>完整软键盘</summary>
        <div className="key-chips">
          {rows.flat().map((code) => (
            <button
              key={code}
              onClick={() => tap(code)}
              className={mods.includes(code) ? 'pressed' : ''}
            >
              {keyNames[code]}
            </button>
          ))}
        </div>
      </details>
    </div>
  )
}
