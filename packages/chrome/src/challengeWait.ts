type ChallengeWaitOptions = {
    readAction(): string | null;
    wait(milliseconds: number): Promise<void>;
    now?: () => number;
    automaticWaitMs?: number;
    manual?: {
        deadline: number;
        onRequired(action: string): Promise<void>;
    };
};

export const waitForPageChallenge = async (
    options: ChallengeWaitOptions,
): Promise<string | null> => {
    const now = options.now ?? Date.now;
    const automaticWaitMs = options.automaticWaitMs ?? 30_000;
    if (
        !Number.isFinite(automaticWaitMs) ||
        automaticWaitMs < 0 ||
        (options.manual && !Number.isFinite(options.manual.deadline))
    ) {
        throw new Error('Invalid challenge wait deadline.');
    }
    let action = options.readAction();
    if (!action) return null;
    const automaticDeadline = Math.min(
        now() + automaticWaitMs,
        options.manual?.deadline ?? Infinity,
    );
    while (now() < automaticDeadline) {
        await options.wait(Math.min(500, automaticDeadline - now()));
        if (options.manual && now() >= options.manual.deadline) return action;
        action = options.readAction();
        if (!action) return null;
    }
    const manual = options.manual;
    if (!manual || now() >= manual.deadline) return action;
    await manual.onRequired(action);
    while (now() < manual.deadline) {
        await options.wait(Math.min(500, manual.deadline - now()));
        if (now() >= manual.deadline) break;
        action = options.readAction();
        if (!action) return null;
    }
    return action;
};
