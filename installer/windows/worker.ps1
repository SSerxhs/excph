param(
    [Parameter(Mandatory = $true)][string]$CodePath,
    [Parameter(Mandatory = $true)][string]$VsixPath,
    [string]$UserDataDir,
    [string]$ExtensionsDir,
    [Alias('Profile')][string]$CodeProfile
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
try {
    . (Join-Path $PSScriptRoot 'VSCode.Target.ps1')
    if (-not (Test-Path -LiteralPath $CodePath -PathType Leaf) -or -not (Test-Path -LiteralPath $VsixPath -PathType Leaf)) { throw '找不到 VS Code 或 VSIX。' }
    $target = Resolve-ExCphCodeTarget -CodePath $CodePath -UserDataDir $UserDataDir -ExtensionsDir $ExtensionsDir -CodeProfile $CodeProfile
    Install-ExCphCodeExtension $target $VsixPath
    exit 0
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
