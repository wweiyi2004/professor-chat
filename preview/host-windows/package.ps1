param([ValidateSet('Tauri', 'MAUI')][string[]]$HostName = @('Tauri', 'MAUI'))
$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$buildRoot = Join-Path $projectRoot 'output/host-windows'
$nsis = Join-Path $env:LOCALAPPDATA 'tauri/NSIS/makensis.exe'
$cargoOutput = Join-Path $buildRoot 'tauri-target-clean/x86_64-pc-windows-msvc/release'
$mauiOutput = Join-Path $buildRoot 'maui-publish'
$tauriPayload = Join-Path $buildRoot 'tauri-payload'
$mauiPayload = Join-Path $buildRoot 'maui-payload'
$cargoExe = Join-Path $cargoOutput 'professor-chat-benchmark-tauri.exe'

Get-Item -LiteralPath $nsis | Out-Null
$payloads = @{ Tauri = $tauriPayload; MAUI = $mauiPayload }
if ($HostName -contains 'Tauri') {
    New-Item -ItemType Directory -Path $tauriPayload -Force | Out-Null
    Copy-Item -LiteralPath $cargoExe -Destination $tauriPayload
    Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination $tauriPayload
}
if ($HostName -contains 'MAUI') {
    Get-Item -LiteralPath (Join-Path $mauiOutput 'ProfessorChatBenchmarkMaui.exe') | Out-Null
    New-Item -ItemType Directory -Path $mauiPayload -Force | Out-Null
    Get-ChildItem -LiteralPath $mauiOutput | Copy-Item -Destination $mauiPayload -Recurse -Force
}

$packages = foreach ($name in $HostName) {
    $installer = Join-Path $buildRoot "ProfessorChatBenchmark-$name-0.1.2-x64.exe"
    & $nsis /V2 "/DHOST=$name" "/DINSTALLER=$installer" "/DPAYLOAD=$($payloads[$name])" (Join-Path $PSScriptRoot 'package.nsi') | Out-Host
    if ($LASTEXITCODE) { throw "NSIS failed for $name ($LASTEXITCODE)" }

    $installed = Join-Path $buildRoot "$name-installed"
    $process = Start-Process -FilePath $installer -ArgumentList "/S /D=$installed" -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "Installer failed for $name ($($process.ExitCode))" }

    $result = [pscustomobject]@{
        host = $name
        file = Split-Path -Leaf $installer
        downloadBytes = (Get-Item -LiteralPath $installer).Length
        sha256 = (Get-FileHash -LiteralPath $installer).Hash.ToLowerInvariant()
        installedBytes = (Get-ChildItem -LiteralPath $installed -File -Recurse | Measure-Object -Property Length -Sum).Sum
        installedPath = Split-Path -Leaf $installed
    }
    $result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $buildRoot "$name-package.json") -Encoding utf8
    $result
}
$packages | Format-Table host, downloadBytes, installedBytes, sha256
