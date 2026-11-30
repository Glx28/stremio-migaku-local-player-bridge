param([switch]$ReuseRunningBrowser)

$ErrorActionPreference = 'Stop'
$installDir = Join-Path $env:LOCALAPPDATA 'StremioMigakuLocalPlayerBridge'
. (Join-Path $installDir 'Browser-Cdp.ps1')
$configPath = Join-Path $installDir 'config.json'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
  Write-Error 'Local setup is missing. Run setup.ps1 from the extracted release folder.' -ErrorAction Continue
  exit 2
}
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$browserPath = [IO.Path]::GetFullPath([string]$config.browserPath)
$userDataDir = [IO.Path]::GetFullPath([string]$config.userDataDir)
$defaultUserDataDir = [IO.Path]::GetFullPath([string]$config.defaultUserDataDir)
$profileDirectory = [string]$config.profileDirectory
$cdpPort = [int]$config.cdpPort
$activePortFile = [string]$config.activePortFile
$nodePath = Join-Path $installDir 'runtime\node.exe'
$hostScript = Join-Path $installDir 'host\cdp-host.mjs'

if (-not (Test-Path -LiteralPath $browserPath -PathType Leaf) -or -not (Test-Path -LiteralPath $userDataDir -PathType Container)) {
  Write-Error 'The configured browser or existing profile folder is unavailable. Re-run setup.ps1.' -ErrorAction Continue
  exit 2
}
$running = @(Get-CimInstance Win32_Process -Filter "Name='$([IO.Path]::GetFileName($browserPath))'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $browserPath }
)
$reuseRunningBrowserValidated = $false
if ($ReuseRunningBrowser) {
  $cdpStatus = Get-ExistingBrowserCdpStatus -BrowserPath $browserPath -UserDataDirectory $userDataDir `
    -DefaultUserDataDirectory $defaultUserDataDir -ProfileDirectory $profileDirectory -Port $cdpPort
  if (-not $cdpStatus.Available) {
    Write-Error "Cannot reuse the running browser: $($cdpStatus.Reason)" -ErrorAction Continue
    exit 4
  }
  $reuseRunningBrowserValidated = $true
} elseif ($running) {
  Write-Error 'Close this browser fully, then start it from the Stremio Migaku shortcut so remote debugging is enabled.' -ErrorAction Continue
  exit 3
}
$cdpListener = Get-NetTCPConnection -LocalPort $cdpPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($cdpListener -and -not $reuseRunningBrowserValidated) {
  Write-Error "Loopback CDP port $cdpPort is already in use. Close the process using it before starting this profile." -ErrorAction Continue
  exit 4
}

$health = $false
try { $health = (Invoke-RestMethod -Uri 'http://127.0.0.1:3210/health' -TimeoutSec 1).ok -eq $true } catch {}
if (-not $health) {
  if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf) -or -not (Test-Path -LiteralPath $hostScript -PathType Leaf)) {
    Write-Error 'Portable host files are missing. Re-run setup.ps1 from the extracted release folder.' -ErrorAction Continue
    exit 2
  }
  Start-Process -FilePath $nodePath -ArgumentList @($hostScript) -WorkingDirectory (Join-Path $installDir 'host') -WindowStyle Hidden
}

$browserArguments = @(
  '--remote-debugging-address=127.0.0.1',
  "--remote-debugging-port=$cdpPort",
  "--user-data-dir=`"$userDataDir`"",
  "--profile-directory=`"$profileDirectory`"",
  'https://web.stremio.com/'
)
if (-not $reuseRunningBrowserValidated) {
  Start-Process -FilePath $browserPath -ArgumentList $browserArguments
}

$debugReady = $false
$hostReady = $false
for ($attempt = 0; $attempt -lt 20; $attempt++) {
  try {
    $version = Invoke-RestMethod -Uri "http://127.0.0.1:$cdpPort/json/version" -TimeoutSec 1
    $endpoint = [Uri]$version.webSocketDebuggerUrl
    $activePathOk = $true
    if (-not $reuseRunningBrowserValidated) {
      $activeLines = Get-Content -LiteralPath $activePortFile -ErrorAction Stop
      $activePathOk = $activeLines.Count -ge 2 -and $activeLines[0] -eq [string]$cdpPort -and $activeLines[1] -match '^/devtools/browser/[0-9a-f-]{36}$'
    }
    $debugReady = $endpoint.Scheme -eq 'ws' -and $endpoint.Host -eq '127.0.0.1' -and $endpoint.Port -eq $cdpPort -and $activePathOk
    if ($debugReady) { break }
  } catch {}
  Start-Sleep -Milliseconds 500
}
if (-not $debugReady) {
  Write-Error 'This browser/profile did not expose the configured loopback CDP endpoint. Setup will not create or copy a profile. Close the browser and review the compatibility notes.' -ErrorAction Continue
  exit 4
}
for ($attempt = 0; $attempt -lt 10; $attempt++) {
  try { $hostReady = (Invoke-RestMethod -Uri 'http://127.0.0.1:3210/health' -TimeoutSec 1).ok -eq $true } catch {}
  if ($hostReady) { break }
  Start-Sleep -Milliseconds 300
}
if (-not $hostReady) {
  Write-Error 'The browser has loopback CDP, but the local host did not become healthy. Re-run setup.ps1.' -ErrorAction Continue
  exit 5
}
if ($reuseRunningBrowserValidated) {
  Write-Output 'Reused the running browser with verified loopback CDP; local host is ready.'
} else {
  Write-Output 'Browser launched with loopback CDP; local host is ready.'
}
