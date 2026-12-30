import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

// Only observe while sharing is explicitly enabled. A running observer is
// never used to dispatch input. The per-session input process checks again.
export class LinuxSession {
  private child?: ChildProcessWithoutNullStreams
  private active = false
  get ready() {
    return this.active && !!this.child && this.child.exitCode === null
  }
  stop() {
    const p = this.child
    this.child = undefined
    this.active = false
    if (p) {
      p.stdin.end()
      setTimeout(() => {
        if (p.exitCode === null && !p.killed) p.kill()
      }, 1300).unref()
    }
  }
  async begin(executable: string, onLock: (unverified: boolean) => void) {
    this.stop()
    if (
      process.platform !== 'linux' ||
      process.getuid?.() === 0 ||
      process.env.XDG_SESSION_TYPE !== 'x11' ||
      process.env.WAYLAND_DISPLAY ||
      !/^:\d{1,5}(?:\.0)?$/.test(process.env.DISPLAY || '')
    )
      return
    const p = spawn(executable, [String(process.pid), '--observe'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = p
    await new Promise<void>((resolve) => {
      let buffered = ''
      const failed = () => {
        clearTimeout(limit)
        if (p === this.child) {
          const established = this.active
          this.stop()
          if (established) onLock(buffered !== 'blocked\n')
        }
        resolve()
      }
      const limit = setTimeout(failed, 3200)
      p.on('exit', failed)
      p.on('error', failed)
      p.stdin.on('error', failed)
      p.stdout.on('data', (data) => {
        if (this.child !== p) return
        buffered += String(data)
        if (buffered.length > 64) return failed()
        if (buffered.includes('\n')) {
          if (this.active || buffered !== 'ready\n') return failed()
          buffered = ''
          clearTimeout(limit)
          this.active = true
          resolve()
        }
      })
    })
  }
}
