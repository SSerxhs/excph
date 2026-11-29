# Resolve Windows folders from the operating system, never from a redirected HOME.
function Get-ExCphWindowsFolders {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $profileKey = Get-Item -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
    $profileRoot = [Environment]::ExpandEnvironmentVariables([string]$profileKey.GetValue('ProfileImagePath', $null, 'DoNotExpandEnvironmentNames'))
    if (-not $profileRoot -or -not [IO.Path]::IsPathRooted($profileRoot)) { throw '无法确定实际 Windows 用户目录。' }
    $shellFolders = Get-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    $folders = @{ Profile = $profileRoot }
    foreach ($entry in @(@('AppData', 'AppData\Roaming'), @('Local AppData', 'AppData\Local'))) {
        $raw = [string]$shellFolders.GetValue($entry[0], $null, 'DoNotExpandEnvironmentNames')
        if ($raw) {
            $raw = [regex]::Replace($raw, '(?i)%USERPROFILE%', [Text.RegularExpressions.MatchEvaluator]{ param($match) $profileRoot })
            $value = [Environment]::ExpandEnvironmentVariables($raw)
        } else { $value = Join-Path $profileRoot $entry[1] }
        if (-not [IO.Path]::IsPathRooted($value) -or $value.Contains('%')) { throw '无法确定实际 Windows 应用数据目录。' }
        $folders[$entry[0]] = $value
    }
    [pscustomobject]@{ Profile = $folders.Profile; AppData = $folders.AppData; LocalAppData = $folders['Local AppData'] }
}

function Split-ExCphWindowsCommandLine([string]$CommandLine) {
    if (-not ('ExCph.Installer.CommandLine' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace ExCph.Installer {
    public static class CommandLine {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr CommandLineToArgvW(string commandLine, out int count);
        [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
        public static string[] Split(string value) {
            int count;
            IntPtr pointer = CommandLineToArgvW(value, out count);
            if (pointer == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
            try {
                var result = new string[count];
                for (int i = 0; i < count; i++) result[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, i * IntPtr.Size));
                return result;
            } finally { LocalFree(pointer); }
        }
    }
}
'@ | Out-Null
    }
    [ExCph.Installer.CommandLine]::Split($CommandLine)
}

function Get-ExCphCodeFlag([string[]]$Arguments, [string]$Name) {
    for ($index = 1; $index -lt $Arguments.Count; $index++) {
        if ($Arguments[$index] -eq $Name) {
            if ($index + 1 -ge $Arguments.Count -or $Arguments[$index + 1].StartsWith('--')) { throw "VS Code 参数缺少值：$Name" }
            return $Arguments[$index + 1]
        }
        if ($Arguments[$index].StartsWith($Name + '=', [StringComparison]::OrdinalIgnoreCase)) { return $Arguments[$index].Substring($Name.Length + 1) }
    }
}

function Get-ExCphCodeProcesses {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'Code.exe' OR Name = 'Code - Insiders.exe'" -ErrorAction Stop)) {
        if (-not $process.ExecutablePath -or -not $process.CommandLine) { continue }
        $arguments = @(Split-ExCphWindowsCommandLine $process.CommandLine)
        if ($arguments | Where-Object { $_ -eq '--type' -or $_.StartsWith('--type=') }) { continue }
        # Exclude Electron CLI helpers and the detached exCPH broker.
        if ($arguments.Count -gt 1 -and $arguments[1] -match '\.(?:[cm]?js)$') { continue }
        $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
        if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq $sid) {
            [pscustomobject]@{ ExecutablePath = $process.ExecutablePath; Arguments = $arguments }
        }
    }
}

function Get-ExCphCodeInstallation([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "找不到 VS Code：$Path" }
    $launcher = (Get-Item -LiteralPath $Path).FullName
    $name = [IO.Path]::GetFileName($launcher)
    if ($name -match '^code(?:-insiders)?\.cmd$') {
        $root = Split-Path -Parent (Split-Path -Parent $launcher)
        $executable = Join-Path $root $(if ($name -eq 'code-insiders.cmd') { 'Code - Insiders.exe' } else { 'Code.exe' })
    } elseif ($name -match '^Code(?: - Insiders)?\.exe$') {
        $root = Split-Path -Parent $launcher
        $executable = $launcher
        $cli = Join-Path $root $(if ($name -eq 'Code - Insiders.exe') { 'bin\code-insiders.cmd' } else { 'bin\code.cmd' })
        if (Test-Path -LiteralPath $cli -PathType Leaf) { $launcher = $cli }
    } else { throw '请选择 Code.exe、code.cmd 或对应的 Insiders 启动程序。' }
    if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "找不到 VS Code 主程序：$executable" }
    [pscustomobject]@{ Launcher = $launcher; Executable = $executable; Root = $root; Insiders = ([IO.Path]::GetFileName($executable) -eq 'Code - Insiders.exe') }
}

