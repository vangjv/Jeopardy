/**
 * Money formatting shared by host and board.
 */

export interface MoneyFormatOptions {
  /** 'auto' shows a sign only for negatives; 'always' also prefixes positives with '+'. */
  sign?: 'auto' | 'always';
}

/**
 * Format a dollar amount: `-$1,200`, `$0`, `+$400` (with `sign: 'always'`).
 * Non-finite input is rendered as `$0`.
 */
export function formatMoney(amount: number, options: MoneyFormatOptions = {}): string {
  const value = Number.isFinite(amount) ? Math.trunc(amount) : 0;
  const digits = Math.abs(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  if (value < 0) {
    return `-$${digits}`;
  }
  if (value > 0 && options.sign === 'always') {
    return `+$${digits}`;
  }
  return `$${digits}`;
}
