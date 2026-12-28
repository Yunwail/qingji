import { describe, expect, it } from 'vitest';
import {
  centsToYuanString,
  evaluateCalculatorExpression,
  expressionHasOperator,
  formatMoney,
  parseAmountToCents
} from './money';

describe('money utils & calculator expression engine', () => {
  it('parses yuan strings with currency symbols and thousands separators without float drift', () => {
    expect(parseAmountToCents('0.1')).toBe(10);
    expect(parseAmountToCents('0.2')).toBe(20);
    expect(parseAmountToCents('¥1,234.50')).toBe(123450);
    expect(parseAmountToCents('￥35.8元')).toBe(3580);
    expect(parseAmountToCents('19.995')).toBe(2000);
    expect(parseAmountToCents('0')).toBe(0);
    expect(parseAmountToCents('-12.34')).toBe(-1234);
  });

  it('rejects malformed or out-of-range amounts', () => {
    expect(() => parseAmountToCents('')).toThrow();
    expect(() => parseAmountToCents('abc')).toThrow();
    expect(() => parseAmountToCents('99999999999999')).toThrow();
  });

  it('evaluates 0.1 + 0.2 precisely to 30 cents', () => {
    const res = evaluateCalculatorExpression('0.1+0.2');
    expect(res).toEqual({ ok: true, cents: 30 });
  });

  it('evaluates chained additions and subtractions accurately', () => {
    expect(evaluateCalculatorExpression('12.50+8-3')).toEqual({ ok: true, cents: 1750 });
    expect(evaluateCalculatorExpression('100-35.5+0.5')).toEqual({ ok: true, cents: 6500 });
    expect(expressionHasOperator('12.5+8')).toBe(true);
    expect(expressionHasOperator('12.5')).toBe(false);
  });

  it('blocks invalid calculator expressions, zero/negative results, and division by zero', () => {
    expect(evaluateCalculatorExpression('').ok).toBe(false);
    expect(evaluateCalculatorExpression('12++3').ok).toBe(false);
    expect(evaluateCalculatorExpression('12+').ok).toBe(false);
    expect(evaluateCalculatorExpression('12.3.4').ok).toBe(false);
    expect(evaluateCalculatorExpression('10-25').ok).toBe(false);
    expect(evaluateCalculatorExpression('10-10').ok).toBe(false);
    const divZero = evaluateCalculatorExpression('10/0');
    expect(divZero.ok).toBe(false);
    if (!divZero.ok) {
      expect(divZero.error).toContain('0');
    }
  });

  it('formats money strings accurately', () => {
    expect(centsToYuanString(12345)).toBe('123.45');
    expect(formatMoney(123450)).toBe('¥1,234.50');
    expect(formatMoney(-500)).toBe('-¥5.00');
    expect(formatMoney(500, { showSign: true })).toBe('+¥5.00');
  });
});
