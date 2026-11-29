export const monotonicNow = (): bigint => process.hrtime.bigint();

export const elapsedMilliseconds = (startedAt: bigint): number =>
    Math.round(Number(process.hrtime.bigint() - startedAt) / 1_000_000);
