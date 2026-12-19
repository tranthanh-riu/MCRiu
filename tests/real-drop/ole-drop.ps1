param(
  [Parameter(Mandatory = $true)]
  [string]$PathsJoined,
  [int]$TargetPid = 0,
  [long]$TargetHwnd = 0,
  [double]$RelX = 0.62,
  [double]$RelY = 0.55,
  [int]$HoverMs = 300,
  [string]$ScreenshotPrefix = "drop",
  [string]$ResultsDir = "tests\real-drop\results"
)

$Paths = @($PathsJoined -split '\|' | Where-Object { $_ -ne '' })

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
using System.Windows.Forms;

public static class OleDropper {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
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

  public static void CaptureWindow(RECT rect, string outPath) {
    int w = Math.Max(1, rect.Right - rect.Left);
    int h = Math.Max(1, rect.Bottom - rect.Top);
    using (var bmp = new Bitmap(w, h)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(rect.Left, rect.Top, 0, 0, new Size(w, h));
      }
      bmp.Save(outPath, ImageFormat.Png);
    }
  }

  public static string PerformDrop(string[] paths, int targetPid, long targetHwnd, double relX, double relY, int hoverMs, string prefix, string resultsDir) {
    IntPtr hwnd = targetHwnd != 0 ? new IntPtr(targetHwnd) : IntPtr.Zero;
    if (hwnd == IntPtr.Zero) {
      for (int i = 0; i < 40; i++) {
        hwnd = FindWindowByPid(targetPid);
        if (hwnd != IntPtr.Zero) break;
        Thread.Sleep(100);
      }
    }
    if (hwnd == IntPtr.Zero) throw new Exception("Could not find visible window for PID " + targetPid);

    ShowWindow(hwnd, 9); // SW_RESTORE
    SetForegroundWindow(hwnd);
    Thread.Sleep(250);

    RECT rect;
    GetWindowRect(hwnd, out rect);
    int targetX = rect.Left + (int)((rect.Right - rect.Left) * relX);
    int targetY = rect.Top + (int)((rect.Bottom - rect.Top) * relY);
    int startX = Math.Max(5, rect.Left - 30);
    int startY = rect.Top + 60;

    CaptureWindow(rect, Path.Combine(resultsDir, prefix + "-before.png"));

    string dropResult = "None";
    Exception staErr = null;

    var staThread = new Thread(() => {
      try {
        using (var form = new Form()) {
          form.StartPosition = FormStartPosition.Manual;
          form.Location = new Point(startX - 20, startY - 20);
          form.Size = new Size(40, 40);
          form.FormBorderStyle = FormBorderStyle.None;
          form.ShowInTaskbar = false;
          form.TopMost = true;
          form.Opacity = 0.05;

          var dataObj = new DataObject();
          var col = new System.Collections.Specialized.StringCollection();
          col.AddRange(paths);
          dataObj.SetFileDropList(col);

          form.MouseDown += (s, e) => {
            var effect = form.DoDragDrop(dataObj, DragDropEffects.Copy | DragDropEffects.Move);
            dropResult = effect.ToString();
            form.Close();
          };

          // Safety timeout so Application.Run never hangs
          var killTimer = new System.Windows.Forms.Timer { Interval = 10000 };
          killTimer.Tick += (s, e) => { killTimer.Stop(); form.Close(); };
          killTimer.Start();

          // Background thread clicks our STA form to initiate genuine WM_LBUTTONDOWN -> DoDragDrop,
          // then smoothly drags into MC Panel, hovers hoverMs, and releases!
          var mover = new Thread(() => {
            Thread.Sleep(250);
            SetCursorPos(startX, startY);
            Thread.Sleep(40);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(120);

            int steps = 16;
            for (int s = 1; s <= steps; s++) {
              int cx = startX + (targetX - startX) * s / steps;
              int cy = startY + (targetY - startY) * s / steps;
              SetCursorPos(cx, cy);
              Thread.Sleep(20);
            }

            Thread.Sleep(hoverMs);
            try { CaptureWindow(rect, Path.Combine(resultsDir, prefix + "-hover.png")); } catch {}
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
          });
          mover.IsBackground = true;
          mover.Start();

          Application.Run(form);
          mover.Join(3000);
          mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
        }
      } catch (Exception ex) {
        staErr = ex;
      }
    });
    staThread.SetApartmentState(ApartmentState.STA);
    staThread.Start();
    staThread.Join(15000);

    if (staErr != null) throw staErr;
    Thread.Sleep(800);
    CaptureWindow(rect, Path.Combine(resultsDir, prefix + "-after.png"));
    return dropResult;
  }
}
"@

$res = [OleDropper]::PerformDrop($Paths, $TargetPid, $TargetHwnd, $RelX, $RelY, $HoverMs, $ScreenshotPrefix, $ResultsDir)
Write-Output "OLE_DROP_RESULT=$res"
