param([string]$SetupPath)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
foreach ($scriptName in @('setup.ps1', 'Start-StremioMigaku.ps1')) {
  $scriptSource = Get-Content -LiteralPath (Join-Path $root $scriptName) -Raw
  if ($scriptSource -cmatch '\$reuseRunningBrowser(?!Validated)') {
    throw "$scriptName uses the case-insensitive -ReuseRunningBrowser parameter as state."
  }
  if ($scriptSource -notmatch '(?im)^\s*\$reuseRunningBrowserValidated\s*=\s*\$false') {
    throw "$scriptName is missing the separate validated-reuse state."
  }
}
if (-not $SetupPath) { $SetupPath = Join-Path $root 'setup.ps1' }
$fixtureRoot = Join-Path $env:TEMP ('migaku-setup-guard-' + [guid]::NewGuid().ToString('N'))
$missingProfile = Join-Path $fixtureRoot 'MustNotCreate'
$powershellPath = (Get-Process -Id $PID).Path
New-Item -ItemType Directory -Path $fixtureRoot | Out-Null
$stdoutPath = Join-Path $fixtureRoot 'setup.stdout.txt'
$stderrPath = Join-Path $fixtureRoot 'setup.stderr.txt'

try {
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$SetupPath`" -Browser brave -BrowserPath `"$powershellPath`" -UserDataDirectory `"$fixtureRoot`" -ProfileDirectory MustNotCreate"
  $process = Start-Process -FilePath $powershellPath -ArgumentList $arguments -Wait -PassThru `
    -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
  $setupExitCode = $process.ExitCode
  if ($setupExitCode -ne 2) { throw "Missing-profile guard returned exit $setupExitCode; expected 2." }
  if (Test-Path -LiteralPath $missingProfile) { throw 'Setup created the missing browser profile.' }
  Write-Output 'Setup missing-profile guard passed without creating a profile.'
} finally {
  Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction SilentlyContinue
}
