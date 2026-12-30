import { CircleHelp, X } from 'lucide-react'
import type { ConnectHelp } from '../client/connect-help'
import './connection-help.css'

export function ConnectionHelp({ issue, clear }: { issue: ConnectHelp; clear: () => void }) {
  return (
    <aside className="connection-help" aria-label="上次连接排查">
      <div>
        <CircleHelp size={17} aria-hidden />
        <strong>{issue.title}</strong>
        <button type="button" className="text-btn" aria-label="关闭排查提示" onClick={clear}>
          <X size={16} />
        </button>
      </div>
      <ol>
        {issue.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </aside>
  )
}
