import { hiddenHeaderControls } from '../webview/headerLayout';

test('preserves minimum widths and hides checker, pass count, then timeout', () => {
    const controls = [108, 64, 80];
    const hidden = (width: number) => hiddenHeaderControls(width, 120, controls, 12);
    expect(hidden(408)).toBe(0);
    expect(hidden(407)).toBe(1);
    expect(hidden(316)).toBe(1);
    expect(hidden(315)).toBe(2);
    expect(hidden(240)).toBe(2);
    expect(hidden(239)).toBe(3);
    expect(hidden(120)).toBe(3);
    expect(hidden(0)).toBe(3);
});

test('accounts for growing pass counts without hiding controls out of order', () => {
    expect(hiddenHeaderControls(408, 120, [108, 180, 80], 12)).toBe(2);
    expect(hiddenHeaderControls(524, 120, [108, 180, 80], 12)).toBe(0);
});
