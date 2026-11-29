import fs from 'fs';

export type TemplateDiagnostic = {
    location: string | null;
    status: 'unconfigured' | 'ready' | 'empty' | 'unavailable';
    bytes?: number;
    characters?: number;
    errorCode?: string;
};

export const normalizeTemplateLocation = (value: unknown): string | null => {
    const pref = String(value ?? '').trim();
    if (pref === '') return null;
    if (
        pref.length >= 2 &&
        ((pref.startsWith('"') && pref.endsWith('"')) ||
            (pref.startsWith("'") && pref.endsWith("'")))
    ) return pref.slice(1, -1).trim() || null;
    return pref;
};

export const readSourceTemplate = (value: unknown): {
    contents: string;
    diagnostic: TemplateDiagnostic;
} => {
    const location = normalizeTemplateLocation(value);
    if (location === null)
        return { contents: '', diagnostic: { location, status: 'unconfigured' } };
    try {
        const buffer = fs.readFileSync(location);
        const contents = buffer.toString('utf8');
        return {
            contents,
            diagnostic: {
                location,
                status: contents.trim() ? 'ready' : 'empty',
                bytes: buffer.length,
                characters: contents.length,
            },
        };
    } catch (error) {
        return {
            contents: '',
            diagnostic: {
                location,
                status: 'unavailable',
                errorCode: (error as NodeJS.ErrnoException).code ?? 'unknown',
            },
        };
    }
};

type TemplateImportDiagnostic = {
    timestamp: string;
    language: string;
    srcPath: string;
    sourceExisted: boolean;
    template: TemplateDiagnostic;
    result: 'pending' | 'failed' | 'imported';
    editorCharacters?: number;
};

let lastImport: TemplateImportDiagnostic | undefined;

export const recordTemplateImport = (diagnostic: TemplateImportDiagnostic): void => {
    lastImport = diagnostic;
};

export const getLastTemplateImport = (): TemplateImportDiagnostic | undefined =>
    lastImport;
