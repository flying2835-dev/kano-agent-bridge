# Publish Kano Agent Bridge (3 unscoped packages) to npm & Kano Plugin Marketplace
# Prerequisites: run `npm.cmd login` once in PowerShell with your npmjs.com account.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[1/5] Checking npm authentication..." -ForegroundColor Cyan
$user = & npm.cmd whoami 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host "Not logged in to npm yet. Running `npm.cmd login`..." -ForegroundColor Yellow
  & npm.cmd login
  if ($LASTEXITCODE -ne 0) { throw "npm login failed" }
} else {
  Write-Host "Logged in as npm user: $user" -ForegroundColor Green
}

Write-Host "[2/5] Running full build, typecheck, tests, and Kano plugin check..." -ForegroundColor Cyan
& npm.cmd run build; if ($LASTEXITCODE -ne 0) { throw "build failed" }
& npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { throw "typecheck failed" }
& npm.cmd test; if ($LASTEXITCODE -ne 0) { throw "tests failed" }
Push-Location "$root\packages\kano-plugin"
& npx.cmd kano-plugin check --dist; if ($LASTEXITCODE -ne 0) { throw "kano-plugin check failed" }
Pop-Location

Write-Host "[3/5] Publishing kano-agent-bridge-protocol..." -ForegroundColor Cyan
Push-Location "$root\packages\protocol"
& npm.cmd publish --access public
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "protocol publish failed" }
Pop-Location

Write-Host "[4/5] Publishing kano-agent-bridge-mcp..." -ForegroundColor Cyan
Push-Location "$root\packages\mcp-server"
& npm.cmd publish --access public
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "mcp-server publish failed" }
Pop-Location

Write-Host "[5/5] Publishing kano-plugin-agent-bridge (indexed by Kano Plugin Marketplace via keywords:kano-plugin)..." -ForegroundColor Cyan
Push-Location "$root\packages\kano-plugin"
& npm.cmd publish --access public
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "kano-plugin publish failed" }
Pop-Location

Write-Host ""
Write-Host "ALL 3 PACKAGES PUBLISHED! Kano Plugin Marketplace will index kano-plugin-agent-bridge shortly." -ForegroundColor Green
