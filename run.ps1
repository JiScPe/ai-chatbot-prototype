$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath '.env')) {
    Copy-Item -LiteralPath '.env.example' -Destination '.env'
    Write-Host 'Created .env. Add your OPENROUTER_API_KEY before asking questions.'
}

& npm.cmd install
if ($LASTEXITCODE -ne 0) {
    throw 'npm install failed.'
}

& npm.cmd run seed
if ($LASTEXITCODE -ne 0) {
    throw 'Database seeding failed.'
}

& npm.cmd start
exit $LASTEXITCODE
