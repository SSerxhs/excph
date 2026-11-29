Set-StrictMode -Version 2

function Assert-BrowserFiles([string]$Directory) {
    $root = [IO.Path]::GetFullPath($Directory)
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw '找不到浏览器后端目录。' }
    $items = @(Get-Item -LiteralPath $root -Force) + @(Get-ChildItem -LiteralPath $root -Recurse -Force)
    if ($items | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw '浏览器后端目录不能包含链接。' }
    $manifest = Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.name -ne 'exCPH 浏览器后端') { throw '浏览器后端不是 exCPH。' }
    $files = @($manifest.background.service_worker)
    foreach ($script in $manifest.content_scripts) { $files += @($script.js) }
    foreach ($file in $files) {
        $absolute = [IO.Path]::GetFullPath((Join-Path $root $file))
        if (-not $absolute.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $absolute -PathType Leaf)) { throw "后端文件缺失或越界：$file" }
    }
    return $manifest
}

function Get-InstallerBundle([string]$Directory) {
    $packages = @(Get-ChildItem -LiteralPath $Directory -Filter 'excph-vscode*.vsix' -File | Where-Object { $_.Name -match '^excph-vscode(?:-.+)?\.vsix$' })
    if ($packages.Count -ne 1) { throw '安装包中必须恰好包含一个 exCPH VSIX。' }
    $browser = Join-Path $Directory 'chrome-unpacked'
    $null = Assert-BrowserFiles $browser
    [pscustomobject]@{ Vsix = $packages[0].FullName; Browser = $browser }
}

function Assert-InstallerChild([string]$Root, [string]$Child) {
    $absoluteRoot = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    $absoluteChild = [IO.Path]::GetFullPath($Child)
    if ([IO.Path]::GetDirectoryName($absoluteChild) -ne $absoluteRoot) { throw '安装产物超出了安装目录。' }
    if ((Get-Item -LiteralPath $absoluteRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '安装目录不能是链接。' }
    if (Test-Path -LiteralPath $absoluteChild) {
        $items = @(Get-Item -LiteralPath $absoluteChild -Force) + @(Get-ChildItem -LiteralPath $absoluteChild -Recurse -Force)
        if ($items | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw '安装产物中不能包含链接。' }
    }
    return $absoluteChild
}

function Install-BrowserFiles([string]$Source, [string]$Root) {
    $manifest = Assert-BrowserFiles $Source
    $sourcePath = [IO.Path]::GetFullPath($Source).TrimEnd('\', '/')
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    if ($rootPath -eq $sourcePath -or $rootPath.StartsWith($sourcePath + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '安装目录不能位于安装源内部。' }
    $targetPath = [IO.Path]::GetFullPath((Join-Path $rootPath 'browser')).TrimEnd('\', '/')
    if ($sourcePath -eq $targetPath -or $sourcePath.StartsWith($targetPath + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '安装源与目标目录不能重叠。' }
    [IO.Directory]::CreateDirectory($rootPath) | Out-Null
    $destination = Assert-InstallerChild $rootPath (Join-Path $rootPath 'browser')
    if ((Test-Path -LiteralPath $destination) -and -not (Test-Path -LiteralPath (Join-Path $destination '.excph-installer-owned') -PathType Leaf)) { throw '目标 browser 目录不是安装器创建的，请选择其他目录。' }
    $stage = Assert-InstallerChild $rootPath (Join-Path $rootPath ('browser-stage-' + [Guid]::NewGuid().ToString('N')))
    $backup = Assert-InstallerChild $rootPath (Join-Path $rootPath ('browser-backup-' + [Guid]::NewGuid().ToString('N')))
    $committed = $false
    try {
        Copy-Item -LiteralPath $sourcePath -Destination $stage -Recurse
        [IO.File]::WriteAllText((Join-Path $stage '.excph-installer-owned'), [string]$manifest.version)
        if (Test-Path -LiteralPath $destination) {
            $null = Assert-InstallerChild $rootPath $destination
            Move-Item -LiteralPath $destination -Destination $backup
        }
        try { Move-Item -LiteralPath $stage -Destination $destination; $committed = $true }
        catch {
            if ((Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $destination)) {
                $null = Assert-InstallerChild $rootPath $backup
                Move-Item -LiteralPath $backup -Destination $destination
            }
            throw
        }
    } finally {
        $temporaryPaths = @($stage)
        if ($committed) { $temporaryPaths += $backup }
        foreach ($temporary in $temporaryPaths) {
            if (Test-Path -LiteralPath $temporary) {
                $null = Assert-InstallerChild $rootPath $temporary
                Remove-Item -LiteralPath $temporary -Recurse -Force
            }
        }
    }
    return $destination
}

. (Join-Path $PSScriptRoot 'VSCode.Target.ps1')
function Get-CodeLaunchers { Get-ExCphCodeLaunchers }

function Get-BrowserTargets {
    foreach ($kind in @('Chrome', 'Edge')) {
        $relative = if ($kind -eq 'Chrome') { 'Google\Chrome' } else { 'Microsoft\Edge' }
        $file = if ($kind -eq 'Chrome') { 'chrome.exe' } else { 'msedge.exe' }
        $candidates = @()
        foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) { if ($base) { $candidates += Join-Path $base "$relative\Application\$file" } }
        foreach ($hive in @('HKCU:', 'HKLM:')) {
            $registry = "$hive\Software\Microsoft\Windows\CurrentVersion\App Paths\$file"
            if (Test-Path -LiteralPath $registry) { $candidates += (Get-Item -LiteralPath $registry).GetValue('') }
        }
        $executable = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
        if ($executable) { [pscustomobject]@{ Name = $kind; Executable = $executable; UserData = (Join-Path $env:LOCALAPPDATA "$relative\User Data"); Url = ($kind.ToLower() + '://extensions/') } }
    }
}

function Get-BrowserProfiles([string]$UserData) {
    $profiles = @()
    $stateFile = Join-Path $UserData 'Local State'
    if (Test-Path -LiteralPath $stateFile) {
        try {
            # Read profile labels only; never read or modify cookies or Preferences.
            $state = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($property in $state.profile.info_cache.PSObject.Properties) {
                if ($property.Name -match '^(Default|Profile [0-9]+)$' -and (Test-Path -LiteralPath (Join-Path $UserData $property.Name) -PathType Container)) { $profiles += [pscustomobject]@{ Name = "$($property.Value.name) ($($property.Name))"; Directory = $property.Name } }
            }
        } catch { }
    }
    if (-not $profiles.Count) { $profiles = @([pscustomobject]@{ Name = '默认 Profile'; Directory = 'Default' }) }
    return $profiles
}

function Quote-InstallerArgument([string]$Value) {
    if ($Value.Contains("`r") -or $Value.Contains("`n")) { throw '安装参数不能包含换行。' }
    return '"' + ([regex]::Replace($Value, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
