param(
    [Parameter(Mandatory)] [int] $ProcessId,
    [long] $WindowHandle = 0,
    [string] $Image,
    [int] $Width = 0,
    [int] $Height = 0,
    [switch] $RestoreWithoutActivation,
    [switch] $CloseWindow
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ProfessorChatWindowCapture {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr awareness);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr order, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hwnd, int show);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    public static Rect Bounds(IntPtr hwnd) {
        Rect rect;
        if (!GetWindowRect(hwnd, out rect)) throw new Win32Exception();
        return rect;
    }
    public static int ClientTopInset(IntPtr hwnd, int windowTop) {
        var origin = new Point();
        if (!ClientToScreen(hwnd, ref origin)) throw new Win32Exception();
        return origin.Y - windowTop;
    }
    public static void Resize(IntPtr hwnd, int width, int height) {
        if (!SetWindowPos(hwnd, IntPtr.Zero, 0, 0, width, height, 0x0216))
            throw new Win32Exception();
    }
    public static int HitTest(IntPtr hwnd, int x, int y) {
        var packed = new IntPtr((x & 0xffff) | ((y & 0xffff) << 16));
        IntPtr result;
        if (SendMessageTimeout(hwnd, 0x0084, IntPtr.Zero, packed, 2, 1000, out result) == IntPtr.Zero)
            throw new Win32Exception();
        return result.ToInt32();
    }
}
'@
$null = [ProfessorChatWindowCapture]::SetThreadDpiAwarenessContext([IntPtr](-4))
$process = Get-Process -Id $ProcessId -ErrorAction Stop
$handle = if ($WindowHandle) { [IntPtr]$WindowHandle } else { $process.MainWindowHandle }
[uint32] $ownerId = 0
$null = [ProfessorChatWindowCapture]::GetWindowThreadProcessId($handle, [ref]$ownerId)
if ($process.ProcessName -ne 'professor-chat' -or $handle -eq [IntPtr]::Zero -or $ownerId -ne $ProcessId) {
    throw 'Expected the isolated Professor Chat window PID'
}
if ($CloseWindow) {
    if (-not $process.CloseMainWindow()) { throw 'Could not send close to the isolated application' }
    return
}
if ($RestoreWithoutActivation) {
    $null = [ProfessorChatWindowCapture]::ShowWindowAsync($handle, 4)
    Start-Sleep -Milliseconds 350
}
if ($Width -gt 0 -and $Height -gt 0) {
    [ProfessorChatWindowCapture]::Resize($handle, $Width, $Height)
    Start-Sleep -Milliseconds 350
}
$bounds = [ProfessorChatWindowCapture]::Bounds($handle)
$windowInfo = [ordered]@{
    hwnd = $handle.ToInt64()
    width = $bounds.Right - $bounds.Left
    height = $bounds.Bottom - $bounds.Top
    version = $process.MainModule.FileVersionInfo.ProductVersion
    clientTopInset = [ProfessorChatWindowCapture]::ClientTopInset($handle, $bounds.Top)
    maximized = [ProfessorChatWindowCapture]::IsZoomed($handle)
    minimized = [ProfessorChatWindowCapture]::IsIconic($handle)
}
if (-not $Image) {
    if (-not $windowInfo.minimized -and -not $windowInfo.maximized) {
        $windowInfo.edgeHitTests = [ordered]@{
            left = [ProfessorChatWindowCapture]::HitTest($handle, $bounds.Left + 1, [int](($bounds.Top + $bounds.Bottom) / 2))
            right = [ProfessorChatWindowCapture]::HitTest($handle, $bounds.Right - 2, [int](($bounds.Top + $bounds.Bottom) / 2))
            top = [ProfessorChatWindowCapture]::HitTest($handle, [int](($bounds.Left + $bounds.Right) / 2), $bounds.Top + 1)
        }
    }
    $windowInfo | ConvertTo-Json -Compress
    return
}
$bitmap = [Drawing.Bitmap]::new(($bounds.Right - $bounds.Left), ($bounds.Bottom - $bounds.Top))
try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $dc = $graphics.GetHdc()
        try {
            if (-not [ProfessorChatWindowCapture]::PrintWindow($handle, $dc, 2)) {
                throw 'PrintWindow could not capture the application'
            }
        } finally {
            $graphics.ReleaseHdc($dc)
        }
    } finally {
        $graphics.Dispose()
    }
    $bitmap.Save($Image, [Drawing.Imaging.ImageFormat]::Png)
    $windowInfo.method = 'PrintWindow(PW_RENDERFULLCONTENT)'
    $windowInfo | ConvertTo-Json -Compress
} finally {
    $bitmap.Dispose()
}
