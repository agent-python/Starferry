import { spawn } from 'node:child_process'
import { connect, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { isMeshIp, isMeshName } from '../shared/config'
import { mobileRoute, type MobileRoute } from '../shared/protocol'
import type { MediaHandler } from './single-port'

const address = z.string().max(15).refine(isMeshIp)
export const loginURL = z.string().regex(/^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9_-]{4,256}$/)
export const stateSnapshot = z
  .string()
  .min(4)
  .max(2_796_204)
  .refine((v) => Buffer.from(v, 'base64').toString('base64') === v)
export const termsURL = z
  .string()
  .max(220)
  .regex(/^https:\/\/letsencrypt\.org\/documents\/LE-SA-[A-Za-z0-9_.-]{1,140}\.pdf$/)
const domain = z.string().max(135).refine(isMeshName)
const certificate = z
  .object({
    type: z.literal('certificateReady'),
    domain,
    cert: z.string().min(64).max(32768),
    key: z.string().min(64).max(4096),
  })
  .strict()
const certificateError = {
  dns: '请先在 Tailscale 的 DNS 设置中启用 MagicDNS 和 HTTPS 证书，再重试。也可使用安卓专网邀请。',
  directory: '暂时无法读取证书服务条款，请核对网络或改用安卓专网邀请。',
  limited: '证书申请过于频繁，请稍后再试。可先用安卓专网邀请。',
  issue: '申请证书失败，请确认专网 HTTPS 配置和网络连通性，至少 5 分钟后再试。',
  storage: '本机未能安全保存证书信息，已停止共享。',
  trust: '证书与本机身份不符或有效期不足，已停止共享。',
  cancel: '已取消证书申请，或专网身份发生变化。',
}
export const mobileEvent = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('review'),
      domain,
      terms: termsURL,
      nonce: z.string().regex(/^[a-f0-9]{32}$/),
    })
    .strict(),
  z.object({ type: z.literal('issuing') }).strict(),
  certificate,
  z
    .object({
      type: z.literal('certificateError'),
      issue: z.enum(['dns', 'directory', 'limited', 'issue', 'storage', 'trust', 'cancel']),
    })
    .strict(),
  z.object({ type: z.literal('login'), url: loginURL }).strict(),
  z.object({ type: z.literal('approval') }).strict(),
  z.object({ type: z.literal('save'), snapshot: stateSnapshot }).strict(),
  z.object({ type: z.literal('online'), address }).strict(),
  z.object({ type: z.literal('rechecking') }).strict(),
  z.object({ type: z.literal('confirmed') }).strict(),
  z.object({ type: z.literal('rejected'), issue: z.enum(['identity', 'timeout']) }).strict(),
  z.object({ type: z.literal('path'), address, path: mobileRoute }).strict(),
  z
    .object({
      type: z.literal('client'),
      address,
      port: z.number().int().min(1024).max(65535),
      ticket: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
    })
    .strict(),
])

type Site = Pick<z.infer<typeof certificate>, 'domain' | 'cert' | 'key'>
export function validateSite(value: Site) {
  try {
    if (!isMeshName(value.domain)) return false
    const leaf = new X509Certificate(value.cert)
    return (
      !leaf.ca &&
      leaf.checkHost(value.domain, { wildcards: false, subject: 'never' }) === value.domain &&
      leaf.checkPrivateKey(createPrivateKey(value.key)) &&
      Date.parse(leaf.validFrom) <= Date.now() &&
      Date.parse(leaf.validTo) > Date.now() + 24 * 60 * 60 * 1000
    )
  } catch {
    return false
  }
}
export type MobileOptions = {
  browser?: boolean
  executable: string
  snapshot?: string
  progress: (state: 'login' | 'approval' | 'review' | 'issuing', domain?: string) => void
  save: (value: string) => Promise<void>
  offline: (message: string) => void
  checking?: (value: boolean) => void
  path?: (address: string, path: MobileRoute) => void
}

export type MobileNode = {
  address: Promise<string>
  login: () => string
  site: () => Site | undefined
  terms: () => string
  agree: () => void
  attach: (accept: MediaHandler) => void
  close: () => void
}

// The helper only places accepted private sockets on a one-use local listener.
// The user-chosen website or peer never selects the local address or port.
export function receiveMobileSocket(
  client: Extract<z.infer<typeof mobileEvent>, { type: 'client' }>,
  accept: MediaHandler,
): Socket {
  const socket = connect({ host: '127.0.0.1', port: client.port, family: 4 })
  const fail = () => socket.destroy()
  socket.on('error', fail)
  socket.setTimeout(4800, fail)
  socket.once('connect', () => {
    socket.setNoDelay(true)
    socket.setTimeout(0)
    socket.off('timeout', fail)
    socket.write(Buffer.from(client.ticket, 'base64'))
    accept(socket, client.address)
  })
  return socket
}

