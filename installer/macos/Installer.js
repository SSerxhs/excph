/* macOS JXA entry point. No Node.js or third-party runtime is required. */
ObjC.import('Foundation');
var app = Application.currentApplication();
app.includeStandardAdditions = true;
var fm = $.NSFileManager.defaultManager;
function exists(path) { return !!fm.fileExistsAtPath($(path)); }
function readJson(path) {
    var text = $.NSString.stringWithContentsOfFileEncodingError($(path), $.NSUTF8StringEncoding, null);
    return JSON.parse(ObjC.unwrap(text));
}
function quote(value) { return "'" + String(value).replace(/'/g, "'\\''") + "'"; }
function shell(args) { return app.doShellScript(args.map(quote).join(' ')); }
function choose(items, prompt) {
    var result = app.chooseFromList(items, { withPrompt: prompt, defaultItems: [items[0]], okButtonName: '继续', cancelButtonName: '取消' });
    if (!result) throw new Error('安装已取消。');
    return items.indexOf(result[0]);
}
function browserManifest(directory) {
    var manifest = readJson(directory + '/manifest.json');
    if (manifest.name !== 'exCPH 浏览器后端') throw new Error('安装源不是 exCPH 浏览器后端。');
    var files = [manifest.background.service_worker];
    manifest.content_scripts.forEach(function (script) { files = files.concat(script.js); });
    files.forEach(function (file) {
        if (typeof file !== 'string' || /(^\/|\\|(^|\/)\.\.(\/|$))/.test(file) || !exists(directory + '/' + file)) throw new Error('后端文件缺失或越界。');
    });
    return manifest;
}
function bundleAt(base) {
    var files = ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError($(base), null));
    var vsix = files.filter(function (file) { return /^excph-vscode(?:-.+)?\.vsix$/.test(file); });
    if (vsix.length !== 1) throw new Error('安装包中必须恰好包含一个 exCPH VSIX。');
    var manifest = JSON.parse(shell(['/usr/bin/unzip', '-p', base + '/' + vsix[0], 'extension/package.json']));
    if (manifest.publisher + '.' + manifest.name !== 'sserxhs.competitive-programming-helper') throw new Error('扩展标识不匹配，无法保留已有设置，未执行安装。');
    browserManifest(base + '/chrome-unpacked');
    return { vsix: base + '/' + vsix[0], browser: base + '/chrome-unpacked' };
}
function run(args) {
    if (args[0] === '--validate-browser') return JSON.stringify(browserManifest(args[1]));
    if (args[0] === '--check') return JSON.stringify(bundleAt(args[1]));
    var base = args[0], root, locked = false;
    var owner = String($.NSProcessInfo.processInfo.processIdentifier);
    var helper = base + '/install-macos.sh';
    try {
        var bundle = bundleAt(base);
        var mode = choose(['VS Code 扩展和浏览器后端', '仅浏览器后端', '仅 VS Code 扩展'], '选择安装内容；浏览器后端首次需在扩展页加载。');
        var home = ObjC.unwrap($.NSHomeDirectory());
        var code = null, selected = null, profile = null;
        if (mode !== 1) {
            var codeApps = ['/Applications/Visual Studio Code.app', home + '/Applications/Visual Studio Code.app', '/Applications/Visual Studio Code - Insiders.app'].filter(exists);
            var codeChoice = choose(codeApps.concat(['选择其他 VS Code…']), '选择 VS Code。');
            var codeApp = codeChoice < codeApps.length ? codeApps[codeChoice] : String(app.chooseFile({ withPrompt: '选择 VS Code.app', ofType: ['com.apple.application-bundle'] }));
            code = codeApp + '/Contents/Resources/app/bin/code';
            if (!exists(code)) code = codeApp + '/Contents/Resources/app/bin/code-insiders';
            if (!exists(code)) throw new Error('所选应用不是 VS Code。');
        }
        if (mode !== 2) {
            var targets = [];
            ['Chrome', 'Edge'].forEach(function (kind) {
                var name = kind === 'Chrome' ? 'Google Chrome' : 'Microsoft Edge';
                var applications = ['/Applications/' + name + '.app', home + '/Applications/' + name + '.app'];
                for (var i = 0; i < applications.length; i++) if (exists(applications[i])) {
                    targets.push({ kind: kind, executable: applications[i] + '/Contents/MacOS/' + name, data: home + '/Library/Application Support/' + (kind === 'Chrome' ? 'Google/Chrome' : 'Microsoft Edge') }); break;
                }
            });
            if (!targets.length) throw new Error('请先安装 Chrome 或 Edge。');
            selected = targets[choose(targets.map(function (target) { return target.kind; }), '选择平时登录 OJ 的浏览器。')];
            var profiles = [];
            try {
                var cache = readJson(selected.data + '/Local State').profile.info_cache;
                Object.keys(cache).forEach(function (directory) { if (/^(Default|Profile [0-9]+)$/.test(directory) && exists(selected.data + '/' + directory)) profiles.push({ directory: directory, name: cache[directory].name + ' (' + directory + ')' }); });
            } catch (_) { }
            if (!profiles.length) profiles.push({ directory: 'Default', name: '默认 Profile' });
            profile = profiles[choose(profiles.map(function (item) { return item.name; }), '选择浏览器 Profile，保留原有登录状态。')].directory;
        }
        root = String(app.chooseFolder({ withPrompt: '选择保存 exCPH 的目录，后端会放到其中的 exCPH/browser。', defaultLocation: Path(home + '/Library/Application Support') })) + '/exCPH';
        var bundleRoot = base.replace(/\/+$/, '').toLowerCase();
        var destinationRoot = root.replace(/\/+/g, '/').toLowerCase();
        if (selected && (destinationRoot === bundleRoot || destinationRoot.indexOf(bundleRoot + '/') === 0)) throw new Error('请选择解压目录以外的长期安装位置。');
        shell(['/bin/bash', helper, '--acquire', root, owner]); locked = true;
        if (code) shell([code, '--install-extension', bundle.vsix, '--force']);
        var message = 'VS Code 扩展安装完成，重新加载窗口后生效。';
        if (selected) {
            var extension = shell(['/bin/bash', helper, '--deploy', bundle.browser, root]);
            message = (code ? message + '\n\n' : '') + '浏览器后端文件已就绪。\n首次使用：开启开发者模式，点击“加载解压缩的扩展”，选择：\n' + extension + '\n\n原路径升级：在扩展页点击 exCPH 的“重新加载”。加载后会自动连接 VS Code；点击后端图标添加题目。';
            var action = app.displayDialog(message, { buttons: ['完成', '复制路径并打开扩展页'], defaultButton: '复制路径并打开扩展页' });
            if (action.buttonReturned !== '完成') {
                app.setTheClipboardTo(extension);
                app.doShellScript(quote(selected.executable) + ' ' + quote('--profile-directory=' + profile) + ' --new-window ' + quote(selected.kind.toLowerCase() + '://extensions/') + ' </dev/null >/dev/null 2>&1 &');
            }
            return;
        }
        app.displayDialog(message, { buttons: ['完成'], defaultButton: '完成' });
    } catch (error) {
        if (String(error).indexOf('-128') < 0) app.displayDialog(String(error), { buttons: ['关闭'], defaultButton: '关闭' });
    } finally { if (locked) shell(['/bin/bash', helper, '--release', root, owner]); }
}
