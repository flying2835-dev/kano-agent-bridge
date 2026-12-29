# Publish Kano Agent Bridge (3 unscoped packages) to official npm Registry & Kano Plugin Marketplace
# Works cleanly in Windows PowerShell 5.1 without terminating on native stderr warnings.

$ErrorActionPreference = 'Continue'
$REGISTRY = 'https://registry.npmjs.org/'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[1/5] Checking npm authentication ($REGISTRY)..." -ForegroundColor Cyan
$user = & npm.cmd whoami --registry=$REGISTRY 2>$null
if ($LASTEXITCODE -ne 0 -or -not $user) {
  Write-Host "Not logged in to npm yet. Opening browser login (`npm.cmd login`)..." -ForegroundColor Yellow
  Write-Host "TIP: When prompted 'Press ENTER to open in the browser...', press Enter and finish sign-in in Chrome!" -ForegroundColor Yellow
  & npm.cmd login --registry=$REGISTRY
  if ($LASTEXITCODE -ne 0) {
    Write-Host "npm login failed (exit $LASTEXITCODE)." -ForegroundColor Red
    exit 1
  }
  $user = & npm.cmd whoami --registry=$REGISTRY 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $user) {
    Write-Host "Still not authenticated after npm login." -ForegroundColor Red
    exit 1
  }
}
Write-Host "Logged in as npm user: $user" -ForegroundColor Green

Write-Host "[2/5] Running full build, typecheck, tests, and Kano plugin check..." -ForegroundColor Cyan
& npm.cmd run build; if ($LASTEXITCODE -ne 0) { Write-Host "build failed" -ForegroundColor Red; exit 1 }
& npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { Write-Host "typecheck failed" -ForegroundColor Red; exit 1 }
& npm.cmd test; if ($LASTEXITCODE -ne 0) { Write-Host "tests failed" -ForegroundColor Red; exit 1 }
Push-Location "$root\packages\kano-plugin"
& npx.cmd kano-plugin check --dist; $chk = $LASTEXITCODE
Pop-Location
if ($chk -ne 0) { Write-Host "kano-plugin check failed" -ForegroundColor Red; exit 1 }

function Publish-PackageIfNeeded {
  param(
    [string]$Label,
    [string]$Dir,
    [string]$PkgName
  )
  $pkgJson = Get-Content (Join-Path $Dir 'package.json') -Raw | ConvertFrom-Json
  $Version = $pkgJson.version
  Write-Host "$Label $PkgName@$Version..." -ForegroundColor Cyan
  $existing = & npm.cmd view "$PkgName@$Version" version --registry=$REGISTRY 2>$null
  if ($LASTEXITCODE -eq 0 -and ($existing -match [regex]::Escape($Version))) {
    Write-Host "  Already published ($PkgName@$Version) - skipping." -ForegroundColor DarkGreen
    return
  }
  Push-Location $Dir
  & npm.cmd publish --access public --registry=$REGISTRY
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) {
    Write-Host "  Publish failed for $PkgName (exit $code)." -ForegroundColor Red
    Write-Host "  If npm asked for a 2FA / browser auth confirmation, complete it and re-run this script (already-published packages will be skipped automatically)." -ForegroundColor Yellow
    exit 1
  }
  Write-Host "  Published $PkgName@$Version!" -ForegroundColor Green
}

Publish-PackageIfNeeded -Label "[3/5] Publishing" -Dir "$root\packages\protocol" -PkgName "kano-agent-bridge-protocol"
Publish-PackageIfNeeded -Label "[4/5] Publishing" -Dir "$root\packages\mcp-server" -PkgName "kano-agent-bridge-mcp"
Publish-PackageIfNeeded -Label "[5/5] Publishing" -Dir "$root\packages\kano-plugin" -PkgName "kano-plugin-agent-bridge"

Write-Host ""
Write-Host "ALL 3 PACKAGES PUBLISHED TO NPM & KANO PLUGIN MARKETPLACE!" -ForegroundColor Green
Write-Host "  - https://www.npmjs.com/package/kano-agent-bridge-protocol"
Write-Host "  - https://www.npmjs.com/package/kano-agent-bridge-mcp"
Write-Host "  - https://www.npmjs.com/package/kano-plugin-agent-bridge"
