// Windows status meanings: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-erref/596a1078-e883-4972-9bbc-49e60bebca55
// 0xC0000409 covers fast-fail reasons beyond stack buffer overruns:
// https://learn.microsoft.com/en-us/cpp/intrinsics/fastfail
export const describeProcessExit = (
    code: number | null,
    platform: NodeJS.Platform = process.platform,
): string | undefined => {
    if (platform !== 'win32' || code === null) return undefined;
    switch (code >>> 0) {
        case 0xc0000005:
            return '内存访问冲突（访问了无效或无权限的地址）';
        case 0xc000001d:
            return '非法指令';
        case 0xc0000094:
            return '整数除零';
        case 0xc00000fd:
            return '栈溢出（栈空间耗尽）';
        case 0xc0000409:
            return '进程快速失败';
        default:
            return undefined;
    }
};
