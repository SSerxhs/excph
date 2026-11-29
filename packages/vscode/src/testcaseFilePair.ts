export type TestcaseFileRole = 'input' | 'output';

const roles = new Map<string, TestcaseFileRole>([
    ['in', 'input'],
    ['input', 'input'],
    ['i', 'input'],
    ['out', 'output'],
    ['output', 'output'],
    ['ans', 'output'],
    ['answer', 'output'],
    ['o', 'output'],
]);

export const classifyTestcaseFile = (
    name: string,
): { key: string; role: TestcaseFileRole } | undefined => {
    const normalized = name.replace(/\\/g, '/');
    const separator = normalized.lastIndexOf('/');
    const directory = normalized.slice(0, separator + 1);
    const base = normalized.slice(separator + 1);
    const extension = /\.([^.]+)$/.exec(base);
    const stem =
        extension && !/^\d+$/.test(extension[1])
            ? base.slice(0, extension.index)
            : base;
    const extensionRole = extension && roles.get(extension[1].toLowerCase());
    if (extensionRole)
        return { key: `${directory}${stem || '1'}`, role: extensionRole };

    // Digits and separators delimit role names; ordinary i/o word prefixes do not.
    const markers =
        /(^|[^a-z])(input|in|i|output|out|answer|ans|o)(?=$|[^a-z])/gi;
    let role: TestcaseFileRole | undefined;
    let ambiguous = false;
    const key = stem
        .replace(markers, (_match, boundary: string, token: string) => {
            const detected = roles.get(token.toLowerCase())!;
            if (role && role !== detected) ambiguous = true;
            role = detected;
            return boundary;
        })
        .replace(/^[-_. ]+|[-_. ]+$/g, '')
        .replace(/([-_. ])\1+/g, '$1');
    if (!role || ambiguous) return undefined;
    return { key: `${directory}${key || '1'}`, role };
};

export const resolveTestcaseFilePair = (
    names: readonly string[],
): { inputIndex: number; outputIndex: number } => {
    if (names.length !== 2) throw new Error('请选择两个测试数据文件。');
    const first = classifyTestcaseFile(names[0]);
    const second = classifyTestcaseFile(names[1]);
    if (!first && !second) throw new Error('无法识别输入和输出文件。');
    if (first && second && first.role === second.role)
        throw new Error(
            `两个文件都被识别为${first.role === 'input' ? '输入' : '输出'}。`,
        );
    const inputIndex = first
        ? first.role === 'input'
            ? 0
            : 1
        : second!.role === 'input'
          ? 1
          : 0;
    return { inputIndex, outputIndex: 1 - inputIndex };
};
