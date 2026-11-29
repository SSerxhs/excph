import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAutomaticRcmp, outputFormatText } from '../automaticChecker';

const outputs = [{ output: '0.00000\n-12.345678 +1.000000000' }, { output: '1.23456' }];
const rule = (eps: string) => `The absolute or relative error must not exceed ${eps}.`;

test('explicit absolute OR relative error, exact presets and decimal sample precision', () => {
  for (const [eps, id] of [['10^{-4}', 'rcmp4'], ['1e-6', 'rcmp6'], ['0.0000000010', 'rcmp9'], ['10^{ \\,−\\,6}', 'rcmp6'], ['10⁻⁹', 'rcmp9']]) {
    assert.equal(detectAutomaticRcmp(rule(eps), outputs), id);
  }
  assert.equal(detectAutomaticRcmp('绝对误差或相对误差不超过 $10^{-6}$。', outputs), 'rcmp6');
  assert.equal(detectAutomaticRcmp('絶対誤差または相対誤差が 10^{-6} 以下であれば正解。', outputs), 'rcmp6');
  assert.equal(detectAutomaticRcmp('Absolute error is at most 1e-6 or relative error is at most 0.000001.', outputs), 'rcmp6');
  assert.equal(detectAutomaticRcmp('Solutions with absolute or relative error $10^{-4}$ or smaller will be accepted.', outputs), 'rcmp4');
  assert.equal(detectAutomaticRcmp('绝对误差或相对误差不超过 10^{-6}；形式上 \\frac{|x-y|}{max(1,|y|)} \\leq10^{-6}。', outputs), 'rcmp6');
});

test('missing, mismatched, non-preset, ambiguous and stricter rules fall back', () => {
  for (const format of [undefined, {}, '', 'absolute error at most 1e-6', rule('1e-5'), rule('2e-6'), rule('0.000001000000000000000001'), rule('10^{-6}*n'), rule('10^{-6}%'), rule('10^{-6} + 1'), rule('1e-6') + ' Or use 1e-9.', 'Absolute and relative error must not exceed 1e-6.', 'Absolute error is at most 1e-6 and relative error is at most 1e-6.', 'Absolute error is at most 1e-6 or relative error is at most 1e-9.', 'Absolute or relative error is at least 1e-6.', 'Absolute or relative error must not be less than 1e-6.']) {
    assert.equal(detectAutomaticRcmp(format, outputs), undefined, String(format));
  }
});

test('every token of every sample must have at least five decimal places', () => {
  for (const output of ['', '1', 'YES', '1.0000', '1.00000 2', '1.00000\nCase #1: 2.00000', 'NaN', 'Infinity', '1.23456e-6', `${'9'.repeat(309)}.00000`]) {
    assert.equal(detectAutomaticRcmp(rule('1e-6'), [...outputs, { output }]), undefined, output);
  }
  assert.equal(detectAutomaticRcmp(rule('1e-6'), []), undefined);
  assert.equal(detectAutomaticRcmp(rule('1e-6'), outputs, true), undefined);
  assert.equal(detectAutomaticRcmp('x'.repeat(16385), outputs), undefined);
  assert.equal(detectAutomaticRcmp(rule('1e-6'), [{ output: '0.00000 '.repeat(140000) }]), undefined);
  assert.equal(outputFormatText('x'.repeat(16385)), undefined);
});
