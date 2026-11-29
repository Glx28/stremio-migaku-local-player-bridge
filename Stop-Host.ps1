param()

$ErrorActionPreference = 'Stop'
$installDir = Join-Path $env:LOCALAPPDATA 'StremioMigakuLocalPlayerBridge'
$nodePath = [IO.Path]::GetFullPath((Join-Path $installDir 'runtime\node.exe'))
$hostScript = [IO.Path]::GetFullPath((Join-Path $installDir 'host\cdp-host.mjs'))
$hostProcesses = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object {
    $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $nodePath -and
    $_.CommandLine -and $_.CommandLine.Contains($hostScript)
  }
if (-not $hostProcesses) {
  Write-Output 'Local bridge host is not running.'
  exit 0
}
foreach ($process in $hostProcesses) { Stop-Process -Id $process.ProcessId }
Write-Output 'Local bridge host stopped.'
