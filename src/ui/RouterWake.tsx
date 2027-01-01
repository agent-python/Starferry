import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { routerWakePage } from '../shared/router-wake'

export function RouterWake({ qr = false }: { qr?: boolean }) {
  const [ip, setIP] = useState('')
  const [code, setCode] = useState({ page: '', image: '' })
  const page = routerWakePage(ip.trim())
  useEffect(() => {
    if (!qr || !page) return
    let stop = false
    void QRCode.toDataURL(page, { width: 288, margin: 4 })
      .then((image) => {
        if (!stop) setCode({ page, image })
      })
      .catch(() => {})
    return () => {
      stop = true
    }
  }, [qr, page])
  return (
    <details className="pocket-route">
      <summary>用 OpenWrt 路由器唤醒</summary>
      <div className="stack">
        <small>
          路由器需已安装 luci-app-wol 并启用 HTTPS。手机先连家庭 Wi-Fi 或能访问路由器的系统
          VPN。请勿把管理页面暴露到公网。
        </small>
        <label>
          路由器内网 IPv4
          <input
            type="text"
            value={ip}
            maxLength={15}
            placeholder="192.168.1.1"
            onChange={(e) => setIP(e.target.value)}
          />
        </label>
        {ip && !page && <small>请输入完整的内网地址，无需协议或端口。</small>}
        {page && (
          <>
            <small>
              {qr ? '扫码或复制' : '复制'}下方地址到系统浏览器，核对地址与证书后登录，选择电脑有线网卡的
              MAC，手动发送唤醒包。
            </small>
            <input
              aria-label="路由器唤醒页地址"
              readOnly
              value={page}
              onFocus={(e) => e.currentTarget.select()}
            />
            {qr && code.page === page && (
              <img
                src={code.image}
                alt="路由器唤醒页二维码"
                style={{ width: 216, maxWidth: '100%', height: 'auto' }}
              />
            )}
          </>
        )}
      </div>
    </details>
  )
}