function Get-ExCphCodeLaunchers {
    $candidates = @((Get-ExCphCodeProcesses | Select-Object -ExpandProperty ExecutablePath -Unique))
    foreach ($name in @('code', 'code.cmd', 'code-insiders', 'code-insiders.cmd')) {
        $command = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $candidates += $command.Source }
    }
    $folders = Get-ExCphWindowsFolders
    foreach ($base in @($folders.LocalAppData, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if (-not $base) { continue }
        foreach ($relative in @('Programs\Microsoft VS Code\bin\code.cmd', 'Microsoft VS Code\bin\code.cmd', 'Programs\Microsoft VS Code Insiders\bin\code-insiders.cmd', 'Microsoft VS Code Insiders\bin\code-insiders.cmd')) { $candidates += Join-Path $base $relative }
    }
    foreach ($registry in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\Code.exe', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\Code.exe')) {
        if (Test-Path -LiteralPath $registry) { $candidates += (Get-Item -LiteralPath $registry).GetValue('') }
    }
    $seen = @{}
    foreach ($path in $candidates) {
        if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $installation = Get-ExCphCodeInstallation $path
        if (-not $seen.ContainsKey($installation.Executable)) { $seen[$installation.Executable] = $true; $installation.Launcher }
    }
}

function Resolve-ExCphCodeTarget {
    param([string]$CodePath, [string]$UserDataDir, [string]$ExtensionsDir, [Alias('Profile')][string]$CodeProfile)
    $processes = @(Get-ExCphCodeProcesses)
    if (-not $CodePath) {
        $running = @($processes | Select-Object -ExpandProperty ExecutablePath -Unique)
        if ($running.Count -gt 1) { throw '检测到多个 VS Code 安装，请用 -CodePath 明确选择。' }
        if ($running.Count -eq 1) { $CodePath = $running[0] }
        else { $CodePath = @(Get-ExCphCodeLaunchers) | Select-Object -First 1 }
    }
    if (-not $CodePath) { throw '找不到 VS Code，请用 -CodePath 明确指定启动程序。' }
    $installation = Get-ExCphCodeInstallation $CodePath
    $folders = Get-ExCphWindowsFolders
    $portable = Join-Path $installation.Root 'data'
    if (Test-Path -LiteralPath $portable -PathType Container) {
        $defaultData = Join-Path $portable 'user-data'
        $defaultExtensions = Join-Path $portable 'extensions'
    } else {
        $defaultData = Join-Path $folders.AppData $(if ($installation.Insiders) { 'Code - Insiders' } else { 'Code' })
        $defaultExtensions = Join-Path $folders.Profile $(if ($installation.Insiders) { '.vscode-insiders\extensions' } else { '.vscode\extensions' })
    }
    $instances = @($processes | Where-Object { $_.ExecutablePath -eq $installation.Executable })
    if (-not $instances.Count) { $instances = @([pscustomobject]@{ Arguments = @($installation.Executable) }) }
    $targets = @{}
    foreach ($instance in $instances) {
        $data = if ($UserDataDir) { $UserDataDir } else { Get-ExCphCodeFlag $instance.Arguments '--user-data-dir' }
        $extensions = if ($ExtensionsDir) { $ExtensionsDir } else { Get-ExCphCodeFlag $instance.Arguments '--extensions-dir' }
        $profileName = if ($CodeProfile) { $CodeProfile } else { Get-ExCphCodeFlag $instance.Arguments '--profile' }
        if (-not $data) { $data = $defaultData }
        if (-not $extensions) { $extensions = $defaultExtensions }
        foreach ($path in @($data, $extensions)) {
            if ($path -notmatch '^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))') { throw 'VS Code 目录必须为绝对路径，请用 -UserDataDir 和 -ExtensionsDir 明确指定。' }
        }
        $data = [IO.Path]::GetFullPath($data).TrimEnd('\', '/')
        $extensions = [IO.Path]::GetFullPath($extensions).TrimEnd('\', '/')
        $target = [pscustomobject]@{ CodePath = $installation.Launcher; UserDataDir = $data; ExtensionsDir = $extensions; Profile = [string]$profileName }
        $targets[($data + '|' + $extensions + '|' + $profileName)] = $target
    }
    if ($targets.Count -ne 1) { throw '检测到多个 VS Code 用户目录或配置。请关闭其他实例后重试，或用 -UserDataDir、-ExtensionsDir 和 -Profile 明确选择，未执行安装。' }
    @($targets.Values)[0]
}

function Invoke-ExCphCodeCli($Target, [string[]]$Arguments) {
    $scope = @('--user-data-dir', $Target.UserDataDir, '--extensions-dir', $Target.ExtensionsDir)
    if ($Target.Profile) { $scope += @('--profile', $Target.Profile) }
    $previousPreference = $ErrorActionPreference
    try {
        # Windows PowerShell can turn native stderr warnings into terminating
        # errors when output is redirected by the graphical installer.
        $ErrorActionPreference = 'Continue'
        & $Target.CodePath @scope @Arguments
        $codeExit = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previousPreference }
    if ($codeExit -ne 0) { throw "VS Code 命令失败，退出码 $codeExit。" }
}

function Install-ExCphCodeExtension($Target, [string]$VsixPath) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($VsixPath)
    try {
        $manifestEntry = $archive.GetEntry('extension/package.json')
        if (-not $manifestEntry) { throw '安装包缺少 extension/package.json。' }
        $reader = New-Object IO.StreamReader($manifestEntry.Open())
        try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
        $extensionId = "$($manifest.publisher).$($manifest.name)"
        # VS Code stores settings by extension identity, independently of version.
        if ($extensionId -ne 'sserxhs.competitive-programming-helper') { throw '扩展标识不匹配，无法保留已有设置，未执行安装。' }
        $expected = "$extensionId@$($manifest.version)"
        Write-Host "VS Code：$($Target.CodePath)"
        Write-Host "用户目录：$($Target.UserDataDir)"
        Write-Host "扩展目录：$($Target.ExtensionsDir)"
        if ($Target.Profile) { Write-Host "配置：$($Target.Profile)" }
        Invoke-ExCphCodeCli $Target @('--install-extension', $VsixPath, '--force') | ForEach-Object { Write-Host $_ }
        $installed = @(Invoke-ExCphCodeCli $Target @('--list-extensions', '--show-versions'))
        if (-not ($installed | Where-Object { $_.Trim() -eq $expected })) { throw "目标 VS Code 未报告预期版本：$expected" }
        $verified = $false
        foreach ($directory in @(Get-ChildItem -LiteralPath $Target.ExtensionsDir -Directory -Filter "$extensionId-$($manifest.version)*")) {
            $actual = Get-Content -LiteralPath (Join-Path $directory.FullName 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($actual.version -ne $manifest.version -or "$($actual.publisher).$($actual.name)" -ne $extensionId) { continue }
            $sha = [Security.Cryptography.SHA256]::Create()
            try {
                foreach ($asset in @('dist/extension.js', 'dist/frontend.module.js', 'dist/app.css')) {
                    $entry = $archive.GetEntry('extension/' + $asset)
                    if (-not $entry) { throw "安装包缺少文件：$asset" }
                    $stream = $entry.Open()
                    try { $expectedHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() }
                    $actualStream = [IO.File]::OpenRead((Join-Path $directory.FullName $asset))
                    try { $actualHash = [BitConverter]::ToString($sha.ComputeHash($actualStream)).Replace('-', '') } finally { $actualStream.Dispose() }
                    if ($expectedHash -ne $actualHash) { throw "实际扩展文件与安装包不一致：$asset" }
                }
            } finally { $sha.Dispose() }
            $verified = $true
        }
        if (-not $verified) { throw '目标扩展目录中找不到已安装的 exCPH，不能确认安装成功。' }
        Write-Host "已安装并核验实际文件：$expected"
        Write-Host '请重新加载当前 VS Code 窗口以启用新版。'
    } finally { $archive.Dispose() }
}
