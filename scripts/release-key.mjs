// Offline update identity. Only the public SPKI belongs in source archives.
// The encrypted PKCS#8 file must be retained by the Windows account which signs future releases.
import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const publicFiles = ['src/shared/release-identity.ts', 'android/src/ReleaseIdentity.java']
function vault() {
  if (!process.env.STAR_RELEASE_KEYS) throw Error('请先指定用户私有的 STAR_RELEASE_KEYS 目录')
  const dir = resolve(process.env.STAR_RELEASE_KEYS)
  if (dir === process.cwd() || dir.startsWith(process.cwd() + '\\'))
    throw Error('签名目录必须位于项目源码之外')
  return join(dir, 'updates-v1.dpapi')
}
function protect(bytes, encrypt) {
  if (process.platform !== 'win32') throw Error('本发布凭据绑定 Windows 用户')
  const powershell = join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const op = encrypt ? 'Protect' : 'Unprotect'
  const proc = spawnSync(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
        '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
        '$r=[Security.Cryptography.ProtectedData]::' +
        op +
        '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
        '[Console]::Write([Convert]::ToBase64String($r))',
    ],
    { input: bytes.toString('base64'), windowsHide: true },
  )
  if (proc.status !== 0) throw Error('无法使用当前 Windows 账户保护或读取本地发布密钥')
  return Buffer.from(proc.stdout.toString(), 'base64')
}
const pub = (k) => createPublicKey(k).export({ type: 'spki', format: 'der' }).toString('base64')
export function releaseKey() {
  const material = protect(readFileSync(vault()), false)
  try {
    const key = createPrivateKey({ key: material, type: 'pkcs8', format: 'der' })
    for (const path of publicFiles)
      if (!readFileSync(path, 'utf8').includes(pub(key))) throw Error('更新密钥与应用公钥不一致')
    return key
  } finally {
    material.fill(0)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const path = vault()
  if (process.argv[2] === '--init') {
    if (existsSync(path) || publicFiles.some(existsSync)) throw Error('拒绝重建已有发布身份')
    mkdirSync(resolve(process.env.STAR_RELEASE_KEYS), { recursive: true })
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
    const buffer = privateKey.export({ type: 'pkcs8', format: 'der' })
    try {
      writeFileSync(path, protect(buffer, true), { flag: 'wx', mode: 0o600 })
    } finally {
      buffer.fill(0)
    }
    const key = pub(privateKey)
    writeFileSync(publicFiles[0], "export const releaseSpki = '" + key + "'\n", { flag: 'wx' })
    writeFileSync(
      publicFiles[1],
      'package app.starferry.pocket;\nfinal class ReleaseIdentity { static final String SPKI="' +
        key +
        '"; }\n',
      { flag: 'wx' },
    )
  }
  releaseKey()
  console.log('Update identity verified for both client platforms')
}
