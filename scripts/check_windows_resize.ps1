param(
    [Parameter(Mandatory)]
    [string] $Installer,
    [Parameter(Mandatory)]
    [string] $Report
)

$ErrorActionPreference = 'Stop'
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$installerHash = (Get-FileHash -LiteralPath $installerPath).Hash.ToLowerInvariant()
$tempParent = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$work = Join-Path $tempParent ('professor-chat-resize-' + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'payload'
$data = Join-Path $work 'data'
$profile = Join-Path $work 'webview'
New-Item -ItemType Directory -Path $payload, $data, $profile | Out-Null
Set-Content -LiteralPath (Join-Path $data '.professor-chat-qa') 'professor-chat-qa-v1' -Encoding ascii

Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ProfessorChatResize {
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect {
        public int Left, Top, Right, Bottom;
    }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowRect(IntPtr handle, out Rect rect);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr handle, IntPtr order, int x, int y, int width, int height, uint flags);
    public static int[] Size(IntPtr handle) {
        Rect rect;
        if (!GetWindowRect(handle, out rect)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return new int[] { rect.Right - rect.Left, rect.Bottom - rect.Top };
    }
    public static void Resize(IntPtr handle, int width, int height) {
        const uint noMoveNoOrderNoActivate = 0x0016;
        if (!SetWindowPos(handle, IntPtr.Zero, 0, 0, width, height, noMoveNoOrderNoActivate))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@

$process = $null
try {
    & 7z x $installerPath "-o$payload" -y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract Windows candidate' }
    $exe = Get-ChildItem -LiteralPath $payload -File -Recurse -Filter 'professor-chat.exe'
    if (@($exe).Count -ne 1) { throw 'Expected one candidate application in the installer' }
    $process = Start-Process -FilePath $exe.FullName -WindowStyle Hidden -PassThru -Environment @{
        PROFESSOR_CHAT_QA_DATA_DIR = $data
        WEBVIEW2_USER_DATA_FOLDER = $profile
    }
    $deadline = (Get-Date).AddSeconds(20)
    do {
        if ($process.HasExited) { throw 'Candidate application exited before creating a window' }
        $process.Refresh()
        $handle = $process.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero -and (Test-Path -LiteralPath (Join-Path $data 'chat-workspace.sqlite3'))) { break }
        Start-Sleep -Milliseconds 200
    } while ((Get-Date) -lt $deadline)
    if ($handle -eq [IntPtr]::Zero) { throw 'Candidate application did not create a window' }
    if (-not (Test-Path -LiteralPath (Join-Path $data 'chat-workspace.sqlite3'))) {
        throw 'Candidate did not initialize the isolated SQLite workspace'
    }
    $before = [ProfessorChatResize]::Size($handle)
    $sizes = foreach ($target in @(@(780, 620), @(1024, 740))) {
        [ProfessorChatResize]::Resize($handle, $target[0], $target[1])
        Start-Sleep -Milliseconds 250
        $actual = [ProfessorChatResize]::Size($handle)
        if ($actual[0] -ne $target[0] -or $actual[1] -ne $target[1] -or $process.HasExited) {
            throw "Window did not retain requested size $($target[0]) by $($target[1])"
        }
        [ordered]@{ width = $actual[0]; height = $actual[1] }
    }
    [ordered]@{
        passed = $true
        installerSha256 = $installerHash
        payloadSha256 = (Get-FileHash -LiteralPath $exe.FullName).Hash.ToLowerInvariant()
        appVersion = $exe.VersionInfo.ProductVersion
        initialSize = $before
        resizes = @($sizes)
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Report
} finally {
    if ($process -and -not $process.HasExited) {
        if ($process.CloseMainWindow()) {
            $null = $process.WaitForExit(5000)
        }
        if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force }
    }
    $resolved = (Resolve-Path -LiteralPath $work).Path
    $relative = [IO.Path]::GetRelativePath($tempParent, $resolved)
    if ($relative -match '^professor-chat-resize-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
}
