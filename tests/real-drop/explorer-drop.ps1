param(
  [Parameter(Mandatory = $true)]
  [string]$ParentDir,
  [Parameter(Mandatory = $true)]
  [string]$ItemName,
  [int]$TargetPid = 0,
  [long]$TargetHwnd = 0,
  [double]$RelX = 0.62,
  [double]$RelY = 0.55,
  [string]$ScreenshotPrefix = "explorer-real",
  [string]$ResultsDir = "tests\real-drop\results"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $ResultsDir | Out-Null

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class ExplorerDragger {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  private const uint MOUSEEVENTF_LEFTUP = 0x0004;

  public static IntPtr FindWindowByPid(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint wpid;
      GetWindowThreadProcessId(h, out wpid);
      if (wpid == (uint)pid && IsWindowVisible(h)) {
        RECT r;
        if (GetWindowRect(h, out r) && (r.Right - r.Left) > 300 && (r.Bottom - r.Top) > 200) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static void CaptureFull(string outPath) {
    var bounds = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var bmp = new Bitmap(bounds.Width, bounds.Height)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size);
      }
      bmp.Save(outPath, ImageFormat.Png);
    }
  }

  public static void DragFromExplorer(IntPtr explorerHwnd, int targetPid, long targetHwnd, double relX, double relY, string prefix, string resultsDir) {
    IntPtr appHwnd = targetHwnd != 0 ? new IntPtr(targetHwnd) : FindWindowByPid(targetPid);
    if (appHwnd == IntPtr.Zero) throw new Exception("App window not found for PID " + targetPid);

    // Place Explorer on left half, MC Panel on right half of primary monitor
    var scr = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
    int halfW = scr.Width / 2;
    ShowWindow(appHwnd, 9);
    MoveWindow(appHwnd, scr.Left + halfW, scr.Top, halfW, scr.Height, true);
    SetForegroundWindow(appHwnd);
    Thread.Sleep(250);

    ShowWindow(explorerHwnd, 9);
    MoveWindow(explorerHwnd, scr.Left, scr.Top, halfW, scr.Height, true);
    SetForegroundWindow(explorerHwnd);
    Thread.Sleep(400);

    RECT expRect, appRect;
    GetWindowRect(explorerHwnd, out expRect);
    GetWindowRect(appHwnd, out appRect);

    // Row 1 in Windows 11 Explorer Details view sits around left+260, top+178
    int srcX = expRect.Left + 260;
    int srcY = expRect.Top + 178;
    int dstX = appRect.Left + (int)((appRect.Right - appRect.Left) * relX);
    int dstY = appRect.Top + (int)((appRect.Bottom - appRect.Top) * relY);

    CaptureFull(Path.Combine(resultsDir, prefix + "-before.png"));

    SetCursorPos(srcX, srcY);
    Thread.Sleep(150);
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(120);

    int steps = 20;
    for (int s = 1; s <= steps; s++) {
      int cx = srcX + (dstX - srcX) * s / steps;
      int cy = srcY + (dstY - srcY) * s / steps;
      SetCursorPos(cx, cy);
      Thread.Sleep(20);
    }

    Thread.Sleep(350);
    CaptureFull(Path.Combine(resultsDir, prefix + "-hover.png"));
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(1000);
    CaptureFull(Path.Combine(resultsDir, prefix + "-after.png"));
  }
}
"@

# Open Explorer selecting the target item
$fullItem = Join-Path $ParentDir $ItemName
$shell = New-Object -ComObject Shell.Application
$beforeHwnds = @($shell.Windows() | ForEach-Object { $_.HWND })
Start-Process explorer.exe -ArgumentList "/select,`"$fullItem`""
Start-Sleep -Seconds 2

$expWin = $null
for ($i = 0; $i -lt 15; $i++) {
  $expWin = $shell.Windows() | Where-Object { $beforeHwnds -notcontains $_.HWND } | Select-Object -First 1
  if ($expWin) { break }
  Start-Sleep -Milliseconds 300
}
if (-not $expWin) {
  throw "Could not locate newly opened Windows Explorer window"
}

try {
  [ExplorerDragger]::DragFromExplorer([IntPtr]$expWin.HWND, $TargetPid, $TargetHwnd, $RelX, $RelY, $ScreenshotPrefix, $ResultsDir)
  Write-Output "EXPLORER_DRAG_DONE=true"
} finally {
  try { $expWin.Quit() } catch {}
}
