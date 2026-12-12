import { describe, it, expect } from 'vitest';
import { payShares } from './pay-shares';

describe('payShares', () => {
  it('offers the balance, 70% and 50% of the whole bill on an unpaid one', () => {
    expect(payShares(215_550, 0, 215_550)).toEqual([
      { key: 'full', label: 'Paid in full', amount: 215_550 },
      { key: '70', label: '70%', amount: 150_885 },
      { key: '50', label: '50%', amount: 107_775 },
    ]);
  });
  it('takes what is paid off each share, and drops a share already reached', () => {
    // 1,00,000 paid of 2,00,000: 70% is 40,000 more; 50% is reached.
    expect(payShares(200_000, 100_000, 100_000)).toEqual([
      { key: 'full', label: 'Paid in full', amount: 100_000 },
      { key: '70', label: '70%', amount: 40_000 },
    ]);
  });
  it('offers nothing on a paid bill or one in credit', () => {
    expect(payShares(50_000, 50_000, 0)).toEqual([]);
    expect(payShares(50_000, 60_000, -10_000)).toEqual([]);
  });
});
