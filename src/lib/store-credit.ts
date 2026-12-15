/**
 * Store credit with a held rate (the owner, 2026-12-15: a customer handed the pieces back and will choose
 * something else after a given day; what they paid, gold and cash, is kept for them as store credit, and
 * the next piece is priced at the rate they first bought at. "We do not want to forget it.")
 *
 * One record per credit in Firestore `store_credits`: who, how much, the rates held, where it came from and when
 * they are expected. It is shown wherever the customer is in front of someone — Home's Due to customers, their
 * page, the invoice it came from, and New sale / New order as soon as they are picked — and one tap there holds
 * the rate and takes the credit off the bill.
 *
 * The credit goes on the new bill as an exchange line, `Store credit · <invoice>`, never as a payment: the money
 * came in on the day it was paid (the cash is in that day's drawer, the gold in that day's exchange), so a
 * payment would count it as cash a second time. An exchange line takes it off the bill, keeps the new sale's
 * revenue whole (exchange as cash) and stays out of Cash In — exactly what happened.
 *
 * What is used is read off the bills, not written separately: the exchange lines that name the credit, on
 * invoices not refunded and orders neither cancelled nor refunded (an order's line is its invoice's line once it
 * is invoiced, so it is counted once). Any surface that writes the line uses the credit, a deleted bill gives it
 * back, and there is no second record to fall out of step.
 */

export const STORE_CREDITS = 'store_credits';

export type HeldRateField = 'goldRatePerGram18k' | 'goldRatePerGram21k' | 'goldRatePerGram22k' | 'goldRatePerGram24k';

export interface StoreCredit {
  id: string;
  customerId: string;
  customerName: string;
  customerContact?: string;
  /** Whole rupees held for the customer. */
  amount: number;
  /** The rates the next purchase is priced at (per gram). */
  rates: Partial<Record<HeldRateField, number>>;
  /** The invoice it came from: also the name the exchange line carries. */
  fromInvoiceId: string;
  fromOrderId?: string;
  /** In the shop's words: what was returned, and what the amount is made of. */
  reason: string;
  /** yyyy-mm-dd: the day it was given. */
  givenOn: string;
  /** yyyy-mm-dd: when the customer said they would come (shown as the due day); optional. */
  comeAfter?: string;
  /** Closed by hand (given back in cash, or written off): no longer offered. */
  closed?: { on: string; note?: string };
  createdAt?: string;
}

type Exchange = { description?: string | null; value?: number | null };
type Bill = { id: string; status?: string | null; exchanges?: Exchange[] | null; sourceOrderId?: string | null };

/** The words on the exchange line that spends this credit. */
export const creditLineDescription = (c: Pick<StoreCredit, 'fromInvoiceId'>) => `Store credit · ${c.fromInvoiceId}`;

const LINE = /^store credit\b/i;
/** Whether an exchange line spends this credit. */
export const spendsCredit = (e: Exchange | null | undefined, c: Pick<StoreCredit, 'fromInvoiceId'>) =>
  !!e && LINE.test(String(e.description ?? '').trim()) && String(e.description).includes(c.fromInvoiceId);

const live = (status?: string | null) => status !== 'Refunded' && status !== 'Cancelled';

export interface CreditUse { bill: string; amount: number }

/** Where the credit has gone: each bill's line (invoices, and orders not invoiced yet). */
export function creditUses(c: StoreCredit, invoices: readonly Bill[], orders: readonly Bill[]): CreditUse[] {
  const out: CreditUse[] = [];
  const invoiced = new Set<string>();
  for (const inv of invoices) {
    if (!inv || inv.id === c.fromInvoiceId) continue;
    if (inv.sourceOrderId) invoiced.add(inv.sourceOrderId);
    if (!live(inv.status)) continue;
    const amount = (inv.exchanges ?? []).filter(e => spendsCredit(e, c)).reduce((s, e) => s + (Number(e?.value) || 0), 0);
    if (amount > 0) out.push({ bill: inv.id, amount });
  }
  for (const o of orders) {
    if (!o || invoiced.has(o.id) || !live(o.status)) continue;
    const amount = (o.exchanges ?? []).filter(e => spendsCredit(e, c)).reduce((s, e) => s + (Number(e?.value) || 0), 0);
    if (amount > 0) out.push({ bill: o.id, amount });
  }
  return out;
}

export interface CreditState {
  credit: StoreCredit;
  used: number;
  /** Never below 0. */
  left: number;
  uses: CreditUse[];
  open: boolean;
}

export function creditState(c: StoreCredit, invoices: readonly Bill[], orders: readonly Bill[]): CreditState {
  const uses = creditUses(c, invoices, orders);
  const used = uses.reduce((s, u) => s + u.amount, 0);
  const left = Math.max(0, Math.round(c.amount - used));
  return { credit: c, used, left, uses, open: !c.closed && left > 0 };
}

/** A customer's open credits, oldest first. */
export function openCreditsFor(customerId: string | null | undefined, credits: readonly StoreCredit[], invoices: readonly Bill[], orders: readonly Bill[]): CreditState[] {
  if (!customerId) return [];
  return credits
    .filter(c => c.customerId === customerId)
    .map(c => creditState(c, invoices, orders))
    .filter(s => s.open)
    .sort((a, b) => a.credit.givenOn.localeCompare(b.credit.givenOn));
}

const KARAT: Record<HeldRateField, string> = {
  goldRatePerGram24k: '24k', goldRatePerGram22k: '22k', goldRatePerGram21k: '21k', goldRatePerGram18k: '18k',
};

/** "21k at 30,000/g" (each held rate, joined). */
export const heldRatesLine = (rates: StoreCredit['rates']) =>
  (Object.keys(KARAT) as HeldRateField[])
    .filter(f => Number(rates?.[f]) > 0)
    .map(f => `${KARAT[f]} at ${Math.round(Number(rates[f])).toLocaleString('en-US')}/g`)
    .join(', ');

/** The sale form's rate boxes for each held rate (lib/rates.ts RateInputKey). */
export const SALE_RATE_BOX: Record<HeldRateField, 'gold18k' | 'gold21k' | 'gold22k' | 'gold24k'> = {
  goldRatePerGram18k: 'gold18k', goldRatePerGram21k: 'gold21k', goldRatePerGram22k: 'gold22k', goldRatePerGram24k: 'gold24k',
};
/** The order form's fields for each held rate. */
export const ORDER_RATE_FIELD: Record<HeldRateField, 'goldRate18k' | 'goldRate21k' | 'goldRate22k' | 'goldRate24k'> = {
  goldRatePerGram18k: 'goldRate18k', goldRatePerGram21k: 'goldRate21k', goldRatePerGram22k: 'goldRate22k', goldRatePerGram24k: 'goldRate24k',
};

export const heldRateEntries = (rates: StoreCredit['rates']) =>
  (Object.keys(KARAT) as HeldRateField[]).filter(f => Number(rates?.[f]) > 0).map(f => [f, Number(rates[f])] as const);
