import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type CSSProperties,
} from 'react'
import {
  Info,
  Eye,
  EyeOff,
  FileUp,
  Monitor,
  Minus,
  Square,
  X,
  ChevronRight,
  Copy,
  ShieldCheck,
} from 'lucide-react'
import { intentText, type Intent } from '../shared/protocol'
import type { LocalInfo } from '../shared/config'
export type Notify = (msg: string) => void
export const reason = (e: unknown) =>
  (e instanceof Error ? e.message : String(e))
    .replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')
    .slice(0, 280)
export function brandName(name: string) {
  return name
    .trim()
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .slice(0, 40)
}
export function useNow() {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const h = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(h)
  }, [])
  return now
}
export function readLocal<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem('star.' + key)
    return s ? JSON.parse(s) : fallback
  } catch {
    return fallback
  }
}
export function writeLocal<T>(key: string, value: T) {
  try {
    localStorage.setItem('star.' + key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
export async function writeClip(text: string) {
  if (window.star) await window.star.clipboard(text)
  else await navigator.clipboard.writeText(text)
}
export async function readClip() {
  return window.star ? window.star.clipboard() : navigator.clipboard.readText()
}
export const copy = (text: string, notice: Notify, success = '已复制') =>
  writeClip(text)
    .then(() => notice(success))
    .catch(() => notice('无法写入剪贴板，请手动复制'))
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="brand">
      <img src="./star.svg" alt="" />
      {!compact && <span>星渡远程</span>}
    </div>
  )
}
export function WinControls() {
  if (!window.star) return null
  return (
    <div className="win-controls">
      <button title="最小化" onClick={() => window.star?.window('minimize')}>
        <Minus size={16} />
      </button>
      <button title="最大化或还原" onClick={() => window.star?.window('maximize')}>
        <Square size={13} />
      </button>
      <button title="关闭" className="win-close" onClick={() => window.star?.window('close')}>
        <X size={17} />
      </button>
    </div>
  )
}
export function IconButton({
  title,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      className={'icon-btn ' + className}
      {...props}
    >
      {children}
    </button>
  )
}
export function CopyButton({
  value,
  notice,
  title = '复制',
}: {
  value: string
  notice: Notify
  title?: string
}) {
  return (
    <IconButton title={title} onClick={() => copy(value, notice)}>
      <Copy size={16} />
    </IconButton>
  )
}
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={'toggle ' + (checked ? 'on' : '')}
    >
      <span />
    </button>
  )
}
export function Field({
  label,
  hint,
  children,
  block = false,
}: {
  label: string
  hint?: string
  children: ReactNode
  block?: boolean
}) {
  return (
    <div className={'field ' + (block ? 'vertical' : '')}>
      <div className="field-info">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}
export function Password({
  value,
  onChange,
  placeholder = '',
  digits = false,
  autoFocus = false,
  autoComplete = 'off',
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  digits?: boolean
  autoFocus?: boolean
  autoComplete?: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="input-combo">
      <input
        aria-label={placeholder}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        value={value}
        type={show ? 'text' : 'password'}
        inputMode={digits ? 'numeric' : 'text'}
        onChange={(e) =>
          onChange(digits ? e.target.value.replace(/\D/g, '').slice(0, 12) : e.target.value)
        }
        placeholder={placeholder}
      />
      <IconButton title={show ? '隐藏' : '显示'} onClick={() => setShow(!show)}>
        {show ? <EyeOff size={17} /> : <Eye size={17} />}
      </IconButton>
    </div>
  )
}
export function Segments<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly { id: T; label: string; icon?: ReactNode }[]
  value: T
  onChange: (v: T) => void
  label?: string
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {items.map((i) => (
        <button
          type="button"
          key={i.id}
          aria-pressed={value === i.id}
          className={value === i.id ? 'selected' : ''}
          onClick={() => onChange(i.id)}
        >
          {i.icon}
          {i.label}
        </button>
      ))}
    </div>
  )
}
export function Modes({ value, onChange }: { value: Intent; onChange: (v: Intent) => void }) {
  return (
    <Segments
      label="连接方式"
      value={value}
      onChange={onChange}
      items={(['control', 'watch', 'files'] as Intent[]).map((id, i) => ({
        id,
        label: intentText[id],
        icon: [<Monitor size={16} />, <Eye size={16} />, <FileUp size={16} />][i],
      }))}
    />
  )
}
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  icon,
  dismiss = true,
  plainBackdrop = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  icon?: ReactNode
  dismiss?: boolean
  plainBackdrop?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    const prior = document.activeElement as HTMLElement
    d.showModal()
    d.querySelector<HTMLElement>('[autofocus]')?.focus()
    return () => {
      d.close()
      prior?.focus?.()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={'modal ' + (wide ? 'wide' : '')}
      data-plain-backdrop={plainBackdrop || undefined}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (dismiss && e.target === ref.current) {
          const box = ref.current!.getBoundingClientRect()
          if (
            e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom
          )
            onClose()
        }
      }}
    >
      <div className="modal-title">
        {icon}
        <h2>{title}</h2>
        <IconButton title="关闭对话框" onClick={onClose}>
          <X size={19} />
        </IconButton>
      </div>
      <div className="modal-content">{children}</div>
    </dialog>
  )
}
export function Notice({ message, clear }: { message: string; clear: () => void }) {
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = pop.current
    if (el && message)
      try {
        el.showPopover()
      } catch {}
  }, [message])
  if (!message) return null
  return (
    <div className="toast" ref={pop} popover="manual" role="status" onClick={clear}>
      <Info size={18} />
      <span>{message}</span>
    </div>
  )
}
export function Progress({ value }: { value: number }) {
  return (
    <div className="progress">
      <div style={{ '--progress': Math.min(100, value * 100) + '%' } as CSSProperties} />
    </div>
  )
}
export function ClientLock({ unlock, error }: { unlock: (s: string) => void; error: string }) {
  const [pin, setPin] = useState('')
  return (
    <div className="splash lock">
      <div className="window-strip">
        <WinControls />
      </div>
      <Brand />
      <form
        className="card lock-card"
        onSubmit={(e) => {
          e.preventDefault()
          unlock(pin)
          setPin('')
        }}
      >
        <span className="emblem">
          <ShieldCheck size={28} />
        </span>
        <h2>客户端已锁定</h2>
        <p>输入本机安全码继续使用</p>
        <Password value={pin} onChange={setPin} placeholder="本机安全码" digits autoFocus />
        {error && <p className="error">{error}</p>}
        <button className="primary full" type="submit" disabled={pin.length < 6}>
          解锁
          <ChevronRight size={17} />
        </button>
      </form>
    </div>
  )
}
export type WithInfo = { info: LocalInfo; notice: Notify }
