# NexSat Desktop - full build: MMGIS front end, app libraries, Windows installer.
# Usage (PowerShell, from this folder):   .\build.ps1            # reuse an existing MMGIS build
#                                         .\build.ps1 -Rebuild   # rebuild MMGIS (the fork root)
#                                         .\build.ps1 -Test      # also run the self test on the unpacked app
param([switch]$Rebuild, [switch]$Test)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path node_modules\electron\dist\electron.exe)) {
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
  node node_modules\electron\install.js
}

$mmArgs = @("scripts\build-mmgis.js"); if ($Rebuild) { $mmArgs += "--rebuild" }
node @mmArgs
if ($LASTEXITCODE -ne 0) { throw "MMGIS build failed" }

npm run dist
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }

if ($Test) {
  $out = Join-Path $env:TEMP "nexsat-smoke"
  $p = Start-Process -FilePath "dist\win-unpacked\NexSat Desktop.exe" -ArgumentList "--smoke-test=$out" -PassThru -Wait
  Get-Content "$out\results.json"
  if ($p.ExitCode -ne 0) { throw "Self test failed (see $out)" }
}
Get-ChildItem dist\*.exe | Select-Object Name, @{n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } }
