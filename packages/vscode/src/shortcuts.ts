import * as vscode from 'vscode';
import { isDeepStrictEqual } from 'util';
import layout from './shortcutsLayout.json';
import { checkShortcutConflicts } from './shortcutRules';
import { maxLanguageRunCount, readRunProfiles } from './runProfiles';

export const shortcutCommands = new Set([
    'cph.runTestCases',
    'cph.runTestCases2',
    'cph.submitSolution',
]);
export const shortcutCodes: readonly string[] = layout.codes;

const commandSettings: Record<string, 'run' | 'run2' | 'submit'> = {
    'cph.runTestCases': 'run',
    'cph.runTestCases2': 'run2',
    'cph.submitSolution': 'submit',
};
const actionCommands: Record<string, string> = {
    'cph.runTestCases': 'cph.runAction',
    'cph.runTestCases2': 'cph.runAction2',
    'cph.submitSolution': 'cph.submitAction',
};
const runIndex = (command: string): number => command.startsWith('cph.runTestCases')
    ? Number(command.slice('cph.runTestCases'.length) || 1) : 0;
const extraContext = (key: string): string => `excph.extraRunShortcut.${key.replace(/[^a-zA-Z0-9]/g, '_')}`;
const extraContextKeys = new Set<string>();
const extraRunKeys = (): Record<string, string> => {
    const value = vscode.workspace.getConfiguration('excph.shortcuts').get<unknown>('extraRuns', {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {};
};

export const isShortcutCommand = (command: string): boolean => shortcutCommands.has(command) ||
    /^cph\.runTestCases[3-9]\d*$/.test(command) || /^cph\.runTestCases[12]\d+$/.test(command);
const codes = new Set(layout.codes);
const modifiers = ['ctrl', 'shift', 'alt', 'meta'];
let saveQueue: Promise<unknown> = Promise.resolve();
let captureQueue: Promise<unknown> = Promise.resolve();
let capturing = false;
let captureRevision = 0;
let managedContextQueue: Promise<void> = Promise.resolve();

/** User-configured actions stop accepting the former command bindings. */
export const isShortcutManaged = (command: string): boolean => {
    if (runIndex(command) > 2) return true;
    const setting = commandSettings[command];
    return !!setting && vscode.workspace.getConfiguration('excph.shortcuts')
        .inspect(setting)?.globalValue !== undefined;
};

export const syncManagedShortcutContexts = (): Promise<void> => {
    const update = managedContextQueue.catch(() => undefined).then(async () => {
        // Read at execution time so queued configuration events cannot restore an
        // older managed state after a save or its rollback has completed.
        const failures: unknown[] = [];
        await Promise.all(Object.entries(commandSettings).map(async ([command, setting]) => {
            try {
                await vscode.commands.executeCommand(
                    'setContext', `excph.managedShortcut.${setting}`, isShortcutManaged(command),
                );
            } catch (error) { failures.push(error); }
        }));
        // A rejected command must not leave another update still in flight when
        // the save starts restoring its previous configuration and contexts.
        const extra = readShortcuts().filter((entry) => runIndex(entry.command) > 2 && entry.key);
        const current = new Set(extra.map((entry) => entry.key));
        await Promise.all([...new Set([...extraContextKeys, ...current])].map(async (key) => {
            try { await vscode.commands.executeCommand('setContext', extraContext(key), current.has(key)); }
            catch (error) { failures.push(error); }
        }));
        extraContextKeys.clear();
        for (const key of current) extraContextKeys.add(key);
        if (failures.length) throw failures[0];
    });
    managedContextQueue = update;
    return update;
};

type ExposedBinding = { command: string; key: string; label?: string };

/** A verified read-only workbench command exposes primary bindings only. */
const readExposedBindings = async (): Promise<ExposedBinding[] | undefined> => {
    try {
        const result: unknown = await vscode.commands.executeCommand('_getAllCommands', false);
        if (!Array.isArray(result) || result.length > 30000) return undefined;
        const bindings: ExposedBinding[] = [];
        for (const value of result) {
            if (!value || typeof value !== 'object') return undefined;
            const entry = value as { command?: unknown; keybinding?: unknown; label?: unknown };
            if (typeof entry.command !== 'string' || entry.command.length > 512 ||
                typeof entry.keybinding !== 'string' || entry.keybinding.length > 300)
                return undefined;
            if (!entry.keybinding.trim() || entry.keybinding === 'Not set') continue;
            bindings.push({
                command: entry.command,
                key: entry.keybinding,
                ...(typeof entry.label === 'string' && entry.label.length <= 500
                    ? { label: entry.label } : {}),
            });
        }
        return bindings;
    } catch (error) {
        globalThis.logger?.warn('Could not read primary command keybindings', error);
        return undefined;
    }
};

const readDefaultBindings = async (): Promise<string | undefined> => {
    try {
        const bytes = await vscode.workspace.fs.readFile(
            vscode.Uri.parse('vscode://defaultsettings/keybindings.json'),
        );
        if (bytes.byteLength > 4 * 1024 * 1024) return undefined;
        return Buffer.from(bytes).toString('utf8');
    } catch (error) {
        globalThis.logger?.warn('Could not read default command keybindings', error);
        return undefined;
    }
};

/** One physical combination; text-only keys and multi-step chords are excluded. */
export const validateShortcut = (value: unknown): string => {
    if (typeof value !== 'string' || value.length > 100 || /\s/.test(value))
        throw new Error('请按一个组合键，暂不支持分段快捷键。');
    const match = value.match(/^((?:(?:ctrl|shift|alt|meta)\+)*)\[([A-Za-z0-9]+)\]$/);
    if (!match) throw new Error('无法识别此组合键，请重新录入。');
    const pressed = match[1].split('+').filter(Boolean);
    if (new Set(pressed).size !== pressed.length)
        throw new Error('组合键中有重复的修饰键。');
    // VS Code maps NumpadEnter to Enter on Windows. Use one name on all platforms
    // so the two actions cannot accidentally share that trigger.
    const code = match[2] === 'NumpadEnter' ? 'Enter' : match[2];
    if (!codes.has(code)) throw new Error('暂不支持这个按键，请选择其他组合键。');
    if (!pressed.some((key) => key === 'ctrl' || key === 'alt' || key === 'meta') &&
        !/^F(?:[1-9]|1\d|2[0-4])$/.test(code))
        throw new Error('请加上 Ctrl、Alt 或 Meta；F1 至 F24 可直接使用。');
    return modifiers.filter((key) => pressed.includes(key)).map((key) => `${key}+`).join('') + `[${code}]`;
};

export const readShortcuts = (): Array<{ command: string; key: string; name: string }> => {
    const config = vscode.workspace.getConfiguration('excph.shortcuts');
    const count = maxLanguageRunCount();
    const extra = extraRunKeys();
    const result = Object.entries(commandSettings).map(([command, setting]) => {
        const value = config.get<unknown>(setting, layout.defaults[setting]);
        return {
            command,
            name: setting === 'submit' ? '提交' : count > 1 ? `运行 ${setting === 'run' ? 1 : 2}` : '运行',
            // Keep manually edited unsupported values visible for correction.
            key: typeof value === 'string' && value.length <= 100 ? value : '',
        };
    });
    const maximum = Math.max(count, ...Object.keys(extra).map(Number).filter(Number.isSafeInteger));
    for (let index = 3; index <= maximum; index++) {
        const value = extra[String(index)];
        result.push({ command: `cph.runTestCases${index}`, name: `运行 ${index}`,
            key: typeof value === 'string' && value.length <= 100 ? value : '' });
    }
    return result;
};

const activeShortcuts = () => readShortcuts().filter((entry) =>
    runIndex(entry.command) <= readRunProfiles(vscode.window?.activeTextEditor?.document.fileName).length);

/** External bindings are advisory; only exCPH's own duplicate triggers block saving. */
const shortcutWarning = async (command: string, key: string): Promise<string | undefined> => {
    try {
        const [defaultsText, exposedBindings] = await Promise.all([
            readDefaultBindings(), readExposedBindings(),
        ]);
        if (defaultsText === undefined || exposedBindings === undefined)
            return '已保存。未能读取 VS Code 快捷键，无法核对冲突。';
        const current = activeShortcuts().map((entry) => {
            const managed = isShortcutManaged(entry.command);
            const setting = commandSettings[entry.command];
            return {
                ...entry,
                // Before the first explicit save the compatible default rule
                // uses a logical key, including on non-US keyboard layouts.
                key: !managed && entry.key === layout.defaults[setting]
                    ? layout.legacyKeys[setting] : entry.key,
                managed,
            };
        });
        const conflicts = checkShortcutConflicts(
            defaultsText, exposedBindings,
            command as 'cph.runTestCases' | 'cph.runTestCases2' | 'cph.submitSolution', key, current,
        );
        if (conflicts.length) {
            const describe = (entries: typeof conflicts) => entries.slice(0, 3).map((conflict) => {
                const name = conflict.label || conflict.command;
                return `${name}（${conflict.key}${conflict.chord ? '，分段快捷键前缀' : ''}）`;
            }).join('、') + (entries.length > 3 ? ' 等' : '');
            const known = conflicts.filter((conflict) => !conflict.uncertain);
            const unknown = conflicts.filter((conflict) => conflict.uncertain);
            const messages: string[] = [];
            if (known.length)
                messages.push(`可能与以下快捷键冲突：${describe(known)}。`);
            if (unknown.length)
                messages.push(`无法准确核对以下快捷键：${describe(unknown)}。`);
            return `已保存。${messages.join(' ')}`;
        }
    } catch (error) {
        globalThis.logger?.warn('Could not check shortcut conflicts', error);
        return '已保存。无法准确核对快捷键冲突。';
    }
    return undefined;
};

export const saveShortcut = (command: string, value: unknown): Promise<string | undefined> => {
    if (!isShortcutCommand(command)) return Promise.reject(new Error('未知的快捷键。'));
    const key = validateShortcut(value);
    const save = saveQueue.catch(() => undefined).then(async () => {
        if (runIndex(command) > maxLanguageRunCount())
            throw new Error('请先在语言内新增对应的运行配置。');
        if (readShortcuts().some((entry) => entry.command !== command && entry.key === key))
            throw new Error('运行和提交的快捷键不能重复。');
        const warning = await shortcutWarning(command, key);
        const config = vscode.workspace.getConfiguration('excph.shortcuts');
        const additional = runIndex(command) > 2;
        const setting = additional ? 'extraRuns' : commandSettings[command];
        const previous = config.inspect<unknown>(setting)?.globalValue;
        const updated = additional ? { ...extraRunKeys(), [String(runIndex(command))]: key } : key;
        try {
            await config.update(setting, updated, vscode.ConfigurationTarget.Global);
            await syncManagedShortcutContexts();
        } catch (error) {
            try {
                // Do not overwrite a newer change made outside this save.
                if (isDeepStrictEqual(config.inspect<unknown>(setting)?.globalValue, updated))
                    await config.update(setting, previous, vscode.ConfigurationTarget.Global);
                await syncManagedShortcutContexts();
            } catch (rollbackError) {
                globalThis.logger?.error('Could not restore shortcut configuration', rollbackError);
                throw new Error(`快捷键保存未完成，恢复原设置也失败，请检查后重试：${String(error)}`);
            }
            throw error;
        }
        return warning;
    });
    saveQueue = save;
    return save;
};

export const isShortcutCaptureActive = (): boolean => capturing;

/** Set the host guard before acknowledging that the webview may record keys. */
export const setShortcutCapture = (active: boolean): Promise<void> => {
    const revision = ++captureRevision;
    capturing = active;
    const update = captureQueue.catch(() => undefined).then(async () => {
        await vscode.commands.executeCommand('setContext', 'excph.recordingShortcut', active);
    });
    captureQueue = update;
    return update.catch((error) => {
        if (active && revision === captureRevision) capturing = false;
        throw error;
    });
};

/** A manifest rule enables only configured keys; recheck before dispatch. */
export const dispatchShortcut = async (value: unknown): Promise<unknown> => {
    if (capturing) return;
    const key = validateShortcut(value);
    const selected = activeShortcuts().filter((entry) => entry.key === key);
    if (selected.length !== 1 || capturing) return;
    if (runIndex(selected[0].command) > 2)
        return vscode.commands.executeCommand('cph.runProfileAction', runIndex(selected[0].command));
    return vscode.commands.executeCommand(actionCommands[selected[0].command]);
};

/** Compatibility entry point: it always opens exCPH's own settings. */
export const configureShortcuts = (
    showSettings: () => void,
    command?: string,
): void => {
    if (command !== undefined && !isShortcutCommand(command))
        throw new Error('未知的快捷键。');
    showSettings();
};
