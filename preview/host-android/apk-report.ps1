param(
    [Parameter(Mandatory = $true)][string]$ApkPath,
    [Parameter(Mandatory = $true)][string]$HostName,
    [Parameter(Mandatory = $true)][string]$Abi,
    [string]$UiManifestPath = "output/host-benchmark/ui-manifest.json"
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$apkItem = Get-Item -LiteralPath $ApkPath
$apkSha256 = (Get-FileHash -LiteralPath $apkItem.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
$manifest = Get-Content -LiteralPath $UiManifestPath -Raw | ConvertFrom-Json
$expectedUi = @{}
foreach ($item in $manifest) {
    $expectedUi[$item.path.Replace('\', '/')] = $item
}

$buckets = @{}
foreach ($key in @('commonUi', 'bridgeAssets', 'nativeLibs', 'managedAssemblies', 'dex', 'resources', 'other')) {
    $buckets[$key] = [pscustomobject]@{ files = 0; uncompressedBytes = [long]0; compressedBytes = [long]0 }
}

$matchedUi = 0
$mismatchedUi = @()
$nativeEntries = @()
$assemblyCount = 0

$sha = [System.Security.Cryptography.SHA256]::Create()
$zip = [System.IO.Compression.ZipFile]::OpenRead($apkItem.FullName)
try {
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName.EndsWith('/')) { continue }
        $name = $entry.FullName
        $bucket = 'other'
        $uiRel = $null
        if ($name.StartsWith('assets/benchmark/')) {
            $uiRel = $name.Substring('assets/benchmark/'.Length)
        } elseif ($name.StartsWith('assets/') -and $expectedUi.ContainsKey($name.Substring('assets/'.Length))) {
            $uiRel = $name.Substring('assets/'.Length)
        }

        if ($uiRel -ne $null -and $expectedUi.ContainsKey($uiRel)) {
            $bucket = 'commonUi'
            $stream = $entry.Open()
            try {
                $hashBytes = $sha.ComputeHash($stream)
            } finally {
                $stream.Dispose()
            }
            $actualHash = ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant()
            $exp = $expectedUi[$uiRel]
            if ($actualHash -eq $exp.sha256 -and $entry.Length -eq $exp.bytes) {
                $matchedUi++
            } else {
                $mismatchedUi += [pscustomobject]@{ path = $uiRel; expectedSha = $exp.sha256; actualSha = $actualHash; expectedBytes = $exp.bytes; actualBytes = $entry.Length }
            }
        } elseif ($name.StartsWith('assets/')) {
            $bucket = 'bridgeAssets'
        } elseif ($name.StartsWith('lib/')) {
            $bucket = 'nativeLibs'
            $nativeEntries += [pscustomobject]@{
                path = $name
                uncompressedBytes = $entry.Length
                compressedBytes = $entry.CompressedLength
            }
        } elseif ($name.StartsWith('assemblies/')) {
            $bucket = 'managedAssemblies'
            $assemblyCount++
        } elseif ($name -match '^classes\d*\.dex$') {
            $bucket = 'dex'
        } elseif ($name -eq 'resources.arsc' -or $name.StartsWith('res/')) {
            $bucket = 'resources'
        }

        $buckets[$bucket].files++
        $buckets[$bucket].uncompressedBytes += $entry.Length
        $buckets[$bucket].compressedBytes += $entry.CompressedLength
    }
} finally {
    $zip.Dispose()
    $sha.Dispose()
}

$totalUncompressed = ($buckets.Values | Measure-Object -Property uncompressedBytes -Sum).Sum
$totalCompressed = ($buckets.Values | Measure-Object -Property compressedBytes -Sum).Sum

[pscustomobject]@{
    host = $HostName
    abi = $Abi
    apkFile = $apkItem.Name
    downloadBytes = $apkItem.Length
    sha256 = $apkSha256
    extraRuntimeDownloadBytes = 0
    totalEntriesUncompressedBytes = $totalUncompressed
    totalEntriesCompressedBytes = $totalCompressed
    commonUiVerified = [pscustomobject]@{
        expectedCount = $expectedUi.Count
        matchedCount = $matchedUi
        mismatched = $mismatchedUi
    }
    breakdown = $buckets
    managedAssemblyCount = $assemblyCount
    nativeLibEntries = $nativeEntries
} | ConvertTo-Json -Depth 6
