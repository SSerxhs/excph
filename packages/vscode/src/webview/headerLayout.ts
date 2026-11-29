/** Hide a right-hand suffix while reserving a readable width for the title. */
export const hiddenHeaderControls = (
    availableWidth: number,
    titleWidth: number,
    controlWidths: readonly number[],
    gap: number,
): number => {
    let required = titleWidth + controlWidths.reduce((sum, width) => sum + width + gap, 0);
    let visible = controlWidths.length;
    while (visible > 0 && required > availableWidth) {
        required -= controlWidths[--visible] + gap;
    }
    return controlWidths.length - visible;
};
