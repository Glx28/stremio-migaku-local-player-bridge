param(
  [ValidateSet('brave', 'chrome', 'edge')]
  [string]$Browser = 'brave',
  [string]$BrowserPath,
  [string]$UserDataDirectory,
  [string]$ProfileDirectory,
  [switch]$ReuseRunningBrowser
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'Browser-Cdp.ps1')
$defaultUserData = switch ($Browser) {
  'brave' { Join-Path $env:LOCALAPPDATA 'BraveSoftware\Brave-Browser\User Data' }
  'chrome' { Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data' }
  'edge' { Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data' }
}
$browserCandidates = switch ($Browser) {
  'brave' { @((Join-Path $env:PROGRAMFILES 'BraveSoftware\Brave-Browser\Application\brave.exe'), (Join-Path ${env:PROGRAMFILES(X86)} 'BraveSoftware\Brave-Browser\Application\brave.exe')) }
  'chrome' { @((Join-Path $env:PROGRAMFILES 'Google\Chrome\Application\chrome.exe'), (Join-Path ${env:PROGRAMFILES(X86)} 'Google\Chrome\Application\chrome.exe')) }
  'edge' { @((Join-Path $env:PROGRAMFILES(X86) 'Microsoft\Edge\Application\msedge.exe'), (Join-Path $env:PROGRAMFILES 'Microsoft\Edge\Application\msedge.exe')) }
}
$browserPath = if ($BrowserPath) { [IO.Path]::GetFullPath($BrowserPath) } else { $browserCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1 }
$userDataDir = if ($UserDataDirectory) { [IO.Path]::GetFullPath($UserDataDirectory) } else { [IO.Path]::GetFullPath($defaultUserData) }
if (-not $browserPath -or -not (Test-Path -LiteralPath $browserPath -PathType Leaf) -or -not (Test-Path -LiteralPath $userDataDir -PathType Container)) {
  Write-Error "Could not find the selected $Browser executable or existing user-data directory. No profile was created." -ErrorAction Continue
  exit 2
}
$profileDirectory = if ($ProfileDirectory) { $ProfileDirectory } else { Read-Host 'Existing browser profile folder name (usually Default; no folder will be created)' }
if ([string]::IsNullOrWhiteSpace($profileDirectory)) { $profileDirectory = 'Default' }
if (-not (Test-Path -LiteralPath (Join-Path $userDataDir $profileDirectory) -PathType Container)) {
  Write-Error 'That profile folder does not exist. No profile was created.' -ErrorAction Continue
  exit 2
}

$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($browserPath).FileMajorPart
$normalizedData = [IO.Path]::GetFullPath($userDataDir).TrimEnd('\')
$normalizedDefault = [IO.Path]::GetFullPath($defaultUserData).TrimEnd('\')
if ($Browser -eq 'chrome' -and $version -ge 136 -and $normalizedData -eq $normalizedDefault) {
  Write-Error 'Chrome 136+ ignores remote-debugging flags for its default User Data directory. This helper will not copy the profile or create another one. Choose a browser/profile combination that passes the existing-profile CDP check.' -ErrorAction Continue
  exit 4
}
$process = @(Get-CimInstance Win32_Process -Filter "Name='$([IO.Path]::GetFileName($browserPath))'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq [IO.Path]::GetFullPath($browserPath) }
)
$reuseRunningBrowserValidated = $false
if ($process -and -not $ReuseRunningBrowser) {
  Write-Error 'Close every window of this browser before setup. No local files or browser profile were changed.' -ErrorAction Continue
  exit 3
}
if ($ReuseRunningBrowser) {
  $cdpStatus = Get-ExistingBrowserCdpStatus -BrowserPath $browserPath -UserDataDirectory $userDataDir `
    -DefaultUserDataDirectory $defaultUserData -ProfileDirectory $profileDirectory -Port 9222
  if (-not $cdpStatus.Available) {
    Write-Error "Cannot reuse the running browser: $($cdpStatus.Reason) No files or profiles were changed." -ErrorAction Continue
    exit 4
  }
  $reuseRunningBrowserValidated = $true
}

$extensionId = Read-Host 'Companion ID from the installed extension details page'
$migakuId = Read-Host 'Migaku extension ID from the browser extensions page'
if ($extensionId -notmatch '^[a-p]{32}$' -or $migakuId -notmatch '^[a-p]{32}$') {
  Write-Error 'Both extension IDs must be 32 lowercase letters from a through p.' -ErrorAction Continue
  exit 2
}
foreach ($required in @('host\cdp-host.mjs', 'host\bridge.js', 'host\vendor\subsrt-ts\dist\subsrt.js', 'host\vendor\ass-compiler\ass-compiler.js', 'runtime\node.exe', 'Start-StremioMigaku.ps1', 'Stop-Host.ps1', 'Browser-Cdp.ps1', 'extension\manifest.json')) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $required) -PathType Leaf)) {
    Write-Error 'This helper must be run from the extracted release ZIP.' -ErrorAction Continue
    exit 2
  }
}
$alreadyRunning = $false
try { $alreadyRunning = (Invoke-RestMethod -Uri 'http://127.0.0.1:3210/health' -TimeoutSec 1).ok -eq $true } catch {}
if ($alreadyRunning) {
  Write-Error 'The local host is already running. Close the browser, run Stop-Host.ps1 from %LOCALAPPDATA%\StremioMigakuLocalPlayerBridge, then rerun setup; no pairing files were changed.' -ErrorAction Continue
  exit 3
}

$installDir = Join-Path $env:LOCALAPPDATA 'StremioMigakuLocalPlayerBridge'
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'host') -Destination $installDir -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'runtime') -Destination $installDir -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'Start-StremioMigaku.ps1') -Destination $installDir -Force
Copy-Item -LiteralPath (Join-Path $root 'Stop-Host.ps1') -Destination $installDir -Force
Copy-Item -LiteralPath (Join-Path $root 'Browser-Cdp.ps1') -Destination $installDir -Force
Copy-Item -LiteralPath (Join-Path $root 'licenses') -Destination $installDir -Recurse -Force

$random = New-Object byte[] 32
$generator = [Security.Cryptography.RandomNumberGenerator]::Create()
$generator.GetBytes($random)
$generator.Dispose()
$pairingToken = [Convert]::ToBase64String($random).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$config = [ordered]@{
  extensionId = $extensionId
  migakuExtensionId = $migakuId
  pairingToken = $pairingToken
  cdpPort = 9222
  activePortFile = Join-Path $userDataDir 'DevToolsActivePort'
  browserPath = [IO.Path]::GetFullPath($browserPath)
  userDataDir = $normalizedData
  defaultUserDataDir = $normalizedDefault
  profileDirectory = $profileDirectory
}
$configPath = Join-Path $installDir 'config.json'
$configText = $config | ConvertTo-Json -Depth 3
[IO.File]::WriteAllText($configPath, $configText, [Text.UTF8Encoding]::new($false))

$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
New-Item -ItemType Directory -Force -Path $startMenu | Out-Null
$shortcutPath = Join-Path $startMenu 'Stremio Migaku Local Player.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$installDir\Start-StremioMigaku.ps1`""
$shortcut.WorkingDirectory = $installDir
$shortcut.Description = 'Launch the existing browser profile with the local Stremio → Migaku bridge.'
$shortcut.Save()

if ($reuseRunningBrowserValidated) {
  & (Join-Path $installDir 'Start-StremioMigaku.ps1') -ReuseRunningBrowser
} else {
  & (Join-Path $installDir 'Start-StremioMigaku.ps1')
}
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Output ''
Write-Output 'Pairing token (shown once; paste into extension Options):'
Write-Output $pairingToken
Write-Output ''
Write-Output 'Load the extracted extension\ folder as unpacked in this browser profile, then save this token in its Options page.'
Write-Output "Start this browser later from: $shortcutPath"
