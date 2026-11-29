import fs from 'fs';
import path from 'path';
import { normalizeLocalTimeLimit } from '../localTimeLimit';
import {
    fileNameSettings, problemIndexCaseSettings,
    type FileNamePart, type FileNameSite,
} from '../fileName';

export type SettingValue = string | number | boolean;
export type SettingsScope = 'user' | 'workspace';
export type SettingDefinition = {
    key: string;
    title: string;
    description: string;
    group: 'display' | 'local' | 'import' | 'browser';
    type: 'string' | 'number' | 'boolean';
    defaultValue: SettingValue;
    options?: Array<{ value: SettingValue; label: string }>;
    fileNameParts?: FileNamePart[];
    indexCaseKey?: string;
    indexCaseFor?: FileNameSite;
};
const importKeys = new Set([
    'general.saveLocation',
    ...Object.values(fileNameSettings),
    ...Object.values(problemIndexCaseSettings),
]);
const displayKeys = new Set([
    'general.outputLayout',
]);
const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('exCPH 设置定义无效。');
    return value as Record<string, unknown>;
};

/** Read the shipped manifest, so the custom page and settings.json stay in sync. */
export const readSettingsCatalog = (
    extensionPath: string,
): SettingDefinition[] => {
    const manifest = record(
        JSON.parse(
            fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8'),
        ),
    );
    const translations = record(
        JSON.parse(
            fs.readFileSync(
                path.join(extensionPath, 'package.nls.zh-cn.json'),
                'utf8',
            ),
        ),
    );
    const localize = (value: unknown): string => {
        if (typeof value !== 'string') return '';
        const match = value.match(/^%(.+)%$/);
        return match && typeof translations[match[1]] === 'string'
            ? (translations[match[1]] as string)
            : value;
    };
    const configuration = record(record(manifest.contributes).configuration);
    return Object.entries(record(configuration.properties)).filter(
        ([key, raw]) => !key.startsWith('excph.shortcuts.') && !record(raw).deprecationMessage,
    ).map(
        ([fullKey, raw]) => {
            if (!fullKey.startsWith('excph.'))
                throw new Error(`未知的设置项： ${fullKey}`);
            const property = record(raw);
            if (
                property.type !== 'string' &&
                property.type !== 'number' &&
                property.type !== 'boolean'
            )
                throw new Error(`不支持的设置类型： ${fullKey}`);
            if (typeof property.default !== property.type)
                throw new Error(`设置默认值无效： ${fullKey}`);
            const key = fullKey.slice('excph.'.length);
            const site = Object.entries(fileNameSettings).find(
                ([, settingKey]) => settingKey === key,
            )?.[0] as FileNameSite | undefined;
            const indexCaseFor = Object.entries(problemIndexCaseSettings).find(
                ([, settingKey]) => settingKey === key,
            )?.[0] as FileNameSite | undefined;
            const labels = Array.isArray(property.enumItemLabels)
                ? property.enumItemLabels
                : [];
            const options = Array.isArray(property.enum)
                ? property.enum.map((value, index) => {
                      if (typeof value !== property.type)
                          throw new Error(`设置选项无效： ${fullKey}`);
                      const layoutLabel = {
                          sideBySide: '左右并排',
                          stacked: '上下排列',
                      }[String(value)];
                      return {
                          value: value as SettingValue,
                          label:
                              localize(labels[index]) ||
                              layoutLabel ||
                              String(value),
                      };
                  })
                : undefined;
            return {
                key,
                title: localize(property.title) || key,
                description: localize(property.description),
                group: key.startsWith('submission.')
                    ? 'browser'
                    : importKeys.has(key)
                      ? 'import'
                      : displayKeys.has(key)
                        ? 'display'
                        : 'local',
                type: property.type,
                defaultValue: property.default as SettingValue,
                options,
                fileNameParts: site
                    ? site === 'codeforces' || site === 'atcoder'
                        ? ['contest', 'index', 'title']
                        : ['index', 'title']
                    : undefined,
                indexCaseKey: site ? problemIndexCaseSettings[site] : undefined,
                indexCaseFor,
            };
        },
    );
};

export const validateSetting = (
    definition: SettingDefinition,
    value: unknown,
): SettingValue => {
    if (typeof value !== definition.type) throw new Error('设置值类型不正确。');
    if (definition.key === 'general.timeOut') {
        const milliseconds = normalizeLocalTimeLimit(value);
        if (milliseconds === undefined)
            throw new Error('请输入有效的运行时限（秒）。');
        return milliseconds;
    }
    if (definition.key === 'run.firstName' || definition.key === 'run.secondName') {
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 40 || /[\u0000-\u001f\u007f]/.test(value))
            throw new Error('运行名称须为 1 至 40 个字符，不能含换行。');
        return value.trim();
    }
    if (
        typeof value === 'number' &&
        (!Number.isFinite(value) ||
            !Number.isInteger(value) ||
            value < 1 ||
            value > 2147483647)
    )
        throw new Error('超时必须为 1 至 2147483647 之间的整数毫秒。');
    if (
        definition.options &&
        !definition.options.some((option) => option.value === value)
    )
        throw new Error('请选择列表中的有效选项。');
    if (definition.key === 'general.wordRegex') {
        try {
            new RegExp(String(value), 'gu');
        } catch {
            throw new Error('文件名单词匹配规则不是有效的正则表达式。');
        }
    }
    if (definition.key === 'general.saveLocation' && value !== '') {
        if (typeof value !== 'string' || !path.isAbsolute(value))
            throw new Error(
                '保存位置必须为空，或是一个已存在文件夹的绝对路径。',
            );
        try {
            if (!fs.statSync(value).isDirectory())
                throw new Error('Not a directory');
        } catch {
            throw new Error('保存位置不是一个可访问的文件夹。');
        }
    }
    return value as SettingValue;
};

export type SettingsSnapshot = {
    scope: SettingsScope;
    workspaceAvailable: boolean;
    shortcuts?: Array<{ command: string; key: string; name?: string }>;
    shortcutCodes?: string[];
    settings: Array<
        SettingDefinition & {
            value: SettingValue;
            effective: SettingValue;
            overridden: boolean;
            explicit: boolean;
        }
    >;
    languages: Array<{
        id: string;
        label: string;
        enabled: boolean;
        template: string;
        fields: Array<{ key: string; label: string; value: string }>;
        runs?: Array<{ id: number; fields: Array<{ key: string; label: string; value: string }> }>;
    }>;
};
