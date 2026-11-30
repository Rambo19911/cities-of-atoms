# Windows shortcut: start the local server and open the map in your browser.
#   powershell -ExecutionPolicy Bypass -File start.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$py = $null
foreach ($c in @('py', 'python', 'python3')) {
  $cmd = Get-Command $c -ErrorAction SilentlyContinue
  if ($cmd -and ($cmd.Source -notlike '*WindowsApps*')) { $py = $cmd.Source; break }
}
if (-not $py) { Write-Host 'Python 3 not found. Install it from https://www.python.org/ or: winget install -e --id Python.Python.3.12'; exit 1 }

& $py (Join-Path $here "tools\serve.py") 8765 --open
