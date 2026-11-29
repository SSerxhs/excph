/* Regenerate supported single-combination bindings without rewriting user files. */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const layout = require('../packages/vscode/src/shortcutsLayout.json');
const manifestPath = path.join(root, 'packages/vscode/package.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const modifiers = ['ctrl', 'shift', 'alt', 'meta'];
const generated = [];
const guard = '!excph.recordingShortcut && activeWebviewPanelId != cph.languageSettings';
for (const code of layout.codes) {
    for (let mask = 0; mask < 16; mask++) {
        if (!(mask & (1 | 4 | 8)) && !/^F(?:[1-9]|1\d|2[0-4])$/.test(code)) continue;
        const key = modifiers.filter((_, index) => mask & (1 << index)).map((item) => `${item}+`).join('') + `[${code}]`;
        // Unconfigured users retain the original default command/negative-rule
        // behavior. Once explicitly configured, even the default key is routed
        // through the guarded dispatcher and old command IDs stay inactive.
        const choices = ['run', 'run2', 'submit'].map((setting) => {
            const match = `config.excph.shortcuts.${setting} == '${key}'`;
            if (setting === 'run2') return `(config.excph.run.secondEnabled && ${match})`;
            return key === layout.defaults[setting]
                ? `(excph.managedShortcut.${setting} && ${match})` : match;
        });
        generated.push({
            key,
            command: 'cph.dispatchShortcut',
            args: key,
            when: `${guard} && (${choices.join(' || ')})`,
        });
    }
}
const replaced = new Set(['cph.runTestCases', 'cph.submitSolution', 'cph.dispatchShortcut']);
const defaults = ['run', 'submit'].map((setting) => ({
    key: layout.legacyKeys[setting],
    command: setting === 'run' ? 'cph.runTestCases' : 'cph.submitSolution',
    when: `${guard} && !excph.managedShortcut.${setting} && config.excph.shortcuts.${setting} == '${layout.defaults[setting]}'`,
}));
manifest.contributes.keybindings = manifest.contributes.keybindings.filter((binding) => !replaced.has(binding.command)).concat(defaults, generated);
for (const setting of ['run', 'run2', 'submit']) {
    manifest.contributes.configuration.properties[`excph.shortcuts.${setting}`] = {
        title: setting === 'submit' ? '提交快捷键' : setting === 'run2' ? '运行 2 快捷键' : '运行快捷键',
        type: 'string',
        default: layout.defaults[setting],
        scope: 'machine',
        description: '在 exCPH 设置中录入组合键。',
    };
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 4) + '\n');
console.log(`Generated ${generated.length} conditional proxy bindings and ${defaults.length} compatible defaults (${layout.codes.length} physical keys).`);
