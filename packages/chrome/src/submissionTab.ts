export type SubmissionTab = {
    id?: number;
    status?: string;
};

type BrowserWindow = {
    id?: number;
    focused?: boolean;
    tabs?: SubmissionTab[];
};

export type SubmissionTabBrowser = {
    getNormalWindows(): Promise<BrowserWindow[]>;
    createWindow(options: {
        url: string;
        focused: boolean;
        type: 'normal';
    }): Promise<BrowserWindow | undefined>;
    createTab(options: {
        active: boolean;
        url: string;
        windowId: number;
    }): Promise<SubmissionTab>;
    queryTabs(options: { windowId: number }): Promise<SubmissionTab[]>;
};

const WINDOW_TAB_QUERY_ATTEMPTS = 10;
const WINDOW_TAB_QUERY_DELAY_MS = 100;

export const AUTOMATIC_SUBMISSION_TAB_ACTIVE = false;

export const createSubmissionTab = async (
    browser: SubmissionTabBrowser,
    url: string,
    active: boolean,
): Promise<SubmissionTab> => {
    let windows: BrowserWindow[];
    try {
        windows = await browser.getNormalWindows();
    } catch (error) {
        throw new Error(`window_list_failed: ${errorMessage(error)}`);
    }
    const target =
        windows.find(
            (candidate) =>
                candidate.focused && typeof candidate.id === 'number',
        ) ??
        [...windows]
            .reverse()
            .find((candidate) => typeof candidate.id === 'number');
    if (typeof target?.id === 'number') {
        try {
            return await browser.createTab({
                active,
                url,
                windowId: target.id,
            });
        } catch (error) {
            if (!isMissingWindowError(error)) {
                throw new Error(`tab_create_failed: ${errorMessage(error)}`);
            }
        }
    }

    let created: BrowserWindow | undefined;
    try {
        created = await browser.createWindow({
            focused: true,
            type: 'normal',
            url,
        });
    } catch (error) {
        throw new Error(`window_create_failed: ${errorMessage(error)}`);
    }
    const createdTab = created?.tabs?.find(
        (candidate) => typeof candidate.id === 'number',
    );
    if (createdTab) return createdTab;
    if (typeof created?.id === 'number') {
        let lastError: unknown;
        for (
            let attempt = 0;
            attempt < WINDOW_TAB_QUERY_ATTEMPTS;
            attempt += 1
        ) {
            try {
                const [queriedTab] = await browser.queryTabs({
                    windowId: created.id,
                });
                if (queriedTab) return queriedTab;
                lastError = undefined;
            } catch (error) {
                lastError = error;
                if (!isMissingWindowError(error)) break;
            }
            if (attempt + 1 < WINDOW_TAB_QUERY_ATTEMPTS) {
                await delay(WINDOW_TAB_QUERY_DELAY_MS);
            }
        }
        if (lastError) {
            throw new Error(
                `window_tab_query_failed: ${errorMessage(lastError)}`,
            );
        }
    }
    throw new Error('浏览器窗口中未创建提交标签页。');
};

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const isMissingWindowError = (error: unknown): boolean =>
    /no current window|no window with id|invalid window/i.test(
        errorMessage(error),
    );

const delay = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));
