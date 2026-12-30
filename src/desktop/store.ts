import { hostname } from 'node:os'
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFileSync, renameSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { settings, defaults, type Settings } from '../shared/config'
import { DEVICE_ID, SHORT_CODE } from '../shared/protocol'
import { trustedList, mergePair, type PairRecord } from './pairing'
import { bookSchema, type ConnectionBook } from '../shared/book'
import type { Identity } from '../service/certificate'
const derive = promisify(scrypt)
type Verifier = { salt: string; digest: string }
type Stored = {
  id: string
  settings: Settings
  lock?: Verifier
  custom?: Verifier
  cert?: Identity
  mobileCert?: Identity
  mobileState?: string
  book?: ConnectionBook
  pairs?: PairRecord[]
}
async function hashCode(value: string): Promise<Verifier> {
  const salt = randomBytes(16).toString('hex')
  return { salt, digest: ((await derive(value, salt, 32)) as Buffer).toString('hex') }
}
async function matches(verifier: Verifier, value: string) {
  const candidate = (await derive(value, verifier.salt, 32)) as Buffer
  return timingSafeEqual(candidate, Buffer.from(verifier.digest, 'hex'))
}
export class Store {
  private data: Stored
  private path: string
  private failures = 0
  private checking = false
  private until = 0
  locked = false
  private queue = Promise.resolve()
  static async open(dir: string, alias?: string) {
    const store = new Store(dir, alias)
    await store.load()
    return store
  }
  private constructor(dir: string, alias?: string) {
    mkdirSync(dir, { recursive: true })
    this.path = join(dir, 'client.bin')
    this.data = {
      id: String(randomInt(100_000_000, 1_000_000_000)),
      settings: defaults(alias || hostname().slice(0, 40) || '我的电脑'),
    }
  }
  private async load() {
    if (existsSync(this.path)) {
      const packet = readFileSync(this.path)
      if (packet[0] !== 1 && packet[0] !== 0) throw Error('无法读取本机配置版本')
      const secret =
        packet[0] === 1 ? await safeStorage.decryptStringAsync(packet.subarray(1)) : undefined
      const json = secret?.result ?? packet.subarray(1).toString('utf8')
      const state = JSON.parse(json) as Stored
      if (!DEVICE_ID.test(state.id)) throw Error('设备配置无效')
      const pairs =
        secret && state.pairs
          ? trustedList.parse(state.pairs).filter((p) => p.expires > Date.now())
          : []
      this.data = {
        ...state,
        pairs,
        book: state.book ? bookSchema.parse(state.book) : undefined,
        settings: settings.parse({ ...this.data.settings, ...state.settings }),
      }
      this.locked = Boolean(this.data.lock)
      // Migrate older public preferences without trusting any plaintext credentials.
      if (!secret) {
        this.data.cert = undefined
        this.data.mobileCert = undefined
        this.data.mobileState = undefined
        this.data.custom = undefined
        this.data.settings.network = { ...this.data.settings.network, token: '', ice: [] }
      }
      if (!secret || secret.shouldReEncrypt) await this.save({})
    } else await this.save({})
  }
  get id() {
    return this.data.id
  }
  get prefs() {
    return this.data.settings
  }
  get book() {
    return this.data.book
  }
  saveBook(book: ConnectionBook) {
    return this.save({ book: bookSchema.parse(book) })
  }
  async rotateIdentity() {
    let id: string
    do id = String(randomInt(100_000_000, 1_000_000_000))
    while (id === this.id)
    await this.save({
      id,
      pairs: [],
      cert: undefined,
      custom: undefined,
      mobileCert: undefined,
      mobileState: undefined,
    })
  }
  get hasCustomCode() {
    return !!this.data.custom
  }
  async acceptsCode(value: string) {
    const saved = this.data.custom
    return (
      !!saved &&
      !this.locked &&
      SHORT_CODE.test(value) &&
      (await matches(saved, value)) &&
      !this.locked &&
      saved === this.data.custom
    )
  }
  async customize(pin: string, value: string) {
    if (this.locked || !(await this.verify(pin))) throw Error('本机安全码不正确')
    if (typeof value !== 'string' || (value && !SHORT_CODE.test(value))) throw Error('请填写 8 位数字')
    if (
      value &&
      (/^(\d{1,4})\1+$/.test(value) ||
        '01234567890123456789'.includes(value) ||
        '98765432109876543210'.includes(value))
    )
      throw Error('请避免重复或连续数字')
    if (value && this.data.lock && (await matches(this.data.lock, value)))
      throw Error('请勿与本机安全码相同')
    const custom = value ? await hashCode(value) : undefined
    if (this.locked) throw Error('本机已锁定')
    await this.save({ custom })
  }
  get pairs() {
    return this.data.pairs || []
  }
  changePair(action: PairRecord | string) {
    const result = this.queue.then(() => {
      const pairs =
        typeof action === 'string'
          ? this.pairs.filter((r) => r.id !== action && r.expires > Date.now())
          : mergePair(this.pairs, action)
      return this.commit({ ...this.data, pairs })
    })
    this.queue = result.catch(() => {})
    return result
  }
  get hasLock() {
    return !!this.data.lock
  }
  get mobileState() {
    return this.data.mobileState
  }
  get mobileCert() {
    return this.data.mobileCert
  }
  saveMobile(value: string) {
    return this.save({ mobileState: value })
  }
  saveMobileCert(cert: Identity) {
    return this.save({ mobileCert: cert })
  }
  forgetMobile() {
    return this.save({ mobileCert: undefined, mobileState: undefined })
  }
  get cert() {
    return this.data.cert
  }
  saveCert(cert: Identity) {
    return this.save({ cert })
  }
  saveSettings(value: Settings) {
    return this.save({ settings: settings.parse(value) })
  }
  private save(patch: Partial<Stored>) {
    const result = this.queue.then(() => this.commit({ ...this.data, ...patch }))
    this.queue = result.catch(() => {})
    return result
  }
  private async commit(state: Stored) {
    const secure =
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    if (!secure) throw Error('系统安全存储不可用，本机配置未更改')
    const buffer = await safeStorage.encryptStringAsync(JSON.stringify(state))
    const tmp = this.path + '.' + randomBytes(12).toString('hex') + '.tmp'
    writeFileSync(tmp, Buffer.concat([Buffer.from([1]), buffer]), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
    try {
      renameSync(tmp, this.path)
    } catch (e) {
      try {
        unlinkSync(tmp)
      } catch {}
      throw e
    }
    this.data = state
  }
  async verify(value: string) {
    if (!this.data.lock) return true
    if (this.checking) return false
    if (Date.now() < this.until)
      throw Error('请在 ' + Math.ceil((this.until - Date.now()) / 1000) + ' 秒后重试')
    if (typeof value !== 'string' || value.length > 64) return false
    this.checking = true
    try {
      const ok = await matches(this.data.lock, value)
      if (ok) this.failures = 0
      else if (++this.failures >= 5)
        this.until = Date.now() + Math.min(60_000, (this.failures - 4) * 10_000)
      return ok
    } finally {
      this.checking = false
    }
  }
  async change(oldPin: string, newPin: string) {
    if (this.locked || !(await this.verify(oldPin))) return false
    if (newPin && !/^\d{6,12}$/.test(newPin)) throw Error('请使用 6 到 12 位数字')
    if (newPin && (await this.acceptsCode(newPin)))
      throw Error('本机安全码不能与局域网自定义验证码相同')
    const lock = newPin ? await hashCode(newPin) : undefined
    if (this.locked) return false
    await this.save({ lock })
    return true
  }
}
