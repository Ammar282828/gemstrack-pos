/**
 * The app's writes, run (route.ts is the iPhone app's door to them; lib/agent's write tools, an AI key's).
 * POST { op, … }: the native iPhone app's writes (apps/iphone, CONVENTIONS.md rule 1).
 *
 * Each operation runs the same shared write the browser runs (lib/writes/*), on the Admin SDK, for
 * whoever the browser lets do it: an owner, or staff where the shop floor may (as /api/staff/write).
 * The app never writes a document itself, so the takings cannot disagree with themselves depending
 * on which screen took them.
 *
 * The answer names its follow-ups: the WhatsApp alert the browser would raise and any Shopify sync
 * it would send, as calls the app posts after the write has landed, without waiting on them. They
 * are decided here, and a PDF that takes a minute to build never holds a sale up.
 */

import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { adminPort } from '@/lib/db-admin-port';
import type { Role } from '@/lib/roles';
import { normalizePhoneNumber } from '@/lib/utils';
import { recordInvoicePayment } from '@/lib/writes/invoice-payment';
import { recordOrderAdvance } from '@/lib/writes/order-advance';
import { alertsOnStatus, ORDER_STATUSES, setOrderPieceDone, setOrderPieceGiven, setOrderPieceKarigar, setOrderStatus, type SettableStatus } from '@/lib/writes/order-status';
import { cleanRates, setRates } from '@/lib/writes/rates';
import { cleanSettingsPatch } from '@/lib/writes/settings';
import { cleanObject, createInvoice, type SaleInput, type SaleLine } from '@/lib/writes/create-invoice';
import { createOrder } from '@/lib/writes/create-order';
import { moveRefusedResponse } from '@/lib/machines/http';
import { InputError, checkIsoDate, checkMoney } from '@/lib/writes/validate';
import { OrderMoneyRefusal, updateOrder } from '@/lib/writes/update-order';
import { finalizeOrder } from '@/lib/writes/finalize-order';
import { RATE_FIELDS, type FinalizedItem, type RateField } from '@/lib/order-finalize';
import type { ExchangeEntry } from '@/lib/exchange';
import { addRepair, recordRepairPayment, setRepairStatus, type NewRepair } from '@/lib/writes/repairs';
import { REPAIR_STATUSES, type RepairStatus } from '@/lib/repairs';
import { addExpense } from '@/lib/writes/expenses';
import { isOneOffSku } from '@/lib/sku';
import { planHisaabSync } from '@/lib/writes/hisaab-sync';
import { SHAREHOLDERS } from '@/lib/shareholders';
import { addGivenItem, markGivenItemReturned } from '@/lib/writes/given';
import { mainRate } from '@/lib/rates';
import { personFor } from '@/lib/people';
import { STORE_CONFIG, STORE_TAKEN_BY } from '@/lib/store-config';
import type { OpHandler, OpRoles } from './op-context';
import { MONEY_OP_NAMES, REQUEST_ID, claimRequest, finishRequest, releaseRequest } from './idempotency';
import { PEOPLE_OPS, runPeopleOp } from './ops-people';

/**
 * When a sale or order was taken, from a phone that was offline (`clientAt`, its tap): kept only when it is a real
 * time in the last 30 days and not in the future (a minute of clock skew allowed), else the server's now.
 */
export function takenAt(v: unknown, nowMs = Date.now()): string | null {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > nowMs + 60_000 || t < nowMs - 30 * 864e5) return null;
  return new Date(Math.min(t, nowMs)).toISOString();
}
import { STOCK_OPS, runStockOp } from './ops-stock';
import { INVOICE_OPS, runInvoiceOp } from './ops-invoices';
import { MONEY_OPS, runMoneyOp } from './ops-money';
import { STOCK2_OPS, runStock2Op } from './ops-stock2';
import { STOCK3_OPS, runStock3Op } from './ops-stock3';
import { CUSTOMER_OPS, runCustomerOp } from './ops-customers';
import { HISAAB_OPS, runHisaabOp } from './ops-hisaab';
import { REPAIR_OPS, runRepairOp } from './ops-repairs';
import { LEDGER_OPS, runLedgerOp } from './ops-ledger';
import { ORDER_OPS, runOrderOp } from './ops-orders';
import { ORDERS2_OPS, runOrders2Op } from './ops-orders2';
import { INVOICES2_OPS, runInvoices2Op } from './ops-invoices2';
import { INVOICE_ACTION_OPS, runInvoiceActionOp } from './ops-invoice-actions';
import { SETTLE_OPS, runSettleOp } from './ops-settle';
import { WORKSHOP_OPS, runWorkshopOp } from './ops-workshop';
import { WORK2_OPS, runWork2Op } from './ops-work2';
import { SETTINGS2_OPS, runSettings2Op } from './ops-settings2';
import { SETTINGS3_OPS, runSettings3Op } from './ops-settings3';
import { SETTINGS4_OPS, runSettings4Op } from './ops-settings4';
import { DESCRIBE_OPS, runDescribeOp } from './ops-describe';
import { SHOPIFY_OPS, runShopifyOp } from './ops-shopify';
import { PAYLINK_OPS, runPaylinkOp } from './ops-paylinks';
import { COURIER_OPS, runCourierOp } from './ops-courier';
import { takenByBlank, takenByProblem, TAKEN_BY_MISSING } from '@/lib/taken-by';

