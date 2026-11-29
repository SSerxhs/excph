param([switch]$Check, [switch]$Preview)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Installer.Core.ps1')
$bundle = Get-InstallerBundle $PSScriptRoot
if ($Check) { $bundle | ConvertTo-Json; exit 0 }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$script:running = $false; $script:cancelled = $false; $script:worker = $null
$script:installedBrowserPath = $null
$script:browsers = @(Get-BrowserTargets); $script:profiles = @()
$form = New-Object Windows.Forms.Form
$form.Text = '安装 exCPH'; $form.ClientSize = New-Object Drawing.Size(640, 540)
$form.StartPosition = 'CenterScreen'; $form.MinimumSize = New-Object Drawing.Size(656, 579)
$form.Font = New-Object Drawing.Font('Microsoft YaHei UI', 9)
function Add-Label([string]$Text, [int]$Top) {
    $label = New-Object Windows.Forms.Label
    $label.Text = $Text; $label.Location = New-Object Drawing.Point(18, $Top); $label.Size = New-Object Drawing.Size(600, 23)
    $form.Controls.Add($label)
}
function Add-Combo([int]$Top) {
    $combo = New-Object Windows.Forms.ComboBox
    $combo.Location = New-Object Drawing.Point(18, $Top); $combo.Size = New-Object Drawing.Size(520, 28)
    $combo.DropDownStyle = 'DropDownList'; $form.Controls.Add($combo); return $combo
}
function Add-Button([string]$Text, [int]$Left, [int]$Top, [int]$Width) {
    $button = New-Object Windows.Forms.Button
    $button.Text = $Text; $button.Location = New-Object Drawing.Point($Left, $Top); $button.Size = New-Object Drawing.Size($Width, 30)
    $form.Controls.Add($button); return $button
}
Add-Label '安装 VS Code 扩展，并把浏览器后端保存到固定目录。' 14
$codeEnabled = New-Object Windows.Forms.CheckBox
$codeEnabled.Text = '安装 VS Code 扩展'; $codeEnabled.Checked = $true
$codeEnabled.Location = New-Object Drawing.Point(18, 44); $codeEnabled.Size = New-Object Drawing.Size(400, 25); $form.Controls.Add($codeEnabled)
$code = Add-Combo 74
foreach ($launcher in @(Get-CodeLaunchers)) { $null = $code.Items.Add($launcher) }
if ($code.Items.Count) { $code.SelectedIndex = 0 }
$browseCode = Add-Button '选择…' 548 73 74
$browseCode.Add_Click({
    $dialog = New-Object Windows.Forms.OpenFileDialog
    $dialog.Filter = 'VS Code (Code.exe;code.cmd)|Code.exe;code.cmd;code-insiders.cmd|所有文件|*.*'
    if ($dialog.ShowDialog($form) -eq 'OK') { $code.SelectedIndex = $code.Items.Add($dialog.FileName) }
    $dialog.Dispose()
})
$browserEnabled = New-Object Windows.Forms.CheckBox
$browserEnabled.Text = '部署浏览器后端（首次需在浏览器加载）'; $browserEnabled.Checked = $script:browsers.Count -gt 0
$browserEnabled.Location = New-Object Drawing.Point(18, 112); $browserEnabled.Size = New-Object Drawing.Size(400, 25); $form.Controls.Add($browserEnabled)
$browser = Add-Combo 142
foreach ($target in $script:browsers) { $null = $browser.Items.Add($target.Name) }
Add-Label '选择平时登录 OJ 的浏览器 Profile。' 179
$profile = Add-Combo 205
$browser.Add_SelectedIndexChanged({
    $profile.Items.Clear(); $script:profiles = @(Get-BrowserProfiles $script:browsers[$browser.SelectedIndex].UserData)
    foreach ($entry in $script:profiles) { $null = $profile.Items.Add($entry.Name) }
    if ($profile.Items.Count) { $profile.SelectedIndex = 0 }
})
if ($browser.Items.Count) { $browser.SelectedIndex = 0 }
Add-Label '浏览器文件安装到此目录，升级时保持同一位置。' 243
$destination = New-Object Windows.Forms.TextBox
$destination.Text = Join-Path $env:LOCALAPPDATA 'exCPH'; $destination.Location = New-Object Drawing.Point(18, 269)
$destination.Size = New-Object Drawing.Size(520, 27); $form.Controls.Add($destination)
$browseDestination = Add-Button '选择…' 548 267 74
$browseDestination.Add_Click({
    $dialog = New-Object Windows.Forms.FolderBrowserDialog
    $dialog.Description = '选择 exCPH 安装目录'
    if ($dialog.ShowDialog($form) -eq 'OK') { $destination.Text = Join-Path $dialog.SelectedPath 'exCPH' }
    $dialog.Dispose()
})
$log = New-Object Windows.Forms.TextBox
$log.Multiline = $true; $log.ReadOnly = $true; $log.ScrollBars = 'Vertical'
$log.Location = New-Object Drawing.Point(18, 310); $log.Size = New-Object Drawing.Size(604, 164); $form.Controls.Add($log)
$start = Add-Button '开始安装' 18 492 110
$copy = Add-Button '复制扩展路径' 138 492 130; $copy.Enabled = $false
$guide = Add-Button '打开扩展页' 278 492 130; $guide.Enabled = $false
$cancel = Add-Button '关闭' 512 492 110
$cancel.Add_Click({ if ($script:running) { $script:cancelled = $true } else { $form.Close() } })
$form.Add_FormClosing({ if ($script:running) { $_.Cancel = $true; $script:cancelled = $true } })
$copy.Add_Click({ if ($script:installedBrowserPath) { [Windows.Forms.Clipboard]::SetText($script:installedBrowserPath) } })
function Open-ExtensionsPage {
    if ($browser.SelectedIndex -ge 0) {
        $selected = $script:browsers[$browser.SelectedIndex]; $selectedProfile = $script:profiles[$profile.SelectedIndex].Directory
        Start-Process -FilePath $selected.Executable -ArgumentList @((Quote-InstallerArgument "--profile-directory=$selectedProfile"), '--new-window', $selected.Url) -WindowStyle Normal
    }
}
$guide.Add_Click({ Open-ExtensionsPage })
function Write-ProgressText([string]$Text) { $log.AppendText($Text + "`r`n"); [Windows.Forms.Application]::DoEvents() }
function Invoke-InstallerWorker([string[]]$Arguments, [int]$TimeoutSeconds) {
    if ($script:cancelled) { throw '安装已停止。' }
    $temporary = Join-Path ([IO.Path]::GetTempPath()) ('excph-installer-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($temporary) | Out-Null
    try {
        $outFile = Join-Path $temporary 'output.txt'; $errorFile = Join-Path $temporary 'error.txt'
        $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'worker.ps1')) + $Arguments
        $script:worker = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList (($arguments | ForEach-Object { Quote-InstallerArgument $_ }) -join ' ') -PassThru -WindowStyle Hidden -RedirectStandardOutput $outFile -RedirectStandardError $errorFile
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (-not $script:worker.HasExited) {
            [Windows.Forms.Application]::DoEvents()
            if ($script:cancelled -or $timer.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
                $script:worker.Kill(); $script:worker.WaitForExit()
                if ($script:cancelled) { throw '安装已停止。' }
                throw 'VS Code 安装超时，已停止等待；请检查 VS Code 的安装状态。'
            }
            Start-Sleep -Milliseconds 100
        }
        $script:worker.WaitForExit()
        Get-Content -LiteralPath $outFile -Encoding UTF8 -ErrorAction SilentlyContinue | ForEach-Object { Write-ProgressText $_ }
        if ($script:worker.ExitCode -ne 0) {
            $message = Get-Content -LiteralPath $errorFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
            if (-not $message) { $message = '安装步骤失败。' }
            throw ('VS Code 扩展安装未完成（退出码 ' + $script:worker.ExitCode + '）。' + "`r`n" + $message.Trim())
        }
    } finally {
        $script:worker = $null
        foreach ($file in @('output.txt', 'error.txt')) {
            $path = Join-Path $temporary $file
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
        }
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    }
}
$start.Add_Click({
    if ($script:running) { return }
    $script:cancelled = $false; $script:running = $true; $start.Enabled = $false; $guide.Enabled = $false; $cancel.Text = '停止安装'
    $selection = @($codeEnabled, $browserEnabled, $code, $browser, $profile, $destination, $browseCode, $browseDestination)
    foreach ($control in $selection) { $control.Enabled = $false }
    $lock = $null
    try {
        if (-not $codeEnabled.Checked -and -not $browserEnabled.Checked) { throw '请至少选择一项安装内容。' }
        if ($codeEnabled.Checked -and $code.SelectedIndex -lt 0) { throw '请先选择 VS Code。' }
        if ($browserEnabled.Checked -and ($browser.SelectedIndex -lt 0 -or $profile.SelectedIndex -lt 0)) { throw '请先选择浏览器和 Profile。' }
        $root = [IO.Path]::GetFullPath($destination.Text)
        $bundleRoot = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
        if ($browserEnabled.Checked -and ($root.TrimEnd('\', '/') -eq $bundleRoot -or $root.StartsWith($bundleRoot + '\', [StringComparison]::OrdinalIgnoreCase))) { throw '请选择解压目录以外的长期安装位置。' }
        [IO.Directory]::CreateDirectory($root) | Out-Null
        try { $lock = [IO.File]::Open((Join-Path $root '.install.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
        catch { throw '另一个安装器正在使用此目录，请稍后重试。' }
        if ($codeEnabled.Checked) {
            Write-ProgressText '正在安装 VS Code 扩展…'
            Invoke-InstallerWorker @('-CodePath', [string]$code.SelectedItem, '-VsixPath', $bundle.Vsix) 120
            Write-ProgressText 'VS Code 扩展已安装；重新加载窗口后生效。'
        }
        if ($script:cancelled) { throw '安装已停止。' }
        if ($browserEnabled.Checked) {
            Write-ProgressText '正在部署浏览器后端…'
            if ($script:cancelled) { throw '安装已停止。' }
            $script:installedBrowserPath = Install-BrowserFiles $bundle.Browser $root
            $copy.Enabled = $true
            Write-ProgressText ('后端文件已就绪：' + $script:installedBrowserPath)
            Write-ProgressText '首次使用：开启开发者模式，点击“加载解压缩的扩展”，选择“复制扩展路径”中的目录。'
            Write-ProgressText '原路径升级：在扩展页点击 exCPH 的“重新加载”。加载后会自动连接 VS Code；点击后端图标添加题目。'
            if ($script:cancelled) { throw '安装已停止。' }
            try { Open-ExtensionsPage }
            catch { Write-ProgressText ('无法打开扩展页：' + $_.Exception.Message + '；请在所选浏览器中打开扩展管理页。') }
        }
    } catch { Write-ProgressText $_.Exception.Message }
    finally {
        if ($lock) { $lock.Dispose() }
        $script:running = $false; $start.Enabled = $true; $cancel.Text = '关闭'
        foreach ($control in $selection) { $control.Enabled = $true }
        $guide.Enabled = $script:installedBrowserPath -and $browser.SelectedIndex -ge 0
        if ($script:cancelled) { $form.Close() }
    }
})
if ($Preview) { $start.Enabled = $false; Write-ProgressText '预览模式：不会执行安装或修改浏览器。' }
try { $null = $form.ShowDialog() }
finally { if ($script:worker -and -not $script:worker.HasExited) { $script:worker.Kill() }; $form.Dispose() }
