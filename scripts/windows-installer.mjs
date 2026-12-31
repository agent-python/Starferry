import { makeScratch } from './scratch.mjs'
// Build only from the verified desktop archive, never harvest a developer's release folder.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { unzipSync } from 'fflate'
import { version, release } from './release-path.mjs'
import { createHash } from 'node:crypto'
const title = '星渡远程'
const zip = readFileSync(join(release, 'Starferry-Windows-x64-' + version + '.zip'))
const digest = createHash('sha256').update(zip).digest('hex')
if (
  !readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8')
    .split(/\r?\n/)
    .includes(digest + '  Starferry-Windows-x64-' + version + '.zip')
)
  throw Error('Archive digest mismatch')
const tmp = makeScratch('msi')
const seen = new Set()
const files = []
for (const [path, data] of Object.entries(unzipSync(zip))) {
  const parts = path.split('/')
  if (
    parts.shift() !== title ||
    parts.some((p) => !/^[\p{L}\d_][\p{L}\d_. -]*$/u.test(p) || /[. ]$/.test(p))
  )
    throw Error(path)
  const rel = parts.join('/')
  if (seen.has(rel.toLowerCase())) throw Error(path)
  seen.add(rel.toLowerCase())
  const name = parts.pop()
  mkdirSync(join(tmp, ...parts), { recursive: true })
  writeFileSync(join(tmp, rel), data, { flag: 'wx' })
  const id = 'F' + createHash('sha256').update(rel).digest('hex').slice(0, 26)
  const dir = parts.length ? ' Subdirectory="' + parts.join('\\') + '"' : ''
  files.push(
    '<Component Id="' +
      id +
      '" Directory="INSTALLDIR"' +
      dir +
      ' Guid="*"><File Id="' +
      id +
      '" Source="' +
      parts.concat(name).join('\\') +
      '" KeyPath="yes" /></Component>',
  )
}
if (!seen.has(title + '.exe') || !seen.has('resources/app.asar')) throw Error('Incomplete package')
const wxs = `<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
<Package Name="星渡远程" Manufacturer="Starferry" Version="${version}" Language="2052" Codepage="936" UpgradeCode="34BC3468-BB2F-4BFC-994F-08DF2DAF7CEC" Scope="perMachine">
<SummaryInformation Codepage="936" />
<MajorUpgrade DowngradeErrorMessage="A newer version of Starferry is already installed." />
<MediaTemplate EmbedCab="yes" />
<StandardDirectory Id="ProgramFiles64Folder"><Directory Id="INSTALLDIR" Name="Starferry" /></StandardDirectory>
<Feature Id="Desktop" Title="Starferry" Level="1"><ComponentGroupRef Id="DesktopFiles" /></Feature>
</Package>
<Fragment>
<ComponentGroup Id="DesktopFiles">
${files.join('\n')}
</ComponentGroup>
</Fragment></Wix>`
writeFileSync(join(tmp, 'installer.wxs'), wxs)
if (!process.argv.includes('--prepare')) {
  execFileSync(
    'wix',
    [
      'build',
      '-arch',
      'x64',
      '-bindpath',
      tmp,
      '-intermediateFolder',
      tmp,
      '-o',
      join(release, 'Starferry-' + version + '-x64.msi'),
      join(tmp, 'installer.wxs'),
    ],
    { stdio: 'inherit' },
  )
}