type Body = { op?: string } & Record<string, unknown>;
type FollowUp = { path: string; body: Record<string, unknown> };

/** Who may run each operation: as the browser allows it today. */
const OWN_OPS: Record<string, ('owner' | 'staff')[]> = {
  recordPayment: ['owner', 'staff'],
  setOrderStatus: ['owner', 'staff'],
  addCustomer: ['owner', 'staff'],
  // The shop floor's own work (lib/roles.ts: staff sell, take orders and keep the bench moving; the owner, 2026-12-08:
  // Iqra's every edit failed, the browser writing Firestore itself, which staff may not). The web sends staff here.
  recordOrderAdvance: ['owner', 'staff'],
  setPieceDone: ['owner', 'staff'],
  setPieceKarigar: ['owner', 'staff'],
  setPieceGiven: ['owner', 'staff'],
  setRates: ['owner'],
  createInvoice: ['owner', 'staff'],
  createOrder: ['owner', 'staff'],
  // Edit order: staff's goes through here from the web too (store.ts appWriteJson).
  updateOrder: ['owner', 'staff'],
  // Finalize & invoice: the order page's dialog, a browser write staff cannot make either.
  finalizeOrder: ['owner'],
  addRepair: ['owner'],
  setRepairStatus: ['owner'],
  recordRepairPayment: ['owner'],
  addExpense: ['owner'],
  addGivenItem: ['owner'],
  markGivenReturned: ['owner'],
  // The web's Hisaab page puts the book right on every visit (lib/writes/hisaab-sync.ts).
  syncHisaab: ['owner'],
  // Sizes from an order, offered to the customer's profile (decision "Sizes to the profile").
  setCustomerSizes: ['owner', 'staff'],
  // Settings → Shop, Alerts, Bank accounts, Data: only the fields lib/writes/settings.ts names.
  updateSettings: ['owner'],
};

/** The groups of operations kept in files of their own (ops-<group>.ts): their roles and their handlers. */
const GROUPS: { roles: OpRoles; run: OpHandler }[] = [
  { roles: PEOPLE_OPS, run: runPeopleOp },
  { roles: STOCK_OPS, run: runStockOp },
  { roles: INVOICE_OPS, run: runInvoiceOp },
  { roles: MONEY_OPS, run: runMoneyOp },
  { roles: STOCK2_OPS, run: runStock2Op },
  { roles: STOCK3_OPS, run: runStock3Op },
  { roles: CUSTOMER_OPS, run: runCustomerOp },
  { roles: HISAAB_OPS, run: runHisaabOp },
  { roles: REPAIR_OPS, run: runRepairOp },
  { roles: LEDGER_OPS, run: runLedgerOp },
  { roles: ORDER_OPS, run: runOrderOp },
  { roles: ORDERS2_OPS, run: runOrders2Op },
  { roles: INVOICES2_OPS, run: runInvoices2Op },
  { roles: INVOICE_ACTION_OPS, run: runInvoiceActionOp },
  { roles: SETTLE_OPS, run: runSettleOp },
  { roles: WORKSHOP_OPS, run: runWorkshopOp },
  { roles: WORK2_OPS, run: runWork2Op },
  { roles: SETTINGS2_OPS, run: runSettings2Op },
  { roles: SETTINGS3_OPS, run: runSettings3Op },
  { roles: SETTINGS4_OPS, run: runSettings4Op },
  { roles: DESCRIBE_OPS, run: runDescribeOp },
  { roles: SHOPIFY_OPS, run: runShopifyOp },
  { roles: PAYLINK_OPS, run: runPaylinkOp },
  { roles: COURIER_OPS, run: runCourierOp },
];

export const OPS: OpRoles = Object.assign({}, OWN_OPS, ...GROUPS.map((g) => g.roles));

/** The last hisaab sync on this server: one every two minutes is plenty, and each reads every invoice. */
let lastHisaabSync = 0;

const SIZE_FIELDS = new Set(['ringSize', 'bangleSize', 'braceletSize']);

/** What Edit order may change on an order: the form's fields (order-form.tsx's edit path), nothing else. */
const ORDER_EDIT_FIELDS = [
  'customerId', 'customerName', 'customerContact', 'source', 'promisedDate', 'takenBy', 'notes', 'hideRates',
  'advancePayment', 'advanceMethod', 'exchanges', 'advanceInExchangeDescription', 'advanceInExchangeValue',
  'ratesApplied', 'costRate24k', 'subtotal', 'discountAmount', 'grandTotal', 'delivery',
] as const;
/** Fields an edit may clear (null), as the form's edit path clears them. */
const ORDER_CLEARABLE = new Set(['customerId', 'advanceMethod', 'costRate24k', 'delivery', 'promisedDate', 'source', 'takenBy']);
const ORDER_MONEY = new Set(['advancePayment', 'advanceInExchangeValue', 'costRate24k', 'subtotal', 'discountAmount', 'grandTotal']);

