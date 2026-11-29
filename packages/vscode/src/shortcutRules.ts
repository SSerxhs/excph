import { parse, ParseError } from 'jsonc-parser';

type ShortcutCommand = `cph.runTestCases${string}` | 'cph.submitSolution';
type Action = 'run' | 'run2' | 'submit';
type Rule = { key: string; command: string; when?: string; args?: unknown };
export type CurrentShortcut = { command: string; key: string; managed?: boolean };

/** Only the public primary binding, not the user's complete binding list. */
export type ExposedShortcutBinding = {
    key: string;
    command: string;
    label?: string;
    when?: string;
    precondition?: string;
};

export type ShortcutConflict = {
    command: string;
    key: string;
    label?: string;
    when?: string;
    precondition?: string;
    chord?: boolean;
    uncertain?: boolean;
    reason?: string;
};

type Stroke = { modifiers: string; key: string; physical: boolean; known: boolean; uncertainModifiers?: boolean };
type NativeMapping = Map<string, Stroke[]>;

const families: Record<Action, Set<string>> = {
    run: new Set(['cph.runTestCases', 'extension.runCodeforcesTestcases']),
    run2: new Set(['cph.runTestCases2']),
    submit: new Set(['cph.submitSolution', 'cph.submitToCodeForces', 'cph.submitToKattis']),
};
const actionCommands: Record<Action, string> = { run: 'cph.runAction', run2: 'cph.runAction2', submit: 'cph.submitAction' };
const actions: Action[] = ['run', 'run2', 'submit'];
const proxyCommand = 'cph.dispatchShortcut';
const modifierOrder = ['ctrl', 'shift', 'alt', 'meta'];
const modifierAliases: Record<string, string> = {
    ctrl: 'ctrl', control: 'ctrl', shift: 'shift', alt: 'alt', option: 'alt',
    cmd: 'meta', command: 'meta', meta: 'meta', win: 'meta', super: 'meta',
};
const keyAliases: Record<string, string> = {
    esc: 'escape', return: 'enter', del: 'delete', ins: 'insert',
    spacebar: 'space', pgup: 'pageup', pgdn: 'pagedown', pgdown: 'pagedown',
    arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
    uparrow: 'up', downarrow: 'down', leftarrow: 'left', rightarrow: 'right',
    plus: '+', minus: '-', equal: '=', equals: '=', backquote: '`',
    bracketleft: '[', bracketright: ']', backslash: '\\', semicolon: ';',
    quote: "'", comma: ',', period: '.', slash: '/',
    numpad_add: 'numpadadd', numpad_subtract: 'numpadsubtract',
    numpad_multiply: 'numpadmultiply', numpad_divide: 'numpaddivide',
    numpad_decimal: 'numpaddecimal', numpad_separator: 'numpadcomma',
    numpad_equal: 'numpadequal', numpad_enter: 'enter', numpadenter: 'enter',
    '↑': 'up', '↓': 'down', '←': 'left', '→': 'right', '↵': 'enter',
    '⏎': 'enter', '⌫': 'backspace', '⌦': 'delete', '⎋': 'escape',
    '⇥': 'tab', '⇪': 'capslock', '␣': 'space', '⎀': 'insert',
    '⇞': 'pageup', '⇟': 'pagedown', '↖': 'home', '↘': 'end',
};
const knownKeys = new Set([
    'escape', 'enter', 'backspace', 'tab', 'space', 'capslock', 'printscreen',
    'scrolllock', 'pause', 'insert', 'home', 'pageup', 'delete', 'end', 'pagedown',
    'up', 'down', 'left', 'right', 'numlock', 'contextmenu', 'clear',
    'numpadadd', 'numpadsubtract', 'numpadmultiply', 'numpaddivide',
    'numpaddecimal', 'numpadcomma', 'numpadequal',
]);

const fail = (message: string): never => { throw new Error(message); };

