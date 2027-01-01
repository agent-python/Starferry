import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TravelLease } from '../service/travel'
import type { PairingRoom } from '../service/room'

const location = () => join(app.getPath('userData'), 'owner-once.bin')
export const ownerLogin = {
  enabled: false,
  async prepare(room: PairingRoom, fingerprint: string) {
    if (!fingerprint || !(await safeStorage.isAsyncEncryptionAvailable()))
      throw Error('系统安全存储不可用')
    return safeStorage.encryptStringAsync(
      JSON.stringify({ fingerprint, ticket: room.standbyCheckpoint() }),
    )
  },
  arm(data: Buffer) {
    if (this.enabled || existsSync(location())) throw Error('已有待恢复授权')
    writeFileSync(location(), data, { flag: 'wx', flush: true, mode: 0o600 })
    this.enabled = true
  },
  clear() {
    if (existsSync(location())) unlinkSync(location())
    this.enabled = false
  },
  async take(host: string, fingerprint: string, eligible: boolean) {
    if (!existsSync(location())) return
    let data: Buffer
    try {
      data = readFileSync(location())
    } finally {
      this.clear()
    }
    if (!eligible || !fingerprint || !(await safeStorage.isAsyncEncryptionAvailable()))
      throw Error('登录恢复条件已变化，请重新授权')
    const { result } = await safeStorage.decryptStringAsync(data)
    const saved = JSON.parse(result)
    if (saved.fingerprint !== fingerprint) throw Error('专网证书已变化')
    return TravelLease.restore(saved.ticket, host, Date.now())
  },
}
