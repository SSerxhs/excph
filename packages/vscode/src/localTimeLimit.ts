export const MIN_LOCAL_TIME_LIMIT_MS = 100;
export const MAX_LOCAL_TIME_LIMIT_MS = 2147483647;

/** Stored durations stay in whole milliseconds for configuration compatibility. */
export const isLocalTimeLimit = (value: unknown): value is number =>
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_LOCAL_TIME_LIMIT_MS;

/** Apply the soft minimum only after editing or when consuming stored values. */
export const normalizeLocalTimeLimit = (
    value: unknown,
): number | undefined =>
    isLocalTimeLimit(value)
        ? Math.max(MIN_LOCAL_TIME_LIMIT_MS, value)
        : undefined;

export const resolveLocalTimeLimit = (
    override: unknown,
    configured: unknown,
): number =>
    normalizeLocalTimeLimit(override) ??
    normalizeLocalTimeLimit(configured) ??
    3000;

/** Convert decimal seconds to whole milliseconds without binary float drift. */
export const parseLocalTimeLimitSeconds = (
    text: string,
): number | undefined => {
    const match = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
    if (!match || !(match[1] || match[2])) return;
    const fraction = match[2] ?? '';
    const milliseconds =
        Number(match[1] || '0') * 1000 +
        Number((fraction + '000').slice(0, 3)) +
        (/[1-9]/.test(fraction.slice(3)) ? 1 : 0);
    return normalizeLocalTimeLimit(milliseconds);
};
