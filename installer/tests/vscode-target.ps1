$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'windows\VSCode.Target.ps1')
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Fails([scriptblock]$Action) { try { & $Action } catch { return }; throw 'Expected a rejected operation.' }
$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$fixture = Join-Path $temporaryRoot ('excph-vscode-tests-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($fixture) | Out-Null
try {
    $script:windowsFolders = [pscustomobject]@{
        Profile = (Join-Path $fixture 'actual user'); AppData = (Join-Path $fixture 'actual roaming'); LocalAppData = (Join-Path $fixture 'actual local')
    }
    $script:codeProcesses = @()
    function Get-ExCphWindowsFolders { $script:windowsFolders }
    function Get-ExCphCodeProcesses { $script:codeProcesses }
    $codeRoot = Join-Path $fixture 'VS Code 中文 with spaces'
    [IO.Directory]::CreateDirectory((Join-Path $codeRoot 'bin')) | Out-Null
    $exe = Join-Path $codeRoot 'Code.exe'; $cli = Join-Path $codeRoot 'bin\code.cmd'
    [IO.File]::WriteAllText($exe, 'fixture'); [IO.File]::WriteAllText($cli, 'fixture')
    $arguments = @(Split-ExCphWindowsCommandLine ('"' + $exe + '" --user-data-dir="C:\user data\中文" --extensions-dir "C:\extensions with spaces" --profile "竞赛配置"'))
    Assert ((Get-ExCphCodeFlag $arguments '--user-data-dir') -eq 'C:\user data\中文') 'Equals-form argument lost spaces or Unicode.'
    Assert ((Get-ExCphCodeFlag $arguments '--extensions-dir') -eq 'C:\extensions with spaces') 'Separate argument lost spaces.'
    Assert-Fails { Get-ExCphCodeFlag @($exe, '--user-data-dir', '--other') '--user-data-dir' }

    # The shell's redirected HOME/APPDATA never determines the target.
    $target = Resolve-ExCphCodeTarget -CodePath $cli
    Assert ($target.UserDataDir -eq (Join-Path $script:windowsFolders.AppData 'Code')) 'Default user data used the shell environment.'
    Assert ($target.ExtensionsDir -eq (Join-Path $script:windowsFolders.Profile '.vscode\extensions')) 'Default extensions used the shell environment.'
    Assert-Fails { Resolve-ExCphCodeTarget -CodePath (Join-Path $fixture 'missing.cmd') }
    $script:codeProcesses = @([pscustomobject]@{ ExecutablePath = $exe; Arguments = $arguments })
    $target = Resolve-ExCphCodeTarget
    Assert ($target.CodePath -eq $cli -and $target.ExtensionsDir -eq 'C:\extensions with spaces' -and $target.Profile -eq '竞赛配置') 'Running instance flags were ignored.'
    $script:codeProcesses += [pscustomobject]@{ ExecutablePath = $exe; Arguments = @($exe, '--user-data-dir=C:\another data', '--extensions-dir=C:\another extensions') }
    Assert-Fails { Resolve-ExCphCodeTarget -CodePath $cli }
    $target = Resolve-ExCphCodeTarget -CodePath $cli -UserDataDir 'C:\chosen data' -ExtensionsDir 'C:\chosen extensions' -Profile 'Chosen'
    Assert ($target.UserDataDir -eq 'C:\chosen data' -and $target.ExtensionsDir -eq 'C:\chosen extensions') 'Explicit overrides did not disambiguate.'
    Assert-Fails { Resolve-ExCphCodeTarget -CodePath $cli -UserDataDir 'relative' -ExtensionsDir 'C:\chosen extensions' }
    Assert-Fails { Resolve-ExCphCodeTarget -CodePath $cli -UserDataDir 'C:relative' -ExtensionsDir 'C:\chosen extensions' }
    Assert-Fails { Resolve-ExCphCodeTarget -CodePath $cli -UserDataDir '\relative' -ExtensionsDir 'C:\chosen extensions' }

    $insiderRoot = Join-Path $fixture 'Insiders'; [IO.Directory]::CreateDirectory((Join-Path $insiderRoot 'bin')) | Out-Null
    $insiderExe = Join-Path $insiderRoot 'Code - Insiders.exe'; $insiderCli = Join-Path $insiderRoot 'bin\code-insiders.cmd'
    [IO.File]::WriteAllText($insiderExe, 'fixture'); [IO.File]::WriteAllText($insiderCli, 'fixture')
    $script:codeProcesses = @([pscustomobject]@{ ExecutablePath = $exe; Arguments = @($exe) }, [pscustomobject]@{ ExecutablePath = $insiderExe; Arguments = @($insiderExe) })
    Assert-Fails { Resolve-ExCphCodeTarget }
    $target = Resolve-ExCphCodeTarget -CodePath $insiderCli
    Assert ($target.ExtensionsDir -eq (Join-Path $script:windowsFolders.Profile '.vscode-insiders\extensions')) 'Insiders used stable extensions.'
    $script:codeProcesses = @()
    [IO.Directory]::CreateDirectory((Join-Path $codeRoot 'data')) | Out-Null
    $target = Resolve-ExCphCodeTarget -CodePath $exe
    Assert ($target.ExtensionsDir -eq (Join-Path $codeRoot 'data\extensions') -and $target.UserDataDir -eq (Join-Path $codeRoot 'data\user-data')) 'Portable installation was not retained.'

    # Test both CLI invocations and actual installed bytes, without touching VS Code.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $payload = Join-Path $fixture 'payload'; $payloadExtension = Join-Path $payload 'extension'
    [IO.Directory]::CreateDirectory((Join-Path $payloadExtension 'dist')) | Out-Null
    [IO.File]::WriteAllText((Join-Path $payloadExtension 'package.json'), '{"publisher":"sserxhs","name":"competitive-programming-helper","version":"9.9.9"}')
    foreach ($asset in @('extension.js', 'frontend.module.js', 'app.css')) { [IO.File]::WriteAllText((Join-Path $payloadExtension "dist\$asset"), "fixture $asset") }
    function Write-FixtureVsix([string]$PackagePath) {
        $zip = [IO.Compression.ZipFile]::Open($PackagePath, 'Create')
        try {
            foreach ($asset in @('package.json', 'dist/extension.js', 'dist/frontend.module.js', 'dist/app.css')) {
                $entry = $zip.CreateEntry('extension/' + $asset)
                $writer = New-Object IO.StreamWriter($entry.Open())
                try { $writer.Write([IO.File]::ReadAllText((Join-Path $payloadExtension $asset))) } finally { $writer.Dispose() }
            }
        } finally { $zip.Dispose() }
    }
    $vsix = Join-Path $fixture 'test package.vsix'
    Write-FixtureVsix $vsix
    $script:cliCalls = @(); $script:fakeMode = 'success'
    function Invoke-FakeCode {
        $script:cliCalls += ,@($args)
        $global:LASTEXITCODE = 0
        if ($args -contains '--install-extension') {
            if ($script:fakeMode -eq 'exit') { $global:LASTEXITCODE = 17; return }
            $packageManifest = Get-Content -LiteralPath (Join-Path $payloadExtension 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            $destination = Join-Path $script:installTarget.ExtensionsDir "sserxhs.competitive-programming-helper-$($packageManifest.version)"
            [IO.Directory]::CreateDirectory((Join-Path $destination 'dist')) | Out-Null
            foreach ($asset in @('package.json', 'dist/extension.js', 'dist/frontend.module.js', 'dist/app.css')) {
                Copy-Item -LiteralPath (Join-Path $payloadExtension $asset) -Destination (Join-Path $destination $asset)
            }
            if ($script:fakeMode -eq 'bytes') { [IO.File]::WriteAllText((Join-Path $destination 'dist\frontend.module.js'), 'old build') }
        } elseif ($args -contains '--list-extensions') {
            if ($script:fakeMode -ne 'version') {
                $packageManifest = Get-Content -LiteralPath (Join-Path $payloadExtension 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
                "sserxhs.competitive-programming-helper@$($packageManifest.version)"
            }
        }
    }
    $script:installTarget = [pscustomobject]@{ CodePath = 'Invoke-FakeCode'; UserDataDir = (Join-Path $fixture 'install data'); ExtensionsDir = (Join-Path $fixture 'install extensions'); Profile = '竞赛配置' }
    # Synthetic persistent settings stand outside the versioned extension files.
    $userRoot = Join-Path $script:installTarget.UserDataDir 'User'
    $globalStorage = Join-Path $userRoot 'globalStorage'
    [IO.Directory]::CreateDirectory($globalStorage) | Out-Null
    $settingsPath = Join-Path $userRoot 'settings.json'
    $statePath = Join-Path $globalStorage 'upgrade.fixture'
    $settingsBytes = '{"excph.shortcuts.run":"ctrl+[KeyR]","excph.shortcuts.extraRuns":{"3":"alt+[KeyR]"},"excph.general.timeOut":7000}'
    $stateBytes = '{"excph.languageSettings.v1":{"cpp":{"enabled":true,"command":"clang++","runs":[{"id":7,"name":"fixture","args":"-O2"}]}}}'
    [IO.File]::WriteAllText($settingsPath, $settingsBytes)
    [IO.File]::WriteAllText($statePath, $stateBytes)
    function Get-FileHash { throw 'File verification must work without the optional Get-FileHash command.' }
    Install-ExCphCodeExtension $script:installTarget $vsix
    Assert ($script:cliCalls.Count -eq 2) 'Installation did not verify the selected target.'
    foreach ($call in $script:cliCalls) {
        Assert ($call[0] -eq '--user-data-dir' -and $call[1] -eq $script:installTarget.UserDataDir -and $call[2] -eq '--extensions-dir' -and $call[3] -eq $script:installTarget.ExtensionsDir -and $call[4] -eq '--profile' -and $call[5] -eq '竞赛配置') 'Install/list CLI scope differs or omitted explicit directories.'
    }
    Assert ($script:cliCalls[0] -contains '--install-extension' -and $script:cliCalls[0] -contains '--force') 'Upgrade did not directly replace the existing extension.'
    Assert (@($script:cliCalls | Where-Object { $_ -contains '--uninstall-extension' }).Count -eq 0) 'Upgrade uninstalled the extension before replacement.'
    Assert ([IO.File]::ReadAllText($settingsPath) -ceq $settingsBytes -and [IO.File]::ReadAllText($statePath) -ceq $stateBytes) 'Install touched persistent user settings.'
    foreach ($mode in @('exit', 'version', 'bytes')) {
        $script:fakeMode = $mode
        Assert-Fails { Install-ExCphCodeExtension $script:installTarget $vsix }
    }
    $script:fakeMode = 'success'
    $script:cliCalls = @()
    [IO.File]::WriteAllText((Join-Path $payloadExtension 'package.json'), '{"publisher":"sserxhs","name":"competitive-programming-helper","version":"9.9.10"}')
    $upgradeVsix = Join-Path $fixture 'upgrade package.vsix'
    Write-FixtureVsix $upgradeVsix
    Install-ExCphCodeExtension $script:installTarget $upgradeVsix
    Assert ($script:cliCalls.Count -eq 2 -and $script:cliCalls[0] -contains '--install-extension' -and $script:cliCalls[1] -contains '--list-extensions') 'Version upgrade used an uninstall or other unexpected operation.'
    Assert ([IO.File]::ReadAllText($settingsPath) -ceq $settingsBytes -and [IO.File]::ReadAllText($statePath) -ceq $stateBytes) 'Version upgrade changed saved configuration or language state.'
    $script:cliCalls = @()
    [IO.File]::WriteAllText((Join-Path $payloadExtension 'package.json'), '{"publisher":"sserxhs","name":"excph","version":"9.9.11"}')
    $wrongIdentityVsix = Join-Path $fixture 'wrong identity package.vsix'
    Write-FixtureVsix $wrongIdentityVsix
    Assert-Fails { Install-ExCphCodeExtension $script:installTarget $wrongIdentityVsix }
    Assert ($script:cliCalls.Count -eq 0) 'Identity mismatch changed the VS Code installation.'
    Assert ([IO.File]::ReadAllText($settingsPath) -ceq $settingsBytes -and [IO.File]::ReadAllText($statePath) -ceq $stateBytes) 'Rejected identity upgrade touched persistent user settings.'
    $warningCli = Join-Path $fixture 'warning cli.cmd'
    [IO.File]::WriteAllText($warningCli, "@echo off`r`necho fixture-native-warning 1>&2`r`necho fixture-native-output`r`nexit /b 0`r`n", [Text.Encoding]::ASCII)
    $warningTarget = [pscustomobject]@{ CodePath = $warningCli; UserDataDir = $script:installTarget.UserDataDir; ExtensionsDir = $script:installTarget.ExtensionsDir; Profile = '' }
    $warningOutput = @(Invoke-ExCphCodeCli $warningTarget @('--version') 2>&1)
    Assert (@($warningOutput | Where-Object { [string]$_ -eq 'fixture-native-output' }).Count -eq 1) 'A harmless native stderr warning aborted a successful CLI command.'
    Assert ($ErrorActionPreference -eq 'Stop') 'CLI invocation leaked its warning-handling preference.'
    Write-Output 'VS Code target checks passed: redirected home, running instance, quoted paths, multiple targets, explicit overrides, Insiders, portable, CLI scope, version and installed bytes, upgrade settings and stable identity.'
} finally {
    $resolved = [IO.Path]::GetFullPath($fixture)
    if (-not $resolved.StartsWith($temporaryRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or -not ([IO.Path]::GetFileName($resolved)).StartsWith('excph-vscode-tests-')) { throw 'Unsafe fixture cleanup path.' }
    Remove-Item -LiteralPath $resolved -Recurse
}
