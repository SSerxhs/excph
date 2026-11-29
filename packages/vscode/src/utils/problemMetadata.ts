import { createCphProblemMetadata } from '@cph/protocol';
import type { Problem } from '../types';

export const enrichProblemMetadata = (
    problem: Problem,
    parser = 'competitive-companion',
): Problem => {
    problem.cph ??= createCphProblemMetadata(problem.url, parser) ?? undefined;
    return problem;
};
