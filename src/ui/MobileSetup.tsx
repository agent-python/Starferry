import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  FolderOpen,
  CircleAlert,
  LoaderCircle,
  LockKeyhole,
  Monitor,
  QrCode,
  Smartphone,
  Signal,
  Wifi,
} from 'lucide-react'
import QRCode from 'qrcode'
import type { LocalInfo } from '../shared/config'
import { Modal, reason } from './common'
import './mobile-setup.css'

const download = 'https://tailscale.com/download'

export function MobileSetup({
  info,
  close,
  start,
  notice,
}: {
  info: LocalInfo
  close: () => void
  start: (browser: boolean) => void
  notice: (message: string) => void
}) {
  const [image, setImage] = useState('')
  const [browser, setBrowser] = useState(!!info.share.browserName)
  const [standard, setStandard] = useState(false)
  const embedded = !browser && !standard
  const [agreed, agree] = useState(false)
  const [submitting, submit] = useState(false)
  const [started, setStarted] = useState(info.share.status === 'opening')
  const active = info.share.status === 'opening'
  const state = info.share.mobile
  const [checking, find] = useState(false)
  const kit = (edition: 'standard' | 'private') =>
    info.phoneKits?.includes(edition) && !active ? (
      <div className="phone-kit">
        <button
          type="button"
          className="text-btn"
          disabled={checking}
          onClick={async () => {
            find(true)
            try {
              await window.star!.showPhoneKit(edition)
            } catch (e) {
              notice(reason(e))
            } finally {
              find(false)
            }
          }}
        >
          <FolderOpen size={15} />
          {checking ? '正在校验 APK…' : edition === 'private' ? '定位专网版 APK' : '定位标准版 APK'}
        </button>
        <small>用数据线发送到手机</small>
      </div>
    ) : null
  const loggingIn = state === 'login',
    approval = state === 'approval'
  const issuing = state === 'issuing',
    review = state === 'review'
  const external = async (action: 'login' | 'download' | 'manage' | 'dns' | 'terms' | 'issue') => {
    try {
      await window.star!.mobile(action)
    } catch (e) {
      submit(false)
      notice(reason(e))
    }
  }
  useEffect(() => {
    let cancelled = false
    void QRCode.toDataURL(download, {
      width: 294,
      margin: 3,
      errorCorrectionLevel: 'M',
      color: { dark: '#102348ff', light: '#ffffffff' },
    })
      .then((s) => {
        if (!cancelled) setImage(s)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  if (active && (review || issuing))
    return (
      <Modal title="iPhone 与浏览器访问" icon={<LockKeyhole size={21} />} onClose={close}>
        <div className="stack mobile-setup">
          <div className="browser-site">
            <LockKeyhole size={20} />
            <div>
              <strong>本机的专网域名</strong>
              <code>{info.share.browserName}</code>
            </div>
          </div>
          {review ? (
            <>
              <div className="setup-step">
                <span className="step-n">1</span>
                <div>
                  <strong>先核对上面的域名</strong>
                  <p>
                    申请成功后，完整域名会出现在公开的证书透明度日志里，无法从日志中删除。若名称含私人信息，先取消并在
                    Tailscale 中改名。
                  </p>
                </div>
              </div>
              <div className="setup-step">
                <span className="step-n">2</span>
                <div>
                  <strong>为本机申请受信任的 HTTPS 证书</strong>
                  <p>
                    星渡会向 Let's Encrypt 注册本机证书账户，通过 Tailscale
                    自动验证这个域名。密钥由系统加密保存在这台电脑。共享仍限同一账号的专网设备。
                  </p>
                  <button className="text-btn" onClick={() => void external('terms')}>
                    阅读 Let's Encrypt 订户协议 <ArrowUpRight size={14} />
                  </button>
                </div>
              </div>
              <label className="agree-site">
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={submitting}
                  onChange={(event) => agree(event.target.checked)}
                />
                <span>我有权申请证书，同意订户协议并知晓域名将公开。</span>
              </label>
              <p className="note">
                证书仍在有效期内且剩余超过 7
                天时优先复用。再次申请时会重新核对。仅使用安卓客户端时可取消并选择安卓方式。
              </p>
            </>
          ) : (
            <div className="setup-step current" role="status">
              <LoaderCircle size={20} className="spin" />
              <div>
                <strong>正在验证域名并申请证书</strong>
                <p>请保持网络在线。申请一旦提交，关闭窗口也可能无法阻止域名进入公开日志。</p>
              </div>
            </div>
          )}
          <div className="mobile-setup-actions">
            <button className="secondary" onClick={close}>
              {review ? '取消' : '停止共享'}
            </button>
            {review && (
              <button
                className="primary"
                disabled={!agreed || submitting}
                onClick={() => {
                  submit(true)
                  void external('issue')
                }}
              >
                <LockKeyhole size={16} />
                申请证书并开启共享
              </button>
            )}
          </div>
        </div>
      </Modal>
    )
  return (
    <Modal title="手机流量远控" icon={<Signal size={21} />} onClose={close}>
      <div className="stack mobile-setup">
        <div className="mobile-route">
          <div>
            <Smartphone />
            <span>手机 · 4G / 5G</span>
          </div>
          <div aria-hidden="true">
            <i />
            <LockKeyhole size={15} />
            <i />
          </div>
          <div>
            <Monitor />
            <span>家中电脑</span>
          </div>
        </div>
        <div className="mobile-method" role="group" aria-label="手机连接方式">
          <button
            type="button"
            aria-pressed={embedded}
            disabled={active}
            onClick={() => {
              setBrowser(false)
              setStandard(false)
              setStarted(false)
            }}
          >
            安卓专网版
          </button>
          <button
            type="button"
            aria-pressed={!browser && standard}
            disabled={active}
            onClick={() => {
              setBrowser(false)
              setStandard(true)
              setStarted(false)
            }}
          >
            安卓标准版
          </button>
          <button
            type="button"
            aria-pressed={browser}
            disabled={active}
            onClick={() => {
              setBrowser(true)
              setStarted(false)
            }}
          >
            iPhone / 浏览器
          </button>
        </div>
        <div className="setup-step">
          <span className="step-n">1</span>
          {embedded ? (
            <>
              <div>
                <strong>在手机上打开「星渡专网」</strong>
                <p>
                  安卓 14 及以上的 64 位手机可用。安装专网版 APK，点“启用内置专网”，按提示登录
                  Tailscale。无需另装 VPN。
                </p>
                {kit('private')}
              </div>
              <Smartphone size={19} />
            </>
          ) : (
            <>
              <div>
                <strong>手机安装 Tailscale</strong>
                <p>用手机相机扫右侧的官方下载码。打开 Tailscale，登录并允许建立 VPN 连接。</p>
                <button className="text-btn" onClick={() => void external('download')}>
                  打开官方下载页 <ArrowUpRight size={14} />
                </button>
                {!browser && kit('standard')}
              </div>
              {image && <img className="mobile-download" alt="Tailscale 官方下载二维码" src={image} />}
            </>
          )}
        </div>
        <div className={'setup-step' + (active ? ' current' : '')} aria-live="polite">
          <span className="step-n">2</span>
          <div>
            <strong>
              {loggingIn
                ? '在浏览器登录同一账号'
                : approval
                  ? '等待专网管理员批准'
                  : active
                    ? '正在接入专网…'
                    : info.mobileSaved
                      ? '接入已保存的专网'
                      : '电脑接入同一个私有网络'}
            </strong>
            <p>
              {loggingIn
                ? '点击下方登录按钮，完成后回到星渡。你无需把账号或密码填入星渡。'
                : approval
                  ? '请在 Tailscale 设备页批准这台名为 starferry 的设备。'
                  : active
                    ? '首次连接需要打开官方登录页。请保持本窗口打开。'
                    : '电脑已内置连接组件。开启后仅同一账号下的设备可以申请连接，无需配置路由器。'}
            </p>
          </div>
          {active && <LoaderCircle size={20} className="spin" />}
        </div>
        <div className="setup-step">
          <span className="step-n">3</span>
          <div>
            <strong>
              {browser ? '启用专网 HTTPS，扫码用 Safari 打开' : '切到手机流量，扫描下一步的邀请'}
            </strong>
            {browser ? (
              <>
                <p>
                  在 Tailscale 启用 MagicDNS 和 HTTPS
                  证书。首次申请会公开本机完整域名，下一步可核对并选择是否继续。
                </p>
                <button className="text-btn" onClick={() => void external('dns')}>
                  打开专网 DNS 设置 <ArrowUpRight size={14} />
                </button>
              </>
            ) : (
              <p>
                关闭手机
                Wi-Fi，用星渡扫描电脑的新邀请，点“测试连接”，再申请控制。离开前在电脑确认共享和外出访问。
              </p>
            )}
          </div>
          <QrCode size={19} />
        </div>
        {started && info.share.error && !active ? (
          <div className="mobile-alert" role="alert">
            <CircleAlert size={16} />
            {info.share.error}
          </div>
        ) : (
          <p className="note">
            开启后会连接 Tailscale
            的协调服务，必要时通过其节点转发加密流量。登录状态保存在本机，关闭共享即断开专网。
          </p>
        )}
        {!info.mobileAvailable && (
          <div className="mobile-alert">
            <CircleAlert size={16} />
            当前版本缺少专网组件。请使用完整桌面包，或在两端安装官方客户端并选择 Tailscale 网卡。
          </div>
        )}
        <div className="mobile-setup-actions">
          <button className="secondary" onClick={close}>
            {active ? '取消连接' : '取消'}
          </button>
          {loggingIn || approval ? (
            <button className="primary" onClick={() => void external(loggingIn ? 'login' : 'manage')}>
              <ArrowUpRight size={16} />
              {loggingIn ? '登录 Tailscale' : '打开设备管理'}
            </button>
          ) : (
            <button
              className="primary"
              disabled={active || !info.mobileAvailable}
              onClick={() => {
                setStarted(true)
                agree(false)
                submit(false)
                start(browser)
              }}
            >
              {active ? (
                <LoaderCircle size={16} className="spin" />
              ) : info.mobileSaved ? (
                <Check size={16} />
              ) : (
                <Wifi size={16} />
              )}
              {active ? '连接中…' : browser ? '连接专网并检查证书' : '开启手机流量共享'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
