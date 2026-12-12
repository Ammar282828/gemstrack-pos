import { describe, expect, it } from 'vitest';
import { buildShopifyOrderPayload, posShippingAddress } from './_lib';

const inv = {
  id: 'INV-000529', sourceOrderId: 'ORD-000214', customerName: 'Sarwat Ahson', customerContact: '+923332129050',
  createdAt: '2026-12-12T08:56:37.930Z', discountAmount: 0, amountPaid: 30500, balanceDue: 0,
  delivery: { required: true, address: '1st Floor, 59-C Lane 4, DHA Phase 8, Karachi', city: 'Karachi', contactName: '' },
  items: [{ name: 'Pearl studs', sku: 'ORD-000214-3', quantity: 1, itemTotal: 3000 }, { name: 'Ring', quantity: 1, itemTotal: 27500 }],
};

describe('an ERP invoice sent to Shopify', () => {
  it('carries the delivery address and phone (owner, 2026-12-12)', () => {
    const o = buildShopifyOrderPayload(inv).order as any;
    expect(o.phone).toBe('+923332129050');
    expect(o.shipping_address).toMatchObject({ first_name: 'Sarwat', last_name: 'Ahson', address1: inv.delivery.address, city: 'Karachi', country: 'Pakistan', phone: '+923332129050' });
  });
  it('records the money taken as its own payment, and keeps the tags the importers skip', () => {
    const o = buildShopifyOrderPayload(inv).order as any;
    expect(o.transactions).toEqual([{ kind: 'sale', status: 'success', amount: '30500.00', gateway: 'manual' }]);
    expect(o.tags.split(',')).toEqual(['pos-import', 'pos-inv-INV-000529', 'pos-order-ORD-000214']);
  });
  it('sends no address for a sale with no delivery, and no payment for an unpaid one', () => {
    const o = buildShopifyOrderPayload({ ...inv, delivery: { required: false, address: 'x' }, amountPaid: 0 }).order as any;
    expect(o.shipping_address).toBeUndefined();
    expect(o.transactions).toBeUndefined();
    expect(posShippingAddress({ delivery: { required: true, address: '  ' } })).toBeUndefined();
  });
});