/** Parse only VS Code's native default resource; never read a user settings file. */
const readDefaults = (text: string): Rule[] => {
    if (typeof text !== 'string' || text.length > 4 * 1024 * 1024)
        return fail('默认快捷键列表过大，无法核对冲突。');
    const errors: ParseError[] = [];
    const value: unknown = parse(text.replace(/^\uFEFF/, ''), errors, {
        allowTrailingComma: true, disallowComments: false,
    });
    if (errors.length || !Array.isArray(value) || !value.length || value.length > 20000)
        return fail('未能读取有效的默认快捷键列表，无法核对冲突，请重试。');
    return value.map((entry: unknown) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            return fail('默认快捷键列表含有无法识别的规则，无法核对冲突。');
        const rule = entry as Rule;
        if (typeof rule.key !== 'string' || !rule.key.trim() || rule.key.length > 300 ||
            typeof rule.command !== 'string' || rule.command.length > 512 ||
            (rule.when !== undefined && typeof rule.when !== 'string'))
            return fail('默认快捷键列表含有无法识别的规则，无法核对冲突。');
        // The native file is already capped at 4 MiB. Current VS Code builds
        // legitimately emit individual conditions longer than 20,000 characters.
        // Conditions are retained as text; conflict checks never evaluate them.
        return rule;
    });
};

const parseStroke = (source: string): Stroke => {
    let rest = source.trim().toLowerCase();
    const modifiers: string[] = [];
    for (;;) {
        const match = rest.match(/^([^+]+)\+/);
        const modifier = match && modifierAliases[match[1]];
        if (!match || !modifier) break;
        if (modifiers.includes(modifier)) return fail('快捷键含有重复修饰键。');
        modifiers.push(modifier);
        rest = rest.slice(match[0].length);
    }
    if (!rest || /\s/.test(rest)) return fail('无法识别此快捷键格式。');
    const physical = /^\[[a-z0-9]+\]$/.test(rest);
    if (physical && rest === '[numpadenter]') rest = '[enter]';
    const key = physical ? rest : (keyAliases[rest] || rest);
    return {
        modifiers: modifierOrder.filter((modifier) => modifiers.includes(modifier)).join('+'),
        key,
        physical,
        ...(rest.includes('+') && rest !== '+' ? { uncertainModifiers: true } : {}),
        known: physical || key.length === 1 || knownKeys.has(key) ||
            /^f(?:[1-9]|1\d|2[0-4])$/.test(key) || /^numpad[0-9]$/.test(key),
    };
};

const strokeId = (stroke: Stroke): string => `${stroke.modifiers}|${stroke.key}`;

/** Public command labels use platform UI notation, including macOS symbols. */
const parseKey = (source: string): Stroke[] => {
    const symbols: Record<string, string> = { '⌃': 'ctrl+', '⌥': 'alt+', '⇧': 'shift+', '⌘': 'meta+' };
    const key = source.replace(/[⌃⌥⇧⌘]/g, (symbol) => symbols[symbol])
        .replace(/page\s+up/gi, 'pageup')
        .replace(/page\s+down/gi, 'pagedown')
        .replace(/num\s*pad\s+(?=\d)/gi, 'numpad');
    const pieces = key.trim().split(/\s+/);
    if (!pieces.length || pieces.length > 4) return fail('无法识别此快捷键分段。');
    return pieces.map(parseStroke);
};

const physicalId = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value.length > 100) return undefined;
    try {
        const steps = parseKey(value);
        return steps.length === 1 && steps[0].physical ? strokeId(steps[0]) : undefined;
    } catch { return undefined; }
};

/** The original proxy args retain the scan code even when VS Code rewrites key. */
const buildMapping = (defaults: Rule[]): NativeMapping => {
    const mapping: NativeMapping = new Map();
    for (const rule of defaults) {
        if (rule.command !== proxyCommand) continue;
        const original = physicalId(rule.args);
        if (!original) continue;
        const resolved = parseKey(rule.key);
        if (resolved.length !== 1) continue;
        const variants = mapping.get(original) || [];
        if (!variants.some((variant) => strokeId(variant) === strokeId(resolved[0])))
            variants.push(resolved[0]);
        mapping.set(original, variants);
    }
    return mapping;
};

const resolveStroke = (stroke: Stroke, mapping: NativeMapping): Stroke | undefined => {
    if (!stroke.physical) return stroke;
    const variants = mapping.get(strokeId(stroke));
    // Native scan-code output is reliable as-is; it need not become a Latin key.
    if (!variants) return stroke;
    return variants.length === 1 ? variants[0] : undefined;
};

type Comparison = 'same' | 'different' | 'unknown';

