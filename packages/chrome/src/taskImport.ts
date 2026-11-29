import type { ParsedTask } from '@cph/protocol';

export type TaskImportResult = {
    ok: boolean;
    taskName?: string;
    error?: string;
};

export const localServiceErrorMessage = (code: unknown): string | undefined => {
    switch (code) {
        case 'activate_target_vscode_window':
            return '请先激活要接收题目的 VS Code 窗口，再回到浏览器重试。';
        case 'open_a_folder_in_target_window':
            return '请先在目标 VS Code 窗口中打开文件夹。';
        case 'batch_owner_closed':
            return '本批次所属的 VS Code 窗口已关闭，余下题目没有转发到其他窗口。请重新发起导入。';
        case 'no_vscode_windows':
            return '没有可用的 VS Code 窗口，请先打开已启用 exCPH 的窗口。';
        default:
            return undefined;
    }
};

export const importParsedTask = async (
    task: ParsedTask,
    fetcher: typeof fetch = fetch,
    endpoint = 'http://127.0.0.1:27121/',
): Promise<TaskImportResult> => {
    try {
        const response = await fetcher(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(task),
        });
        if (!response.ok) {
            const body: unknown = response.headers
                .get('content-type')
                ?.includes('application/json')
                ? await response.json()
                : undefined;
            const code =
                body && typeof body === 'object' && 'error' in body
                    ? body.error
                    : undefined;
            return {
                ok: false,
                error:
                    localServiceErrorMessage(code) ??
                    `VS Code 拒绝了题目导入请求（状态码 ${response.status}）。`,
            };
        }
        return { ok: true, taskName: task.name };
    } catch {
        return {
            ok: false,
            error: '无法发送题目，请确认 VS Code 中的 exCPH 插件已经启动。',
        };
    }
};
