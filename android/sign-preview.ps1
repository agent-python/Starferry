param(
    [Parameter(Mandatory)][string]$Classes,
    [Parameter(Mandatory)][string]$Unsigned,
    [Parameter(Mandatory)][string]$OutputApk
)
# Store the random PKCS12 password using Windows current-user data protection.
# The security boundary is the local Windows account. This helper is not distributed in the APK.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$folder = Join-Path $root '.scratch\android-signing'
if ($env:STAR_ANDROID_SIGNING_HOME) {
    # A separate build tree may reuse an existing preview identity, never create a new one there.
    $folder = (Resolve-Path -LiteralPath $env:STAR_ANDROID_SIGNING_HOME).Path
    foreach ($name in 'preview.dpapi','preview.p12') {
        if (-not (Test-Path -LiteralPath (Join-Path $folder $name) -PathType Leaf)) {
            throw 'The existing preview signing identity is incomplete'
        }
    }
} else {
    [void](New-Item -ItemType Directory -Path $folder -Force)
}
$file = Join-Path $folder 'preview.dpapi'
if (-not (Test-Path -LiteralPath $file)) {
    if (Test-Path -LiteralPath (Join-Path $folder 'preview.p12')) { throw 'Existing preview key requires its original password' }
    $data = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($data) } finally { $rng.Dispose() }
    $secret = ConvertTo-SecureString ([Convert]::ToBase64String($data)) -AsPlainText -Force
    [IO.File]::WriteAllText($file,(ConvertFrom-SecureString $secret))
}
$secure = ConvertTo-SecureString ([IO.File]::ReadAllText($file))
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $env:STAR_POCKET_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    $keystore = Join-Path $folder 'preview.p12'
    if (-not (Test-Path -LiteralPath $keystore)) {
        $keytool = Join-Path $env:JAVA_HOME 'bin\keytool.exe'
        & $keytool -genkeypair -storetype PKCS12 -keystore $keystore '-storepass:env' STAR_POCKET_PASSWORD -alias preview -validity 3650 -keyalg RSA -keysize 3072 -dname 'CN=Starferry Local Preview,OU=Development'
        if ($LASTEXITCODE -ne 0) { throw 'Failed to generate local preview signing key' }
    }
    $java = Join-Path $env:JAVA_HOME 'bin\java.exe'
    $sig = Join-Path $env:STAR_ANDROID_TOOLS 'apksig.jar'
    & $java '-Duser.language=en' -cp "$Classes;$sig" app.starferry.pocket.check.PackageTool sign $keystore preview $Unsigned $OutputApk
    if ($LASTEXITCODE -ne 0) { throw 'Preview signing failed' }
} finally {
    $env:STAR_POCKET_PASSWORD = $null
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
}
