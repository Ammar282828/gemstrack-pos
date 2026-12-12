/**
 * The quick amounts beside "Amount received" (owner, 2026-12-12: "keep a paid in full option. Also have a paid 70%
 * and 50% button"): Paid in full is the balance; 70% and 50% are that share of the bill's full amount, less what has
 * been paid already, so "50%" on a bill half paid offers nothing. Whole rupees. A share that would clear the balance
 * is Paid in full, so it is not offered twice; one already reached is not offered at all.
 */
import { rupees } from './money';

export interface PayShare { key: 'full' | '70' | '50'; label: string; amount: number }

export const PAY_SHARES = [0.7, 0.5] as const;

export function payShares(total: number, paid: number, balance: number): PayShare[] {
  const due = rupees(balance);
  if (!(due > 0)) return [];
  const out: PayShare[] = [{ key: 'full', label: 'Paid in full', amount: due }];
  const whole = rupees(total);
  const already = Math.max(0, rupees(paid));
  for (const p of PAY_SHARES) {
    const amount = rupees(whole * p) - already;
    if (amount > 0 && amount < due) out.push({ key: p === 0.7 ? '70' : '50', label: `${Math.round(p * 100)}%`, amount });
  }
  return out;
}
