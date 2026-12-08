param(
  [Parameter(Mandatory = $true)][string]$Target,
  [Parameter(Mandatory = $true)][string]$Text,
  [int]$WindowWaitMs = 2500,
  [int]$StepWaitMs = 900,
  [int]$HeaderWaitMs = 900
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
# Phases: window, search, dropdown, target, header, paste, sent.
# Keep this file ASCII-only: PS 5.1 parses no-BOM scripts as ANSI. Chinese
# labels are built from code points.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$script:LabelWindow = [string][char]0x5FAE + [char]0x4FE1                      # wechat
$script:LabelSearchWeb = [string][char]0x641C + [char]0x7D22 + [char]0x7F51 + [char]0x7EDC + [char]0x7ED3 + [char]0x679C  # search web
$script:LabelFeature = [string][char]0x529F + [char]0x80FD                      # features
$script:LabelGroup = [string][char]0x7FA4 + [char]0x804A                        # group chats
$script:LabelContact = [string][char]0x8054 + [char]0x7CFB + [char]0x4EBA       # contacts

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

[void][WxSend]::ShowWindow($script:Hwnd, 9)
Start-Sleep -Milliseconds 200
[void][WxSend]::SetForegroundWindow($script:Hwnd)
Start-Sleep -Milliseconds 350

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
  return [pscustomobject]@{ png = $png; x0 = $x0; y0 = $y0; lines = $lines }
}

# 1) Search box: select-all then paste the target.
[System.Windows.Forms.SendKeys]::SendWait('^f')
Start-Sleep -Milliseconds 350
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

# 2) Locate the target row inside a real conversation block.
$dropdown = Capture-Ocr 'pi-wechat-send-dropdown.png'
$lines = @($dropdown.lines)
$inValidBlock = $false
$row = $null
$foldTarget = Fold $Target
foreach ($line in $lines) {
  $folded = Fold $line.text
  if ($folded -eq (Fold $script:LabelSearchWeb)) { $inValidBlock = $false; continue }
  if ($folded -eq (Fold $script:LabelFeature) -or $folded -eq (Fold $script:LabelGroup) -or $folded -eq (Fold $script:LabelContact)) {
    $inValidBlock = $true
    continue
  }
  if ($inValidBlock -and $folded -eq $foldTarget) { $row = $line; break }
}
if ($null -eq $row) { Out-Result $false 'target' @{ error = 'target_row_not_found' } }

$clickX = $dropdown.x0 + $row.x + 60
$clickY = $dropdown.y0 + $row.y + [int]($row.h / 2)
[void][WxSend]::SetCursorPos($clickX, $clickY)
Start-Sleep -Milliseconds 80
[WxSend]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
[WxSend]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds $HeaderWaitMs

# 3) Read the conversation header back; abort on any mismatch.
$opened = Capture-Ocr 'pi-wechat-send-header.png'
$header = $null
foreach ($line in @($opened.lines)) {
  if ($line.y -lt 120) { $header = $line.text; break }
}
$headerMatch = $null -ne $header -and (Fold $header) -eq $foldTarget
if (-not $headerMatch) {
  Out-Result $false 'header' @{ error = 'header_mismatch'; header = $header }
}

# 4) Paste the body and press Enter only after the header verified.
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
