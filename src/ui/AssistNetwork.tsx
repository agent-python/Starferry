import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { localNetworks, type AssistAdapter } from '../client/assist'
import { IconButton } from './common'

export function AssistNetwork({
  token,
  address,
  choose,
}: {
  token: string
  address: string
  choose: (addr: string) => void
}) {
  const [adapters, list] = useState<AssistAdapter[]>()
  const [error, setError] = useState('')
  const [generation, reload] = useState(0)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6500)
    choose('')
    list(undefined)
    setError('')
    void localNetworks(token, controller.signal)
      .then((current) => {
        if (!active) return
        list(current)
        if (current.length) choose(current[0].address)
        else setError('没有找到可用的局域网网卡，请连接可信网络后重新检测。')
      })
      .catch(() => {
        if (active) setError('无法读取本机网卡。启动页 10 分钟内有效，请关闭页面后重新打开轻协助。')
      })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [token, generation, choose])
  return (
    <div className="assist-net">
      <label htmlFor="assist-interface">提供共享的局域网网卡</label>
      <div className="inline">
        <select
          id="assist-interface"
          value={address}
          disabled={!adapters?.length}
          onChange={(e) => choose(e.target.value)}
        >
          {!adapters?.length && (
            <option value="">{adapters || error ? '暂无可用网卡' : '正在读取网卡…'}</option>
          )}
          {adapters?.map((item) => (
            <option key={item.name + item.address} value={item.address}>
              {item.name} · {item.address}
            </option>
          ))}
        </select>
        <IconButton title="重新检测网卡" onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={17} />
        </IconButton>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  )
}
