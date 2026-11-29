import { describeProcessExit } from '../utils/exitStatus';

test.each([
    [0xc0000005, '内存访问冲突'],
    [0xc000001d, '非法指令'],
    [0xc0000094, '整数除零'],
    [0xc00000fd, '栈溢出'],
    [0xc0000409, '进程快速失败'],
])('recognizes Windows status %s in either signed representation', (code, text) => {
    expect(describeProcessExit(code as number, 'win32')).toContain(text);
    expect(describeProcessExit((code as number) | 0, 'win32')).toContain(text);
});

test('unknown and ordinary exit codes are preserved without inventing a cause', () => {
    for (const code of [null, 0, 1, 42, 125, 256, 259, -1, 0xc1234567])
        expect(describeProcessExit(code, 'win32')).toBeUndefined();
    expect(describeProcessExit(0xc0000005, 'linux')).toBeUndefined();
    expect(describeProcessExit(0xc0000005, 'darwin')).toBeUndefined();
});

test('fast-fail status does not claim a definite stack overflow', () => {
    const text = describeProcessExit(0xc0000409, 'win32');
    expect(text).toBe('进程快速失败');
    expect(text).not.toContain('栈溢出');
});
