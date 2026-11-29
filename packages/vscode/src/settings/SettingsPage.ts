import type {
    SettingsSnapshot,
    SettingsScope,
    SettingValue,
} from './SettingsCatalog';

declare function acquireVsCodeApi(): {
    postMessage(message: unknown): void;
    getState():
        | {
              section?: string;
              scope?: SettingsScope;
              search?: string;
              scroll?: number;
              expanded?: string[];
          }
        | undefined;
    setState(state: unknown): void;
};

/** Self-contained: embedded in the settings webview without runtime imports. */
export function settingsPage() {
    const vscode = acquireVsCodeApi();
    const saved = vscode.getState() ?? {};
    let scope: SettingsScope =
        saved.scope === 'workspace' ? 'workspace' : 'user';
    let section = saved.section ?? 'display';
    let snapshot: SettingsSnapshot | undefined;
    let nextId = 0;
    const expanded = new Set(saved.expanded ?? []);
    const pending = new Map<number, string>();
    const fields = new Map<
        string,
        {
            input: HTMLInputElement | HTMLSelectElement;
            status: HTMLElement;
            hint: HTMLElement;
            dirty: boolean;
            card?: HTMLElement;
            refresh?: () => void;
        }
    >();
    type ShortcutControl = {
        input: HTMLInputElement;
        button: HTMLButtonElement;
        cancel: HTMLButtonElement;
        savedKey: string;
    };
    const shortcutControls = new Map<string, ShortcutControl>();
    let shortcutCapture: {
        command: string;
        control: ShortcutControl;
        phase: 'starting' | 'recording' | 'saving';
        draft: string;
        requestId: number;
    } | undefined;
    const mac = /Mac/i.test(navigator.platform);
    const shortcutCodes = new Set<string>();
    const shortcutText = (key: string) => {
        const names: Record<string, string> = {
            ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: mac ? '⌘' : 'Win',
            Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[',
            BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
            Comma: ',', Period: '.', Slash: '/', Space: '空格',
            ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
        };
        return key.split('+').filter(Boolean).map((part) => {
            const code = part.replace(/^\[|\]$/g, '');
            return names[code] ?? code.replace(/^Key|^Digit/, '')
                .replace(/^Numpad/, 'Num ');
        }).join(' + ');
    };
    function stopShortcutCapture(notify = true) {
        const capture = shortcutCapture;
        if (!capture) return;
        shortcutCapture = undefined;
        const { control } = capture;
        control.input.value = shortcutText(control.savedKey);
        control.input.placeholder = '未设置';
        control.input.classList.remove('recording');
        control.button.textContent = '设置';
        control.button.setAttribute('aria-label', '设置快捷键');
        control.button.disabled = false;
        control.cancel.hidden = true;
        control.cancel.disabled = false;
        const field = fields.get(`shortcut:${capture.command}`);
        if (field) {
            field.dirty = false;
            field.status.textContent = '';
            field.status.classList.remove('error', 'warning');
        }
        if (notify) vscode.postMessage({
            type: 'shortcut-capture', active: false, requestId: ++nextId,
        });
    }
    // VS Code forwards unhandled webview keys to its command dispatcher.
    // Stop them before the window's bubbling listener, including keyup.
    document.addEventListener('keydown', (event) => {
        const capture = shortcutCapture;
        if (!capture) return;
        if (event.code === 'Escape' && !event.ctrlKey && !event.altKey &&
            !event.metaKey && !event.shiftKey) {
            event.preventDefault();
            event.stopImmediatePropagation();
            stopShortcutCapture();
            capture.control.button.focus();
            return;
        }
        if (event.target !== capture.control.input) return;
        event.stopImmediatePropagation();
        if (event.code === 'Tab' && !event.ctrlKey && !event.altKey &&
            !event.metaKey && !event.shiftKey) return;
        event.preventDefault();
        if (capture.phase !== 'recording' || event.repeat) return;
        const modifiers = [event.ctrlKey && 'ctrl', event.shiftKey && 'shift',
            event.altKey && 'alt', event.metaKey && 'meta'].filter(Boolean);
        const code = event.code === 'NumpadEnter' ? 'Enter' : event.code;
        const field = fields.get(`shortcut:${capture.command}`)!;
        capture.draft = '';
        capture.control.button.disabled = true;
        field.dirty = true;
        field.status.textContent = '';
        field.status.classList.remove('error', 'warning');
        if (/^(Control|Shift|Alt|Meta)(Left|Right)$/.test(code)) {
            capture.control.input.value = `${shortcutText(modifiers.join('+'))} + …`;
            return;
        }
        const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/.test(code);
        if (event.isComposing || event.getModifierState('AltGraph') ||
            (!functionKey && !shortcutCodes.has(code)) ||
            (!functionKey && !event.ctrlKey && !event.altKey && !event.metaKey)) {
            capture.control.input.value = '';
            field.status.textContent = '请使用带修饰键的组合，或 F1–F24。';
            field.status.classList.add('error');
            return;
        }
        capture.draft = [...modifiers, `[${code}]`].join('+');
        capture.control.input.value = shortcutText(capture.draft);
        capture.control.button.disabled = false;
    }, true);
    document.addEventListener('keyup', (event) => {
        const capture = shortcutCapture;
        if (!capture || event.target !== capture.control.input) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!capture.draft && capture.phase === 'recording')
            capture.control.input.value = '';
    }, true);
    window.addEventListener('blur', () => stopShortcutCapture());
    const get = (id: string) => {
        const element = document.getElementById(id);
        if (!element) throw new Error(`设置控件缺失：${id}`);
        return element;
    };
    const search = get('search') as HTMLInputElement;
    const scopeInput = get('scope') as HTMLSelectElement;
    const status = get('save-status');
    search.value = saved.search ?? '';
    scopeInput.value = scope;
    const labels: Record<string, string> = {
        display: '评测界面',
        local: '本地运行',
        import: '题目导入',
        languages: '语言与模板',
        browser: '浏览器与提交',
        logs: '日志',
    };
    const persist = () =>
        vscode.setState({
            section,
            scope,
            search: search.value,
            scroll: window.scrollY,
            expanded: [...expanded],
        });
    const filter = () => {
        const query = search.value.trim().toLowerCase();
        for (const panel of Array.from(
            document.querySelectorAll<HTMLElement>('[data-section]'),
        )) {
            const visible = query !== '' || panel.dataset.section === section;
            panel.hidden = !visible;
            let matches = 0;
            for (const row of Array.from(
                panel.querySelectorAll<HTMLElement>('[data-search]'),
            )) {
                row.hidden = !visible || row.dataset.applicable === 'false' ||
                    !row.dataset.search?.includes(query);
                if (!row.hidden) matches++;
            }
            if (query && !matches) panel.hidden = true;
        }
        for (const button of Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-tab]'),
        )) {
            button.setAttribute(
                'aria-selected',
                String(button.dataset.tab === section && !query),
            );
        }
        get('scope-row').hidden = (section === 'languages' || section === 'logs') && !query;
        persist();
    };
    for (const [id, label] of Object.entries(labels)) {
        const button = document.createElement('button');
        button.textContent = label;
        button.dataset.tab = id;
        button.type = 'button';
        button.setAttribute('role', 'tab');
        button.addEventListener('click', () => {
            stopShortcutCapture();
            section = id;
            search.value = '';
            filter();
        });
        get('tabs').append(button);
    }
    const send = (key: string, message: object) => {
        const requestId = ++nextId;
        pending.set(requestId, key);
        const field = fields.get(key);
        if (field) {
            field.dirty = false;
            field.status.textContent = '';
            field.status.classList.remove('error', 'warning');
        }
        status.textContent = '';
        status.classList.remove('error');
        vscode.postMessage({ ...message, requestId, scope });
        return requestId;
    };
    const isPending = (key: string) => [...pending.values()].includes(key);
    const compositionKeys: string[] = [];
    const refreshFileNameDependencies = () => {
        for (const key of compositionKeys) fields.get(key)?.refresh?.();
        filter();
    };
    const setValue = (key: string, value: SettingValue) => {
        const field = fields.get(key);
        if (!field || field.dirty || isPending(key)) return;
        if (
            field.input instanceof HTMLInputElement &&
            field.input.type === 'checkbox'
        )
            field.input.checked = Boolean(value);
        else field.input.value = key === 'setting:general.timeOut'
            ? String(Number.isFinite(Number(value)) && Number(value) >= 0
                ? Math.max(100, Number(value)) / 1000 : 3)
            : String(value);
        field.refresh?.();
    };
    const createField = (
        key: string,
        sentence: string,
        kind: string,
        options: Array<{ value: SettingValue; label: string }> | undefined,
        changed: (value: SettingValue) => void,
    ) => {
        const row = document.createElement('div');
        row.className = 'setting';
        const choices = options?.map((option) => option.label).join(' ') ?? '';
        row.dataset.search =
            `${key} ${sentence} ${choices}`.toLowerCase();
        const label = document.createElement('label');
        const text = document.createElement('span');
        text.textContent = sentence;
        label.append(text);
        const input = options
            ? document.createElement('select')
            : document.createElement('input');
        const isCheckbox = kind === 'boolean' && !options;
        const isTimeLimit = key === 'setting:general.timeOut';
        input.id = `field-${key}`;
        label.htmlFor = input.id;
        if (input instanceof HTMLInputElement) {
            input.type =
                kind === 'boolean'
                    ? 'checkbox'
                    : kind === 'number' && !isTimeLimit
                      ? 'number'
                      : 'text';
            if (kind === 'number' && !isTimeLimit) {
                input.min = '1';
                input.max = '2147483647';
                input.step = '1';
            }
            if (isTimeLimit) {
                input.inputMode = 'decimal';
                input.setAttribute('aria-label', '运行时限（秒）');
                input.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        input.blur();
                    }
                });
            }
        } else {
            for (const option of options ?? []) {
                const element = document.createElement('option');
                element.value = String(option.value);
                element.textContent = option.label;
                input.append(element);
            }
        }
        const controls = document.createElement('div');
        controls.className = 'controls';
        if (isCheckbox) {
            row.classList.add('setting-boolean');
            label.prepend(input);
        } else controls.append(input);
        const hint = document.createElement('small');
        const message = document.createElement('small');
        message.setAttribute('role', 'status');
        const field = { input, hint, status: message, dirty: false };
        fields.set(key, field);
        input.addEventListener('input', () => {
            field.dirty = true;
            message.textContent = '';
            message.classList.remove('error');
        });
        input.addEventListener(isTimeLimit ? 'blur' : 'change', () => {
            if (isTimeLimit && !field.dirty) return;
            let value: SettingValue;
            if (isTimeLimit) {
                const match = /^(\d*)(?:\.(\d*))?$/.exec(input.value.trim());
                const fraction = match?.[2] ?? '';
                const milliseconds = match && (match[1] || fraction)
                    ? Number(match[1] || '0') * 1000 +
                        Number((fraction + '000').slice(0, 3)) +
                        (/[1-9]/.test(fraction.slice(3)) ? 1 : 0)
                    : NaN;
                if (!Number.isSafeInteger(milliseconds) || milliseconds > 2147483647) {
                    message.textContent = '请输入有效秒数。';
                    message.classList.add('error');
                    return;
                }
                value = Math.max(100, milliseconds);
                input.value = String(value / 1000);
            } else if (input instanceof HTMLSelectElement && options) {
                const selected = options.find(
                    (option) => String(option.value) === input.value,
                );
                if (!selected) return;
                value = selected.value;
            } else {
                value =
                    input instanceof HTMLInputElement && input.type === 'checkbox'
                        ? input.checked
                        : kind === 'number'
                          ? Number(input.value)
                          : input.value;
            }
            changed(value);
        });
        row.append(label);
        if (!isCheckbox) row.append(controls);
        row.append(hint, message);
        return { row, label, controls, field };
    };
    const action = (title: string, clicked: () => void) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = title;
        button.addEventListener('click', clicked);
        return button;
    };
    const renderLanguageRuns = (language: SettingsSnapshot['languages'][number]) => {
        const options = document.querySelector<HTMLElement>(`[data-language="${language.id}"] .language-options`)!;
        const runs = language.runs ?? [];
        const activeIds = new Set(runs.map((run) => String(run.id)));
        for (const group of Array.from(options.querySelectorAll<HTMLElement>('.run-group'))) {
            if (activeIds.has(group.dataset.runId!)) continue;
            for (const key of fields.keys()) {
                if (key.startsWith(`language:${language.id}:run:${group.dataset.runId}:`)) fields.delete(key);
            }
            group.remove();
        }
        for (const run of runs) {
            let group = options.querySelector<HTMLElement>(`.run-group[data-run-id="${run.id}"]`);
            if (!group) {
                group = document.createElement('div');
                group.className = 'run-group';
                group.dataset.runId = String(run.id);
                for (const item of run.fields) {
                    const key = `language:${language.id}:run:${run.id}:${item.key}`;
                    const { row } = createField(key, item.label, 'string', undefined, (value) =>
                        send(key, { type: 'update-run', language: language.id, runId: run.id, field: item.key, value }));
                    group.append(row);
                }
                const remove = action('删除', () => send(`language:${language.id}:runs`, {
                    type: 'delete-run', language: language.id, runId: run.id,
                }));
                remove.className = 'delete-run';
                group.append(remove);
                options.insertBefore(group, options.querySelector('.add-run'));
            }
            group.querySelector<HTMLButtonElement>('.delete-run')!.disabled = runs.length === 1;
            for (const item of run.fields) setValue(`language:${language.id}:run:${run.id}:${item.key}`, item.value);
        }
        const card = options.closest<HTMLElement>('[data-language]')!;
        card.dataset.search = `${language.id} ${language.label} 模板 新增运行 ${language.fields.map((item) => item.label).join(' ')} ${runs.flatMap((run) => run.fields.map((item) => `${item.label} ${item.value}`)).join(' ')}`.toLowerCase();
        if (!options.querySelector('.add-run')) {
            const add = action('新增运行', () => send(`language:${language.id}:runs`, { type: 'add-run', language: language.id }));
            add.className = 'add-run';
            options.append(add);
        }
    };
    const createShortcut = (section: string, command: string, title: string) => {
        const row = document.createElement('div');
        row.className = 'setting shortcut-setting';
        row.dataset.search = `${title} ${command} shortcut keybinding`.toLowerCase();
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'text';
        input.readOnly = true;
        input.className = 'shortcut-key';
        input.id = `shortcut-${command}`;
        input.placeholder = '未设置';
        input.autocomplete = 'off';
        input.spellcheck = false;
        label.htmlFor = input.id;
        label.textContent = title;
        const controls = document.createElement('div');
        controls.className = 'controls';
        const fieldStatus = document.createElement('small');
        fieldStatus.setAttribute('role', 'status');
        const cancel = action('取消', () => stopShortcutCapture());
        cancel.hidden = true;
        const button = action('设置', () => {
            if (shortcutCapture?.command === command) {
                if (shortcutCapture.phase !== 'recording' || !shortcutCapture.draft) return;
                shortcutCapture.phase = 'saving';
                button.disabled = true;
                cancel.disabled = true;
                send(`shortcut:${command}`, {
                    type: 'shortcut', command, key: shortcutCapture.draft,
                });
                return;
            }
            stopShortcutCapture();
            const control = shortcutControls.get(command)!;
            const requestId = ++nextId;
            shortcutCapture = { command, control, phase: 'starting',
                draft: '', requestId };
            input.value = '';
            input.placeholder = '准备录入…';
            input.classList.add('recording');
            button.textContent = '完成';
            button.setAttribute('aria-label', '完成快捷键设置');
            button.disabled = true;
            cancel.hidden = false;
            fieldStatus.textContent = '';
            fieldStatus.classList.remove('error', 'warning');
            vscode.postMessage({ type: 'shortcut-capture', active: true, requestId });
        });
        button.setAttribute('aria-label', '设置快捷键');
        shortcutControls.set(command, { input, button, cancel, savedKey: '' });
        fields.set(`shortcut:${command}`, {
            input, hint: document.createElement('small'), status: fieldStatus, dirty: false,
        });
        controls.append(input, button, cancel);
        row.append(label, controls, fieldStatus);
        document.querySelector(`[data-section="${section}"]`)!.append(row);
    };
    const build = (data: SettingsSnapshot) => {
        for (const [id, label] of Object.entries(labels)) {
            const panel = document.createElement('section');
            panel.dataset.section = id;
            panel.setAttribute('aria-label', label);
            get('contents').append(panel);
        }
        const panel = (id: string) =>
            document.querySelector<HTMLElement>(`[data-section="${id}"]`)!;
        for (const shortcut of data.shortcuts ?? []) createShortcut(
            shortcut.command === 'cph.submitSolution' ? 'browser' : 'local', shortcut.command, `${shortcut.name ?? '运行'}快捷键`,
        );
        for (const setting of data.settings) {
            // Each case selector lives beside its OJ's filename composition.
            if (setting.indexCaseFor) continue;
            const key = `setting:${setting.key}`;
            const { row, controls, field } = createField(
                key,
                setting.key === 'general.timeOut'
                    ? '运行时限（秒）' : setting.description,
                setting.type,
                setting.options,
                (value) =>
                    send(key, {
                        type: 'setting',
                        key: setting.key,
                        value,
                    }),
            );
            row.dataset.search += ` ${setting.title.toLowerCase()}`;
            if (setting.fileNameParts) {
                row.classList.add('filename-setting');
                compositionKeys.push(key);
                field.input.hidden = true;
                controls.classList.add('filename-parts');
                controls.setAttribute('role', 'group');
                controls.setAttribute('aria-label', setting.description);
                const choices = setting.fileNameParts.map((part) => {
                    const label = document.createElement('label');
                    label.dataset.filenamePart = part;
                    const checkbox = document.createElement('input');
                    checkbox.type = 'checkbox';
                    checkbox.dataset.part = part;
                    const text = {
                        contest: '比赛编号', index: '题号', title: '题名',
                    }[part];
                    label.append(checkbox, document.createTextNode(text));
                    controls.append(label);
                    row.dataset.search += ` ${text}`;
                    checkbox.addEventListener('change', () => {
                        const selected = choices
                            .filter((choice) => choice.checkbox.checked)
                            .map((choice) => choice.part);
                        if (!selected.length) {
                            checkbox.checked = true;
                            return;
                        }
                        field.input.value = selected.join('-');
                        fields.get(key)?.refresh?.();
                        field.input.dispatchEvent(new Event('input'));
                        field.input.dispatchEvent(new Event('change'));
                        refreshFileNameDependencies();
                    });
                    return { part, checkbox };
                });
                const preview = document.createElement('output');
                preview.className = 'filename-preview';
                preview.setAttribute('aria-label', `${setting.description}示例`);
                const details = document.createElement('div');
                details.className = 'filename-details';
                details.append(preview);
                controls.append(details);
                const caseSetting = data.settings.find(
                    (item) => item.key === setting.indexCaseKey,
                );
                let caseRow: HTMLElement | undefined;
                if (caseSetting) {
                    const caseKey = `setting:${caseSetting.key}`;
                    const caseField = createField(
                        caseKey,
                        '题号字母',
                        caseSetting.type,
                        caseSetting.options,
                        (value) => send(caseKey, {
                            type: 'setting', key: caseSetting.key, value,
                        }),
                    );
                    caseRow = caseField.controls;
                    caseRow.classList.add('filename-case');
                    caseField.field.input.hidden = true;
                    caseField.controls.classList.add('case-options');
                    caseField.controls.setAttribute('role', 'group');
                    caseField.controls.setAttribute('aria-label', caseSetting.description);
                    const checks = (['upper', 'lower'] as const).map((value) => {
                        const label = document.createElement('label');
                        const checkbox = document.createElement('input');
                        checkbox.type = 'checkbox';
                        checkbox.dataset.case = value;
                        label.append(checkbox, document.createTextNode(value === 'upper' ? '大写' : '小写'));
                        caseField.controls.append(label);
                        checkbox.addEventListener('change', () => {
                            caseField.field.input.value = checkbox.checked ? value : 'preserve';
                            fields.get(caseKey)?.refresh?.();
                            caseField.field.input.dispatchEvent(new Event('input'));
                            caseField.field.input.dispatchEvent(new Event('change'));
                        });
                        return { value, checkbox };
                    });
                    fields.get(caseKey)!.refresh = () => {
                        for (const { value, checkbox } of checks)
                            checkbox.checked = caseField.field.input.value === value;
                    };
                    row.dataset.search += ' 题号字母 大写 小写';
                    details.append(caseRow);
                    row.insertBefore(caseField.field.hint, field.hint);
                    row.insertBefore(caseField.field.status, field.hint);
                }
                fields.get(key)!.refresh = () => {
                    const selected = field.input.value.split('-');
                    for (const { part, checkbox } of choices) {
                        checkbox.checked = selected.includes(part);
                        checkbox.disabled = checkbox.checked && selected.length === 1;
                    }
                    preview.textContent = Array.from(
                        field.input.querySelectorAll('option'),
                    ).find((option) => option.value === field.input.value)?.textContent ?? '';
                    preview.title = preview.textContent;
                    if (caseRow) caseRow.hidden = !selected.includes('index');
                };
            }
            if (setting.key === 'general.saveLocation')
                controls.append(
                    action('选择文件夹', () =>
                        send(key, {
                            type: 'choose-save-folder',
                            key: setting.key,
                        }),
                    ),
                );
            panel(setting.group).append(row);
        }
        const note = document.createElement('p');
        note.textContent = '新建题目使用：';
        panel('languages').append(note);
        for (const language of data.languages) {
            const card = document.createElement('div');
            card.className = 'language';
            card.dataset.language = language.id;
            card.dataset.search =
                `${language.id} ${language.label} template command args enabled 语言 模板 编译 解释器 运行 命令 参数`.toLowerCase();
            const heading = document.createElement('div');
            heading.className = 'language-header';
            const options = document.createElement('div');
            options.className = 'language-options';
            options.id = `language-options-${language.id}`;
            options.hidden = !expanded.has(language.id);
            const disclosure = action(language.label, () => {
                options.hidden = !options.hidden;
                disclosure.setAttribute('aria-expanded', String(!options.hidden));
                if (options.hidden) expanded.delete(language.id);
                else expanded.add(language.id);
                persist();
            });
            disclosure.className = 'language-disclosure';
            disclosure.setAttribute('aria-label', `${language.label} 设置`);
            disclosure.setAttribute('aria-controls', options.id);
            disclosure.setAttribute('aria-expanded', String(!options.hidden));
            const enabled = createField(
                `language:${language.id}:enabled`,
                language.label,
                'boolean',
                undefined,
                (value) =>
                    send(`language:${language.id}:enabled`, {
                        type: 'toggle',
                        language: language.id,
                        enabled: value,
                    }),
            );
            enabled.field.input.title = '新建题目时创建此语言源码';
            enabled.field.input.setAttribute(
                'aria-label',
                `新建题目时创建 ${language.label} 源码`,
            );
            enabled.label.replaceChildren(enabled.field.input);
            enabled.row.className = 'language-toggle';
            enabled.row.replaceChildren(enabled.label);
            disclosure.append(enabled.field.status);
            heading.append(enabled.row, disclosure);
            card.append(heading, options);
            fields.get(`language:${language.id}:enabled`)!.card = card;
            for (const item of [
                { key: 'template', label: '模板文件' },
                ...language.fields,
            ]) {
                const key = `language:${language.id}:${item.key}`;
                const { row, controls } = createField(
                    key,
                    item.label,
                    'string',
                    undefined,
                    (value) =>
                        send(key, {
                            type: 'update',
                            language: language.id,
                            field: item.key,
                            value,
                        }),
                );
                if (item.key === 'template')
                    controls.append(
                        action('选择文件', () =>
                            send(key, {
                                type: 'choose-template',
                                language: language.id,
                            }),
                        ),
                    );
                options.append(row);
            }
            panel('languages').append(card);
        }
        const logActions = document.createElement('div');
        logActions.className = 'settings-actions';
        logActions.dataset.search = '导出日志 日志 诊断 log logs diagnostics';
        logActions.append(action('导出日志', () => {
            stopShortcutCapture();
            send('action', { type: 'command', command: 'cph.extractLogs' });
        }));
        panel('logs').append(logActions);
    };
    const renderSnapshot = (data: SettingsSnapshot) => {
        if (!snapshot) build(data);
        snapshot = data;
        shortcutCodes.clear();
        for (const code of data.shortcutCodes ?? []) shortcutCodes.add(code);
        const workspaceOption = scopeInput.querySelector<HTMLOptionElement>(
            'option[value="workspace"]',
        );
        if (workspaceOption)
            workspaceOption.disabled = !data.workspaceAvailable;
        if (!data.workspaceAvailable) {
            scope = 'user';
            scopeInput.value = scope;
        }
        if (data.scope !== scope) return;
        for (const setting of data.settings) {
            const key = `setting:${setting.key}`;
            const field = fields.get(key)!;
            if (field.input instanceof HTMLSelectElement && setting.options) {
                for (const option of Array.from(field.input.querySelectorAll('option'))) {
                    option.textContent = setting.options.find(
                        (item) => String(item.value) === option.value,
                    )?.label ?? option.value;
                }
            }
            setValue(key, setting.value);
            field.refresh?.();
            field.hint.textContent = setting.overridden
                ? `工作区覆盖：${setting.key === 'general.timeOut'
                    ? `${Math.max(100, Number(setting.effective)) / 1000}s`
                    : setting.options?.find((option) => option.value === setting.effective)?.label ?? String(setting.effective)}`
                : '';
        }
        for (const shortcut of data.shortcuts ?? []) {
            if (!shortcutControls.has(shortcut.command)) createShortcut(
                shortcut.command === 'cph.submitSolution' ? 'browser' : 'local', shortcut.command, `${shortcut.name ?? '运行'}快捷键`,
            );
            const control = shortcutControls.get(shortcut.command)!;
            control.savedKey = shortcut.key;
            const row = control.input.closest<HTMLElement>('.setting');
            const label = row?.querySelector('label');
            const name = shortcut.name ?? (shortcut.command === 'cph.submitSolution' ? '提交' : '运行');
            if (label) label.textContent = `${name}快捷键`;
            if (row) row.dataset.search = `${name}快捷键 ${shortcut.command} shortcut keybinding`.toLowerCase();
            if (shortcutCapture?.command !== shortcut.command)
                control.input.value = shortcutText(shortcut.key);
        }
        for (const [command, control] of shortcutControls) {
            const active = data.shortcuts?.some((shortcut) => shortcut.command === command) ?? false;
            control.input.closest<HTMLElement>('.setting')!.dataset.applicable = String(active);
            if (!active && shortcutCapture?.command === command) stopShortcutCapture();
        }
        for (const language of data.languages) {
            const enabledKey = `language:${language.id}:enabled`;
            setValue(enabledKey, language.enabled);
            fields
                .get(enabledKey)
                ?.card?.classList.toggle('enabled', language.enabled);
            setValue(`language:${language.id}:template`, language.template);
            renderLanguageRuns(language);
            for (const item of language.fields) {
                setValue(`language:${language.id}:${item.key}`, item.value);
                const row = fields.get(`language:${language.id}:${item.key}`)?.input
                    .closest<HTMLElement>('.setting');
                const label = row?.querySelector('label span');
                if (label) label.textContent = item.label;
                if (row) row.dataset.search = `language:${language.id}:${item.key} ${item.label}`.toLowerCase();
            }
        }
        const cards = Array.from(
            document.querySelectorAll<HTMLElement>('[data-language]'),
        );
        if (
            cards.some(
                (card, index) =>
                    card.dataset.language !== data.languages[index].id,
            )
        ) {
            const focused = document.activeElement;
            const top = window.scrollY;
            for (const language of data.languages) {
                const card = fields.get(`language:${language.id}:enabled`)
                    ?.card;
                if (card) card.parentElement?.append(card);
            }
            if (focused instanceof HTMLElement)
                focused.focus({ preventScroll: true });
            window.scrollTo(0, top);
        }
        refreshFileNameDependencies();
    };
    window.addEventListener('message', (event) => {
        const data = event.data;
        if (data.type === 'select-section' && labels[data.section]) {
            stopShortcutCapture();
            section = data.section;
            search.value = '';
            filter();
        } else if (data.type === 'snapshot') {
            renderSnapshot(data.snapshot);
        } else if (data.type === 'shortcut-capture') {
            if (data.active === false) {
                if (data.requestId === undefined) stopShortcutCapture(false);
                else if (shortcutCapture && shortcutCapture.requestId === data.requestId) {
                    const key = `shortcut:${shortcutCapture.command}`;
                    stopShortcutCapture(false);
                    const field = fields.get(key);
                    if (field && data.error) {
                        field.status.textContent = data.error;
                        field.status.classList.add('error');
                    }
                }
            } else if (shortcutCapture?.phase === 'starting' &&
                data.requestId === shortcutCapture.requestId) {
                shortcutCapture.phase = 'recording';
                shortcutCapture.control.input.placeholder = '按下组合键';
                shortcutCapture.control.input.focus();
            }
        } else if (data.type === 'result') {
            const key = pending.get(data.requestId);
            pending.delete(data.requestId);
            const field = key ? fields.get(key) : undefined;
            const message = data.ok ? '' : `保存失败：${data.error}`;
            status.textContent = message;
            status.classList.toggle('error', !data.ok);
            if (shortcutCapture?.phase === 'saving' &&
                key === `shortcut:${shortcutCapture.command}` && !isPending(key)) {
                if (data.ok) stopShortcutCapture();
                else {
                    shortcutCapture.phase = 'recording';
                    shortcutCapture.control.button.disabled = false;
                    shortcutCapture.control.cancel.disabled = false;
                }
            }
            if (field && !isPending(key!)) {
                const warning = data.ok && typeof data.warning === 'string' ? data.warning : '';
                field.status.textContent = field.dirty
                    ? ''
                    : warning || message;
                field.status.classList.toggle('error', !data.ok && !field.dirty);
                field.status.classList.toggle('warning', Boolean(warning) && !field.dirty);
                // Checkbox groups use a hidden select; roll them back from the
                // returned snapshot just like native boolean checkboxes.
                if (!data.ok && !field.dirty)
                    field.dirty = !field.input.hidden && field.input.type !== 'checkbox';
            }
            if (data.snapshot) renderSnapshot(data.snapshot);
        } else if (data.type === 'error') {
            status.textContent = data.message;
            status.classList.add('error');
        }
    });
    scopeInput.addEventListener('change', () => {
        stopShortcutCapture();
        scope = scopeInput.value === 'workspace' ? 'workspace' : 'user';
        for (const [key, field] of fields) {
            if (key.startsWith('setting:')) field.dirty = false;
        }
        persist();
        vscode.postMessage({ type: 'scope', scope });
    });
    search.addEventListener('focus', () => stopShortcutCapture());
    search.addEventListener('input', filter);
    window.addEventListener('scroll', persist);
    vscode.postMessage({ type: 'ready', scope });
    filter();
    if (saved.scroll) window.scrollTo(0, saved.scroll);
}

