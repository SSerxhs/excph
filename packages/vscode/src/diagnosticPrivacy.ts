import os from 'os';
import * as vscode from 'vscode';
import { IS_TEST_STAGE } from './releaseStage';

export const isDiagnosticTestMode = (): boolean => IS_TEST_STAGE;

const PRIVATE_FIELDS = 'sourceCode|source|input|stdin|expected|expectedOutput|actual|output|stdout|stderr|stderror|token|accessToken|access_token|refreshToken|refresh_token|cookie|set-cookie|authorization|password|passwd|pwd|secret|clientSecret|client_secret|apiKey|api_key|args|arguments|commandLine|env';
const PRIVATE_FIELD = new RegExp(`^(?:${PRIVATE_FIELDS})$`, 'i');
const PRIVATE_JSON_FIELD = new RegExp(`"(${PRIVATE_FIELDS})"\\s*:\\s*`, 'gi');

// Skip a complete JSON value, including arrays and nested objects. Legacy log
// lines may contain a timestamp before the JSON and cannot be parsed wholesale.
const valueEnd = (text: string, start: number): number => {
    let quoted = false;
    let escaped = false;
    let depth = 0;
    for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') {
                quoted = false;
                if (depth === 0) return index + 1;
            }
        } else if (char === '"') quoted = true;
        else if (char === '[' || char === '{') depth++;
        else if (char === ']' || char === '}') {
            if (depth === 0) return index;
            if (--depth === 0) return index + 1;
        } else if (depth === 0 && /[,\r\n]/.test(char)) return index;
    }
    return text.length;
};

export const sanitizeDiagnosticText = (value: string): string => {
    const fields = new RegExp(PRIVATE_JSON_FIELD.source, 'gi');
    let result = '';
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = fields.exec(value))) {
        if (match.index > 0 && value[match.index - 1] === '\\') continue;
        result += value.slice(cursor, match.index) + `"${match[1]}":"<redacted>"`;
        cursor = valueEnd(value, fields.lastIndex);
        fields.lastIndex = cursor;
    }
    result += value.slice(cursor);
    result = result
        .replace(/([?&](?:token|code|key|auth|password|secret)=)[^&\s]+/gi, '$1<redacted>')
        .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>');
    const paths = [os.homedir(), ...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath)]
        .filter(Boolean).sort((left, right) => right.length - left.length);
    for (const privatePath of paths) {
        for (const spelling of [privatePath.replace(/\\/g, '\\\\'), privatePath, privatePath.replace(/\\/g, '/')])
            result = result.split(spelling).join('<private-path>');
    }
    return result
        .replace(/<private-path>(?:[\\/]+[^\r\n"'<>|?*]+)?/g, '<private-path>')
        .replace(/\b[A-Za-z]:[\\/]+[^\r\n"'<>|?*]+/g, '<path>')
        .replace(/\\\\[^\\\s]+\\[^\r\n"'<>|?*]+/g, '<network-path>')
        .replace(/(^|[\s"'(=])\/(?:Users|home)\/[^\s"'<>]+/g, '$1<private-path>');
};

export const sanitizeDiagnosticValue = (value: unknown): unknown => {
    const seen = new WeakSet<object>();
    const visit = (item: unknown, depth: number): unknown => {
        if (typeof item === 'string') return sanitizeDiagnosticText(item);
        if (!item || typeof item !== 'object') return item;
        if (seen.has(item)) return '<circular>';
        if (depth > 20) return '<truncated>';
        seen.add(item);
        if (item instanceof Error) return { name: item.name, message: sanitizeDiagnosticText(item.message) };
        if (Array.isArray(item)) return item.slice(0, 1000).map(entry => visit(entry, depth + 1));
        const result: Record<string, unknown> = {};
        for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item)).slice(0, 1000)) {
            result[key] = PRIVATE_FIELD.test(key) ? '<redacted>' : 'value' in descriptor
                ? visit(descriptor.value, depth + 1) : '<accessor>';
        }
        return result;
    };
    return visit(value, 0);
};
