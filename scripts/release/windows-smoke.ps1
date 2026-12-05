# The Windows build tried the way a person would, on the runner: the NSIS
# installer run silently, Elti started from where it installed itself, its
# main window looked for, the Hosts table sorted by its Name header, a local
# PowerShell opened from the + in the tab bar, and Elti quit through its
# close button and its own question.
#
#   powershell -File scripts/release/windows-smoke.ps1 -Installer Elti_0.2.0_x64-setup.exe [-Shots dir]
#
# Run by release.yml after the x64 build (Windows PowerShell 5.1: it has UI
# Automation in .NET Framework). The window is read through UI Automation:
# WebView2 gives the page's buttons and menus to it under their accessible
# names, the English ones (the settings below ask for English). Buttons and
# menu items are pressed through UI Automation's Invoke, the way Narrator and
# Voice Access press them, so a menu they cannot use fails too. On a failure
# a picture of the screen is left in -Shots.
#
# Before the first start the settings ask for English, no update check (no
# network, no notice over the window) and Keep running off. With it on,
# closing the window would only hide Elti in the system tray; the tray, like
# everything else a runner cannot see, is in docs/windows-checklist.md.

param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$Shots = "smoke-shots"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -Namespace Smoke -Name Native -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
"@

$AE = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$Type = [System.Windows.Automation.ControlType]

$script:Elti = $null
$script:Step = "start"

# Anything unexpected fails like the rest: the step, a picture, Elti stopped.
trap { Fail "unexpected: $_" }

function Say([string]$text) { Write-Output "smoke: $text" }

function Save-Screen([string]$name) {
  try {
    New-Item -ItemType Directory -Force -Path $Shots | Out-Null
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
    $path = Join-Path $Shots "$name.png"
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    Say "picture of the screen: $path"
  } catch {
    Say "no picture of the screen: $_"
  }
}

function Fail([string]$why) {
  Write-Output "::error title=Windows smoke test::$($script:Step): $why"
  Save-Screen "failed-$($script:Step)"
  if ($script:Elti) {
    Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:Elti.Id)" |
      ForEach-Object { Say "  child: $($_.Name) ($($_.ProcessId))" }
    if (-not $script:Elti.HasExited) { Stop-Process -Id $script:Elti.Id -Force -ErrorAction SilentlyContinue }
  }
  exit 1
}

# Calls $test every half second until it gives something, for $seconds.
function Wait-For([int]$seconds, [string]$what, [scriptblock]$test) {
  $deadline = (Get-Date).AddSeconds($seconds)
  do {
    $found = & $test
    if ($found) { return $found }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  Fail "$what (waited $seconds s)"
}

function Assert-Running {
  if ($script:Elti.HasExited) { Fail "Elti exited (code $($script:Elti.ExitCode))" }
}

# Elti's main window: a top-level window of the process, named Elti, on screen.
function Get-MainWindow {
  $mine = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $script:Elti.Id)
  foreach ($window in $AE::RootElement.FindAll($Scope::Children, $mine)) {
    $current = $window.Current
    if ($current.Name -eq "Elti" -and -not $current.IsOffscreen -and $current.BoundingRectangle.Width -gt 0) { return $window }
  }
  return $null
}

function Find-Named($root, $controlType, [scriptblock]$match) {
  $kind = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $controlType)
  foreach ($element in $root.FindAll($Scope::Descendants, $kind)) {
    if (& $match $element.Current.Name) { return $element }
  }
  return $null
}

# Presses an element through UI Automation, as Narrator and Voice Access
# press: Invoke, or Expand for a button that opens a menu (the +, with
# aria-haspopup; Chromium runs the same click for both). One that cannot be
# pressed either way fails. An element that goes as it is pressed (a menu
# item closes its menu) has done its work: what it did is checked next.
function Press($element, [string]$what) {
  $pattern = $null
  try {
    if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
      $pattern.Invoke()
      Say "pressed $what (Invoke)"
    } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
      $pattern.Expand()
      Say "pressed $what (Expand)"
    } else {
      Fail "$what cannot be pressed through UI Automation (neither Invoke nor Expand)"
    }
  } catch [System.Windows.Automation.ElementNotAvailableException] {
    Say "pressed $what, which went away as it was pressed"
  }
}

function Get-Shell {
  @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:Elti.Id)" |
    Where-Object { $_.Name -in @("pwsh.exe", "powershell.exe") })
}

# ---- install ----------------------------------------------------------------

$script:Step = "install"
if (-not (Test-Path $Installer)) { Fail "no installer at $Installer" }
Say "installing $Installer silently"
$setup = Start-Process -FilePath $Installer -ArgumentList "/S" -Wait -PassThru
if ($setup.ExitCode -ne 0) { Fail "the installer exited with $($setup.ExitCode)" }