export function newMobileNode(options: MobileOptions): MobileNode {
  // In particular, never consume machine-wide TS_AUTHKEY, OAuth settings, or
  // a coordination server supplied by an environment variable.
  const fields = [
    'SystemRoot',
    'USERPROFILE',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'LOCALAPPDATA',
    'APPDATA',
    'XDG_RUNTIME_DIR',
    'LANG',
  ]
  const env: NodeJS.ProcessEnv = { GOMAXPROCS: '3' }
  for (const key of fields) if (process.env[key]) env[key] = process.env[key]
  const child = spawn(options.executable, ['--share'], {
    windowsHide: true,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let login = '',
    ready = false,
    onlineReceived = false,
    rechecking = false,
    closed = false,
    accept: MediaHandler | undefined
  let review: Extract<z.infer<typeof mobileEvent>, { type: 'review' }> | undefined
  let requested: string | undefined
  let issued: Site | undefined
  const sockets = new Set<Socket>()
  let resolve!: (value: string) => void, reject!: (reason: Error) => void
  const promise = new Promise<string>((yes, no) => {
    resolve = yes
    reject = no
  })
  const online = { promise, resolve, reject }
  const timer = setTimeout(() => fail('登录等待超时，请重新开启手机流量共享'), 360_000)
  function halt() {
    if (closed) return
    closed = true
    login = ''
    accept = undefined
    review = undefined
    issued = undefined
    requested = undefined
    clearTimeout(timer)
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      const closeTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }, 2800)
      closeTimer.unref()
      child.once('close', () => clearTimeout(closeTimer))
    }
  }
  function fail(message: string) {
    if (closed) return
    halt()
    if (ready) options.offline(message)
    else online.reject(Error(message))
  }
  const unavailable = () =>
    fail(
      ready
        ? '手机专网已离线，已停止共享。请检查网络及 Tailscale 的登录状态。'
        : '未能接入手机专网。请检查电脑联网状态和 Tailscale 登录，或改用自托管中继。',
    )
  child.on('error', unavailable)
  // A final certificate or DNS error can still be in the stdout pipe at
  // exit. Wait for close so that the specific error reaches the setup panel.
  child.once('close', unavailable)
  child.stdin.on('error', unavailable)
  child.stdout.on('error', unavailable)
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let saving = Promise.resolve()
  lines.on('line', (line) => {
    if (closed) return
    let msg: z.infer<typeof mobileEvent>
    try {
      if (line.length > 2_900_000) throw Error()
      msg = mobileEvent.parse(JSON.parse(line))
    } catch {
      return unavailable()
    }
    switch (msg.type) {
      case 'review':
        if (!options.browser || ready || review || issued || requested) return unavailable()
        login = ''
        review = msg
        options.progress('review', msg.domain)
        break
      case 'issuing':
        if (!options.browser || !requested || review || issued || ready) return unavailable()
        options.progress('issuing', requested)
        break
      case 'certificateError':
        if (!options.browser || ready) return unavailable()
        return fail(certificateError[msg.issue])
      case 'certificateReady':
        if (
          !options.browser ||
          ready ||
          review ||
          issued ||
          (requested && msg.domain !== requested) ||
          !validateSite(msg)
        )
          return unavailable()
        issued = { domain: msg.domain, cert: msg.cert, key: msg.key }
        break
      case 'save': {
        const { snapshot } = msg
        saving = saving
          .then(() => (closed ? undefined : options.save(snapshot)))
          .catch(() => fail('无法安全保存专网登录信息，已关闭连接'))
        break
      }
      case 'login':
      case 'approval':
        if (ready || review || requested || issued) return unavailable()
        login = msg.type === 'login' ? msg.url : ''
        options.progress(msg.type)
        break
      case 'online': {
        if (onlineReceived || review || !!options.browser !== !!issued) return unavailable()
        onlineReceived = true
        login = ''
        const { address } = msg
        void saving.then(() => {
          if (closed || ready) return
          clearTimeout(timer)
          ready = true
          online.resolve(address)
        })
        break
      }
      case 'rechecking':
        if (!onlineReceived || rechecking) return unavailable()
        rechecking = true
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        options.checking?.(true)
        break
      case 'confirmed':
        if (!rechecking) return unavailable()
        rechecking = false
        options.checking?.(false)
        break
      case 'rejected':
        return fail(
          msg.issue === 'identity'
            ? '电脑专网身份或授权已变化，共享已结束。请在电脑上重新登录并发起共享。'
            : '电脑专网未能在 15 秒内恢复，共享已结束。请检查电脑网络后重新开启。',
        )
      case 'path':
        if (!rechecking && ready && accept) options.path?.(msg.address, msg.path)
        break
      case 'client': {
        if (rechecking || !accept || !ready || sockets.size >= 40) break
        const socket = receiveMobileSocket(msg, accept)
        sockets.add(socket)
        socket.once('close', () => sockets.delete(socket))
        break
      }
    }
  })
  child.stdin.write(
    JSON.stringify({
      version: 'starferry-mobile/1',
      snapshot: options.snapshot,
      browser: options.browser || undefined,
    }) + '\n',
  )
  return {
    address: online.promise,
    login: () => login,
    terms: () => review?.terms || '',
    site: () => issued,
    agree() {
      if (!options.browser || ready || closed || !review || issued || requested)
        throw Error('本次证书申请已结束')
      requested = review.domain
      const token = review.nonce
      review = undefined
      child.stdin.write(token + '\n')
    },
    attach(handler) {
      if (!closed && ready) accept = handler
    },
    close() {
      if (closed) return
      halt()
      if (!ready) online.reject(Error('已取消手机流量共享'))
    },
  }
}
