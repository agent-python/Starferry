// Generate an x64 per-user MSI from the verified Windows build. No custom actions or services.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, resolve, relative, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { version, release } from './release-path.mjs'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export const family = 'B09374CB-1AFC-40DC-BABD-D7C88AEDBDE2'
const label = '星渡远程'
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
const id = (s) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const guid = (s) =>
  id(s)
    .replace(/^(........)(....)(....)(....)(.*)$/, '$1-$2-$3-$4-$5')
    .toUpperCase()
function run(tool, args) {
  const result = spawnSync(join(process.env.WIX_BIN, tool + '.exe'), args, {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) throw Error(tool + ' ' + (result.error || result.stdout + result.stderr))
  if (result.stdout.trim()) console.log(result.stdout.trim())
}
export function buildMSI(src, out, ver, probe = '') {
  assert.equal(process.platform, 'win32')
  assert.match(ver, /^\d+\.\d+\.\d+$/)
  assert(!probe || /^[a-f\d]{12}$/.test(probe))
  const title = probe ? 'Starferry Test ' + probe : label
  const folder = probe ? 'Starferry-Test-' + probe : 'StarferryDesktop'
  const code = probe ? guid('qa/' + probe) : family
  const product = guid(code + '/' + ver)
  const registry = 'Software\\Starferry\\' + (probe ? 'Test' + probe : 'Installer')
  const files = fs.readdirSync(src, { recursive: true, withFileTypes: true })
  const data = [],
    refs = []
  const dirs = new Map([['', 'INSTALLFOLDER']])
  for (const f of files) {
    const path = join(f.parentPath, f.name)
    const rel = relative(src, path).replaceAll('\\', '/')
    assert(!f.isSymbolicLink() && fs.realpathSync(path) === resolve(path))
    if (f.isDirectory()) {
      dirs.set(rel, 'D' + id(rel))
      continue
    }
    assert(f.isFile() && !rel.startsWith('../') && !rel.includes('$('))
    data.push({ rel, path, name: f.name, dir: dirname(rel) === '.' ? '' : dirname(rel) })
  }
  data.sort((a, b) => a.rel.localeCompare(b.rel, 'en'))
  if (!probe)
    for (const file of ['星渡远程.exe', 'resources/app.asar', 'resources/native/StarMobile.exe'])
      assert(data.some((d) => d.rel === file))
  const main = data.find((f) => f.name === '星渡远程.exe')
  assert(main)
  const reg = (key) =>
    '<RegistryValue Root="HKCU" Key="' +
    registry +
    '" Name="' +
    key +
    '" Value="1" Type="integer" KeyPath="yes" />'
  function contents(dir) {
    let body = ''
    for (const [name, d] of dirs) {
      if (!name || (dirname(name) === '.' ? '' : dirname(name)) !== dir) continue
      body +=
        '<Directory Id="' +
        d +
        '" Name="' +
        escape(name.split('/').at(-1)) +
        '">' +
        contents(name) +
        '</Directory>'
    }
    for (const item of data.filter((f) => f.dir === dir)) {
      const key = 'C' + id(item.rel)
      refs.push(key)
      body +=
        '<Component Id="' +
        key +
        '" Guid="' +
        guid(code + '|' + item.rel) +
        '" Win64="yes">' +
        reg(key) +
        '<File Id="F' +
        id(item.rel) +
        '" Name="' +
        escape(item.name) +
        '" Source="' +
        escape(item.path) +
        '" Checksum="yes">' +
        (item === main && !probe
          ? '<Shortcut Id="AppDesktop" Directory="DesktopFolder" Name="星渡远程" Advertise="no" WorkingDirectory="INSTALLFOLDER" Icon="AppIcon.exe"/><Shortcut Id="AppStart" Directory="ProgramMenuFolder" Name="星渡远程" Advertise="no" WorkingDirectory="INSTALLFOLDER" Icon="AppIcon.exe"><ShortcutProperty Key="System.AppUserModel.ID" Value="com.starferry.desktop"/></Shortcut>'
          : '') +
        '</File></Component>'
    }
    const cleanup = 'R' + id(dir)
    refs.push(cleanup)
    return (
      body +
      '<Component Id="' +
      cleanup +
      '" Guid="' +
      guid(code + '|directory|' + dir) +
      '" Win64="yes">' +
      reg(cleanup) +
      '<RemoveFolder Id="' +
      cleanup +
      '" On="uninstall"/></Component>'
    )
  }
  const tree = contents('')
  const icon = probe
    ? ''
    : '<Icon Id="AppIcon.exe" SourceFile="' +
      escape(resolve('build/star.ico')) +
      '"/><Property Id="ARPPRODUCTICON" Value="AppIcon.exe"/>'
  const desktop = probe ? '' : '<Directory Id="DesktopFolder" Name="Desktop"/>'
  const link = probe ? '' : '<Directory Id="ProgramMenuFolder" Name="Programs"/>'
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
 <Product Id="${product}" Name="${title}" Language="2052" Codepage="936" Version="${ver}" Manufacturer="Starferry" UpgradeCode="${code}">
  <Package InstallerVersion="500" Compressed="yes" SummaryCodepage="936" InstallScope="perUser" InstallPrivileges="limited" Platform="x64"/>
  <MajorUpgrade Schedule="afterInstallInitialize" DowngradeErrorMessage="已安装更高版本的星渡远程，请保留现有版本。"/>
  <MediaTemplate EmbedCab="yes" CompressionLevel="medium"/>
  <Condition Message="请使用 Windows 10 或更高版本的 64 位系统。">Installed OR (VersionNT64 AND WindowsBuild &gt;= 9600)</Condition>
  <Property Id="ARPURLINFOABOUT" Value="https://starferry.bruceai.cn/"/>
  <Property Id="ARPNOMODIFY" Value="1"/>
  <Property Id="MSIRESTARTMANAGERCONTROL" Value="DisableShutdown"/>
  ${icon}
  <Directory Id="TARGETDIR" Name="SourceDir">
    <Directory Id="LocalAppDataFolder"><Directory Id="INSTALLFOLDER" Name="${folder}">${tree}</Directory></Directory>
    ${link}${desktop}
  </Directory>
  <Feature Id="Complete" Title="${title}" Level="1" Absent="disallow">${refs.map((i) => '<ComponentRef Id="' + i + '"/>').join('')}</Feature>
  <UI Id="StarferryUI">
   <TextStyle Id="WixUI_Font_Normal" FaceName="Microsoft YaHei UI" Size="9"/>
   <TextStyle Id="WixUI_Font_Bigger" FaceName="Microsoft YaHei UI" Size="13" Bold="yes"/>
   <TextStyle Id="WixUI_Font_Title" FaceName="Microsoft YaHei UI" Size="9" Bold="yes"/>
   <Property Id="DefaultUIFont" Value="WixUI_Font_Normal"/>
   <Property Id="WixUI_Mode" Value="Minimal"/>
   ${['ErrorDlg', 'FatalError', 'FilesInUse', 'MsiRMFilesInUse', 'PrepareDlg', 'ProgressDlg', 'UserExit', 'ExitDialog', 'CancelDlg'].map((i) => '<DialogRef Id="' + i + '"/>').join('')}
   <Dialog Id="StarWelcome" Width="370" Height="254" Title="[ProductName] 安装程序">
    <Control Id="Header" Type="Text" X="23" Y="24" Width="326" Height="27" Transparent="yes" Text="{&amp;WixUI_Font_Bigger}安装星渡远程  [ProductVersion]"/>
    <Control Id="Welcome" Type="Text" X="24" Y="68" Width="322" Height="49" Text="将为当前 Windows 用户安装应用，并在桌面和开始菜单创建快捷方式。已有安装版会在原位置更新。"/>
    <Control Id="Privacy" Type="Text" X="24" Y="123" Width="322" Height="52" Text="请先退出旧版。安装后，应用运行时每天检查一次更新，可在设置中关闭。安装不会自动开启远程共享。"/>
    <Control Id="Line" Type="Line" X="0" Y="211" Width="370" Height="1"/>
    <Control Id="Apply" Type="PushButton" X="216" Y="224" Width="66" Height="18" Default="yes" Text="安装(&amp;I)">
     <Publish Event="EndDialog" Value="Return">1</Publish>
    </Control>
    <Control Id="Cancel" Type="PushButton" X="293" Y="224" Width="56" Height="18" Cancel="yes" Text="取消">
     <Publish Event="EndDialog" Value="Exit">1</Publish>
    </Control>
   </Dialog>
   <Dialog Id="AlreadyInstalled" Width="340" Height="155" Title="[ProductName]">
    <Control Id="Info" Type="Text" X="24" Y="28" Width="295" Height="70" Text="此版本已经安装。请从开始菜单打开星渡远程。如需卸载，请使用 Windows 设置中的已安装的应用。"/>
    <Control Id="Close" Type="PushButton" X="256" Y="118" Width="60" Height="18" Default="yes" Cancel="yes" Text="关闭"><Publish Event="EndDialog" Value="Exit">1</Publish></Control>
   </Dialog>
   <Publish Dialog="ExitDialog" Control="Finish" Event="EndDialog" Value="Return" Order="999">1</Publish>
   <InstallUISequence>
     <Show Dialog="StarWelcome" Before="ProgressDlg">NOT Installed AND NOT REMOVE</Show>
     <Show Dialog="AlreadyInstalled" Before="StarWelcome">Installed AND NOT REMOVE AND NOT REINSTALL</Show>
   </InstallUISequence>
  </UI>
  <UIRef Id="WixUI_Common"/>
 </Product>
</Wix>`
  fs.mkdirSync('.scratch', { recursive: true })
  const tmp = fs.mkdtempSync(resolve('.scratch/msi-'))
  const wxs = join(tmp, 'product.wxs'),
    obj = join(tmp, 'product.wixobj')
  try {
    fs.writeFileSync(wxs, xml)
    run('candle', ['-nologo', '-wx', '-arch', 'x64', '-out', obj, wxs])
    // This product is intentionally per-user only. ICE91 describes a per-machine install we never offer.
    run('light', [
      '-nologo',
      '-sice:ICE91',
      '-wx',
      '-cultures:zh-cn',
      '-ext',
      'WixUIExtension',
      '-spdb',
      '-out',
      join(tmp, 'checked.msi'),
      obj,
    ])
    fs.renameSync(join(tmp, 'checked.msi'), out)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  return { code, product, files: data.length }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const msi = 'Starferry-Windows-x64-' + version + '.msi'
  const sums = join(release, 'SHA256SUMS.txt')
  const win = join(release, '星渡远程')
  const output = join(release, msi)
  const result = buildMSI(win, output, version)
  const manifest = fs.readFileSync(sums, 'utf8')
  const hash = createHash('sha256').update(fs.readFileSync(output)).digest('hex')
  fs.writeFileSync(
    sums,
    manifest
      .split(/\r?\n/)
      .filter((l) => l && !l.endsWith('  ' + msi))
      .join('\n') +
      '\n' +
      hash +
      '  ' +
      msi +
      '\n',
  )
  console.log('Windows MSI', msi, result.files, hash)
}
