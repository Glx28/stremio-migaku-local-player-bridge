function Get-ExistingBrowserCdpStatus {
  param(
    [Parameter(Mandatory = $true)][string]$BrowserPath,
    [Parameter(Mandatory = $true)][string]$UserDataDirectory,
    [Parameter(Mandatory = $true)][string]$DefaultUserDataDirectory,
    [Parameter(Mandatory = $true)][string]$ProfileDirectory,
    [Parameter(Mandatory = $true)][int]$Port
  )

  $unavailable = { param($reason) [pscustomobject]@{ Available = $false; BrowserVersion = ''; Reason = $reason } }
  $browserPath = [IO.Path]::GetFullPath($BrowserPath)
  $userData = [IO.Path]::GetFullPath($UserDataDirectory).TrimEnd('\')
  $defaultUserData = [IO.Path]::GetFullPath($DefaultUserDataDirectory).TrimEnd('\')
  $processes = @(Get-CimInstance Win32_Process -Filter "Name='$([IO.Path]::GetFileName($browserPath))'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $browserPath })
  if (-not $processes) { return (& $unavailable 'The selected browser is not running.') }

  $processIds = @($processes | ForEach-Object { [int]$_.ProcessId })
  $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Where-Object { $processIds -contains [int]$_.OwningProcess -and $_.LocalAddress -in @('127.0.0.1', '::1') } |
    Select-Object -First 1
  if (-not $listener) { return (& $unavailable 'The selected browser does not own the loopback CDP port.') }

  $process = $processes | Where-Object { [int]$_.ProcessId -eq [int]$listener.OwningProcess } | Select-Object -First 1
  $commandLine = [string]$process.CommandLine
  $userDataMatch = [regex]::Match($commandLine, '--user-data-dir(?:=\s*|\s+)("[^"]+"|\S+)')
  if ($userDataMatch.Success) {
    $processUserData = $userDataMatch.Groups[1].Value.Trim([char]34)
    if ([IO.Path]::GetFullPath($processUserData).TrimEnd('\') -ne $userData) {
      return (& $unavailable 'The running browser uses a different user-data directory.')
    }
  } elseif ($userData -ne $defaultUserData) {
    return (& $unavailable 'The running browser does not identify the selected custom user-data directory.')
  }

  $profileMatch = [regex]::Match($commandLine, '--profile-directory(?:=\s*|\s+)("[^"]+"|\S+)')
  $processProfile = if ($profileMatch.Success) { $profileMatch.Groups[1].Value.Trim([char]34) } else { 'Default' }
  if (-not [string]::Equals($processProfile, $ProfileDirectory, [StringComparison]::OrdinalIgnoreCase)) {
    return (& $unavailable 'The running browser uses a different profile directory.')
  }

  $portMatch = [regex]::Match($commandLine, '--remote-debugging-port(?:=\s*|\s+)(\d+)')
  if (-not $portMatch.Success -or [int]$portMatch.Groups[1].Value -ne $Port) {
    return (& $unavailable 'The running browser was not launched with the configured CDP port.')
  }

  try {
    $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
    $endpoint = [Uri]$version.webSocketDebuggerUrl
    if ($endpoint.Scheme -ne 'ws' -or $endpoint.Host -ne '127.0.0.1' -or $endpoint.Port -ne $Port) {
      return (& $unavailable 'The browser CDP endpoint is not bound to the expected loopback port.')
    }
    return [pscustomobject]@{ Available = $true; BrowserVersion = [string]$version.Browser; Reason = '' }
  } catch {
    return (& $unavailable 'The browser CDP endpoint did not respond on loopback.')
  }
}
