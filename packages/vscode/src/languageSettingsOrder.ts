export const enabledLanguagesFirst = <T extends { enabled: boolean }>(
    items: readonly T[],
): T[] =>
    items
        .map((item, index) => ({ item, index }))
        .sort(
            (left, right) =>
                Number(right.item.enabled) - Number(left.item.enabled) ||
                left.index - right.index,
        )
        .map(({ item }) => item);
