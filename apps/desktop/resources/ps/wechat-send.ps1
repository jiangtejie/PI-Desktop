param(
  [Parameter(Mandatory = $true)][string]$Target,
  [Parameter(Mandatory = $true)][string]$Text,
  [int]$WindowWaitMs = 2500,
  [int]$StepWaitMs = 900,
  [int]$HeaderWaitMs = 900,
  # Manual integration only: stop after the header verifies, before pasting.
  [switch]$DryRun
)
# Clean-room WeChat send injector for the team console (Phase B1).
#
# WeChat 4.x is a self-drawn Qt UI: the accessibility tree exposes one
# MMUIRenderSubWindow, and the search dropdown's first rows are web results,
# not chats. The only safe path is screenshot -> Windows OCR -> click the row
# that is inside a real conversation block -> read the header back -> only then
# paste the body. Any mismatch aborts with nothing typed.
#
# Output: one JSON line on stdout: {ok, phase, header?, error?}
# Phases: window, focus, search, dropdown, target, header, paste, sent.
# Keep this file ASCII-only: PS 5.1 parses no-BOM scripts as ANSI. Chinese
# labels are built from code points.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$script:LabelWindow = [string][char]0x5FAE + [char]0x4FE1                      # wechat
$script:LabelSearch = [string][char]0x641C + [char]0x7D22                       # search
$script:LabelSearchWeb = [string][char]0x641C + [char]0x7D22 + [char]0x7F51 + [char]0x7EDC + [char]0x7ED3 + [char]0x679C  # search web

function Out-Result([bool]$ok, [string]$phase, $extra = @{}) {
  $payload = @{ ok = $ok; phase = $phase }
  foreach ($key in $extra.Keys) { $payload[$key] = $extra[$key] }
  $payload | ConvertTo-Json -Compress -Depth 5
  exit $(if ($ok) { 0 } else { 1 })
}

if ([string]::IsNullOrWhiteSpace($Target) -or [string]::IsNullOrWhiteSpace($Text)) {
  Out-Result $false 'input' @{ error = 'target_and_text_required' }
}

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WxSend {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  public delegate bool EnumProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
}
"@
[void][WxSend]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime

function Fold([string]$value) { return ($value -replace '\s', '') }

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null
$script:OcrLang = New-Object Windows.Globalization.Language 'zh-Hans-CN'
$script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($script:OcrLang)
if ($null -eq $script:OcrEngine) { Out-Result $false 'ocr' @{ error = 'ocr_engine_unavailable' } }

