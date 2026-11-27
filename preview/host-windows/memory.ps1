param([Parameter(Mandatory)][int]$AppProcessId)
$ErrorActionPreference = 'Stop'
while (Get-Process -Id $AppProcessId -ErrorAction SilentlyContinue) {
    $appTree = [System.Collections.Generic.HashSet[int]]::new()
    $appTree.Add($AppProcessId) | Out-Null
    $children = Get-CimInstance -ClassName Win32_Process -Filter "Name = 'msedgewebview2.exe'"
    do {
        $before = $appTree.Count
        foreach ($process in $children) {
            if ($appTree.Contains([int]$process.ParentProcessId)) {
                $appTree.Add([int]$process.ProcessId) | Out-Null
            }
        }
    } while ($before -lt $appTree.Count)
    $bytes = Get-CimInstance -ClassName Win32_PerfRawData_PerfProc_Process |
        Where-Object { $appTree.Contains([int]$_.IDProcess) } |
        Measure-Object -Property WorkingSetPrivate -Sum
    [pscustomobject]@{
        epochMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        privateWorkingSetBytes = [int64]$bytes.Sum
        processes = $appTree.Count
    } | ConvertTo-Json -Compress
    Start-Sleep -Milliseconds 500
}
