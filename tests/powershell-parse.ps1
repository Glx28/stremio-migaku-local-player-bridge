$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
foreach ($path in @('setup.ps1', 'Start-StremioMigaku.ps1', 'Stop-Host.ps1', 'Browser-Cdp.ps1')) {
  $tokens = $null
  $errors = $null
  [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $path), [ref]$tokens, [ref]$errors) | Out-Null
  if ($errors.Count -gt 0) {
    $detail = ($errors | ForEach-Object { $_.Message }) -join '; '
    throw "PowerShell parse failed for $path`: $detail"
  }
}
Write-Output 'PowerShell setup scripts parse cleanly.'