const compareStroke = (left: Stroke, right: Stroke, mapping: NativeMapping): Comparison => {
    const a = resolveStroke(left, mapping);
    const b = resolveStroke(right, mapping);
    if (!a || !b) return 'unknown';
    if (a.uncertainModifiers || b.uncertainModifiers) return 'unknown';
    if (strokeId(a) === strokeId(b)) return 'same';
    if (a.modifiers !== b.modifiers) return 'different';
    if (!a.known || !b.known) return 'unknown';
    if (a.physical === b.physical) return 'different';
    // Never assume that [KeyQ] means the logical Q on the current keyboard.
    const physical = a.physical ? a : b;
    const logical = a.physical ? b : a;
    const variants = mapping.get(strokeId(physical));
    if (variants?.some((variant) => !variant.physical && strokeId(variant) === strokeId(logical))) return 'same';
    return 'unknown';
};

/**
 * Check native defaults plus exposed primary command bindings. The latter never
 * represents all user rules or secondary bindings. Unknown labels/layout matches
 * remain explicit. This function performs no file or configuration operations.
 */
export const checkShortcutConflicts = (
    defaultsText: string,
    exposedUserBindings: readonly ExposedShortcutBinding[] | undefined,
    command: ShortcutCommand,
    physicalKey: string,
    current: readonly CurrentShortcut[],
): ShortcutConflict[] => {
    const action = actions.find((action) => families[action].has(command)) ??
        (/^cph\.runTestCases\d+$/.test(command) ? 'run2' : undefined);
    if (!action) return fail('未知的快捷键操作。');
    if (!Array.isArray(exposedUserBindings) || exposedUserBindings.length > 20000)
        return fail('未能读取命令快捷键，无法核对冲突，请重试。');
    const defaults = readDefaults(defaultsText);
    const mapping = buildMapping(defaults);
    const proposed = parseKey(physicalKey);
    if (proposed.length !== 1 || !proposed[0].physical)
        return fail('请重新录入一个组合键。');
    const candidates = mapping.get(strokeId(proposed[0]));
    if (!candidates || candidates.length !== 1)
        return fail('未能取得此组合键的准确原生映射，无法核对冲突，请重试。');
    const conflicts: ShortcutConflict[] = [];
    const ids = new Set<string>();
    const add = (binding: ExposedShortcutBinding, native: boolean): void => {
        if (typeof binding.command !== 'string' || binding.command.length > 512)
            return fail('命令快捷键列表含有无法识别的命令，无法核对冲突。');
        if (binding.command.startsWith('-') || binding.command === proxyCommand) return;
        if (!native && (families[action].has(binding.command) || actionCommands[action] === binding.command)) return;
        if (!native && actions.some((other) =>
            families[other].has(binding.command) &&
            current.some((entry) => families[other].has(entry.command) && entry.managed))) return;
        if (typeof binding.key !== 'string' || binding.key.length > 300)
            return fail('命令快捷键列表含有无法识别的按键，无法核对冲突。');
        if (!binding.key.trim() || /^(not set|未设置)$/i.test(binding.key.trim())) return;
        let steps: Stroke[] | undefined;
        let comparison: Comparison = 'unknown';
        try {
            steps = parseKey(binding.key);
            comparison = compareStroke(steps[0], proposed[0], mapping);
        } catch { /* Unknown labels remain visible, rather than becoming no conflict. */ }
        if (comparison === 'different') return;
        const id = JSON.stringify([binding.command, binding.key, binding.when, comparison]);
        if (ids.has(id)) return;
        ids.add(id);
        conflicts.push({
            command: binding.command,
            key: binding.key,
            ...(binding.label ? { label: binding.label.slice(0, 512) } : {}),
            ...(binding.when ? { when: binding.when.slice(0, 4096) } : {}),
            ...(binding.precondition ? { precondition: binding.precondition.slice(0, 4096) } : {}),
            ...(steps && steps.length > 1 ? { chord: true } : {}),
            ...(comparison === 'unknown' ? {
                uncertain: true,
                reason: '无法核对此命令的按键标签与当前键盘布局；更换组合键不能保证解决。',
            } : {}),
        });
    };
    for (const rule of defaults) {
        // exCPH defaults are config-gated. Check the other action's current
        // trigger below instead of historical defaults or inactive proxies.
        if (actions.some((action) => families[action].has(rule.command) || rule.command === actionCommands[action]) ||
            rule.command === proxyCommand) continue;
        add(rule, true);
    }
    for (const binding of exposedUserBindings) add(binding, false);
    for (const otherAction of actions.filter((other) => other !== action)) {
        for (const binding of current) {
            if (families[otherAction].has(binding.command)) add({
                command: actionCommands[otherAction], key: binding.key,
            }, false);
        }
    }
    return conflicts;
};
