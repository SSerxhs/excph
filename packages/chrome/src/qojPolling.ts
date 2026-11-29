/**
 * QOJ's own result page polls /submission-status-details every 500 ms.
 * Clamp only that named timer inside an exCPH-owned tab.
 */
export const installQojNativePollingThrottle = (
    minimumDelayMs: number,
): boolean => {
    const scope = window as Window & {
        __excphQojPollingThrottle?: boolean;
    };
    if (scope.__excphQojPollingThrottle) return false;

    const originalSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((
        handler: TimerHandler,
        timeout?: number,
        ...arguments_: unknown[]
    ): number => {
        let delay = timeout;
        if (typeof handler === 'function' && timeout === 500) {
            const source = Function.prototype.toString.call(handler);
            if (
                source.includes('/submission-status-details') &&
                source.includes('update_judgement_status_list')
            ) {
                delay = Math.max(timeout, minimumDelayMs);
            }
        }
        return originalSetTimeout(handler, delay, ...arguments_);
    }) as typeof window.setTimeout;
    scope.__excphQojPollingThrottle = true;
    return true;
};