# Where it went: the uninstall entry names the program as its icon.
$entry = Get-ItemProperty -Path @(
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
  "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
) -ErrorAction SilentlyContinue | Where-Object { $_.PSObject.Properties["DisplayName"] -and $_.DisplayName -eq "Elti" } | Select-Object -First 1
if (-not $entry) { Fail "the installer left no uninstall entry named Elti" }
if (-not $entry.PSObject.Properties["DisplayIcon"]) { Fail "the uninstall entry names no program (DisplayIcon)" }
$exe = ($entry.DisplayIcon -replace '"', '') -replace ',\d+$', ''
if (-not (Test-Path $exe)) { Fail "the uninstall entry names $exe, which is not there" }
$version = if ($entry.PSObject.Properties["DisplayVersion"]) { $entry.DisplayVersion } else { "not given" }
Say "installed: $exe (version $version)"

# ---- settings for a run nobody watches -----------------------------------------

$identifier = (Get-Content -Raw (Join-Path $PSScriptRoot "..\..\src-tauri\tauri.conf.json") | ConvertFrom-Json).identifier
$data = Join-Path $env:APPDATA $identifier
New-Item -ItemType Directory -Force -Path $data | Out-Null
'{ "version": 2, "general": { "language": "en", "checkUpdates": false, "keepRunning": false } }' |
  Set-Content -Encoding Ascii -Path (Join-Path $data "settings.json")

# ---- start ------------------------------------------------------------------

$script:Step = "start"
Get-Process | Where-Object { $_.Path -eq $exe } | Stop-Process -Force -ErrorAction SilentlyContinue
$script:Elti = Start-Process -FilePath $exe -PassThru
# Read now, or ExitCode stays empty once it has exited.
$null = $script:Elti.Handle
Say "started Elti ($($script:Elti.Id))"

$script:Step = "main window"
$window = Wait-For 60 "Elti's main window did not appear" { Assert-Running; Get-MainWindow }
$handle = [IntPtr]$window.Current.NativeWindowHandle
if (-not [Smoke.Native]::IsWindowVisible($handle)) { Fail "the main window is there but not visible" }
$box = $window.Current.BoundingRectangle
Say "main window: $([int]$box.Width) x $([int]$box.Height) at $([int]$box.X), $([int]$box.Y)"
[Smoke.Native]::SetForegroundWindow($handle) | Out-Null

# The page itself, not only its frame: the + of the tab bar is there once the
# vault is open and local terminals are known to work.
$script:Step = "interface"
$plus = Wait-For 60 "the page never showed the New local terminal button (did the vault open?)" {
  Assert-Running
  Find-Named $window ($Type::Button) { param($name) $name -eq "New local terminal" }
}
Save-Screen "1-started"

# ---- a table sorted by its header -----------------------------------------------

# The Name header of the Hosts table is a button (on a new install the table
# is empty, but its header is there). Pressed through UI Automation, by the
# mouse and by the keyboard, it sorts by name ascending, then descending, then
# gives the hosts back the order they were made in. The header says which by
# aria-sort, which WebView2 gives UI Automation as the header's ItemStatus
# (Core-AAM) and among its AriaProperties.
$script:Step = "sort"
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
# AriaProperties (UIA_AriaPropertiesPropertyId) has no name in .NET Framework's
# UI Automation: looked up by its number, where this runtime knows it.
$ariaProperty = [System.Windows.Automation.AutomationProperty]::LookupById(30102)
function Find-NameButton {
  Find-Named $window ($Type::Button) { param($name) $name -eq "Name" }
}
function Get-Sort {
  $button = Find-NameButton
  if (-not $button) { Fail "the Name header of the Hosts table is not a button" }
  $header = $walker.GetParent($button)
  $status = [string]$header.GetCurrentPropertyValue($AE::ItemStatusProperty)
  if ($status -match "ascending|descending") { return $Matches[0] }
  if ($ariaProperty) {
    $aria = [string]$header.GetCurrentPropertyValue($ariaProperty)
    if ($aria -match "sort=(ascending|descending)") { return $Matches[1] }
  }
  return "none"
}
function Assert-Sort([string]$want, [string]$after) {
  $deadline = (Get-Date).AddSeconds(5)
  do {
    $got = Get-Sort
    if ($got -ne $want) { Start-Sleep -Milliseconds 200 }
  } while ($got -ne $want -and (Get-Date) -lt $deadline)
  if ($got -ne $want) { Fail "after $after the Name header says $got, not $want" }
  Say "after ${after}: the Hosts table is sorted $want"
}
$button = Wait-For 20 "the Hosts table has no Name header to sort by" { Assert-Running; Find-NameButton }
Assert-Sort "none" "a new start"
Press $button "the Name header"
Assert-Sort "ascending" "pressing it (Invoke)"
# The mouse: a click in the middle of the header.
[Smoke.Native]::SetForegroundWindow($handle) | Out-Null
$box = (Find-NameButton).Current.BoundingRectangle
[Smoke.Native]::SetCursorPos([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2)) | Out-Null
[Smoke.Native]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
[Smoke.Native]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Assert-Sort "descending" "a click"
Save-Screen "2-sorted"
# The keyboard: Enter, then Space, on the header that has the focus.
(Find-NameButton).SetFocus()
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
Assert-Sort "none" "Enter"
[System.Windows.Forms.SendKeys]::SendWait(" ")
Assert-Sort "ascending" "Space"
# Back to the order the hosts were made, as a new install has it.
Press (Find-NameButton) "the Name header"
Assert-Sort "descending" "pressing it again"
Press (Find-NameButton) "the Name header"
Assert-Sort "none" "pressing it a third time"

