import { describe, expect, it } from 'vitest';
import { creditLineDescription, creditState, heldRatesLine, openCreditsFor, spendsCredit, type StoreCredit } from './store-credit';

const credit: StoreCredit = {
  id: 'SC-INV-000100', customerId: 'cust-1', customerName: 'A Customer', amount: 1_000_000,
  rates: { goldRatePerGram21k: 30_000 }, fromInvoiceId: 'INV-000100', fromOrderId: 'ORD-000050',
  reason: 'Pieces returned', givenOn: '2026-01-01', comeAfter: '2026-02-01',
};
const line = (value: number, description = creditLineDescription(credit)) => ({ description, value });

describe('store credit', () => {
  it('names the invoice it came from on the exchange line', () => {
    expect(creditLineDescription(credit)).toBe('Store credit · INV-000100');
    expect(spendsCredit(line(1), credit)).toBe(true);
    expect(spendsCredit({ description: 'store credit INV-000100 (returned)', value: 1 }, credit)).toBe(true);
    expect(spendsCredit({ description: 'Store credit · INV-000101', value: 1 }, credit)).toBe(false);
    expect(spendsCredit({ description: '33g 21k', value: 1 }, credit)).toBe(false);
  });

  it('is fully open until a bill carries it', () => {
    const s = creditState(credit, [{ id: 'INV-000100', exchanges: [{ description: '33g 21k', value: 800_000 }] }], []);
    expect(s).toMatchObject({ used: 0, left: 1_000_000, open: true });
  });

  it('is used by an invoice line, and closes when nothing is left', () => {
    const s = creditState(credit, [{ id: 'INV-000600', exchanges: [line(1_000_000)] }], []);
    expect(s).toMatchObject({ used: 1_000_000, left: 0, open: false });
  });

  it('keeps what a smaller bill did not use', () => {
    const s = creditState(credit, [{ id: 'INV-000600', exchanges: [line(500_000)] }], []);
    expect(s).toMatchObject({ used: 500_000, left: 500_000, open: true });
  });

  it('counts an order once, whether or not it is invoiced yet', () => {
    const order = { id: 'ORD-000300', exchanges: [line(1_000_000)] };
    expect(creditState(credit, [], [order]).used).toBe(1_000_000);
    const invoice = { id: 'INV-000700', sourceOrderId: 'ORD-000300', exchanges: [line(1_000_000)] };
    expect(creditState(credit, [invoice], [order]).used).toBe(1_000_000);
  });

  it('gives the credit back when the bill is refunded or the order cancelled', () => {
    expect(creditState(credit, [{ id: 'INV-000600', status: 'Refunded', exchanges: [line(1_000_000)] }], []).left).toBe(1_000_000);
    expect(creditState(credit, [], [{ id: 'ORD-000300', status: 'Cancelled', exchanges: [line(1_000_000)] }]).left).toBe(1_000_000);
  });

  it('a credit closed by hand is no longer offered', () => {
    expect(openCreditsFor('cust-1', [{ ...credit, closed: { on: '2026-02-02' } }], [], [])).toEqual([]);
    expect(openCreditsFor('cust-1', [credit], [], [])).toHaveLength(1);
    expect(openCreditsFor('cust-2', [credit], [], [])).toEqual([]);
    expect(openCreditsFor(undefined, [credit], [], [])).toEqual([]);
  });

  it('reads the held rate', () => {
    expect(heldRatesLine(credit.rates)).toBe('21k at 30,000/g');
  });
});
