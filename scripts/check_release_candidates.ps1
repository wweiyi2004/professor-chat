param(
    [ValidateSet('Both', 'Windows', 'Android')]
    [string] $Platform = 'Both',
    [string] $AndroidSdk = "$env:LOCALAPPDATA/Android/Sdk",
    [string] $AndroidTestKeystore = "$env:USERPROFILE/.android/debug.keystore",
    [string] $AndroidTestCertificateSha256 = 'e08e8ae54c8ac1718bbbf2cd82e18fe7ab6362e42a3a0739941a5eda77222863',
    [string] $GradleExecutable,
    [string] $CompilerCacheFrom,
    [ValidateSet('arm64-v8a', 'x86_64')]
    [string[]] $AndroidAbi = @('x86_64', 'arm64-v8a'),
    [switch] $PrepareOnly,
    [switch] $PublicRelease,
    [string] $ReleaseNotesFile,
    [string] $MinimumUpdateHostVersion = '0.1.13',
    [ValidateRange(1, 2147483647)] [int] $NativeUpdateApi = 1
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a three-part release version' }
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssfffZ')
$runId = "$version-$stamp"
$workDirectory = Join-Path ([IO.Path]::GetTempPath()) "professor-chat-release-$runId"
$resultDirectory = if ($PublicRelease) {
    if ($Platform -ne 'Both' -or @($AndroidAbi | Sort-Object -Unique).Count -ne 2) {
        throw 'A public release requires Windows x64, Android arm64 and Android x86_64'
    }
    if (-not $PrepareOnly) {
        if (-not $ReleaseNotesFile) { throw 'Pass -ReleaseNotesFile with the notes to embed in the signed feed' }
        $ReleaseNotesFile = (Resolve-Path -LiteralPath $ReleaseNotesFile).Path
    }
    Join-Path $projectRoot "output/m13-sign/releases/$runId"
} else {
    Join-Path $projectRoot "output/m4-qa/$runId"
}
$releaseSigner = Join-Path $projectRoot 'scripts/release_sign.py'
$androidPublicPin = Join-Path $projectRoot 'scripts/android-release-cert.sha256'
New-Item -ItemType Directory -Path $workDirectory, $resultDirectory | Out-Null

function Invoke-Checked([string] $Executable, [string[]] $CommandArgs) {
    & $Executable @CommandArgs
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

function Copy-SourceTree([string] $Source, [string] $Destination) {
    & robocopy $Source $Destination /E /XJ /NFL /NDL /NJH /NJS /NP /R:2 /W:1 `
        /XD target build .gradle .kotlin .tauri jniLibs `
        /XF local.properties tauri.properties '*.apk' '*.keystore' '*.jks' '*.p12' '*.pfx' '*.dpapi' | Out-Null
    if ($LASTEXITCODE -gt 7) { throw "Failed to copy $Source" }
}

function New-SourceManifest {
    Get-ChildItem -LiteralPath $workDirectory -File -Force | ForEach-Object {
        [ordered]@{ path = $_.Name; sha256 = (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant() }
    }
    foreach ($directory in @('src', 'src-tauri')) {
        Get-ChildItem -LiteralPath (Join-Path $workDirectory $directory) -File -Recurse -Force | ForEach-Object {
            [ordered]@{
                path = [IO.Path]::GetRelativePath($workDirectory, $_.FullName).Replace([char]92, [char]47)
                sha256 = (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant()
            }
        }
    }
}

foreach ($file in @('package.json', 'pnpm-lock.yaml', 'rspack.config.ts', 'tsconfig.json', 'LICENSE', '.oxlintrc.json')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $workDirectory
}
Copy-SourceTree (Join-Path $projectRoot 'src') (Join-Path $workDirectory 'src')
Copy-SourceTree (Join-Path $projectRoot 'src-tauri') (Join-Path $workDirectory 'src-tauri')
$windowsConfig = 'src-tauri/tauri.windows.conf.json'
$windowsConfigSource = Join-Path $projectRoot $windowsConfig
if (Test-Path -LiteralPath $windowsConfigSource -PathType Leaf) {
    $windowsConfigCopy = Join-Path $workDirectory $windowsConfig
    if ((Get-FileHash -LiteralPath $windowsConfigCopy).Hash -ne (Get-FileHash -LiteralPath $windowsConfigSource).Hash) {
        throw 'The staged Windows Tauri configuration differs from the project configuration'
    }
}
$generatedAndroidConfig = Join-Path $workDirectory 'src-tauri/gen/android/app/src/main/assets/tauri.conf.json'
if (Test-Path -LiteralPath $generatedAndroidConfig) {
    Remove-Item -LiteralPath $generatedAndroidConfig
}
$cargo = Get-Content (Join-Path $workDirectory 'src-tauri/Cargo.toml') -Raw
$versionPattern = 'version = "' + [regex]::Escape($version) + '"'
if ($cargo -notmatch "(?m)^$versionPattern\s*$") { throw 'Cargo and UI versions differ' }
New-Item -ItemType Junction -Path (Join-Path $workDirectory 'node_modules') `
    -Target (Join-Path $projectRoot 'node_modules') | Out-Null
$sourceManifestPath = Join-Path $resultDirectory 'sources.json'
@(New-SourceManifest | Sort-Object { $_.path }) | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $sourceManifestPath

$manifest = [ordered]@{
    version = $version
    sourceManifest = 'sources.json'
    sourceSha256 = (Get-FileHash -LiteralPath $sourceManifestPath).Hash.ToLowerInvariant()
    sourceWorkspace = $workDirectory
    artifacts = @()
    state = 'prepared'
}
$manifestPath = Join-Path $resultDirectory 'manifest.json'
function Save-Manifest {
    ConvertTo-Json -InputObject $manifest -Depth 6 | Set-Content -LiteralPath $manifestPath
}
Save-Manifest
Write-Output $manifestPath
if ($PrepareOnly) { return }

function Add-Artifact([string] $File, [string] $Target, [string] $Certificate = '', [string] $AlignedApk = '') {
    $item = Get-Item -LiteralPath $File
    $record = [ordered]@{
        target = $Target
        file = $item.Name
        bytes = $item.Length
        sha256 = (Get-FileHash -LiteralPath $item.FullName).Hash.ToLowerInvariant()
    }
    if ($PublicRelease) {
        if ($Certificate) {
            $record.releaseCertificateSha256 = $Certificate
            $record.legacyCertificateSha256 = $AndroidTestCertificateSha256
            $record.rotationMinSdkVersion = 28
            $record.legacyPermissionCapability = $true
            $record.unsignedAlignedSha256 = (Get-FileHash -LiteralPath $AlignedApk).Hash.ToLowerInvariant()
        }
    } else {
        $record.testCertificateSha256 = $Certificate
    }
    $manifest.artifacts += $record
    Save-Manifest
}

function Confirm-PublicUi {
    if (-not $PublicRelease) { return }
    $ui = Join-Path $workDirectory 'dist'
    $digest = (Invoke-Checked python @($releaseSigner, 'fingerprint', '--dist', $ui)).Trim()
    if ($digest -notmatch '^[a-f0-9]{64}$') { throw 'Invalid UI fingerprint' }
    if ($manifest.uiSourceSha256 -and $manifest.uiSourceSha256 -ne $digest) {
        throw 'UI build assets changed between native targets'
    }
    $manifest.uiSourceSha256 = $digest
}

Push-Location $workDirectory
try {
    $env:CARGO_TARGET_DIR = Join-Path $workDirectory 'src-tauri/target'
    # Android's generated Gradle task launches the CLI from src-tauri.
    $env:Path = (Join-Path $workDirectory 'node_modules/.bin') + ';' + $env:Path
    if (-not $env:CARGO_BUILD_JOBS) { $env:CARGO_BUILD_JOBS = '6' }
    Remove-Item Env:TAURI_CONFIG -ErrorAction SilentlyContinue
    if ($CompilerCacheFrom) {
        $cacheRoot = (Resolve-Path -LiteralPath $CompilerCacheFrom).Path
        foreach ($profile in @('release', 'aarch64-linux-android/release', 'x86_64-linux-android/release')) {
            foreach ($folder in @('.fingerprint', 'build', 'deps')) {
                $sourceCache = Join-Path $cacheRoot "$profile/$folder"
                if (Test-Path -LiteralPath $sourceCache) {
                    & robocopy $sourceCache (Join-Path $env:CARGO_TARGET_DIR "$profile/$folder") `
                        /E /XJ /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /XD 'professor-chat-*' `
                        /XF '*professor_chat*' '*app_lib*' '*professor-chat*' | Out-Null
                    if ($LASTEXITCODE -gt 7) { throw "Could not prefill $profile compiler cache" }
                }
            }
        }
    }
    Invoke-Checked pnpm @('type')
    Invoke-Checked pnpm @('lint')
    if ($Platform -ne 'Android') {
        Invoke-Checked pnpm @('run', 'build:windows')
        $installer = Get-ChildItem -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/bundle/nsis') `
            -Filter "*_${version}_x64-setup.exe" -File
        if (@($installer).Count -ne 1) { throw 'Expected one x64 NSIS candidate' }
        $installedExe = Get-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/professor-chat.exe')
        if ($installedExe.VersionInfo.ProductVersion -notlike "$version*") { throw 'Unexpected Windows executable version' }
        $target = Join-Path $resultDirectory "Professor-Chat_${version}_windows-x64-setup.exe"
        Copy-Item -LiteralPath $installer.FullName -Destination $target
        Confirm-PublicUi
        Add-Artifact $target 'windows-x64'
    }
    if ($Platform -ne 'Windows') {
        if (-not (Test-Path -LiteralPath $AndroidTestKeystore -PathType Leaf)) { throw 'Android test signing key is unavailable' }
        $env:ANDROID_HOME = $AndroidSdk
        $env:ANDROID_SDK_ROOT = $AndroidSdk
        if (-not $GradleExecutable) {
            $cache = Join-Path $env:USERPROFILE '.gradle/wrapper/dists/gradle-9.6.1-bin'
            if (Test-Path -LiteralPath $cache) {
                $GradleExecutable = Get-ChildItem -LiteralPath $cache -Recurse -Depth 3 -Filter 'gradle.bat' |
                    Select-Object -First 1 -ExpandProperty FullName
            }
        }
        if ($GradleExecutable) {
            $GradleExecutable = (Resolve-Path -LiteralPath $GradleExecutable).Path
            $wrapper = Join-Path $workDirectory 'src-tauri/gen/android/gradlew.bat'
            @('@echo off', ('call "' + $GradleExecutable + '" --offline %*'), 'exit /b %ERRORLEVEL%') |
                Set-Content -LiteralPath $wrapper -Encoding ascii
            $manifest.gradle = ($GradleExecutable -split '[\\/]')[-3]
        }
        $buildTools = Get-ChildItem -LiteralPath (Join-Path $AndroidSdk 'build-tools') -Directory |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
            Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
        $aligner = Join-Path $buildTools.FullName 'zipalign.exe'
        $signer = Join-Path $buildTools.FullName 'apksigner.bat'
        $aapt = Join-Path $buildTools.FullName 'aapt.exe'
        $androidTargets = @(
            @{ rust = 'x86_64'; flavor = 'x86_64'; abi = 'x86_64' },
            @{ rust = 'aarch64'; flavor = 'arm64'; abi = 'arm64-v8a' }
        )
        foreach ($target in ($androidTargets | Where-Object { $_.abi -in $AndroidAbi })) {
            Invoke-Checked pnpm @('exec', 'tauri', 'android', 'build', '--target', $target.rust, '--split-per-abi', '--apk', '--ci')
            $apkDirectory = Join-Path $workDirectory "src-tauri/gen/android/app/build/outputs/apk/$($target.flavor)/release"
            $apk = Get-ChildItem -LiteralPath $apkDirectory -Filter '*.apk' -File
            if (@($apk).Count -ne 1) { throw "Expected one APK for $($target.abi)" }
            $aligned = Join-Path $workDirectory "aligned-$($target.abi).apk"
            $suffix = if ($PublicRelease) { '.apk' } else { '-test-signed.apk' }
            $signed = Join-Path $resultDirectory "Professor-Chat_${version}_android-$($target.abi)$suffix"
            Invoke-Checked $aligner @('-P', '16', '-f', '4', $apk.FullName, $aligned)
            if ($PublicRelease) {
                Invoke-Checked python @($releaseSigner, 'sign-apk', '--apksigner', $signer,
                    '--old-keystore', $AndroidTestKeystore, '--input', $aligned, '--output', $signed)
                $certificate = (Get-Content -Raw -Encoding ascii -LiteralPath $androidPublicPin).Trim()
            } else {
                Invoke-Checked $signer @('sign', '--ks', $AndroidTestKeystore, '--ks-key-alias', 'androiddebugkey',
                    '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--v4-signing-enabled', 'false',
                    '--out', $signed, $aligned)
                $verify = Invoke-Checked $signer @('verify', '--print-certs', $signed)
                $certificate = [regex]::Match(($verify -join "`n"), 'certificate SHA-256 digest:\s*([a-fA-F0-9]+)').Groups[1].Value
                if ($certificate -ne $AndroidTestCertificateSha256) { throw "Signing certificate mismatch for $signed" }
            }
            Invoke-Checked $aligner @('-c', '-P', '16', '4', $signed)
            $badging = (Invoke-Checked $aapt @('dump', 'badging', $signed)) -join "`n"
            if ($badging -notmatch "versionName='$([regex]::Escape($version))'" -or
                $badging -notmatch "(?m)^native-code:\s+'$([regex]::Escape($target.abi))'\s*$") {
                throw "Unexpected version or native ABI in $signed"
            }
            Confirm-PublicUi
            Add-Artifact $signed "android-$($target.abi)" $certificate $aligned
        }
    }
    if ($PublicRelease) {
        Invoke-Checked python @($releaseSigner, 'sign-feed', '--dist', (Join-Path $workDirectory 'dist'),
            '--build-manifest', $manifestPath, '--notes-file', $ReleaseNotesFile,
            '--min-host-version', $MinimumUpdateHostVersion, '--native-api', [string]$NativeUpdateApi)
        $manifest.tag = "v$version"
        $manifest.hotUpdate = @(foreach ($fileName in @('professor-chat-ui.zip', 'professor-chat-update.json')) {
            $filePath = Join-Path $resultDirectory $fileName
            [ordered]@{ file = $fileName; bytes = (Get-Item -LiteralPath $filePath).Length
                sha256 = (Get-FileHash -LiteralPath $filePath).Hash.ToLowerInvariant() }
        })
    }
    $manifest.state = 'built'
    Save-Manifest
} catch {
    $manifest.state = 'failed'
    Save-Manifest
    throw
} finally {
    Pop-Location
}