# ---- a local PowerShell -------------------------------------------------------

$script:Step = "PowerShell"
function Find-PowerShellItem {
  Find-Named $window ($Type::MenuItem) { param($name) $name -like "*PowerShell*" -and $name -notlike "*Developer*" }
}
# The item is pressed through UI Automation's Invoke, as Narrator and Voice
# Access press, never clicked: a menu they cannot use fails the release. The
# menu is drawn again while the shells on this PC are being found, so each
# try finds the + and the item afresh.
$shell = $null
for ($try = 1; $try -le 3 -and -not $shell; $try++) {
  Assert-Running
  $item = Find-PowerShellItem
  if (-not $item) {
    $plus = Find-Named $window ($Type::Button) { param($name) $name -eq "New local terminal" }
    if (-not $plus) { Fail "the New local terminal button went away" }
    Press $plus "the + in the tab bar"
    $item = Wait-For 20 "the menu of the + offered no PowerShell" { Assert-Running; Find-PowerShellItem }
    Start-Sleep -Milliseconds 500
    $item = Find-PowerShellItem
    if (-not $item) { Say "try ${try}: the menu closed by itself"; continue }
  }
  Say "try ${try}: the menu offers $($item.Current.Name)"
  Press $item "PowerShell in the menu"
  $deadline = (Get-Date).AddSeconds(10)
  do {
    $shell = Get-Shell | Select-Object -First 1
    if (-not $shell) { Start-Sleep -Milliseconds 500 }
  } while (-not $shell -and (Get-Date) -lt $deadline)
  if (-not $shell) { Save-Screen "try-$try" }
}
if (-not $shell) { Fail "PowerShell in the menu of the +, pressed through UI Automation (as Narrator and Voice Access press), opened nothing, 3 times" }
Say "PowerShell is running in Elti: $($shell.Name) ($($shell.ProcessId))"

# The shell takes typing and answers: a command typed into the terminal
# leaves a file. Keys go to the window in front, so the terminal is clicked
# first; PowerShell reads what was typed before its prompt came up too.
$script:Step = "typing"
$proof = Join-Path $env:TEMP "elti-smoke-$($shell.ProcessId).txt"
Remove-Item $proof -ErrorAction SilentlyContinue
$typed = $false
for ($try = 1; $try -le 2 -and -not $typed; $try++) {
  Assert-Running
  if (-not (Get-Process -Id $shell.ProcessId -ErrorAction SilentlyContinue)) { Fail "PowerShell exited" }
  $box = $window.Current.BoundingRectangle
  [Smoke.Native]::SetForegroundWindow($handle) | Out-Null
  [Smoke.Native]::SetCursorPos([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height * 0.6)) | Out-Null
  [Smoke.Native]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [Smoke.Native]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 300
  # SendKeys reads + ^ % ~ ( ) { } [ ] as keys of its own (the short name of
  # %TEMP% has a ~): each goes in braces to be typed as itself.
  $command = "Set-Content -Path '$proof' -Value ok" -replace '([+^%~(){}\[\]])', '{$1}'
  [System.Windows.Forms.SendKeys]::SendWait("$command{ENTER}")
  Say "typed a command into the terminal (try $try)"
  $deadline = (Get-Date).AddSeconds(30)
  do {
    $typed = Test-Path $proof
    if (-not $typed) { Start-Sleep -Milliseconds 500 }
  } while (-not $typed -and (Get-Date) -lt $deadline)
}
if (-not $typed) { Fail "a command typed into the terminal did nothing within 30 s, twice" }
Remove-Item $proof -ErrorAction SilentlyContinue
Say "PowerShell ran a command typed into the terminal"
Start-Sleep -Seconds 1
Save-Screen "3-powershell"

# ---- quit ---------------------------------------------------------------------

# The close button's way: with a session open Elti asks first, and quits on Quit Elti.
$script:Step = "quit"
$pattern = $null
if ($window.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$pattern)) {
  $pattern.Close()
} else {
  [Smoke.Native]::PostMessageW($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null # WM_CLOSE
}
Say "closed the main window"
$confirm = Wait-For 20 "closing with a session open neither asked nor quit" {
  if ($script:Elti.HasExited) { return "gone" }
  Find-Named $window ($Type::Button) { param($name) $name -eq "Quit Elti" }
}
if ($confirm -isnot [string]) {
  Save-Screen "4-asked"
  Press $confirm "Quit Elti"
}
if (-not $script:Elti.WaitForExit(20000)) { Fail "Elti did not quit within 20 s" }
if ($script:Elti.ExitCode -ne 0) { Fail "Elti quit with exit code $($script:Elti.ExitCode)" }
$script:Elti = $null
# Its console closed, the shell is told to go; it gets a moment to.
Wait-For 10 "PowerShell outlived Elti: the session was not closed" {
  -not (Get-Process -Id $shell.ProcessId -ErrorAction SilentlyContinue)
} | Out-Null
Say "Elti quit (exit code 0) and its PowerShell with it"
