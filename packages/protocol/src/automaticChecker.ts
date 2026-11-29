/** Optional import hint. Failure must never invalidate a task or its samples. */
export const outputFormatText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= 16384 && value.trim()
    ? value.trim()
    : undefined;

export type AutomaticRcmpId = 'rcmp4' | 'rcmp6' | 'rcmp9';

const normalizeMath = (value: string): string => value
  .replace(/[−–﹣－]/g, '-')
  .replace(/10([⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_whole, power: string) =>
    `10^${Array.from(power).map((char) => '-+0123456789'['⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(char)]).join('')}`)
  .replace(/\\(?:,|!|;|:|quad\b|qquad\b|thinspace\b| )/g, ' ')
  .replace(/\\(?:leq|le)(?![a-zA-Z])/g, '≤')
  .replace(/\$|\\[()[\]]/g, '')
  .replace(/\s+/g, ' ').trim();

// Parse decimal powers exactly: Number(...) would round a near-preset value
// such as 0.0000010000000000000000001 into the preset.
const preset = (literal: string): AutomaticRcmpId | undefined => {
  const power = /^10\s*\^\s*(?:\{\s*([+-]?\s*\d+)\s*\}|\(\s*([+-]?\s*\d+)\s*\)|([+-]?\s*\d+))$/.exec(literal);
  let exponent: number;
  if (power) {
    exponent = Number((power[1] ?? power[2] ?? power[3]).replace(/\s/g, ''));
  } else {
    const number = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(literal.replace(/\s/g, ''));
    if (!number) return;
    const fraction = number[2] ?? '';
    const digits = (number[1] + fraction).replace(/^0+/, '');
    if (!/^10*$/.test(digits)) return;
    exponent = Number(number[3] ?? 0) - fraction.length + digits.length - 1;
  }
  return exponent === -4 ? 'rcmp4' : exponent === -6 ? 'rcmp6' : exponent === -9 ? 'rcmp9' : undefined;
};

const literalPattern = '10\\s*\\^\\s*(?:\\{\\s*[+-]?\\s*\\d+\\s*\\}|\\(\\s*[+-]?\\s*\\d+\\s*\\)|[+-]?\\s*\\d+)|\\d+(?:\\.\\d+)?[eE][+-]?\\d+|0\\.\\d+';
const literals = (text: string) => Array.from(text.matchAll(new RegExp(literalPattern, 'g')));
const boundedBefore = (text: string): boolean =>
  !/\b(?:at least|greater than|more than)\b|\b(?:not|no|never|cannot|can't)\b[^.;]{0,24}\b(?:less|below|under|at most)\b|至少|不小于|(?<!不)大于/i.test(text) &&
  /(?:at most|(?:does not|doesn't|do not|don't|must not|should not) exceed|not exceeding|less than|below|of|不超过|不大于|小于等于|小于|至多|<=|≤|<)\s*$/i.test(text);

/** Intentionally recognizes only explicit OR rules supported by testlib rcmp. */
const tolerance = (raw: string): AutomaticRcmpId | undefined => {
  const text = normalizeMath(raw);
  if (/\d{129}/.test(text)) return;
  const errors = Array.from(text.matchAll(/\b(?:absolute|relative)\b|绝对(?:误差)?|相对(?:误差)?|絶対誤差|相対誤差/gi));
  if (errors.length !== 2) return;
  const values = literals(text);
  if (!values.length || values.length > 16) return;
  // A literal is not an epsilon when it is only part of an expression/unit.
  if (values.some((value) => /[\w.+-]$/.test(text.slice(0, value.index)) ||
      /^[\w%*/×÷^+\-]|^\s*(?:[%*/×÷^+]|\\(?:times|cdot|div)\b)/.test(text.slice(value.index! + value[0].length)))) return;
  const id = preset(values[0][0]);
  if (!id || values.some((value) => preset(value[0]) !== id)) return;
  const combined = /\b(?:absolute\s+(?:errors?\s+)?or\s+relative|relative\s+(?:errors?\s+)?or\s+absolute)\s+errors?\b|(?:绝对(?:误差)?(?:或|或者)相对误差|相对(?:误差)?(?:或|或者)绝对误差)|(?:絶対誤差または相対誤差|相対誤差または絶対誤差)/i.exec(text);
  if (combined) {
    const end = combined.index + combined[0].length;
    const value = values.find((item) => item.index! >= end);
    if (!value || value.index! - end > 160) return;
    const before = text.slice(end, value.index);
    const after = text.slice(value.index! + value[0].length);
    const acceptedPostfix = /^\s*or (?:smaller|less)\s+(?:will be|is|are)\s+(?:considered\s+)?(?:correct|accepted)\b/i.test(after) &&
      !/\b(?:not|never|no)\b/i.test(text.slice(Math.max(0, combined.index - 80), combined.index));
    if (boundedBefore(before) || acceptedPostfix ||
        (/誤差/.test(combined[0]) && /^[\s]*(?:以下|未満)/.test(after))) return id;
    return;
  }
  // Separate bounds are accepted only when explicitly joined by OR, with the
  // same preset for each. AND would require a stricter checker than rcmp.
  const firstEnd = errors[0].index! + errors[0][0].length;
  const secondStart = errors[1].index!;
  const first = values.find((value) => value.index! >= firstEnd && value.index! < secondStart);
  const second = values.find((value) => value.index! > secondStart);
  if (!first || !second) return;
  if (/absolute|绝对|絶対/i.test(errors[0][0]) === /absolute|绝对|絶対/i.test(errors[1][0])) return;
  const firstPrefix = text.slice(firstEnd, first.index).replace(/^\s*errors?\b/i, '');
  const secondPrefix = text.slice(secondStart + errors[1][0].length, second.index).replace(/^\s*errors?\b/i, '');
  const join = text.slice(first.index! + first[0].length, secondStart).trim();
  if (firstPrefix.length <= 160 && secondPrefix.length <= 160 && /^(?:or|或|或者|または)$/i.test(join) && boundedBefore(firstPrefix) && boundedBefore(secondPrefix)) return id;
  return;
};

/** All failures (including malformed optional metadata) mean no suggestion. */
export const detectAutomaticRcmp = (
  format: unknown,
  tests: ReadonlyArray<{ output: string }>,
  interactive = false,
): AutomaticRcmpId | undefined => {
  try {
    const text = outputFormatText(format);
    if (!text || interactive || !Array.isArray(tests) || !tests.length || tests.length > 1000) return;
    let size = 0;
    for (const test of tests) {
      if (typeof test?.output !== 'string') return;
      size += test.output.length;
      if (size > 1024 * 1024 || !test.output.trim()) return;
      for (const token of test.output.trim().split(/\s+/)) {
        if (token.length > 512 || !/^[+-]?\d+\.\d{5,}$/.test(token) || !Number.isFinite(Number(token))) return;
      }
    }
    return tolerance(text);
  } catch {
    return;
  }
};
