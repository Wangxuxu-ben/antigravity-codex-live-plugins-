[CmdletBinding()]
param(
    [Alias('TargetDir')]
    [ValidateNotNullOrEmpty()]
    [string]$Target = (Join-Path $HOME '.gemini/config/plugins/codex-live'),
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
$SourceRoot = Split-Path -Parent $PSScriptRoot
$Target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Target)
$Node = (Get-Command node -CommandType Application).Source
$Items = @('plugin.json', 'mcp_config.json', 'rules', 'assets', 'bridge',
    'viewer/server.mjs', 'viewer/dist/app.html', 'workspaces.example.json',
    'scripts/doctor.mjs', 'README.md', 'LICENSE')
foreach ($Item in $Items) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $Item))) {
        throw "Missing release component: $Item"
    }
}
if ((Test-Path -LiteralPath $Target) -and -not $Force) {
    throw "Target exists. Use -Force to update the plugin directory."
}
if ($Target.TrimEnd('\','/') -eq $SourceRoot) { throw 'Target overlaps the source bundle.' }
foreach ($Folder in 'bridge','assets','rules') {
    $Prefix = (Join-Path $SourceRoot $Folder) + [IO.Path]::DirectorySeparatorChar
    if (($Target + [IO.Path]::DirectorySeparatorChar).StartsWith($Prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Target overlaps the source bundle.'
    }
}
foreach ($Item in (@('.', 'scripts', 'viewer', 'viewer/dist') + $Items)) {
    $Dest = Join-Path $Target $Item
    if ((Test-Path -LiteralPath $Dest) -and
        ((Get-Item -Force -LiteralPath $Dest).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing linked destination: $Dest"
    }
}
foreach ($Folder in 'viewer/dist', 'scripts') {
    [void][IO.Directory]::CreateDirectory((Join-Path $Target $Folder))
}
foreach ($Item in $Items) {
    $Dest = Join-Path $Target $Item
    Copy-Item -LiteralPath (Join-Path $SourceRoot $Item) -Destination (Split-Path -Parent $Dest) -Recurse -Force
}
Write-Host "Installed Codex Live in $Target"
Write-Host 'Restart Antigravity, enable Codex Live, and open the same workspace in Antigravity and Codex.'
Write-Host 'CLI-only users can register folders in workspaces.json or CODEX_BRIDGE_WORKSPACES.'
& $Node (Join-Path $Target 'scripts/doctor.mjs')
exit $LASTEXITCODE