$script:Hwnd = [IntPtr]::Zero
$wxpids = @(Get-Process Weixin -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
if ($wxpids.Count -eq 0) { Out-Result $false 'window' @{ error = 'wechat_not_running' } }
$cb = [WxSend+EnumProc]{
  param($h, $lp)
  $wpid = [uint32]0
  [void][WxSend]::GetWindowThreadProcessId($h, [ref]$wpid)
  if ($wxpids -notcontains [int]$wpid) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [void][WxSend]::GetWindowText($h, $sb, 512)
  if ($sb.ToString() -ne $script:LabelWindow) { return $true }
  $r = New-Object WxSend+RECT
  [void][WxSend]::GetWindowRect($h, [ref]$r)
  if (($r.right - $r.left) -lt 200 -or ($r.bottom - $r.top) -lt 200) { return $true }
  $script:Hwnd = $h
  return $false
}
[void][WxSend]::EnumWindows($cb, [IntPtr]::Zero)
if ($script:Hwnd -eq [IntPtr]::Zero) { Out-Result $false 'window' @{ error = 'no_wechat_window' } }

function Activate-WeChat {
  [void][WxSend]::ShowWindow($script:Hwnd, 9)
  Start-Sleep -Milliseconds 200
  [void][WxSend]::SetForegroundWindow($script:Hwnd)
  Start-Sleep -Milliseconds 350
  # Windows can refuse SetForegroundWindow from a non-foreground process. Attach
  # to the current foreground thread and bring WeChat forward again; the send
  # must be driven through WeChat's own input, not this process's window.
  $foreground = [WxSend]::GetForegroundWindow()
  if ($foreground -ne $script:Hwnd) {
    $fgPid = [uint32]0
    $fgThread = [WxSend]::GetWindowThreadProcessId($foreground, [ref]$fgPid)
    $wxPid = [uint32]0
    $wxThread = [WxSend]::GetWindowThreadProcessId($script:Hwnd, [ref]$wxPid)
    if ($fgThread -ne $wxThread) {
      [void][WxSend]::AttachThreadInput($fgThread, $wxThread, $true)
      [void][WxSend]::BringWindowToTop($script:Hwnd)
      [void][WxSend]::SetForegroundWindow($script:Hwnd)
      [void][WxSend]::AttachThreadInput($fgThread, $wxThread, $false)
      Start-Sleep -Milliseconds 350
    }
  }
  # A background agent window can still own the foreground after the calls
  # above. SwitchToThisWindow is the Alt-Tab-equivalent; a brief topmost flip
  # forces the z-order if the foreground lock survives.
  [WxSend]::SwitchToThisWindow($script:Hwnd, $true)
  Start-Sleep -Milliseconds 250
  if ([WxSend]::GetForegroundWindow() -ne $script:Hwnd) {
    $flags = 0x0001 -bor 0x0002 # SWP_NOSIZE | SWP_NOMOVE
    [void][WxSend]::SetWindowPos($script:Hwnd, [WxSend]::HWND_TOPMOST, 0, 0, 0, 0, $flags)
    Start-Sleep -Milliseconds 100
    [void][WxSend]::SetWindowPos($script:Hwnd, [WxSend]::HWND_NOTOPMOST, 0, 0, 0, 0, $flags)
    [void][WxSend]::SetForegroundWindow($script:Hwnd)
    Start-Sleep -Milliseconds 250
  }
  # The foreground lock can also refuse every user32 call. AppActivate is the
  # shell's activation path and can still succeed; a send must abort rather
  # than screenshot and type into whatever other window owns the foreground.
  if ([WxSend]::GetForegroundWindow() -ne $script:Hwnd) {
    try {
      $wxPid = [uint32]0
      [void][WxSend]::GetWindowThreadProcessId($script:Hwnd, [ref]$wxPid)
      $shell = New-Object -ComObject WScript.Shell
      [void]$shell.AppActivate($wxPid)
      Start-Sleep -Milliseconds 500
    } catch {}
  }
  return ([WxSend]::GetForegroundWindow() -eq $script:Hwnd)
}
if (-not (Activate-WeChat)) {
  Out-Result $false 'focus' @{ error = 'activation_failed' }
}

function Capture-Ocr([string]$name) {
  $r = New-Object WxSend+RECT
  [void][WxSend]::GetWindowRect($script:Hwnd, [ref]$r)
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $x0 = [Math]::Max($r.left, $screen.Left); $y0 = [Math]::Max($r.top, $screen.Top)
  $x1 = [Math]::Min($r.right, $screen.Right); $y1 = [Math]::Min($r.bottom, $screen.Bottom)
  $bmp = New-Object System.Drawing.Bitmap ($x1 - $x0), ($y1 - $y0)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($x0, $y0, 0, 0, $bmp.Size)
  $g.Dispose()
  $png = Join-Path $env:TEMP $name
  $bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($png)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await ($script:OcrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose()
  $lines = @()
  foreach ($line in $result.Lines) {
    $firstWord = @($line.Words)[0]
    $wr = $firstWord.BoundingRect
    $lines += [pscustomobject]@{
      text = $line.Text; x = [int][double]$wr.X; y = [int][double]$wr.Y
      w = [int][double]$wr.Width; h = [int][double]$wr.Height
    }
  }
  Remove-Item -LiteralPath $png -ErrorAction SilentlyContinue
  return [pscustomobject]@{ png = $png; x0 = $x0; y0 = $y0; width = ($x1 - $x0); lines = $lines }
}

function Find-TargetRow($lines, [string]$foldTarget) {
  # A chat row often OCRs as the title followed by its latest preview; the
  # header read-back below rejects a wrong row, so a prefix match is safe and
  # much more robust than exact-line equality. Rows below the top bar include
  # the visible chat list and the search dropdown; the search box itself sits
  # above the cutoff and must never be clicked.
  foreach ($line in $lines) {
    if ($line.y -lt 140) { continue }
    $folded = Fold $line.text
    if ($folded -eq (Fold $script:LabelSearchWeb)) { continue }
    if ($folded.StartsWith($foldTarget)) { return $line }
  }
  return $null
}

# 1) Search box: click the visible search field, select-all, then paste. Ctrl+F
# is only a fallback: the shortcut does not always move focus out of the chat
# input, which made the target land nowhere (or in the open conversation).
# The screenshot must be the window that owns the foreground; re-check after
# the activation because another window can steal focus between the calls.
if ([WxSend]::GetForegroundWindow() -ne $script:Hwnd -and -not (Activate-WeChat)) {
  Out-Result $false 'focus' @{ error = 'focus_lost' }
}
$window = Capture-Ocr 'pi-wechat-send-window.png'
$searchLine = $null
foreach ($line in @($window.lines)) {
  # OCR reads the magnifier as a leading glyph ("0 搜 索"), so the placeholder
  # is matched by suffix instead of exact equality. The top-left cutoff keeps
  # conversation rows and the top title from qualifying.
  if ($line.y -lt 140 -and
      $line.x -lt [int]($window.width * 0.45) -and
      (Fold $line.text).EndsWith($script:LabelSearch)) {
    $searchLine = $line
    break
  }
}
if ($null -ne $searchLine) {
  $searchX = $window.x0 + $searchLine.x + 20
  $searchY = $window.y0 + $searchLine.y + [int]($searchLine.h / 2)
  [void][WxSend]::SetCursorPos($searchX, $searchY)
  Start-Sleep -Milliseconds 80
  [WxSend]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [WxSend]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
} else {
  [System.Windows.Forms.SendKeys]::SendWait('^f')
  Start-Sleep -Milliseconds 350
}
$clipOk = $false
for ($attempt = 0; $attempt -lt 8; $attempt++) {
  try { [System.Windows.Forms.Clipboard]::SetText($Target); $clipOk = $true; break }
  catch { Start-Sleep -Milliseconds 200 }
}
if (-not $clipOk) { Out-Result $false 'search' @{ error = 'clipboard_busy' } }
Start-Sleep -Milliseconds 100
[System.Windows.Forms.SendKeys]::SendWait('^a')
Start-Sleep -Milliseconds 60
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds $StepWaitMs

# 2) Locate the target row inside a real conversation block. The dropdown can
# paint a few hundred ms after the paste, so re-OCR a bounded number of times.
$foldTarget = Fold $Target
$row = $null
$dropdown = $null
for ($attempt = 0; $attempt -lt 4 -and $null -eq $row; $attempt++) {
  if ($attempt -gt 0) { Start-Sleep -Milliseconds 500 }
  $dropdown = Capture-Ocr 'pi-wechat-send-dropdown.png'
  $row = Find-TargetRow @($dropdown.lines) $foldTarget
}
if ($null -eq $row) { Out-Result $false 'target' @{ error = 'target_row_not_found' } }

function Click-Row($capture, $line) {
  $clickX = $capture.x0 + $line.x + 60
  $clickY = $capture.y0 + $line.y + [int]($line.h / 2)
  [void][WxSend]::SetCursorPos($clickX, $clickY)
  Start-Sleep -Milliseconds 80
  [WxSend]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [WxSend]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

# The first click can be consumed by the open search overlay; the header read
# tells us whether the chat really opened. A second click after Escape is safe
# because nothing is pasted until the header verifies.
function Wait-Header([string]$foldTarget) {
  $last = $null
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    if ($attempt -gt 0) { Start-Sleep -Milliseconds 500 }
    $last = Capture-Ocr 'pi-wechat-send-header.png'
    $candidate = @($last.lines | Where-Object {
      $_.y -lt 160 -and
      $_.x -gt [int]($last.width * 0.45) -and
      (Fold $_.text).StartsWith($foldTarget)
    })
    if ($candidate.Count -gt 0) {
      return [pscustomobject]@{ header = $candidate[0].text; opened = $last }
    }
  }
  return [pscustomobject]@{ header = $null; opened = $last }
}

Click-Row $dropdown $row
Start-Sleep -Milliseconds $HeaderWaitMs

# 3) Read the conversation header back; abort on any mismatch. The header may
# merge the title with a status/subtitle, so a title-leading line is the match;
# the window label "微信" and unrelated top rows never start with the target.
$headerResult = Wait-Header $foldTarget
$header = $headerResult.header
if ($null -eq $header) {
  [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
  Start-Sleep -Milliseconds 250
  Click-Row $dropdown $row
  Start-Sleep -Milliseconds $HeaderWaitMs
  $headerResult = Wait-Header $foldTarget
  $header = $headerResult.header
}
if ($null -eq $header) {
  $fallback = $null
  $opened = $headerResult.opened
  if ($null -ne $opened) {
    $top = @($opened.lines | Where-Object { $_.y -lt 160 })
    if ($top.Count -gt 0) { $fallback = $top[0].text }
  }
  Out-Result $false 'header' @{ error = 'header_mismatch'; header = $fallback }
}

# Manual integration only: prove search + open + header without touching the
# conversation. The production path never passes -DryRun.
if ($DryRun) { Out-Result $true 'verified' @{ header = (Fold $header) } }

# 4) Paste the body and press Enter only after the header verified. The header
# proves the target chat is the one open in WeChat; if another window owns the
# foreground now, bring WeChat back or abort before anything is pasted.
if ([WxSend]::GetForegroundWindow() -ne $script:Hwnd -and -not (Activate-WeChat)) {
  Out-Result $false 'focus' @{ error = 'focus_lost' }
}
$bodyOk = $false
for ($attempt = 0; $attempt -lt 8; $attempt++) {
  try { [System.Windows.Forms.Clipboard]::SetText($Text); $bodyOk = $true; break }
  catch { Start-Sleep -Milliseconds 200 }
}
if (-not $bodyOk) { Out-Result $false 'paste' @{ error = 'clipboard_busy' } }
Start-Sleep -Milliseconds 100
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 250
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Start-Sleep -Milliseconds 350

Out-Result $true 'sent' @{ header = (Fold $header) }
