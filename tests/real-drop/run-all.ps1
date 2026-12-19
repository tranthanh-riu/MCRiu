$ErrorActionPreference = "Stop"
$env:NODE_PATH = Join-Path $PSScriptRoot "..\..\node_modules"
& (Join-Path $PSScriptRoot "..\..\node_modules\.bin\tsx.cmd") (Join-Path $PSScriptRoot "runner.ts")
exit $LASTEXITCODE
