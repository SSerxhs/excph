$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $sourceRoot 'windows/Installer.Core.ps1')
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Fails([scriptblock]$Action) { try { & $Action } catch { return }; throw 'Expected a rejected operation.' }
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $sourceRoot 'windows') -Filter '*.ps1') {
    $errors = $null; $tokens = $null
    $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
    if ($errors) { throw ($errors | Out-String) }
}
$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$fixture = Join-Path $temporaryRoot ('excph-installer-tests-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($fixture) | Out-Null
try {
    $source = Join-Path $fixture 'source with spaces 中文'; $null = [IO.Directory]::CreateDirectory($source)
    $utf8 = New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path $source 'background.js'), '// fixture', $utf8)
    $manifest = @{ name = 'exCPH 浏览器后端'; version = '1.0'; background = @{ service_worker = 'background.js' }; content_scripts = @() }
    [IO.File]::WriteAllText((Join-Path $source 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
    $bundle = Join-Path $fixture 'bundle'
    $null = [IO.Directory]::CreateDirectory($bundle)
    Copy-Item -LiteralPath $source -Destination (Join-Path $bundle 'chrome-unpacked') -Recurse
    $fixedVsix = Join-Path $bundle 'excph-vscode.vsix'
    $legacyVsix = Join-Path $bundle 'excph-vscode-1.0.vsix'
    [IO.File]::WriteAllText($fixedVsix, 'fixture')
    Assert ((Get-InstallerBundle $bundle).Vsix -eq $fixedVsix) 'Fixed VSIX name was not recognized.'
    Move-Item -LiteralPath $fixedVsix -Destination $legacyVsix
    Assert ((Get-InstallerBundle $bundle).Vsix -eq $legacyVsix) 'Legacy VSIX name was not recognized.'
    [IO.File]::WriteAllText($fixedVsix, 'fixture')
    Assert-Fails { Get-InstallerBundle $bundle }
    $root = Join-Path $fixture 'installation with spaces 中文'
    $installed = Install-BrowserFiles $source $root
    Assert (Test-Path -LiteralPath (Join-Path $installed 'background.js')) 'Browser files were not installed.'
    $manifest.version = '2.0'
    [IO.File]::WriteAllText((Join-Path $source 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
    Assert ((Install-BrowserFiles $source $root) -eq $installed) 'Upgrade changed the extension path.'
    Assert ((Get-Content (Join-Path $installed 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version -eq '2.0') 'Upgrade did not replace the manifest.'
    $script:failCommit = $true
    function Move-Item {
        param([string]$LiteralPath, [string]$Destination)
        if ($script:failCommit -and ([IO.Path]::GetFileName($LiteralPath)).StartsWith('browser-stage-')) { $script:failCommit = $false; throw 'Simulated rename failure.' }
        Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination
    }
    Assert-Fails { Install-BrowserFiles $source $root }
    Remove-Item Function:\Move-Item
    Assert ((Get-Content (Join-Path $installed 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version -eq '2.0') 'Rollback lost the previous installation.'
    Assert (@(Get-ChildItem -LiteralPath $root -Filter 'browser-*').Count -eq 0) 'Upgrade left staging directories.'
    $occupied = Join-Path $fixture 'occupied'; $null = [IO.Directory]::CreateDirectory((Join-Path $occupied 'browser'))
    [IO.File]::WriteAllText((Join-Path $occupied 'browser/user-file.txt'), 'keep')
    Assert-Fails { Install-BrowserFiles $source $occupied }
    Assert (Test-Path -LiteralPath (Join-Path $occupied 'browser/user-file.txt')) 'An unowned directory was overwritten.'
    Assert-Fails { Install-BrowserFiles $source (Join-Path $source 'nested installation') }
    Assert-Fails { Assert-InstallerChild $root (Join-Path $fixture 'outside') }
    $manifest.background.service_worker = '../outside.js'
    [IO.File]::WriteAllText((Join-Path $source 'manifest.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
    Assert-Fails { Assert-BrowserFiles $source }
    $data = Join-Path $fixture 'profiles'; $null = [IO.Directory]::CreateDirectory((Join-Path $data 'Profile 1'))
    [IO.File]::WriteAllText((Join-Path $data 'Local State'), '{"profile":{"info_cache":{"Profile 1":{"name":"Fixture"},"../escape":{"name":"Invalid"}}}}', $utf8)
    $profiles = @(Get-BrowserProfiles $data)
    Assert ($profiles.Count -eq 1 -and $profiles[0].Directory -eq 'Profile 1') 'Profile discovery accepted an invalid directory.'
    $lock = [IO.File]::Open((Join-Path $root '.install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try { Assert-Fails { [IO.File]::Open((Join-Path $root '.install.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } } finally { $lock.Dispose() }
    Assert ((Quote-InstallerArgument 'C:\with spaces\') -eq '"C:\with spaces\\"') 'Windows argument quoting is incorrect.'
    Write-Output 'Installer checks passed: syntax, Unicode paths, upgrade, rollback, ownership, traversal, profiles and locking.'
} finally {
    $resolved = [IO.Path]::GetFullPath($fixture)
    if (-not $resolved.StartsWith($temporaryRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or -not ([IO.Path]::GetFileName($resolved)).StartsWith('excph-installer-tests-')) { throw 'Unsafe fixture cleanup path.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
& (Join-Path $PSScriptRoot 'vscode-target.ps1')
