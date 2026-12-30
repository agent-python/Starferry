import { useState } from 'react'
import { Archive, CheckCircle2, Server } from 'lucide-react'
import { setupDomain, type SetupDraft } from '../shared/setup'
import type { Settings } from '../shared/config'
import { Field, Modal, reason, Switch } from './common'
import './server-setup.css'

type Props = {
  value: Settings['network']
  ready: boolean
  change: (network: Partial<Settings['network']>) => void
}
export function ServerSetup({ value, ready, change }: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Field
        label="新建自托管服务"
        hint={ready ? '已有域名和服务器时，可在本机生成带独立密钥的部署包。' : '请先关闭共享和连接。'}
      >
        <button className="secondary" disabled={!ready} onClick={() => setOpen(true)}>
          <Archive size={16} />
          创建服务器部署包
        </button>
      </Field>
      {open && <Creator value={value} ready={ready} change={change} close={() => setOpen(false)} />}
    </>
  )
}
function Creator({ value, ready, change, close }: Props & { close: () => void }) {
  const [input, setInput] = useState('')
  const domain = setupDomain(input)
  const [web, setWeb] = useState(false)
  const [fill, setFill] = useState(
    () =>
      !(
        value.relay ||
        value.token ||
        value.signalProxy ||
        value.managedTurn ||
        value.relayOnly ||
        value.ice.length
      ),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  function apply(draft: SetupDraft) {
    if (fill)
      change({
        ...draft,
        ice: [],
        signalProxy: '',
        managedTurn: value.relayOnly,
        relayOnly: value.relayOnly,
      })
    setSaved(draft.relay)
  }
  async function create() {
    if (!domain || busy || !ready) return
    setBusy(true)
    setError('')
    try {
      const result = await window.star!.setupServer(domain, web)
      if (result) apply(result)
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={saved ? '部署包已保存' : '创建服务器部署包'}
      onClose={() => {
        if (!busy) close()
      }}
      icon={saved ? <CheckCircle2 size={21} /> : <Server size={21} />}
    >
      {saved ? (
        <div className="stack server-setup">
          <div className="hint-row" role="status">
            {fill ? '已填入信令地址和密钥，设置尚未保存。' : '原网络设置保持不变。'}
          </div>
          <ol>
            <li>将域名解析到自己的服务器。使用安全方式传输压缩包，解压后打开「启动说明.txt」。</li>
            <li>
              按说明在服务器上启动 Docker Compose，等待 HTTPS 证书签发。
              {value.relayOnly && fill ? '保留了仅通过中继的要求，请先配置服务端临时 TURN 账号。' : ''}
            </li>
            <li>
              检查服务状态 <code>{saved}/healthz</code>，
              {fill
                ? '再回到网络页检查连接并保存设置。'
                : '需要接入时，在网络页填写地址和 .env 内的注册密钥。'}
            </li>
          </ol>
          <p className="note">主控端只需邀请信息。不要把私人部署包或注册密钥发给访客。</p>
          <button className="primary" onClick={close}>
            返回网络设置
          </button>
        </div>
      ) : (
        <form
          className="stack server-setup"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <p>
            适用于新服务。准备好域名和支持 Docker Compose 的服务器后，在本机生成一份私人
            ZIP。此操作不会联网部署。
          </p>
          <label>
            <strong>服务器域名</strong>
            <input
              aria-label="服务器域名"
              autoFocus
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              type="text"
              maxLength={320}
              placeholder="remote.example.net"
              value={input}
              disabled={busy}
              onChange={(e) => {
                setInput(e.target.value)
                setError('')
              }}
            />
          </label>
          <small className={input && !domain ? 'danger-text' : 'note'}>
            {domain ? '服务地址　https://' + domain : '请输入独立域名，无需端口和路径。'}
          </small>
          <Field label="允许临时网页共享" hint="以后可由被控端签发一次性网页共享链接。">
            <Switch label="允许临时网页共享" checked={web} onChange={setWeb} disabled={busy} />
          </Field>
          <Field
            label="回填到本机设置草稿"
            hint={
              fill &&
              (value.relay ||
                value.token ||
                value.ice.length ||
                value.managedTurn ||
                value.relayOnly ||
                value.signalProxy)
                ? '将替换地址和密钥，清除原代理及 STUN / TURN 配置。' +
                  (value.relayOnly ? '保留仅中继要求，需要配置服务端 TURN。' : '')
                : '回填后可先检查连接，确认可用再保存。'
            }
          >
            <Switch label="回填到本机设置草稿" checked={fill} onChange={setFill} disabled={busy} />
          </Field>
          <div className="setup-warning">
            包内的 .env
            含明文注册密钥。请保存到私有目录，避免同步到公共网盘。更新已有服务时请保留原密钥。
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="button" className="secondary" disabled={busy} onClick={close}>
              取消
            </button>
            <button type="submit" className="primary" disabled={!domain || !ready || busy}>
              <Archive size={16} />
              {busy ? '正在生成…' : '保存私人部署包'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
