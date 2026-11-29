import { TestCase, Problem, Case } from './types';
import { runBuiltinChecker } from './builtinCheckers';
/**
 * Judge whether the testcase stdout is correct
 *
 * @param testCase a single testcase
 * @param stdout stdout of a testcase run
 */
export const isResultCorrect = (testCase: TestCase, stdout: string): boolean =>
    runBuiltinChecker('trimcmp', testCase.output, stdout).pass;

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const getBlankCase = (_problem: Problem): Case => {
    const id = Date.now();
    return {
        id,
        result: null,
        testcase: {
            input: '',
            output: '',
            id,
        },
    };
};
