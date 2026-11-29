/*!
 * Finite-value doubleCompare adapted from Mike Mirzayanov's testlib.h.
 * Copyright (c) 2005-2025 Mike Mirzayanov. MIT licensed.
 * Revision: 1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd.
 * Modified for exCPH: TypeScript port; finite inputs are validated by callers.
 * Full license and provenance: third-party/testlib-LICENSE.txt and testlib-NOTICE.txt.
 */

/** Same finite-number comparison and rounding guard as testlib doubleCompare. */
export const testlibDoubleCompare = (
    expected: number,
    actual: number,
    epsilon: number,
): boolean => {
    const tolerance = epsilon + 1e-15;
    if (Math.abs(actual - expected) <= tolerance) return true;
    const first = expected * (1 - tolerance);
    const second = expected * (1 + tolerance);
    return (
        actual >= Math.min(first, second) && actual <= Math.max(first, second)
    );
};
