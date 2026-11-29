import type { ParsedTask } from '@cph/protocol';

export type ParsedTest = ParsedTask['tests'][number];

export type { ParsedTask } from '@cph/protocol';

export type ProblemParser = {
    id: string;
    matches(url: URL): boolean;
    parse(document: Document, url: URL): ParsedTask;
};
