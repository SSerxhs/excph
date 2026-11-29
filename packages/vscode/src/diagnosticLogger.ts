import { inspect } from 'util';
import { isDiagnosticTestMode, sanitizeDiagnosticText, sanitizeDiagnosticValue } from './diagnosticPrivacy';

const MAX_LOG_LENGTH = 256 * 1024;

export const initializeDiagnosticLogger = (): void => {
    globalThis.storedLogs = '';
    const write = (level: 'warn' | 'error', args: unknown[]): void => {
        const testMode = isDiagnosticTestMode();
        let text: string;
        try {
            text = args.map(arg => testMode
                ? typeof arg === 'string' ? arg : inspect(arg, { depth: null, colors: false, maxStringLength: null, maxArrayLength: null })
                : typeof arg === 'string' ? sanitizeDiagnosticText(arg)
                : JSON.stringify(sanitizeDiagnosticValue(arg))).join(' ');
        } catch {
            text = '无法序列化诊断信息。';
        }
        text = text.slice(0, MAX_LOG_LENGTH);
        if (testMode) console[level](...args);
        else console[level](text);
        globalThis.storedLogs = (globalThis.storedLogs + `${new Date().toISOString()} ${level}: ${text}\n`).slice(-MAX_LOG_LENGTH);
    };
    const quiet = () => {};
    globalThis.logger = {
        log: quiet,
        info: quiet,
        debug: quiet,
        warn: (...args: unknown[]) => write('warn', args),
        error: (...args: unknown[]) => write('error', args),
    };
};
