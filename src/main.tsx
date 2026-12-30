import { quickAssist } from './client/assist'
import { createRoot } from 'react-dom/client'
import { Component, type ReactNode } from 'react'
import { App } from './ui/App'
import { WebHost } from './ui/WebHost'
import './ui/style.css'
import './ui/session.css'

class Guard extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(err: Error) {
    return { error: err.message }
  }
  componentDidCatch() {
    window.star?.send({ type: 'leave' })
    void window.star?.share('off').catch(() => {})
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="splash">
        <img src="./star.svg" />
        <h2>当前界面遇到问题</h2>
        <p>{this.state.error}</p>
        <button className="primary" onClick={() => location.reload()}>
          重新打开
        </button>
      </div>
    )
  }
}
const webHost = quickAssist() || (!window.star && location.pathname === '/host')
createRoot(document.getElementById('root')!).render(<Guard>{webHost ? <WebHost /> : <App />}</Guard>)
