param([switch]$IncludePrivate)
# Run in PowerShell 7 on Windows. This local build lab does not modify system settings.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$lab = Join-Path $root '.scratch\android-lab'
[void](New-Item -ItemType Directory -Path $lab -Force)
$items = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'dependencies.json') -Raw -Encoding utf8 | ConvertFrom-Json
if ($IncludePrivate) {
    $items += Get-Content -LiteralPath (Join-Path $PSScriptRoot 'private-dependencies.json') -Raw -Encoding utf8 | ConvertFrom-Json
}
foreach ($item in $items) {
    if ($item.name -notmatch '^[a-z0-9-]+\.(zip|jar|aar|txt)$' -or $item.url -notmatch '^https://(github.com|android.googlesource.com|dl.google.com|repo.maven.apache.org|raw.githubusercontent.com)/') {
        throw 'Unexpected build dependency'
    }
    $dest = Join-Path $lab $item.name
    if (-not (Test-Path -LiteralPath $dest)) {
        Write-Output "Downloading $($item.name)"
        $temp = Join-Path $lab ([Guid]::NewGuid().ToString() + '.partial')
        if ($item.url -like '*?format=TEXT') {
            $response = (Invoke-WebRequest -Uri $item.url -TimeoutSec 180).Content
            if ($response -is [byte[]]) { $response = [Text.Encoding]::ASCII.GetString($response) }
            [IO.File]::WriteAllBytes($temp,[Convert]::FromBase64String($response))
        } else {
            Invoke-WebRequest -Uri $item.url -OutFile $temp -TimeoutSec 360
        }
        if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $item.sha256) { throw "Digest mismatch $($item.name)" }
        [IO.File]::Move($temp,$dest)
    }
    if ((Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -ne $item.sha256) { throw "Digest mismatch $($item.name)" }
}
$jdk = Join-Path $lab 'jdk-21.0.13.1+2'
if (-not (Test-Path -LiteralPath $jdk)) { [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $lab 'jdk21.zip'),$lab) }
$env:JAVA_HOME = $jdk
$env:STAR_ANDROID_TOOLS = $lab
Write-Output 'Android tools verified. Run npm run package:pocket in this shell.'