const text = (v: unknown) => String(v ?? '').trim();

/** Who is writing: the signed-in person (or, for an AI key, the owner who made it) and how they came in. */
export interface WriteCaller {
  email: string;
  role: Exclude<Role, 'karigar'>;
  /** The activity log's `via`: 'iphone-app', or 'ai:<key label>'. */
  via: string;
  /**
   * An AI key's label. Its log lines are written in the activity page's shape too (timestamp, eventType,
   * description, details "… · via <label>"), so the owner sees on Settings → Activity what the AI did.
   */
  agent?: string;
  /** Told when the write logs a line (the AI's tools add their own line only for writes that log none). */
  onLog?: () => void;
}

/** One write, as the app's route runs it: roles, the lock, the request id, the shared write, the log. */
export async function runWriteOp(caller: WriteCaller, body: Body): Promise<NextResponse> {
  const { email, role } = caller;
  const op = String(body.op || '');
  const allowed = OPS[op];
  if (!allowed) return NextResponse.json({ error: 'Unknown operation', op }, { status: 400 });
  if (!(allowed as string[]).includes(role)) return NextResponse.json({ error: 'Not yours to change.' }, { status: 403 });

  // The owner's lock holds here as it does in the browser and on the shop floor's path.
  const settings = await adminDb.collection('app_settings').doc('global').get();
  if (settings.exists && settings.data()?.databaseLocked) {
    return NextResponse.json({ error: 'The database is locked. Unlock it in Settings first.' }, { status: 423 });
  }

  const log = async (action: string, title: string, detail: string, ref?: string) => {
    caller.onLog?.();
    try {
      await adminDb.collection('activity_log').add({
        action, title, detail, relatedId: ref || null, by: email, at: new Date().toISOString(), via: caller.via,
        ...(caller.agent ? { timestamp: new Date().toISOString(), eventType: action, description: title, details: `${detail} · via ${caller.agent}`, entityId: ref || '' } : {}),
      });
    } catch (e) { console.error('[/api/app/write] activity log', e); }
  };

  const followUps: FollowUp[] = [];
  const alert = (b: Record<string, unknown>) => followUps.push({ path: '/api/notifications/alert', body: b });

  // The same change sent twice (a double tap, a retry after a dropped line or a timeout, a second sheet
  // over a balance not yet refreshed) is recorded once: the phone names each change, and the name is
  // claimed here before anything is written (idempotency.ts). The same name again is answered with the
  // first answer; a failure gives the claim back, so a corrected retry goes through. Money operations
  // must carry a name (only the iPhone sends them here; the web runs the shared writes directly).
  const requestId = typeof body.requestId === 'string' && REQUEST_ID.test(body.requestId) ? body.requestId : null;
  if (!requestId && MONEY_OP_NAMES.has(op)) {
    return NextResponse.json({ error: 'This change needs a request id. Update the app and try again.' }, { status: 400 });
  }
  if (requestId) {
    const claim = await claimRequest(requestId, op, email);
    if (claim.kind === 'replay') {
      // The first answer, without its follow-ups: the alert and the Shopify sync went out the first time.
      return NextResponse.json({ ...claim.body, followUps: [], replayed: true }, { status: claim.status });
    }
    if (claim.kind === 'busy') {
      return NextResponse.json({ error: 'This was already sent and is being recorded. Check it before entering it again.', duplicate: true }, { status: 409 });
    }
    if (claim.kind === 'foreign') {
      return NextResponse.json({ error: 'That request id is already used for another change.', duplicate: true }, { status: 409 });
    }
  }

  const perform = async (): Promise<NextResponse> => {
    try {
      switch (op) {
        case 'recordPayment': {
          const invoiceId = text(body.invoiceId);
          const amount = Number(body.amount);
          const date = checkIsoDate(text(body.date) || new Date().toISOString(), 'The payment date');
          if (!invoiceId || !Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'A positive amount is required.' }, { status: 400 });
          checkMoney(amount, 'The payment', { positive: true });
          const invoice = await recordInvoicePayment(adminPort,
            { invoiceId, amount, date, method: text(body.method) || undefined, reference: text(body.reference) || undefined, requestId: requestId ?? undefined },
            { log, notify: id => alert({ event: 'payment', id, payment: { amount, date } }) });
          return NextResponse.json({ ok: true, invoice, followUps });
        }

        case 'recordOrderAdvance': {
          const orderId = text(body.orderId);
          const hasExchange = (body.exchange !== undefined && body.exchange !== null) || (Array.isArray(body.exchanges) && body.exchanges.length > 0);
          // Cash may be 0 or left out when an exchange comes with it; one of the two must be above 0.
          const amount = body.amount === undefined || body.amount === null ? 0 : Number(body.amount);
          if (!orderId || !Number.isFinite(amount) || amount < 0 || (!hasExchange && amount <= 0)) return NextResponse.json({ error: 'A positive amount is required.' }, { status: 400 });
          // The row is checked in the write (checkAdvanceExchange): an InputError answers 400.
          const exchange = body.exchange !== undefined && body.exchange !== null ? (body.exchange as ExchangeEntry) : undefined;
          const exchanges = Array.isArray(body.exchanges) ? (body.exchanges as ExchangeEntry[]) : undefined;
          const order = await recordOrderAdvance(adminPort,
            { orderId, amount, exchange, exchanges, notes: text(body.notes) || undefined, method: text(body.method) || undefined, requestId: requestId ?? undefined }, { log });
          return NextResponse.json({ ok: true, order, followUps });
        }

        case 'setOrderStatus': {
          const orderId = text(body.orderId);
          const status = text(body.status) as SettableStatus;
          if (!orderId || !(ORDER_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          // A refund is "Refund order" (the invoice undone, stock back, the delete code), never a relabel.
          if (status === 'Refunded') return NextResponse.json({ error: 'Refund an order from its page (Refund order).' }, { status: 400 });
          const out = await setOrderStatus(adminPort, { orderId, status, from: text(body.from) || undefined }, { log, notify: id => alert({ event: 'order-status', id, status }) });
          // Cancelled drops the order's Shopify draft, as the browser does.
          if (status === 'Cancelled') followUps.push({ path: '/api/shopify/sync/order', body: { orderId, action: 'cancel' } });
          return NextResponse.json({ ok: true, ...out, alerted: alertsOnStatus(status), followUps });
        }

        case 'setPieceDone': {
          const orderId = text(body.orderId);
          const index = Number(body.index);
          if (!orderId || !Number.isInteger(index)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          const out = await setOrderPieceDone(adminPort, { orderId, index, done: body.done === true },
            { log, notify: id => alert({ event: 'order-status', id, status: 'Completed' }) });
          return NextResponse.json({ ok: true, ...out, followUps });
        }

        case 'createInvoice': {
          // A new sale, or an invoice edited (the sale page's edit: the same write, keeping its number, its
          // payments and its date). The pieces are the phone's copies of the stock, perhaps re-priced by hand,
          // as the browser's cart holds them.
          const editing = text(body.existingInvoiceId);
          const cart = Array.isArray(body.cart) ? (body.cart as SaleLine[]).filter((l) => l && typeof l.sku === 'string' && l.sku) : [];
          if (!cart.length) return NextResponse.json({ error: 'The sale has no pieces.' }, { status: 400 });
          // No sale without a name, from any app or version (lib/taken-by.ts).
          if (takenByBlank(body.takenBy)) return NextResponse.json({ error: TAKEN_BY_MISSING, field: 'takenBy' }, { status: 400 });
          // The invoice's own pieces are sold already, to it: an edit keeps them without asking the stock.
          const onInvoice = new Set<string>();
          if (editing) {
            const held = await adminDb.collection('invoices').doc(editing).get();
            if (!held.exists) return NextResponse.json({ error: `Invoice ${editing} not found.` }, { status: 404 });
            const lines = held.data()?.items;
            for (const l of (Array.isArray(lines) ? lines : Object.values(lines || {})) as { sku?: string }[]) if (l?.sku) onInvoice.add(l.sku);
          }
          // A phone's stock can be seconds old: a piece sold meanwhile is refused, never sold twice.
          // A piece described at the counter for this bill (NEW-…, lib/sku.ts) was never stock; it is
          // refused only once sold, so a save sent again after a dropped line is not a second sale.
          const stock = await Promise.all(cart.map((l) => adminDb.collection(isOneOffSku(l.sku) ? 'sold_products' : 'products').doc(l.sku).get()));
          const gone = cart.filter((l, i) => !onInvoice.has(l.sku) && (isOneOffSku(l.sku) ? stock[i].exists : !stock[i].exists))
            .map((l) => isOneOffSku(l.sku) ? `${l.name || 'a new piece'} (already sold)` : l.sku);
          if (gone.length) return NextResponse.json({ error: `No longer in stock: ${gone.join(', ')}.` }, { status: 409 });
          const customer = (body.customer || {}) as SaleInput['customer'];
          const invoice = await createInvoice(adminPort, {
            cart,
            ...(editing && { existingInvoiceId: editing }),
            customer: { ...(text(customer.id) && { id: text(customer.id) }), name: text(customer.name) || 'Walk-in Customer', ...(text(customer.phone) && { phone: text(customer.phone) }) },
            rates: (body.rates || {}) as SaleInput['rates'],
            discountAmount: Number(body.discountAmount) || 0,
            exchanges: Array.isArray(body.exchanges) ? (body.exchanges as SaleInput['exchanges']) : [],
            delivery: body.delivery as SaleInput['delivery'],
            takenBy: text(body.takenBy) || undefined,
            hideRates: body.hideRates === true,
            internalNote: text(body.internalNote) || undefined,
            payments: Array.isArray(body.payments) ? (body.payments as SaleInput['payments']) : [],
            costRate24k: Number(body.costRate24k) || undefined,
            requestId: requestId ?? undefined,
          }, { log, notify: (id) => alert({ event: 'sale', id }), ...(!editing && takenAt(body.clientAt) ? { now: () => takenAt(body.clientAt)! } : {}) });
          return NextResponse.json({ ok: true, invoice, followUps });
        }

        case 'createOrder': {
          // The same createOrder the browser and the shop floor run: one numbering, one rate snapshot.
          const order = body.order as Record<string, unknown> | undefined;
          if (!order || !Array.isArray(order.items) || order.items.length === 0) {
            return NextResponse.json({ error: 'An order needs at least one piece.' }, { status: 400 });
          }
          // No order without a name, from any app or version (lib/taken-by.ts).
          if (takenByBlank(order.takenBy)) return NextResponse.json({ error: TAKEN_BY_MISSING, field: 'takenBy' }, { status: 400 });
          const created = await createOrder(adminPort, order as never, {
            // A new customer as the browser makes one (store.ts addCustomer).
            createCustomer: async (c) => {
              const id = `cust-${Date.now()}`;
              await adminDb.collection('customers').doc(id).set({ id, name: c.name, phone: normalizePhoneNumber(c.phone) || '', email: '', address: '' });
              await log('customer.create', `Created customer: ${c.name}`, `ID: ${id}`, id);
              return { id, name: c.name };
            },
            normalizePhone: (v) => normalizePhoneNumber(v),
            clean: cleanObject,
          }, { log, notify: (id) => alert({ event: 'order', id }), ...(takenAt(body.clientAt) ? { now: () => takenAt(body.clientAt)! } : {}) });
          return NextResponse.json({ ok: true, order: created, followUps });
        }

        case 'updateOrder': {
          // Edit order: the order form's "Save Changes" (lib/writes/update-order.ts, the browser's own write).
          const orderId = text(body.orderId);
          const sent = (body.order || {}) as Record<string, unknown>;
          const items = Array.isArray(sent.items) ? (sent.items as Record<string, unknown>[]).filter((i) => i && typeof i === 'object') : [];
          if (!orderId || !items.length) return NextResponse.json({ error: 'An order needs at least one piece.' }, { status: 400 });
          const onFile = await adminDb.collection('orders').doc(orderId).get();
          if (!onFile.exists) return NextResponse.json({ error: `Order ${orderId} not found.` }, { status: 404 });
          const stored = (onFile.data()?.items || []) as Record<string, unknown>[];
          const edit: Record<string, unknown> = {};
          for (const key of ORDER_EDIT_FIELDS) {
            if (!(key in sent)) continue;
            const v = sent[key];
            if (v === null) { if (ORDER_CLEARABLE.has(key)) edit[key] = null; continue; }
            if (ORDER_MONEY.has(key)) {
              const n = Number(v);
              if (!Number.isFinite(n) || n < 0) return NextResponse.json({ error: `${key} must be a figure of 0 or more.` }, { status: 400 });
              edit[key] = n;
            } else edit[key] = v;
          }
          // An edit cannot leave the order without a name, unless the customer placed it online (lib/taken-by.ts).
          {
            const before = onFile.data() || {};
            const after = 'takenBy' in edit ? edit.takenBy : before.takenBy;
            const miss = takenByProblem(after, { id: orderId, ...before });
            if (miss) return NextResponse.json({ error: miss, field: 'takenBy' }, { status: 400 });
          }
          // The phone sends each piece with the index it had: the form's fields go over the stored piece, so
          // what the form does not show (finished, given, its sample photo) stays as it was. A new picture
          // replaces the old one; the same picture sent again is kept (splitItemPhotos).
          edit.items = items.map((raw) => {
            const { editIndex, ...piece } = raw;
            const at = Number(editIndex);
            const base: Record<string, unknown> = Number.isInteger(at) && at >= 0 && at < stored.length ? { ...stored[at] } : { isCompleted: false };
            // A picture sent with the piece is compared with the stored one by updateOrder (same bytes: kept; else replaced).
            const merged: Record<string, unknown> = { ...base, ...piece };
            // A karigar taken off in the form: the field goes (null would read as a karigar named "null").
            if (piece.karigarId === null) delete merged.karigarId;
            return merged;
          });
          // The advance the form opened on: an advance typed lower is then a correction (update-order.ts reconcileOrderMoney).
          const seen = Number(sent.advanceSeen);
          if (sent.advanceSeen != null && Number.isFinite(seen)) edit.advanceSeen = seen;
          let out;
          try {
            out = await updateOrder(adminPort, { orderId, edit: edit as never }, { clean: cleanObject },
              { log, notifyStatus: (id, status) => alert({ event: 'order-status', id, status }) });
          } catch (e) {
            if (e instanceof OrderMoneyRefusal) return NextResponse.json({ error: e.message }, { status: 409 });
            throw e;
          }
          return NextResponse.json({ ok: true, order: out, followUps });
        }

        case 'finalizeOrder': {
          // Finalize & invoice (lib/writes/finalize-order.ts, the browser's own): each piece at the figures typed.
          const orderId = text(body.orderId);
          const raw = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
          if (!orderId || !raw.length) return NextResponse.json({ error: 'An order and its pieces are needed.' }, { status: 400 });
          const figure = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) && n >= 0 ? n : NaN; };
          const items: FinalizedItem[] = [];
          for (const it of raw) {
            const f = {
              finalWeightG: figure(it?.finalWeightG), finalMakingCharges: figure(it?.finalMakingCharges),
              finalDiamondCharges: figure(it?.finalDiamondCharges), finalStoneCharges: figure(it?.finalStoneCharges),
              finalManualPrice: figure(it?.finalManualPrice),
              finalWastagePercentage: it?.finalWastagePercentage == null ? undefined : figure(it.finalWastagePercentage),
            };
            if (Object.values(f).some((v) => typeof v === 'number' && Number.isNaN(v))) {
              return NextResponse.json({ error: 'Every weight and charge must be a figure of 0 or more.' }, { status: 400 });
            }
            const manual = it?.isManualPrice === true;
            if (!manual && f.finalWeightG <= 0) return NextResponse.json({ error: 'Weight must be a positive number.' }, { status: 400 });
            items.push({
              description: text(it?.description), metalType: it?.metalType as FinalizedItem['metalType'],
              ...(text(it?.karat) && { karat: text(it?.karat) as FinalizedItem['karat'] }),
              ...f, isManualPrice: manual,
            } as FinalizedItem);
          }
          const discount = figure(body.additionalDiscount);
          if (Number.isNaN(discount)) return NextResponse.json({ error: 'Discount cannot be negative.' }, { status: 400 });
          // Rates typed at Finalize win over the booked ones; a blank or 0 is "no change", anything else is checked.
          const typedRates: Partial<Record<RateField, number>> = {};
          const sentRates = body.ratesApplied && typeof body.ratesApplied === 'object' ? (body.ratesApplied as Record<string, unknown>) : {};
          for (const f of RATE_FIELDS) {
            const v = sentRates[f];
            if (v === undefined || v === null || v === '' || Number(v) === 0) continue;
            typedRates[f] = checkMoney(v, 'A per-gram rate', { positive: true });
          }
          const before = (await adminDb.collection('orders').doc(orderId).get()).data() as { shopifyDraftOrderId?: string } | undefined;
          const invoice = await finalizeOrder(adminPort, {
            orderId, items, additionalDiscount: discount,
            ...(Object.keys(typedRates).length ? { ratesApplied: typedRates } : {}),
            costRate24k: Number(body.costRate24k) > 0 ? Number(body.costRate24k) : undefined,
          }, { clean: cleanObject }, { log });
          // The order's Shopify draft goes, as the browser cancels it: the invoice is the record now.
          if (before?.shopifyDraftOrderId) followUps.push({ path: '/api/shopify/sync/order', body: { orderId, action: 'cancel' } });
          return NextResponse.json({ ok: true, invoice, followUps });
        }

        case 'addRepair': {
          const r = (body.repair || {}) as NewRepair;
          const pieces = Array.isArray(r.pieces) ? r.pieces.filter((p) => p && text(p.item)) : [];
          if (!pieces.length) return NextResponse.json({ error: 'A repair needs at least one piece.' }, { status: 400 });
          // The highest number on file is a floor for the counter, as the browser's addRepair has it, so a
          // settings document from before repairs existed cannot reissue a number.
          const held = await adminDb.collection('repairs').select().get();
          const floor = held.docs.reduce((m, d) => {
            const n = Number(String(d.id).replace(/^REP-/, ''));
            return Number.isFinite(n) && n > m ? n : m;
          }, 0);
          const repair = await addRepair(adminPort, {
            ...r, pieces,
            // Blank stays blank, as the browser saves it: the walk-in wording is the screens' to say.
            customerName: text(r.customerName),
            advance: Number(r.advance) > 0 ? Number(r.advance) : undefined,
          }, { floor }, { log });
          return NextResponse.json({ ok: true, repair, followUps });
        }

        case 'setRepairStatus': {
          const id = text(body.repairId);
          const status = text(body.status) as RepairStatus;
          if (!id || !(REPAIR_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          await setRepairStatus(adminPort, id, status, { from: text(body.from) || undefined }, { log });
          return NextResponse.json({ ok: true, repairId: id, status, followUps });
        }

        case 'recordRepairPayment': {
          const id = text(body.repairId);
          const amount = Number(body.amount);
          if (!id || !Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'A positive amount is required.' }, { status: 400 });
          checkMoney(amount, 'The payment', { positive: true });
          await recordRepairPayment(adminPort, id, {
            ...(requestId && { id: `pay-${requestId}` }),
            amount, date: checkIsoDate(text(body.date) || new Date().toISOString(), 'The payment date'),
            ...(text(body.method) && { method: text(body.method) as never }),
            ...(text(body.note) && { note: text(body.note) }),
          }, { log });
          return NextResponse.json({ ok: true, repairId: id, followUps });
        }

        case 'addExpense': {
          const amount = Number(body.amount);
          const description = text(body.description);
          if (!description || !Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'A description and a positive amount are needed.' }, { status: 400 });
          checkMoney(amount, 'The expense', { positive: true });
          const paidBy = text(body.paidBy);
          const expense = await addExpense(adminPort, {
            date: checkIsoDate(text(body.date) || new Date().toISOString(), 'The expense date'),
            category: text(body.category) || 'Other',
            description, amount,
            ...(paidBy === 'ammar' || paidBy === 'mina' || paidBy === 'business' ? { paidBy } : {}),
            ...(text(body.karigarId) && { karigarId: text(body.karigarId) }),
            // The karigar's hisaab it is filed under, as the expense form's "Hisaab" field.
            ...(text(body.karigarId) && text(body.batchId) && { batchId: text(body.batchId) }),
            // A partner's salary names the partner, as the Shareholders page files it (lib/shareholders.ts).
            ...(text(body.category) === 'Partner Salary' && SHAREHOLDERS.some((p) => p.id === text(body.shareholderId)) && { shareholderId: text(body.shareholderId) }),
          }, { log });
          return NextResponse.json({ ok: true, expense, followUps });
        }

        case 'addGivenItem': {
          const description = text(body.description);
          const recipientName = text(body.recipientName);
          const recipientType = text(body.recipientType);
          if (!description || !recipientName || !['karigar', 'customer', 'other'].includes(recipientType)) {
            return NextResponse.json({ error: 'What was given, and to whom, are needed.' }, { status: 400 });
          }
          // Who at the shop gave it: the name sent if it is one of the shop's, else the signed-in person
          // (an app that predates the field still records it).
          const sentBy = text(body.givenBy);
          const givenBy = sentBy && STORE_TAKEN_BY.includes(sentBy) ? sentBy : personFor(email);
          const item = await addGivenItem(adminPort, {
            date: text(body.date) || new Date().toISOString(),
            description, recipientName, recipientType: recipientType as never,
            ...(text(body.recipientId) && { recipientId: text(body.recipientId) }),
            ...(givenBy && { givenBy }),
            ...(text(body.notes) && { notes: text(body.notes) }),
            status: 'out',
          } as never, { log });
          return NextResponse.json({ ok: true, item, followUps });
        }

        case 'markGivenReturned': {
          const id = text(body.id);
          if (!id) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          const snap = await adminDb.collection('given_items').doc(id).get();
          if (!snap.exists) return NextResponse.json({ error: 'No such item' }, { status: 404 });
          await markGivenItemReturned(adminPort, id, text(body.returnedDate) || new Date().toISOString(), snap.data() as never, { log });
          return NextResponse.json({ ok: true, id, followUps });
        }

        case 'setRates': {
          // Unchanged figures still stamp the day: the website sells only at a rate set in the last 36 hours.
          const out = await setRates(adminPort, {
            rates: cleanRates((body.rates as Record<string, unknown>) || {}),
            by: personFor(email) || email,
            mainKey: mainRate(STORE_CONFIG.defaultMetal).key,
            // gold.pk when the rates were filled from it (the rate sheet's button), else the app itself.
            source: text(body.source) === 'gold.pk' ? 'gold.pk' : caller.agent ? `an AI (${caller.agent})` : 'the iPhone app',
          }, { log });
          return NextResponse.json({ ok: true, ...out, followUps });
        }

        case 'setPieceKarigar': {
          const orderId = text(body.orderId);
          const index = Number(body.index);
          if (!orderId || !Number.isInteger(index)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          const karigarId = text(body.karigarId) || null;
          const karigar = karigarId && karigarId !== 'none' ? await adminDb.collection('karigars').doc(karigarId).get() : null;
          const out = await setOrderPieceKarigar(adminPort, { orderId, index, karigarId, karigarName: karigar?.data()?.name }, { log });
          return NextResponse.json({ ok: true, ...out, followUps });
        }

        case 'setPieceGiven': {
          const orderId = text(body.orderId);
          const index = Number(body.index);
          if (!orderId || !Number.isInteger(index)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
          const givenAt = body.given === true ? (text(body.givenAt) || new Date().toISOString()) : null;
          const out = await setOrderPieceGiven(adminPort, { orderId, index, givenAt });
          return NextResponse.json({ ok: true, ...out, followUps });
        }

        case 'syncHisaab': {
          if (Date.now() - lastHisaabSync < 120_000) return NextResponse.json({ ok: true, skipped: true, followUps });
          lastHisaabSync = Date.now();
          const [inv, hs, cs] = await Promise.all(['invoices', 'hisaab', 'customers'].map((c) => adminDb.collection(c).get()));
          const all = (snap: typeof inv) => snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }));
          const plan = planHisaabSync(all(inv), all(hs), all(cs));
          const writes: ((b: ReturnType<typeof adminPort.batch>) => void)[] = [
            ...plan.deletes.map((id) => (b: ReturnType<typeof adminPort.batch>) => b.delete('hisaab', id)),
            ...plan.updates.map((u) => (b: ReturnType<typeof adminPort.batch>) => b.update('hisaab', u.id, u.patch)),
            ...plan.creates.map((r) => (b: ReturnType<typeof adminPort.batch>) => b.set('hisaab', adminPort.newId('hisaab'), r as unknown as Record<string, unknown>)),
          ];
          for (let i = 0; i < writes.length; i += 450) {
            const b = adminPort.batch();
            writes.slice(i, i + 450).forEach((w) => w(b));
            await b.commit();
          }
          return NextResponse.json({ ok: true, deleted: plan.deletes.length, updated: plan.updates.length, created: plan.creates.length, followUps });
        }

        case 'setCustomerSizes': {
          const customerId = text(body.customerId);
          const sizes = Object.fromEntries(Object.entries((body.sizes || {}) as Record<string, unknown>)
            .filter(([k, v]) => SIZE_FIELDS.has(k) && text(v)).map(([k, v]) => [k, text(v)]));
          if (!customerId || !Object.keys(sizes).length) return NextResponse.json({ error: 'A customer and a size are needed.' }, { status: 400 });
          const ref = adminDb.collection('customers').doc(customerId);
          if (!(await ref.get()).exists) return NextResponse.json({ error: 'No such customer.' }, { status: 409 });
          await ref.set(sizes, { merge: true });
          await log('customer.update', 'Sizes saved to the profile', Object.entries(sizes).map(([k, v]) => `${k}: ${v}`).join(', '), customerId);
          return NextResponse.json({ ok: true, sizes, followUps });
        }

        case 'updateSettings': {
          // A list of what may change, not of what may not: the rates, the lock, the counters and every
          // key are never here (setRates and the ERP's own screens keep them).
          const cleaned = cleanSettingsPatch(body.patch);
          if (!cleaned.ok) return NextResponse.json({ error: cleaned.error }, { status: 400 });
          // Only the delta, merged: a field the phone did not send is never put back to an old value.
          await adminDb.collection('app_settings').doc('global').set(cleaned.patch, { merge: true });
          // The names of what changed, never the values (bank numbers, phones).
          await log('settings.update', 'Settings changed', `${Object.keys(cleaned.patch).join(', ')} · by ${personFor(email) || email}`);
          return NextResponse.json({ ok: true, changed: Object.keys(cleaned.patch), followUps });
        }

        case 'addCustomer': {
          const name = text(body.name);
          if (!name) return NextResponse.json({ error: 'A name is required.' }, { status: 400 });
          // The browser's shape (store.ts addCustomer), and only these fields, whatever else was posted.
          const id = `cust-${Date.now()}`;
          const customer = {
            id, name,
            phone: normalizePhoneNumber(text(body.phone)) || '',
            email: text(body.email),
            address: text(body.address),
            ...(text(body.source) && { source: text(body.source) }),
          };
          await adminDb.collection('customers').doc(id).set(customer);
          await log('customer.create', `Created customer: ${name}`, `ID: ${id}`, id);
          return NextResponse.json({ ok: true, customer, followUps });
        }
      }
      for (const g of GROUPS) {
        if (!(op in g.roles)) continue;
        const res = await g.run(op, body, { email, log, alert, followUps });
        if (res) return res;
      }
      return NextResponse.json({ error: 'Unknown operation', op }, { status: 400 });
    } catch (e) {
      const refused = moveRefusedResponse(e);
      if (refused) return refused;
      const message = e instanceof Error ? e.message : 'Not saved.';
      console.error('[/api/app/write]', op, message);
      if (e instanceof InputError) return NextResponse.json({ error: message }, { status: 400 });
      return NextResponse.json({ error: message }, { status: /no longer in stock|not found|no such|invoiced|not on this order|already exists|more than the invoice|has changed since/i.test(message) ? 409 : 500 });
    }
  };

  let res: NextResponse;
  try { res = await perform(); } catch (e) {
    if (requestId) await releaseRequest(requestId);
    throw e;
  }
  if (requestId) {
    if (res.status >= 300) await releaseRequest(requestId);
    else await finishRequest(requestId, res.status, await res.clone().json().catch(() => ({ ok: true })));
  }
  return res;
}
