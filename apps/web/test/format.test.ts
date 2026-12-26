// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { money } from '../src/lib/format';

describe('money', () => {
  it('groups thousands and puts negatives in parentheses', () => {
    expect(money('1234567.5')).toBe('1,234,567.50');
    expect(money('-1830.55')).toBe('(1,830.55)');
    expect(money('0')).toBe('0.00');
  });

  it('keeps every digit of amounts too large for a float', () => {
    expect(money('9007199254740993.01')).toBe('9,007,199,254,740,993.01');
  });

  it('names currencies other than USD', () => {
    expect(money('-10', 'EUR')).toBe('(EUR 10.00)');
    expect(money('10', 'USD')).toBe('10.00');
  });

  it('shows nothing for a missing amount', () => {
    expect([money(null), money(undefined), money('')]).toEqual(['', '', '']);
  });
});
