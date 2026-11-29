export type TestcaseSlot = {
    left: number;
    top: number;
    width: number;
    height: number;
};

/** Use resting slots, so moving buttons cannot change the target under a still cursor. */
export const closestTestcaseSlot = (
    slots: readonly TestcaseSlot[],
    x: number,
    y: number,
): number | undefined => {
    if (!slots.length || !Number.isFinite(x) || !Number.isFinite(y)) return;
    let row = slots[0];
    for (const slot of slots) {
        if (Math.abs(y - slot.top - slot.height / 2) <
            Math.abs(y - row.top - row.height / 2)) row = slot;
    }
    let nearest: number | undefined;
    let distance = Infinity;
    for (let index = 0; index < slots.length; index++) {
        const slot = slots[index];
        if (Math.abs(slot.top - row.top) > 1) continue;
        const next = Math.abs(x - slot.left - slot.width / 2);
        if (next < distance) {
            nearest = index;
            distance = next;
        }
    }
    return nearest;
};

export const previewTestcaseOrder = (
    ids: readonly number[],
    sourceId: number,
    index: number,
): number[] => {
    if (!ids.includes(sourceId)) return [...ids];
    const order = ids.filter((id) => id !== sourceId);
    order.splice(index, 0, sourceId);
    return order;
};
