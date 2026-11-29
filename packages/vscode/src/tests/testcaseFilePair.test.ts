import {
    classifyTestcaseFile,
    resolveTestcaseFilePair,
} from '../testcaseFilePair';

describe('Testcase filename roles', () => {
    test.each(['in', 'input', 'i'])('recognizes input alias %s', (alias) => {
        expect(classifyTestcaseFile(alias)).toEqual({
            key: '1',
            role: 'input',
        });
        expect(classifyTestcaseFile(`Case.${alias.toUpperCase()}`)).toEqual({
            key: 'Case',
            role: 'input',
        });
    });

    test.each(['out', 'output', 'ans', 'answer', 'o'])(
        'recognizes output alias %s',
        (alias) => {
            expect(classifyTestcaseFile(alias)).toEqual({
                key: '1',
                role: 'output',
            });
            expect(classifyTestcaseFile(`Case.${alias.toUpperCase()}`)).toEqual(
                { key: 'Case', role: 'output' },
            );
        },
    );

    test.each([
        ['input1.txt', '1', 'input'],
        ['output1.txt', '1', 'output'],
        ['i_2.txt', '2', 'input'],
        ['sample_input.txt', 'sample', 'input'],
        ['case_input_1.txt', 'case_1', 'input'],
        ['Case-Answer-12.dat', 'Case-12', 'output'],
        ['3IN.dat', '3', 'input'],
        ['input.12', '12', 'input'],
        ['sample+input+1.txt', 'sample++1', 'input'],
        ['cases\\2.I', 'cases/2', 'input'],
        ['cases/2.O', 'cases/2', 'output'],
    ])('classifies %s with a stable key', (name, key, role) => {
        expect(classifyTestcaseFile(name)).toEqual({ key, role });
    });

    test.each([
        'integer.txt',
        'outside.txt',
        'inputdata.txt',
        'orange.txt',
        'solution.txt',
        '1.constructor',
        '1.__proto__',
        'input_output.txt',
    ])('leaves %s unclassified', (name) => {
        expect(classifyTestcaseFile(name)).toBeUndefined();
    });
});

describe('Explicit testcase file pair', () => {
    test.each([
        [['input1.txt', 'different.ans'], 0],
        [['different.O', 'case.I'], 1],
        [['data.txt', 'input.txt'], 1],
        [['data.txt', 'output.txt'], 0],
        [['input.txt', 'data.txt'], 0],
        [['output.txt', 'data.txt'], 1],
    ] as [string[], number][])(
        'orders %j by recognized role',
        (names, inputIndex) => {
            expect(resolveTestcaseFilePair(names)).toEqual({
                inputIndex,
                outputIndex: 1 - inputIndex,
            });
        },
    );

    test('rejects two unrecognized files', () => {
        expect(() => resolveTestcaseFilePair(['a.txt', 'b.txt'])).toThrow(
            '无法识别输入和输出文件',
        );
    });

    test.each([
        [['1.in', '2.input'], '输入'],
        [['1.out', '2.answer'], '输出'],
    ] as [string[], string][])(
        'rejects two files with the same role',
        (names, role) => {
            expect(() => resolveTestcaseFilePair(names)).toThrow(
                `两个文件都被识别为${role}`,
            );
        },
    );

    test.each(
        [[], ['1.in'], ['1.in', '1.out', '2.in']].map((names) => ({ names })),
    )('requires exactly two files: $names', ({ names }) => {
        expect(() => resolveTestcaseFilePair(names)).toThrow(
            '请选择两个测试数据文件',
        );
    });
});