export const settingsHtml = (nonce: string): string => `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
* { box-sizing:border-box; }
body { --settings-base:var(--vscode-editor-background,#1e1e1e); --settings-ink:var(--vscode-foreground,#ddd); --settings-border:var(--vscode-contrastBorder,color-mix(in srgb,var(--settings-base) 72%,var(--settings-ink))); --settings-surface:color-mix(in srgb,var(--settings-base) 96%,var(--settings-ink)); --settings-strip:color-mix(in srgb,var(--settings-base) 91%,var(--settings-ink)); margin:0; padding:18px; color:var(--settings-ink); background:var(--settings-base); font:13px var(--vscode-font-family,'Segoe UI',sans-serif); -webkit-user-select:text; user-select:text; }
main { max-width:900px; margin:auto; }
header { position:sticky; top:0; z-index:2; padding:12px; border:1px solid var(--settings-border); border-radius:6px; background:var(--settings-surface); }
.toolbar, #tabs, .controls { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
#tabs { margin:12px 0 0; padding-top:12px; border-top:1px solid var(--settings-border); } #search { flex:1; min-width:150px; }
button, input, select { font:inherit; }
button { cursor:pointer; user-select:none; white-space:nowrap; flex-shrink:0; color:var(--vscode-button-secondaryForeground,var(--settings-ink)); background:var(--vscode-button-secondaryBackground,var(--settings-strip)); border:1px solid var(--settings-border); border-radius:4px; padding:6px 10px; }
button:hover { background:var(--vscode-button-secondaryHoverBackground,var(--settings-strip)); border-color:var(--vscode-focusBorder,#007acc); }
button[aria-selected=true] { color:var(--vscode-button-foreground,#fff); background:var(--vscode-button-background,#007acc); border-color:var(--vscode-button-background,#007acc); }
button:disabled { opacity:.5; cursor:default; }
input:not([type=checkbox]),select { padding:6px 8px; color:var(--vscode-input-foreground,var(--settings-ink)); background:var(--vscode-input-background,var(--settings-base)); border:1px solid var(--vscode-input-border,var(--settings-border)); border-radius:4px; min-width:0; }
input[type=checkbox],select { user-select:none; }
input[type=checkbox] { appearance:none; display:inline-grid; place-content:center; flex-shrink:0; border:1px solid var(--vscode-checkbox-border,var(--vscode-foreground)); border-radius:3px; background:var(--vscode-checkbox-background,var(--vscode-input-background)); color:var(--vscode-checkbox-foreground,var(--vscode-button-foreground)); cursor:pointer; }
input[type=checkbox]:not(:disabled):hover { border-color:var(--vscode-focusBorder); }
input[type=checkbox]:checked { background:var(--vscode-button-background,#007acc); border-color:var(--vscode-button-background,#007acc); }
input[type=checkbox]:checked::before { content:''; width:8px; height:4px; border-left:2px solid var(--vscode-button-foreground,#fff); border-bottom:2px solid var(--vscode-button-foreground,#fff); transform:translateY(-1px) rotate(-45deg); }
input[type=checkbox]:disabled { opacity:.45; cursor:not-allowed; }
.controls { flex-wrap:nowrap; min-width:0; }
.setting>.controls { padding:10px 12px; }
.controls select { flex:1; width:100%; }
.setting.filename-setting { grid-template-columns:10em minmax(0,1fr); }
.filename-parts { display:grid; grid-template-columns:6em 4em 4em minmax(0,1fr); gap:8px 12px; }
.filename-parts label { display:flex; align-items:center; gap:6px; white-space:nowrap; }
.filename-parts>[data-filename-part=contest] { grid-column:1; }
.filename-parts>[data-filename-part=index] { grid-column:2; }
.filename-parts>[data-filename-part=title] { grid-column:3; }
.filename-parts input { margin:0; }
.filename-details { display:grid; grid-column:4; grid-template-columns:minmax(0,1fr) 9em; align-items:center; gap:12px; min-width:0; }
.filename-case { flex-shrink:0; }
.case-options { gap:12px; }
.case-options label { display:flex; align-items:center; gap:6px; white-space:nowrap; }
.case-options input { margin:0; }
.filename-preview { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--vscode-descriptionForeground); font-family:var(--vscode-editor-font-family,monospace); }
select, option { white-space:nowrap; overflow-wrap:normal; word-break:normal; }
select { max-width:100%; text-overflow:ellipsis; }
.controls input:not([type=checkbox]) { flex:1; } input[type=checkbox] { width:17px; height:17px; }
:focus-visible { outline:1px solid var(--vscode-focusBorder); outline-offset:2px; }
.setting { display:grid; grid-template-columns:max-content minmax(0,1fr); align-items:center; margin:12px 0; border:1px solid var(--settings-border); border-radius:6px; background:var(--settings-surface); }
.setting.controls { display:flex; flex-wrap:wrap; }
.setting>label { display:flex; align-items:center; align-self:stretch; padding:10px 12px; border-right:1px solid var(--settings-border); border-radius:5px 0 0 5px; background:var(--settings-strip); line-height:1.5; white-space:nowrap; font-weight:500; }
.setting>small { grid-column:1 / -1; margin-top:0; padding:0 12px 8px; }
.setting-boolean { grid-template-columns:minmax(0,1fr); }
.setting-boolean>label { display:flex; align-items:center; gap:8px; border:0; border-radius:5px; background:transparent; }
.setting-boolean input { flex-shrink:0; margin:0; }
small, p, #save-status { color:var(--vscode-descriptionForeground); line-height:1.5; }
small { display:block; margin-top:5px; } small:empty { display:none; }
.error { color:var(--vscode-errorForeground) !important; }
.warning { color:var(--vscode-editorWarning-foreground,#cca700) !important; }
.language { margin:12px 0; border:1px solid var(--settings-border); border-radius:6px; background:var(--settings-surface); }
.language.enabled { border-left:3px solid var(--vscode-testing-iconPassed,#73c991); }
.language-header { display:flex; align-items:center; gap:0; border-radius:5px; background:var(--settings-strip); }
.language-toggle { padding:12px; }
.language-toggle label { display:flex; align-items:center; gap:8px; }
.language-toggle input { flex-shrink:0; margin:0; }
.language-disclosure { display:flex; align-items:center; flex:1; min-width:0; gap:8px; padding:12px; border:0; border-left:1px solid var(--settings-border); border-radius:0 5px 5px 0; color:inherit; background:transparent; text-align:left; user-select:text; }
.language-disclosure:hover { background:var(--vscode-list-hoverBackground); }
.language-disclosure::after { content:''; flex-shrink:0; width:6px; height:6px; margin-left:auto; border-right:1px solid currentColor; border-bottom:1px solid currentColor; transform:rotate(-45deg); }
.language-disclosure[aria-expanded=true]::after { transform:rotate(45deg); }
.language-disclosure small { margin:0; }
.language-options { border-top:1px solid var(--settings-border); }
.language .setting { margin:10px; }
.run-group { margin:10px; border:1px solid var(--settings-border); border-radius:6px; }
.run-group .setting { margin:0; border:0; border-bottom:1px solid var(--settings-border); border-radius:0; }
.run-group .delete-run, .add-run { margin:10px; }
.shortcut-setting .controls { flex-wrap:wrap; }
.shortcut-setting .shortcut-key { flex:1 1 130px; min-width:90px; cursor:text; font-family:var(--vscode-editor-font-family,monospace); }
.shortcut-key.recording { border-color:var(--vscode-focusBorder,#007acc); box-shadow:inset 0 0 0 1px var(--vscode-focusBorder,#007acc); }
.settings-actions { display:flex; margin:12px 0; padding:12px; border:1px solid var(--settings-border); border-radius:6px; background:var(--settings-surface); }
#save-status { margin-top:8px; } #save-status:empty { display:none; } [hidden] { display:none !important; }
#scope-row { display:flex; align-items:center; flex:0 1 280px; gap:8px; min-width:220px; max-width:100%; }
#scope-row>label { white-space:nowrap; flex-shrink:0; }
#scope { flex:1; }
@media(max-width:760px) { .filename-parts {grid-template-columns:6em 4em minmax(4em,1fr);} .filename-details {grid-column:1 / -1;} }
@media(max-width:600px) { .setting:not(.setting-boolean) {grid-template-columns:minmax(0,1fr);} .setting:not(.setting-boolean)>label {border-right:0;border-bottom:1px solid var(--settings-border);border-radius:5px 5px 0 0;} }
@media(max-width:500px) { body {padding:10px;} }
</style></head><body><main>
<header><div class="toolbar"><input id="search" type="search" placeholder="搜索设置" aria-label="搜索设置">
<div id="scope-row"><label for="scope">保存到：</label>
<select id="scope"><option value="user">用户（当前 Profile）</option><option value="workspace">当前工作区</option></select></div></div>
<nav id="tabs" role="tablist" aria-label="设置分组"></nav>
<div id="save-status" role="status" aria-live="polite"></div></header>
<div id="contents"></div></main>
<script nonce="${nonce}">(${settingsPage.toString()})();</script>
</body></html>`;
