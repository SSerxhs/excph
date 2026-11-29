import { closestTestcaseSlot, previewTestcaseOrder } from '../webview/testcaseDrag';

const slots = Array.from({ length: 8 }, (_, index) => ({
    left: (index % 3) * 42, top: Math.floor(index / 3) * 30,
    width: 42, height: 30,
}));

test('targets the nearest slot within its row, including the short final row', () => {
    expect(closestTestcaseSlot(slots, 63, 15)).toBe(1);
    expect(closestTestcaseSlot(slots, 105, 45)).toBe(5);
    expect(closestTestcaseSlot(slots, 125, 75)).toBe(7);
    expect(closestTestcaseSlot(slots, -20, 45)).toBe(3);
    expect(closestTestcaseSlot([], 0, 0)).toBeUndefined();
    expect(closestTestcaseSlot(slots, NaN, 0)).toBeUndefined();
});

test('previews derive from the starting order and never mutate persisted IDs', () => {
    const ids = [10, 20, 30, 40];
    expect(previewTestcaseOrder(ids, 20, 3)).toEqual([10, 30, 40, 20]);
    expect(previewTestcaseOrder(ids, 20, 0)).toEqual([20, 10, 30, 40]);
    expect(previewTestcaseOrder(ids, 20, 1)).toEqual(ids);
    expect(previewTestcaseOrder(ids, 99, 1)).toEqual(ids);
    expect(ids).toEqual([10, 20, 30, 40]);
});
