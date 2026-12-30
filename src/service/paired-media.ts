import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { z } from 'zod'
import { isLocalIp } from '../shared/config'
import type { IceServer } from '../shared/protocol'
import type { MediaHandler } from './single-port'

const account = z.object({
  username: z.string().regex(/^[a-zA-Z0-9_-]{24}$/),
  credential: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
})
const ready = z.object({ port: z.number().int().min(1024).max(65535), host: account, viewer: account })
export type MediaPlan = { host: IceServer; viewer: IceServer; force: boolean }
export type LivePair = {
  id: string
  plan: MediaPlan
  accept: MediaHandler
  close: () => void
}
// Only the main process selects the executable, endpoint, and session. No strings
// received from peers are passed to a command line or to connect().
export function startMediaPair(
  executable: string,
  id: string,
  origin: string,
  force: boolean,
  authorized: () => string | undefined,
  unexpected: () => void,
): Promise<LivePair | undefined> {
  const endpoint = new URL(origin)
  if (!existsSync(executable) || endpoint.protocol !== 'https:' || !isLocalIp(endpoint.hostname))
    return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const child = spawn(executable, ['--session'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        GOMAXPROCS: '2',
      },
    })
    const clients = new Set<Socket>()
    let output = '',
      started = false,
      stopped = false
    const timeout = setTimeout(() => stop(), 4000)
    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timeout)
      for (const socket of clients) socket.destroy()
      clients.clear()
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null) {
        const deadline = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill()
        }, 900)
        deadline.unref()
        child.once('close', () => clearTimeout(deadline))
      }
      if (!started) resolve(undefined)
    }
    function failed() {
      if (stopped) return
      stop()
      if (started) unexpected()
    }
    child.on('error', failed)
    child.once('exit', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (buf: string) => {
      if (stopped) return
      if (started || (output += buf).length > 1024) return failed()
      if (!output.includes('\n')) return
      let info: z.infer<typeof ready>
      try {
        info = ready.parse(JSON.parse(output))
      } catch {
        return failed()
      }
      output = ''
      if (
        info.host.username === info.viewer.username ||
        info.host.credential === info.viewer.credential
      )
        return failed()
      const plan: MediaPlan = {
        host: { urls: 'turn:127.0.0.1:' + info.port + '?transport=tcp', ...info.host },
        viewer: {
          urls: 'turn:' + endpoint.hostname + ':' + (endpoint.port || '443') + '?transport=tcp',
          ...info.viewer,
        },
        force,
      }
      const accept: MediaHandler = (incoming, source) => {
        if (stopped || !source || source !== authorized() || clients.size >= 16) {
          incoming.destroy()
          return
        }
        clients.add(incoming)
        const target = connect({ host: '127.0.0.1', port: info.port, family: 4 })
        const done = () => {
          clients.delete(incoming)
          incoming.destroy()
          target.destroy()
        }
        for (const stream of [incoming, target]) {
          stream.on('error', done)
          stream.once('close', done)
          stream.setNoDelay(true)
          stream.setTimeout(90_000, done)
        }
        incoming.pipe(target).pipe(incoming)
      }
      clearTimeout(timeout)
      started = true
      resolve({ id, plan, accept, close: stop })
    })
    child.stdin.write('starferry-pair/1\n')
  })
}
