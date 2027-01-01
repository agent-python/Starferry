import { useEffect, useRef, useState, type RefObject } from 'react'
import { AppWindow, Smartphone } from 'lucide-react'
import { pocket, pocketView } from '../client/pocket'
import { Modal, type Notify } from './common'

type InstallEvent = Event & { prompt: () => Promise<unknown> }
let install: InstallEvent | undefined
if (!window.star)
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    install = event as InstallEvent
    window.dispatchEvent(new Event('star-install-ready'))
  })
const standalone = () =>
  matchMedia('(display-mode: standalone)').matches ||
  !!(navigator as Navigator & { standalone?: boolean }).standalone
export function InstallShortcut() {
  const [visible, setVisible] = useState(!standalone() && (!!install || navigator.maxTouchPoints > 0))
  const [guide, setGuide] = useState(false)
  useEffect(() => {
    const ok = () => setVisible(!standalone())
    const done = () => {
      install = undefined
      setVisible(false)
    }
    window.addEventListener('star-install-ready', ok)
    window.addEventListener('appinstalled', done)
    return () => {
      window.removeEventListener('star-install-ready', ok)
      window.removeEventListener('appinstalled', done)
    }
  }, [])
  async function add() {
    if (!install) {
      setGuide(true)
      return
    }
    const active = install
    install = undefined
    try {
      await active.prompt()
    } catch {
      setGuide(true)
    }
  }
  if (!visible) return null
  return (
    <>
      <button className="text-btn install-link" onClick={() => void add()}>
        <Smartphone size={16} />
        添加到主屏幕
      </button>
      {guide && (
        <Modal title="添加到主屏幕" icon={<AppWindow size={19} />} onClose={() => setGuide(false)}>
          <div className="stack">
            <p>添加后会打开当前服务的连接页。每次连接都需要新的验证码或邀请。</p>
            <div>
              <h4>iPhone 和 iPad</h4>
              <p className="note">在 Safari 的分享菜单中选择“添加到主屏幕”。</p>
            </div>
            <div>
              <h4>Android</h4>
              <p className="note">
                在浏览器菜单中选择“安装应用”或“添加到主屏幕”。部分浏览器和局域网证书不支持安装。
              </p>
            </div>
            <button className="primary" onClick={() => setGuide(false)}>
              知道了
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

// Some browsers expose touch events but report zero contact points. Look at
// the primary pointer, not viewport width or a secondary device on a laptop.
function touchController() {
  return (
    !window.star &&
    (pocket ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse) and (hover: none)').matches)
  )
}

type Lockable = ScreenOrientation & { lock?: (mode: 'landscape') => Promise<void> }
export function useMobileView(
  shell: RefObject<HTMLDivElement | null>,
  active: boolean,
  notice: Notify,
) {
  // Retain the session mode if the device rotates or a mouse connects mid-gesture.
  const [mobile] = useState(touchController)
  const [awake, setAwake] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [landscape, setLandscape] = useState(false)
  const lockHeld = useRef(false)
  const turning = useRef(0)
  const orientation = screen.orientation as Lockable | undefined
  const notify = useRef(notice)
  notify.current = notice
  const canWake = pocket || (!window.star && !!navigator.wakeLock?.request)
  const canRotate = pocket || (mobile && !!orientation?.lock && !!shell.current?.requestFullscreen)
  useEffect(() => {
    if (!awake || !active || !canWake) {
      setKeeping(false)
      return
    }
    if (pocket) {
      pocketView('awake', true)
      setKeeping(true)
      return () => pocketView('awake', false)
    }
    let token = 0,
      current: WakeLockSentinel | undefined
    function release() {
      token++
      if (current) {
        void current.release().catch(() => {})
        current = undefined
      }
    }
    async function acquire() {
      release()
      setKeeping(false)
      if (document.hidden) return
      const req = token
      try {
        const sentinel = await navigator.wakeLock.request('screen')
        if (req !== token || document.hidden) {
          void sentinel.release().catch(() => {})
          return
        }
        current = sentinel
        setKeeping(true)
        sentinel.addEventListener('release', () => {
          if (current === sentinel) {
            current = undefined
            setKeeping(false)
          }
        })
      } catch {
        if (req === token) {
          setAwake(false)
          notify.current('系统未允许屏幕常亮，请检查省电模式和浏览器权限')
        }
      }
    }
    void acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      document.removeEventListener('visibilitychange', acquire)
      release()
    }
  }, [awake, active, canWake])
  function unlock() {
    turning.current++
    if (pocket) pocketView('landscape', false)
    else if (lockHeld.current)
      try {
        orientation?.unlock()
      } catch {
        /* The browser may already have left full screen. */
      }
    lockHeld.current = false
    setLandscape(false)
  }
  async function rotate() {
    if (lockHeld.current) {
      unlock()
      return
    }
    if (pocket) {
      pocketView('landscape', true)
      setLandscape(true)
      lockHeld.current = true
      return
    }
    if (!orientation?.lock || !shell.current) return
    const request = ++turning.current
    try {
      if (!document.fullscreenElement) await shell.current.requestFullscreen()
      if (request !== turning.current) return
      await orientation.lock('landscape')
      if (request !== turning.current || !document.fullscreenElement) {
        orientation.unlock()
        return
      }
      lockHeld.current = true
      setLandscape(true)
    } catch {
      if (request === turning.current)
        notify.current('浏览器无法锁定方向，请打开系统自动旋转并横放设备')
    }
  }
  useEffect(() => {
    const check = () => {
      if (!document.fullscreenElement) unlock()
    }
    document.addEventListener('fullscreenchange', check)
    return () => {
      document.removeEventListener('fullscreenchange', check)
      unlock()
    }
  }, [])
  return { touch: mobile, awake, keeping, setAwake, landscape, rotate, canWake, canRotate }
}
