import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { WakeAdapter } from '../shared/companion'

// Fixed local query. Never evaluate an adapter name, MAC or any input from UI.
const query = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$devices=@(Get-NetAdapter -Physical | Sort-Object -Property @{Expression={$_.Status -eq 'Up'};Descending=$true},ifIndex)
$wakes=@()
try { $wakes=@(Get-CimInstance -Namespace root/wmi -ClassName MSPower_DeviceWakeEnable -ErrorAction Stop) } catch {}
$rows=@(foreach ($nic in $devices){
  if(!$nic.MacAddress){continue}
  $s5=$null
  $magic=$null
  $armed=$null
  $props=@()
  try { $props=@($nic | Get-NetAdapterAdvancedProperty -AllProperties -ErrorAction Stop) } catch {}
  foreach($prop in $props){
    $value=[string](@($prop.RegistryValue)[0])
    if($prop.RegistryKeyword -eq 'S5WakeOnLan'){$s5=$value}
    if($prop.RegistryKeyword -eq '*WakeOnMagicPacket'){$magic=$value}
  }
  if($null -eq $magic){
    try {$magic=[string](($nic | Get-NetAdapterPowerManagement -ErrorAction Stop).WakeOnMagicPacket)}catch{}
  }
  if($nic.PnPDeviceID){
    $matchesForDevice=@($wakes | Where-Object {$_.InstanceName -match ('^'+[regex]::Escape($nic.PnPDeviceID)+'(_[0-9]+)?$')})
    if($matchesForDevice.Count -eq 1){$armed=$matchesForDevice[0].Enable}
  }
  [PSCustomObject]@{name=[string]$nic.Name;mac=[string]$nic.MacAddress;online=($nic.Status -eq 'Up');s5=$s5;magic=$magic;armed=$armed}
})
ConvertTo-Json -InputObject $rows -Compress
`
const bit = z
  .unknown()
  .optional()
  .transform((v) =>
    v === true || v === '1' || v === 'Enabled'
      ? true
      : v === false || v === '0' || v === 'Disabled'
        ? false
        : null,
  )
const row = z.object({
  name: z.string().min(1).max(256),
  mac: z.string().regex(/^(?:[a-f0-9]{2}-){5}[a-f0-9]{2}$/i),
  online: z.boolean(),
  s5: bit,
  magic: bit,
  armed: bit,
})
export function parseAdapters(raw: string): WakeAdapter[] {
  return z
    .array(z.unknown())
    .parse(JSON.parse(raw))
    .flatMap((v) => {
      const result = row.safeParse(v)
      return result.success ? [result.data] : []
    })
}
export async function inspectWake() {
  if (process.platform !== 'win32') throw Error('仅支持 Windows')
  try {
    const exe = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const { stdout } = await promisify(execFile)(
      exe,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query],
      { windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 131072 },
    )
    return parseAdapters(stdout)
  } catch {
    throw Error('未能读取 Windows 网卡状态，请在设备管理器中手动检查。')
  }
}
