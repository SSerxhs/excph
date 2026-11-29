param(
    [string]$CodePath = $env:EXCPH_CODE_CLI,
    [string]$UserDataDir = $env:EXCPH_CODE_USER_DATA_DIR,
    [string]$ExtensionsDir = $env:EXCPH_CODE_EXTENSIONS_DIR,
    [Alias('Profile')][string]$CodeProfile = $env:EXCPH_CODE_PROFILE,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $projectRoot 'installer\windows\VSCode.Target.ps1')
$target = Resolve-ExCphCodeTarget -CodePath $CodePath -UserDataDir $UserDataDir -ExtensionsDir $ExtensionsDir -CodeProfile $CodeProfile
if ($Check) { $target | ConvertTo-Json; return }

$extensionRoot = Join-Path $projectRoot 'packages\vscode'
$manifest = Get-Content -LiteralPath (Join-Path $extensionRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$vsixPath = Join-Path $extensionRoot "$($manifest.name)-$($manifest.version).vsix"
if (-not (Test-Path -LiteralPath $vsixPath -PathType Leaf)) { throw "找不到安装包：$vsixPath。请先运行 pnpm run package:artifacts。" }
Install-ExCphCodeExtension $target $vsixPath
