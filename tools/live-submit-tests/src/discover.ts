import fs from 'fs';
import path from 'path';

export type OjCatalogEntry = {
    id: string;
    enabled: boolean;
    languages: string[];
    verdictSources: string[];
    verdictAliases: Record<string, string[]>;
    notes?: string;
};

export type OjCatalog = {
    schemaVersion: 1;
    ojs: OjCatalogEntry[];
};

const VERDICT_TERMS = [
    'Accepted',
    'Wrong Answer',
    'Compilation Error',
    'Time Limit Exceeded',
    'Runtime Error',
    'Memory Limit Exceeded',
    'Presentation Error',
    'Idleness Limit Exceeded',
    'Non-zero Exit',
    'Floating Point Error',
    'Unknown Error',
];

type DiscoveryResult = {
    oj: string;
    source: string;
    verdicts: string[];
    error?: string;
};

export const discoverVerdicts = async (
    catalogPath: string,
): Promise<DiscoveryResult[]> => {
    const catalog = JSON.parse(
        fs.readFileSync(path.resolve(catalogPath), 'utf8'),
    ) as OjCatalog;
    const tasks: Array<Promise<DiscoveryResult>> = [];
    for (const oj of catalog.ojs) {
        if (oj.verdictSources.length === 0) {
            tasks.push(
                Promise.resolve({
                    oj: oj.id,
                    source: '',
                    verdicts: unique(Object.values(oj.verdictAliases).flat()),
                    error: 'No public verdict source is configured.',
                }),
            );
            continue;
        }
        for (const source of oj.verdictSources) {
            tasks.push(
                (async (): Promise<DiscoveryResult> => {
                    try {
                        const response = await fetch(source, {
                            headers: {
                                'user-agent':
                                    'exCPH-live-submit-verdict-discovery/0.1',
                            },
                            redirect: 'follow',
                            signal: AbortSignal.timeout(10_000),
                        });
                        if (!response.ok)
                            throw new Error(`HTTP ${response.status}`);
                        const text = await response.text();
                        const verdicts = VERDICT_TERMS.filter((term) =>
                            text.toLowerCase().includes(term.toLowerCase()),
                        );
                        return {
                            oj: oj.id,
                            source,
                            verdicts: unique([
                                ...verdicts,
                                ...Object.values(oj.verdictAliases).flat(),
                            ]),
                        };
                    } catch (error) {
                        return {
                            oj: oj.id,
                            source,
                            verdicts: unique(
                                Object.values(oj.verdictAliases).flat(),
                            ),
                            error:
                                error instanceof Error
                                    ? error.message
                                    : String(error),
                        };
                    }
                })(),
            );
        }
    }
    return Promise.all(tasks);
};

const unique = (values: string[]): string[] => [...new Set(values)];
