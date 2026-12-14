import { MoneyPipe } from '../pipes/money.pipe';
import { formatMoney } from './money';

describe('formatMoney', () => {
  it('formats zero and positive amounts without a sign by default', () => {
    expect(formatMoney(0)).toBe('$0');
    expect(formatMoney(400)).toBe('$400');
    expect(formatMoney(1200)).toBe('$1,200');
    expect(formatMoney(1234567)).toBe('$1,234,567');
  });

  it('puts the minus sign before the dollar sign', () => {
    expect(formatMoney(-200)).toBe('-$200');
    expect(formatMoney(-1200)).toBe('-$1,200');
  });

  it('prefixes positives with a plus when the sign is always shown', () => {
    expect(formatMoney(400, { sign: 'always' })).toBe('+$400');
    expect(formatMoney(-400, { sign: 'always' })).toBe('-$400');
    expect(formatMoney(0, { sign: 'always' })).toBe('$0');
  });

  it('renders non-finite input as zero', () => {
    expect(formatMoney(Number.NaN)).toBe('$0');
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe('$0');
  });
});

describe('MoneyPipe', () => {
  const pipe = new MoneyPipe();

  it('delegates to formatMoney', () => {
    expect(pipe.transform(-1200)).toBe('-$1,200');
    expect(pipe.transform(400, 'always')).toBe('+$400');
  });

  it('treats null and undefined as zero', () => {
    expect(pipe.transform(null)).toBe('$0');
    expect(pipe.transform(undefined)).toBe('$0');
  });
});
