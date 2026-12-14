import { findLargestFit } from './fit-text.directive';

describe('findLargestFit', () => {
  const fitsUpTo = (limit: number) => (size: number) => size <= limit;

  it('returns the maximum when it fits', () => {
    expect(findLargestFit(30, 84, fitsUpTo(200))).toBe(84);
    expect(findLargestFit(30, 84, fitsUpTo(84))).toBe(84);
  });

  it('finds the largest fitting size inside the range', () => {
    for (let limit = 30; limit < 84; limit += 1) {
      expect(findLargestFit(30, 84, fitsUpTo(limit))).toBe(limit);
    }
  });

  it('returns null when even the minimum overflows', () => {
    expect(findLargestFit(30, 84, fitsUpTo(29))).toBeNull();
    expect(findLargestFit(30, 30, fitsUpTo(29))).toBeNull();
  });

  it('handles a single-size range and fractional bounds', () => {
    expect(findLargestFit(30, 30, fitsUpTo(30))).toBe(30);
    expect(findLargestFit(17.2, 40.9, fitsUpTo(100))).toBe(40);
    expect(findLargestFit(17.2, 40.9, fitsUpTo(18))).toBe(18);
  });

  it('treats an inverted range as the minimum only', () => {
    expect(findLargestFit(40, 20, fitsUpTo(100))).toBe(40);
  });

  it('measures logarithmically, not once per size', () => {
    let calls = 0;
    const result = findLargestFit(30, 84, size => {
      calls += 1;
      return size <= 51;
    });
    expect(result).toBe(51);
    expect(calls).toBeLessThanOrEqual(8);
  });
});
