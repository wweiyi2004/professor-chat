param(
    [Parameter(Mandatory)]
    [string] $Output,
    [string] $AndroidSdk = "$env:LOCALAPPDATA/Android/Sdk"
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'android-notification-qa'
$work = Join-Path ([IO.Path]::GetTempPath()) ('professor-chat-notification-qa-' + [Guid]::NewGuid().ToString('N'))
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
New-Item -ItemType Directory -Path $classes, $dex | Out-Null
$buildTools = Get-ChildItem -LiteralPath (Join-Path $AndroidSdk 'build-tools') -Directory |
    Where-Object Name -match '^\d+\.\d+\.\d+$' |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$androidJar = Join-Path $AndroidSdk 'platforms/android-35/android.jar'
$unsigned = Join-Path $work 'unsigned.apk'
$aligned = Join-Path $work 'aligned.apk'
$key = Join-Path $env:USERPROFILE '.android/debug.keystore'

$javaSources = @((Join-Path $source 'ProbeListener.java'), (Join-Path $source 'ProbeActivity.java'))
& "$env:JAVA_HOME/bin/javac.exe" --release 8 -cp $androidJar -d $classes @javaSources
if ($LASTEXITCODE -ne 0) { throw 'Notification probe Java compile failed' }
$compiled = (Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse).FullName
& (Join-Path $buildTools.FullName 'd8.bat') --release --min-api 26 --lib $androidJar --output $dex @compiled
if ($LASTEXITCODE -ne 0) { throw 'Notification probe D8 compile failed' }
$manifest = Join-Path $source 'AndroidManifest.xml'
& (Join-Path $buildTools.FullName 'aapt2.exe') link -I $androidJar --manifest $manifest --min-sdk-version 26 --target-sdk-version 35 -o $unsigned
if ($LASTEXITCODE -ne 0) { throw 'Notification probe resource link failed' }
$zip = [IO.Compression.ZipFile]::Open($unsigned, [IO.Compression.ZipArchiveMode]::Update)
try {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip, (Join-Path $dex 'classes.dex'), 'classes.dex', [IO.Compression.CompressionLevel]::Fastest
    ) | Out-Null
} finally {
    $zip.Dispose()
}
& (Join-Path $buildTools.FullName 'zipalign.exe') -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'Notification probe alignment failed' }
$signArgs = @('sign', '--ks', $key, '--ks-key-alias', 'androiddebugkey', '--ks-pass', 'pass:android',
    '--key-pass', 'pass:android', '--v4-signing-enabled', 'false', '--out', $Output, $aligned)
& (Join-Path $buildTools.FullName 'apksigner.bat') @signArgs
if ($LASTEXITCODE -ne 0) { throw 'Notification probe test signing failed' }
