import { STORE_TAKEN_BY } from './store-config';

import { ORDER_PHOTOS, droppedPhotoIds, splitItemPhotos } from '@/lib/order-photos';
import { withItemDetails, type InvoiceItemDetails } from '@/lib/workshop-details';
import { withOrderItemDetails } from '@/lib/writes/piece-details';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { staticCategories, categoryTitle, categorySingular, type Category } from './categories';
import type { MetalType, KaratValue } from './materials';
import { persist, createJSONStorage, StateStorage } from 'zustand/middleware';
import { formatISO, subDays } from 'date-fns';
import { doc, getDoc, setDoc, collection, getDocs, writeBatch, deleteDoc, query, orderBy, where, onSnapshot, addDoc, runTransaction, getDocsFromCache, updateDoc, deleteField, Timestamp, serverTimestamp } from 'firebase/firestore';
import { phoneticKey } from '@/lib/voice/phonetics';
import { db, auth, firebaseConfig } from '@/lib/firebase';
import { getInvoiceAdjustmentsAmount } from '@/lib/financials';
import { normalizePhoneNumber } from '@/lib/utils';
import { auth as firebaseAuth } from '@/lib/firebase';
import { askDeleteCode, NOT_DELETED } from '@/lib/delete-code';
import { newShareToken } from '@/lib/share-token';
import { changedRates, mainRate, type RateKey } from '@/lib/rates';
import { personFor } from '@/lib/people';
import type { StoredLabelLayout } from '@/lib/label-layout';
import type { StoredLabelLive } from './label-live';


// --- Firestore Collection Names ---
export { staticCategories, categoryTitle, categorySingular };
export type { Category };

const FIRESTORE_COLLECTIONS = {
  SETTINGS: "app_settings",
  PRODUCTS: "products",
  SOLD_PRODUCTS: "sold_products",
  CUSTOMERS: "customers",
  KARIGARS: "karigars",
  INVOICES: "invoices",
  ORDERS: "orders",
  CATEGORIES: "categories",
  HISAAB: "hisaab",
  EXPENSES: "expenses",
  ADDITIONAL_REVENUE: "additional_revenue",
  KARIGAR_BATCHES: "karigar_batches",
  ACTIVITY_LOG: "activity_log",
  GIVEN_ITEMS: "given_items",
  SILVER_TRANSACTIONS: "silver_transactions",
  VOICE_ALIASES: "voice_aliases",
  KARIGAR_JOBS: "karigar_jobs",
  REPAIRS: "repairs",
};
const GLOBAL_SETTINGS_DOC_ID = "global";


// --- Helper Functions and Constants ---
// Both moved to ./pricing with the maths that uses them.
const MENS_RING_CATEGORY_ID_INTERNAL = 'cat018';

/**
 * Outbound POS → Shopify sync, OFF.
 *
 * With this false, nothing you do in the POS creates or updates a record on
 * the storefront: no draft order per POS order, no Shopify order per invoice,
 * no customer push. Shopify → POS import is unaffected and still runs from
 * Settings.
 *
 * Retractions (`cancel` / `refund`) deliberately still fire. They only close
 * out orders that were pushed to Shopify previously; blocking them would leave
 * a refunded sale sitting live on the storefront with no way to take it down
 * from here.
 *
 * Flip to true to restore two-way behaviour.
 */
const PUSH_TO_SHOPIFY = false;

/**
 * Every delete asks for the house's delete code first (lib/delete-code.ts; owner, 2026-10-01).
 * Thrown, not returned, so a page that says "Deleted" after the call never says it falsely.
 */
async function requireDeleteCode(what: string): Promise<void> {
  if (!(await askDeleteCode(what))) throw new Error(NOT_DELETED);
}

/**
 * A fire-and-forget POST to one of the ERP's own Shopify routes, as the signed-in user:
 * they refuse anyone else since 2026-09-30 (lib/erp-gate.ts). A sync must never block or
 * fail a sale, so nothing here is awaited by the caller.
 */
function postShopify(path: string, body: unknown): void {
  (async () => {
    let token = '';
    try { token = (await firebaseAuth?.currentUser?.getIdToken()) || ''; } catch { /* signed out */ }
    await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
  })().catch(() => { /* fire-and-forget */ });
}

/**
 * Fire-and-forget Shopify sync. Idempotent on the server; safe to call from
 * any invoice mutation. Skipped for SHOPIFY-originated docs and during SSR.
 */
function syncInvoiceShopify(invoiceId: string | undefined | null, action: 'upsert' | 'cancel' | 'refund' = 'upsert') {
  if (!invoiceId) return;
  if (typeof window === 'undefined') return;
  if (invoiceId.startsWith('SHOPIFY-')) return;
  if (!PUSH_TO_SHOPIFY && action === 'upsert') return;
  postShopify('/api/shopify/sync/invoice', { invoiceId, action });
}

/** Fire-and-forget Shopify sync targeting a Shopify order id directly. Used
 * when there is no live invoice doc (e.g. order was reverted before refund). */
function syncShopifyOrderById(shopifyOrderId: string | undefined | null, action: 'cancel' | 'refund') {
  if (!shopifyOrderId) return;
  if (typeof window === 'undefined') return;
  postShopify('/api/shopify/sync/invoice', { shopifyOrderId, action });
}

/**
 * Fire-and-forget draft-order sync for an in-progress POS order. Idempotent
 * server-side. Skipped during SSR.
 */
function syncOrderShopify(orderId: string | undefined | null, action: 'upsert' | 'cancel' = 'upsert') {
  if (!orderId) return;
  if (typeof window === 'undefined') return;
  if (!PUSH_TO_SHOPIFY && action === 'upsert') return;
  postShopify('/api/shopify/sync/order', { orderId, action });
}


/**
 * Fire-and-forget WhatsApp alert, sent as a PDF to every number in Settings (owner, 2026-10-01:
 * "send all whatsapp messages/alerts/reports as proper structured pdfs only"). The app only names
 * the record; the server reads it, checks Settings' switches and builds the document
 * (lib/notifications/send-alert.ts). Posted after staff writes too, which never alerted before.
 * A failed alert must never block or fail a sale, so nothing here throws.
 */
function notifyAlert(alert: { event: 'sale' | 'payment' | 'order' | 'order-status'; id: string; payment?: { amount: number; date: string }; status?: OrderStatus }) {
  if (typeof window === 'undefined') return;
  (async () => {
    let token = '';
    try { token = (await firebaseAuth?.currentUser?.getIdToken()) || ''; } catch { /* signed out */ }
    await fetch('/api/notifications/alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(alert),
      keepalive: true,
    });
  })().catch(e => console.warn('[alert] not sent:', e));
}

async function deleteCollection(collectionName: string) {
  if (!db || typeof db.app === 'undefined') {
    console.error(`Firestore instance is not available. Cannot delete collection ${collectionName}.`);
    return;
  }
  const collectionRef = collection(db, collectionName);
  const snapshot = await getDocs(collectionRef);
  
  if (snapshot.empty) {
    console.log(`Collection '${collectionName}' is already empty.`);
    return;
  }

  // Firestore allows a maximum of 500 operations in a single batch.
  const batchSize = 500;
  const batches = [];
  for (let i = 0; i < snapshot.docs.length; i += batchSize) {
    const batch = writeBatch(db);
    snapshot.docs.slice(i, i + batchSize).forEach(doc => {
      batch.delete(doc.ref);
    });
    batches.push(batch);
  }

  await Promise.all(batches.map(b => b.commit()));
  console.log(`All documents in collection '${collectionName}' have been deleted.`);
}


// Pricing lives in ./pricing so the server can use it too; re-exported here
// because every existing caller imports it from the store.
export { calculateProductPrice } from './pricing';
import { planHisaabSync } from './writes/hisaab-sync';
import { _calculateProductCostsInternal, calculateProductCosts, GOLD_COIN_CATEGORY_ID_INTERNAL, DEFAULT_KARAT_VALUE_FOR_CALCULATION_INTERNAL } from './pricing';
import { finalizedItemCosts, orderInvoiceRates, type FinalizedItem, type RateField } from './order-finalize';

// --- Type Definitions ---
export type { MetalType, KaratValue } from './materials';
import type { OverheadItem, OverheadPlan } from '@/lib/overheads';
import { roleForEmail, isStaffCollection, MARKETING_COLLECTIONS } from '@/lib/roles';
import { devRole, DEV_ROLE_HEADER } from '@/lib/dev-role';

/** The role the app should behave as: a dev preview wins over the real one. */
function effectiveRole(): 'owner' | 'staff' | 'marketing' | 'none' {
  return devRole() ?? roleForEmail(auth?.currentUser?.email);
}

/** Staff and marketing accounts have no Firestore access: their store reads through /api/staff/* (roles.ts). */
const readsThroughServer = (): boolean => { const r = effectiveRole(); return r === 'staff' || r === 'marketing'; };
import { clientPort } from '@/lib/db-client-port';
import { recordInvoicePayment, removeInvoicePayment } from '@/lib/writes/invoice-payment';
import { payBackCredit as writePayBackCredit } from '@/lib/writes/invoice-credit-payback';
import { type ExchangeEntry, exchangeTotal, invoiceExchangeFields, orderExchanges } from '@/lib/exchange';
import { orderAdvanceLines } from '@/lib/order-payment';
import { statusFromPieces } from '@/lib/order-stage';
import { isWalkInName, shouldCreateCustomer } from '@/lib/walk-in';
import { createOrder } from '@/lib/writes/create-order';
import { orderEditPatch } from '@/lib/writes/update-order';
import { finalizeHisaabRow, invoiceFromOrder } from '@/lib/writes/finalize-order';
import { setInvoiceCustomer as writeInvoiceCustomer } from '@/lib/writes/invoice-customer';
import { recordOrderAdvance as writeOrderAdvance } from '@/lib/writes/order-advance';
import { settleInvoicePayment as writeSettleInvoice, settleOrderAdvance as writeSettleOrder } from '@/lib/writes/settle';
import { deleteAdvanceWhat, deleteOrderAdvance as writeDeleteOrderAdvance, removeOrderPiece as writeRemoveOrderPiece } from '@/lib/writes/order-pieces';
import { rateChangeLog, rateConfirmLog } from '@/lib/writes/rates';
import { createInvoice as createInvoiceWrite } from '@/lib/writes/create-invoice';
import { addExpense as writeAddExpense } from '@/lib/writes/expenses';
import { settlePayBatch as writeSettlePayBatch, startPayBatch as writeStartPayBatch, WorkshopRefusal } from '@/lib/writes/workshop-admin';
import { mergeCustomers as writeMergeCustomers } from '@/lib/writes/customer-admin';
import { addGivenItem as writeAddGiven, markGivenItemReturned as writeGivenReturned } from '@/lib/writes/given';
import { addKarigar as writeAddKarigar, updateCustomer as writeUpdateCustomer, updateKarigar as writeUpdateKarigar } from '@/lib/writes/people';
import { addRepair as writeAddRepair, recordRepairPayment as writeRepairPayment, setRepairStatus as writeRepairStatus } from '@/lib/writes/repairs';
import { addProduct as writeAddProduct, updateProduct as writeUpdateProduct } from '@/lib/writes/products';
import { deleteProduct as writeDeleteProduct, deleteProductWhat } from '@/lib/writes/product-delete';
import { alertsOnStatus, orderStatusPatch, pieceDonePatch, pieceGivenPatch, pieceKarigarPatch } from '@/lib/writes/order-status';
import { ORDER } from '@/lib/machines';
import { assertMove, MoveRefused } from '@/lib/machines/machine';
import { STORE_CONFIG } from '@/lib/store-config';
import { canHoldCredit, creditDescription, inCredit, isCreditRow } from '@/lib/invoice-credit';
import { owesMoney, rupees } from '@/lib/money';
import { withDiscount } from '@/lib/invoice-actions';
import { visibleInterval } from '@/lib/visible-interval';
export type { OverheadItem, OverheadPlan };

export { METAL_TYPES, KARAT_VALUES, metalLabel, karatLabel, describeMetal } from './materials';
/** Retired colour options are kept in the union so settings documents written
 *  before they were removed still typecheck; only AVAILABLE_THEMES is offered. */
export type RetiredThemeKey = 'forest' | 'ocean' | 'sunset' | 'amethyst' | 'quartz' | 'slate' | 'latte' | 'mint' | 'gold' | 'red';
export type ThemeKey = 'default' | 'taheri' | RetiredThemeKey;

export interface Theme {
  key: ThemeKey;
  name: string;
  primaryColorHsl: string;
}

export const AVAILABLE_THEMES: Theme[] = [
    { key: 'default', name: 'Light', primaryColorHsl: '220.9 39.3% 11%' },
    // The house's own dark palette — which house, globals.css decides by brand.
    { key: 'taheri', name: 'Dark', primaryColorHsl: '34 36% 60%' },
];

/** Anything stored outside this set is a retired colour option — 'red' included,
 *  which is what shops already have written in Firestore. They all render as the
 *  Taheri dark palette, so the picker shows that rather than a blank, and nobody
 *  needs a settings migration to stop wearing the other shop's maroon. */
export const normalizeTheme = (t: string | undefined | null): 'default' | 'taheri' =>
    t === 'default' ? 'default' : 'taheri';

export interface FirebaseConfigStub {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
}

export type GoldRates = {
    goldRatePerGram24k: number;
    goldRatePerGram22k: number;
    goldRatePerGram21k: number;
    goldRatePerGram18k: number;
};

export interface PaymentMethod {
  id: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  iban?: string;
}

export interface Settings extends GoldRates {
  /** An owner's urgent message, shown to every signed-in person until cleared. */
  teamNote?: string;
  /** The owner's saved stone combinations ("Ruby & diamond") that complete a piece's description (setStoneCombos, lib/describe.ts). */
  stoneCombos?: string[];
  /**
   * Palladium, flat. Kept because every existing product, order and invoice was priced
   * from it, and it remains the fallback when a piece carries no karat.
   */
  palladiumRatePerGram: number;
  /** Palladium is sold at 12k and 18k here, each at its own rate. */
  palladiumRatePerGram18k: number;
  palladiumRatePerGram12k: number;
  platinumRatePerGram: number;
  silverRatePerGram: number;
  shopName: string;
  shopAddress: string;
  shopContact: string;
  shopLogoUrl?: string;
  shopLogoUrlBlack?: string;
  lastInvoiceNumber: number;
  lastOrderNumber: number;
  /** REP-000001 onwards. Missing until the first repair is written. */
  lastRepairNumber?: number;
  allowedDeviceIds: string[];
  weprintApiSkus: string[];
  paymentMethods: PaymentMethod[];
  theme: ThemeKey;
  /** Settings → Appearance → Interface style: the standard interface, or Apple's Liquid Glass (globals.css). */
  uiStyle?: 'standard' | 'glass';
  databaseLocked?: boolean; // New kill switch flag
  firebaseConfig?: FirebaseConfigStub;
  shopifyStoreDomain?: string;
  shopifyAccessToken?: string;
  shopifyLastSyncedAt?: string;
  shopifyGrantedScopes?: string;
  goldRatesLastFetchedAt?: string; // ISO string – when rates were last auto-fetched from gold.pk
  /** When any rate last moved, and who moved it (lib/people.ts name, else the email). Stamped by
   *  updateSettings on every rate change — the rate form, gold.pk, a new invoice's typed rates — and
   *  read by the top bar's rate chip and the website quote (lib/rates.ts). */
  ratesUpdatedAt?: string;
  ratesUpdatedBy?: string;
  /** Settings → Labels: the shop's tag layout (lib/label-layout.ts). Absent: the standard Zebra tag. */
  labelLayout?: StoredLabelLayout;
  /** Label LIVE on the Mac: the design, printer and which field fills each variable (lib/label-live.ts). */
  labelLive?: StoredLabelLive;
  /** Keep unfinished orders and invoices on this device and offer them back.
   *  Defaults on — losing a half-entered order is worse than an occasional prompt. */
  autoDraftForms?: boolean;
  /** The monthly overhead benchmark, versioned so editing the sheet today does
   *  not rewrite the target months already scored against — see
   *  lib/overheads.ts. Absent until the shop first saves. */
  overheadPlans?: OverheadPlan[];
  /** The first shape of the above, kept so an early save is not lost. */
  monthlyOverheads?: OverheadItem[];
  // WhatsApp Notifications
  notifEnabled?: boolean;
  notifPhones?: string[]; // recipient numbers in international format, no +, e.g. ["923262275554"]
  notifNewOrder?: boolean;
  notifOrderCompleted?: boolean;
  notifOrderCancelled?: boolean;
  notifNewInvoice?: boolean;       // real-time: a new invoice/sale was created
  notifPaymentReceived?: boolean;  // real-time: a payment was recorded on an invoice
  notifDailyReport?: boolean;      // nightly orders + invoices summary, at notifDailyReportTime
  notifDailyChecklist?: boolean;
  notifEndOfDay?: boolean;
  notifWeeklyReport?: boolean;
  notifAdsDaily?: boolean;         // 09:30 daily: yesterday's ads — spend, chats, what needs attention
  notifMonthlyReport?: boolean;    // the 1st: the month before as a PDF, every sale listed (lib/reports)
  notifOrderOverdue?: boolean; // daily check: orders Pending/In Progress for 7+ days
  notifGivenItems?: boolean;   // daily check: given items unreturned for 7+ days
  notifKarigarPayment?: boolean; // weekly check: unpaid karigar batches
  notifDailyChecklistTime?: string; // "HH:MM", default "09:00"
  notifEndOfDayTime?: string;       // "HH:MM", default "19:00"
  notifDailyReportTime?: string;    // "HH:MM", default "21:00" (times are Karachi's; lib/notifications/schedule.ts)
}


// Where a customer/sale came from — used for acquisition analytics.
export const CUSTOMER_SOURCES = ['taheri_spillover', 'referral', 'walkin', 'social_media', 'website', 'other'] as const;
export type CustomerSource = typeof CUSTOMER_SOURCES[number];
export const CUSTOMER_SOURCE_LABELS: Record<CustomerSource, string> = {
  taheri_spillover: 'Taheri Spillover',
  referral: 'Referral',
  walkin: 'Walk-in',
  // Instagram, WhatsApp statuses, a forwarded reel — anything that arrived through a feed.
  social_media: 'Social media',
  website: 'Website',
  other: 'Other',
};

export interface Customer {
  id: string; // Firestore document ID
  name: string;
  phone?: string;
  /**
   * A second number, for the customer who answers on one phone and sends photos from
   * another. Never overwritten by an import — it is the spare slot a half-matched contact
   * lands in, so the number already in the book keeps its place.
   */
  altPhone?: string;
  email?: string;
  address?: string;
  city?: string;
  country?: string;
  source?: CustomerSource; // Acquisition channel (Taheri spillover, referral, walk-in, other)
  shopifyCustomerId?: string;

  /**
   * What the shop needs to know about a body before it can make anything for it.
   *
   * Kept as free text rather than numbers on purpose: a ring size is quoted as "12",
   * "12.5", "US 6" or "Fatema's usual" depending on who is asking, and forcing that into a
   * number loses the only version anyone at the counter recognises.
   */
  ringSize?: string;
  bangleSize?: string;
  braceletSize?: string;
  chainLength?: string;

  /** ISO yyyy-mm-dd. */
  birthday?: string;
  anniversary?: string;

  /** What they like, in the shop's own words — "no rose gold", "prefers heavier sets". */
  preference?: string;
  /** Free tags carried over from the phone book: tj, hom, tc. */
  tags?: string[];
  notes?: string;

  /**
   * Removal hides a customer; it does not destroy them. Their ledger, orders and invoices
   * stay exactly where they are, and Settings > Recently removed puts them back.
   * Undefined means present.
   */
  deletedAt?: string;
}

export interface Product {
  sku: string; // Firestore document ID (use SKU as ID)
  name: string;
  categoryId: string;
  // Primary Metal
  metalType: MetalType;
  karat?: KaratValue;
  metalWeightG: number;
  // Secondary Metal (optional)
  secondaryMetalType?: MetalType;
  secondaryMetalKarat?: KaratValue;
  secondaryMetalWeightG?: number;
  // Other details
  hasStones: boolean;
  stoneWeightG: number;
  wastagePercentage: number;
  makingCharges: number;
  hasDiamonds: boolean;
  diamondCharges: number;
  stoneCharges: number;
  miscCharges: number;
  qrCodeDataUrl?: string;
  imageUrl?: string;
  stoneDetails?: string;
  diamondDetails?: string;
  // Manual Price Override fields
  isCustomPrice?: boolean;
  customPrice?: number;
  description?: string;
  /** A sale line's printed reference picture (see OrderItem.referenceImage); never stored on stock. */
  referenceImage?: string;
  printReference?: boolean;
  size?: string; // Optional ring/bracelet size (e.g. "10 Indian / 5 US"); free text
  platingType?: string;  // 925 silver only
  platingNote?: string;
  nickelFree?: boolean;
  silverRatePerGram?: number;
  shopifyProductId?: string;
  shopifyVariantId?: string;
}

export interface InvoiceItem {
  sku: string;
  /** A silver piece priced at its own all-in rate, kept so an edit prices it the same (2026-10-04). */
  silverRatePerGram?: number;
  name: string;
  categoryId: string;
  metalType: MetalType;
  karat?: KaratValue;
  metalWeightG: number;
  stoneWeightG: number;
  quantity: number; // Will always be 1 in new model, but kept for schema consistency
  unitPrice: number;
  itemTotal: number;
  metalCost: number;
  wastageCost: number;
  wastagePercentage: number;
  makingCharges: number;
  /** What the bill calls the making line ("Silver + Making"); absent: "Making". */
  makingLabel?: string;
  /** Gold set in silver (a men's ring): priced as its gold, its making covers the silver (lib/materials.ts). */
  silverWithGold?: boolean;
  diamondChargesIfAny: number;
  stoneChargesIfAny: number;
  miscChargesIfAny: number;
  stoneDetails?: string;
  diamondDetails?: string;
  isCustomPrice?: boolean;
  isManualPrice?: boolean;
  /** Kept on a fixed-price line, whose charges are 0: what tells the margin there are stones in its price. */
  hasDiamonds?: boolean;
  hasStones?: boolean;
  itemCategory?: string;
  /** See OrderItem.referenceImage / printReference. */
  referenceImage?: string;
  printReference?: boolean;
  size?: string; // Optional ring/bracelet size carried from product or order
  platingType?: string;  // 925 silver only
  platingNote?: string;
  nickelFree?: boolean;
  adminNote?: string; // Internal-only note; never printed on estimates/invoices
  // Workshop fields — a sold piece can still need bench work (resizing,
  // replating, a repair), and Shopify orders arrive here as invoices rather
  // than orders, so they need somewhere to be assigned from.
  karigarId?: string;
  isCompleted?: boolean;
  /** See OrderItem.givenAt. */
  givenAt?: string;
}

/** How the money actually arrived. Cash is the default because most of the
 *  counter trade is cash; the rest matter for reconciling against a bank. */
export const PAYMENT_TYPES = ['Cash', 'Card', 'Bank Transfer', 'Cheque'] as const;
export type PaymentType = typeof PAYMENT_TYPES[number];

/**
 * A payment taken at the counter while the invoice is being written (the cart's
 * "Payment received" rows). generateInvoice stamps it with the invoice's time and
 * files it in the payment history exactly as a later payment would be.
 */
export interface SalePayment {
  amount: number;
  method?: PaymentType;
  reference?: string;
}

export interface Payment {
  amount: number;
  date: string; // ISO string
  notes?: string;
  /** Undefined on records written before payment types existed. */
  method?: PaymentType;
  /** Cheque number, last four of the card, transfer reference. */
  reference?: string;
  /** 'credit-payback': money handed back to a customer to finish their credit (lib/writes/invoice-credit-payback.ts). A negative payment, but not a refund of the sale. */
  kind?: 'credit-payback';
  /** The change's own id (route idempotency), so a repeat is seen in the history. */
  id?: string;
}

/**
 * Where a piece is going, when it is not being handed over at the counter.
 * Shared by orders and invoices so a piece ordered for delivery keeps the same
 * address when it is finally invoiced.
 */
export interface DeliveryInfo {
  required: boolean;
  address: string;
  city?: string;
  /** Only when the person receiving is not the customer on the bill. */
  contactName?: string;
  contactPhone?: string;
  /** Instructions for whoever drops it — gate code, timing, landmark. */
  notes?: string;
  /** ISO date the customer expects it. */
  expectedDate?: string;
  /** Charged to the customer; 0 when delivery is free. */
  charge?: number;
}

export interface Invoice {
  /** Handed back for store credit (lib/store-credit.ts): the credit's id. Not a sale while it is (analytics `isSale`); its payments still came in. */
  returnedToCredit?: string;
  id: string; // Firestore document ID
  delivery?: DeliveryInfo;
  customerId?: string;
  customerName: string;
  customerContact?: string;
  items: InvoiceItem[];
  subtotal: number;
  discountAmount: number;
  /** Gold (or anything) taken in exchange, one row each — lib/exchange.ts. The three fields
   *  below are kept as totals of these rows (older invoices have only them). */
  exchanges?: ExchangeEntry[];
  exchangeDescription?: string;
  exchangeAmount1?: number;
  exchangeAmount2?: number;
  adjustmentsAmount?: number; // Shipping, taxes, or other adjustments beyond line items
  /** A Shopify sale's delivery (its shipping lines), whole rupees; carried in adjustmentsAmount, named here so it prints as Delivery. */
  deliveryCharge?: number;
  grandTotal: number;
  amountPaid: number;
  balanceDue: number;
  createdAt: string; // ISO string
  ratesApplied: Partial<Settings>;
  /**
   * Print the bill without the per-gram rates. The rates are still applied and still
   * stored -- the arithmetic is unchanged -- they are just not written on the paper.
   * Some customers are quoted a piece, not a gold price, and a rate line on the slip
   * invites a conversation the counter has already had.
   */
  hideRates?: boolean;
  /** Who wrote it. See TAKEN_BY. */
  takenBy?: TakenBy;
  /**
   * For the shop, about this sale — a resize still to do, a stone to swap, an
   * arrangement about the balance. Never printed, never sent to the customer.
   */
  internalNote?: string;
  paymentHistory: Payment[];
  sourceOrderId?: string; // Set when invoice is created from an order
  source?: string; // 'shopify_import' | 'shopify' for imported/synced orders
  notes?: string;  // import provenance / fulfilment status for Shopify orders
  shopifyFulfillment?: string;      // 'fulfilled' | 'unfulfilled' | ''
  shopifyFinancialStatus?: string;  // 'paid' | 'pending' | 'voided' | …
  /** Shopify's word, kept by its notices (lib/shopify-mirror.ts): when it was cancelled there, the payments taken there. */
  shopifyCancelledAt?: string;
  /** Where its parcel is (lib/shopify-delivery.ts), its courier number, when it arrived or came back. */
  shopifyDelivery?: string;
  shopifyTracking?: { company: string; number: string };
  shopifyDeliveryAt?: string;
  /** What TCS charged to carry its parcel, as on an order. */
  shippingCost?: import('@/lib/shipment-costs').ShippingCost;
  /** A TCS booking made from the ERP for this sale (op bookTcs), as on an order. */
  tcsConsignmentNo?: string;
  tcsBooking?: import('@/lib/tcs-booking').TcsBooking;
  /** Consignment numbers cancelled with TCS from the ERP: Shopify's tracking and the order never bring one back. */
  tcsCancelledCns?: string[];
  shopifyTransactionIds?: string[];
  shopifySyncedAt?: string;
  shopifyOrderName?: string;
  shopifyOrderId?: string;
  /** House of Mina's order WhatsApp (lib/shopify-whatsapp-server.ts): where the customer's conversation stands. */
  whatsappOrder?: { state: string; at: string };
  shopifyOrderNumber?: number;
  shopifyDraftOrderId?: string;
  shopifyCheckoutUrl?: string;
  status?: 'Refunded'; // Set when invoice has been refunded
  refundedAt?: string; // ISO string of refund time
  /** The key in the customer's link to this invoice (lib/share-token.ts); kept when it is re-saved. */
  shareToken?: string;
  /** The 24k rate typed as the sale was made, for the shop's own margin (lib/margin.ts); never shown to the customer. */
  costRate24k?: number;
  /** The last time its PDF went to the customer from the shop's line (/api/invoices/[id]/whatsapp). An edit drops it: that version wasn't sent. */
  sentOnWhatsApp?: { at: string; to: string; by: string };
  acquisitionSource?: CustomerSource; // Acquisition channel for this sale (carried from order/customer). Named distinctly from the Shopify `source` above.
}

export interface Karigar {
  id: string; // Firestore document ID
  name: string;
  contact?: string;
  altPhone?: string;
  /** What he actually makes — setting, polish, chain, meena. */
  specialty?: string;
  workshop?: string;
  address?: string;
  city?: string;
  country?: string;
  notes?: string;
  /** Google account this karigar signs in with. Grants access to their own
   *  work list + hisaab ONLY, served through /api/karigar/* (never direct
   *  Firestore access — see firestore.rules). */
  email?: string;
  /** See Customer.deletedAt — removal hides, it does not destroy. */
  deletedAt?: string;
}

/**
 * What a speaker's pronunciation actually sounded like, once corrected.
 *
 * This is how the software learns one household's accents rather than guessing forever.
 * When the assistant picks the wrong Alifya and is told which one was meant, the sound of
 * what was said is written down against the right row — and from then on that sound is the
 * one signal in the matcher that is not a guess.
 */
export interface VoiceAlias {
  id: string;
  /** The name as it was heard, kept for display so the shop can see what it learned. */
  heard: string;
  /** phoneticKey(heard).join(' ') — what the matcher actually looks up. */
  heardKey: string;
  kind: HisaabEntityType;
  refId: string;
  /** The name it now resolves to, denormalised so the list reads without a join. */
  refName: string;
  uses: number;
  createdAt: string;
}

/**
 * Who took the order or wrote the invoice.
 *
 * A name off a fixed list rather than free text, because this is a filter as much as a
 * record: five people at one counter, and "Ammar" typed three ways cannot be counted.
 * Kept separate from the app's sign-in accounts on purpose — whoever is standing at the
 * screen is often not whose Google session it is.
 */
export const TAKEN_BY: readonly string[] = STORE_TAKEN_BY;
export type TakenBy = string;

export const ORDER_STATUSES = ['Pending', 'In Progress', 'Completed', 'Cancelled', 'Refunded'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];

export interface OrderItem {
  itemCategory?: string;
  /** Gold set in silver (a men's ring), lib/materials.ts. */
  silverWithGold?: boolean;
  /** What the bill calls the making line; absent: makingName(). */
  makingLabel?: string;
  description: string;
  karat?: KaratValue;
  estimatedWeightG: number;
  stoneWeightG: number;
  hasStones: boolean;
  wastagePercentage: number;
  makingCharges: number;
  diamondCharges: number;
  stoneCharges: number;
  sampleImageDataUri?: string;
  /** The sample photo's own document (`order_photos/<id>`, lib/order-photos.ts); it no longer rides in the order. */
  samplePhotoId?: string;
  /** Reference photos 2..n of the piece, one document each (the first stays above); lib/order-photos.ts. */
  extraPhotos?: { id?: string; dataUri?: string; hash?: string }[];
  referenceSku?: string;
  /** An https picture (a catalogue photo) printed beside the logo when `printReference`; empty = this piece's own first reference photo. */
  referenceImage?: string;
  printReference?: boolean;
  sampleGiven: boolean;
  isCompleted: boolean;
  /**
   * When the piece physically went to the karigar — ISO, set from the Workshop's
   * "Given" box. Deliberately separate from karigarId: a job is assigned in the app
   * the moment somebody picks a name, and handed over when the gold actually leaves
   * the shop, and the gap between those two is exactly what the counter needs to see.
   */
  givenAt?: string;
  hasDiamonds: boolean;
  stoneDetails?: string;
  diamondDetails?: string;
  metalCost?: number;
  wastageCost?: number;
  totalEstimate?: number;
  metalType: MetalType;
  karigarId?: string;
  isManualPrice?: boolean;
  manualPrice?: number;
  size?: string; // Optional ring/bracelet size (e.g. "10 Indian / 5 US"); free text
  platingType?: string;  // 925 silver only — White Rhodium, 21K Gold Plating, …
  platingNote?: string;  // free text when platingType is "Other"
  nickelFree?: boolean;  // nickel-free finish requested
  adminNote?: string; // Internal-only note; never printed on estimates/invoices
}

export interface Order {
  delivery?: DeliveryInfo;
  id: string; // Firestore document ID, e.g., ORD-000001
  createdAt: string; // ISO string
  /** The date the piece was promised to the customer, as a plain yyyy-MM-dd.
   *  Deliberately separate from delivery.expectedDate, which only exists when
   *  the order is being shipped — most pieces are collected from the shop and
   *  had no promised date anywhere before this. Optional because every order
   *  written before it existed has none; see promiseState() for the fallback. */
  promisedDate?: string;
  status: OrderStatus;
  items: OrderItem[];
  ratesApplied: Partial<Settings>; // Store all rates at time of order
  /** See Invoice.hideRates. Carried onto the invoice when the order is finalised. */
  hideRates?: boolean;
  /** The 24k rate typed as the order was taken, for the shop's own margin (lib/margin.ts); never shown to the customer. */
  costRate24k?: number;
  /** Who took it at the counter. See TAKEN_BY. */
  takenBy?: TakenBy;
  subtotal: number;
  /** Agreed at order time and carried into the invoice when it is finalised,
   *  so a price settled with the customer does not have to be re-entered. */
  discountAmount?: number;
  advancePayment: number;
  /** How the first advance (taken with the order) was paid. Undefined on older orders. */
  advanceMethod?: PaymentType;
  /** Advances recorded after the order was placed, each with its date and how it was paid.
   *  advancePayment stays the running total of all cash advances, the first included. */
  advances?: (Payment & { id?: string; exchanges?: ExchangeEntry[] })[];
  advanceGoldDetails?: string;
  grandTotal: number;
  summary?: string;
  customerId?: string;
  customerName?: string;
  customerContact?: string;
  source?: CustomerSource; // Per-order acquisition channel override (defaults to the customer's source)
  /** Gold (or anything) taken in exchange, one row each — lib/exchange.ts. The two fields
   *  below are kept as totals of these rows (older orders have only them). */
  exchanges?: ExchangeEntry[];
  advanceInExchangeDescription?: string; // For gold/diamonds given by customer
  advanceInExchangeValue?: number; // Estimated value of the exchange
  invoiceId?: string; // Set when order is finalized into an invoice
  /** The last time its customer PDF (lib/order-pdf.ts) went to the customer from the shop's line (/api/app/whatsapp/send-doc). */
  sentOnWhatsApp?: { at: string; to: string; by: string };
  /** What TCS charged to carry its parcel (lib/shipment-costs-server.ts): delivery, tax, fuel, fees, what TCS paid out. Owners only see it; never part of the sale's money. */
  shippingCost?: import('@/lib/shipment-costs').ShippingCost;
  tcsConsignmentNo?: string; // TCS consignment number: booked from the ERP (tcsBooking), or Universal Courier's through Shopify
  /** A TCS booking made from the ERP (op bookTcs, lib/tcs-booking.ts): what its shipping slip prints. */
  tcsBooking?: import('@/lib/tcs-booking').TcsBooking;
  /** Set only on orders placed from taheri.shop — see lib/website/types.ts. */
  website?: import('@/lib/website/types').WebsiteOrderMeta;
  leopards?: import('@/lib/website/types').LeopardsMeta;
  notes?: string;
  shopifyOrderId?: string; // Carried forward from invoice during edit/revert so the next finalize re-links the same Shopify order
  shopifyOrderNumber?: number;
  /** What the customer pays for delivery (a Shopify order's shipping), whole rupees: part of `subtotal` and the order's full
   *  amount, never a piece; Finalize & invoice carries it onto the invoice (adjustmentsAmount + deliveryCharge). */
  deliveryCharge?: number;
  /** A Shopify web order made an ERP order (lib/writes/shopify-order.ts, House of Mina): Shopify's own words, kept current by its notices. */
  shopifyOrderName?: string;
  shopifyFinancialStatus?: string;
  shopifyFulfillment?: string;
  shopifyCancelledAt?: string;
  /** Where its parcel is, from Shopify's fulfilments (lib/shopify-delivery.ts): delivered, in_transit, returned, …; its courier number; when it arrived or came back. */
  shopifyDelivery?: string;
  shopifyTracking?: { company: string; number: string };
  shopifyDeliveryAt?: string;
  shopifyTransactionIds?: string[];
  whatsappOrder?: { state: string; at: string };
  shopifyDraftOrderId?: string; // Set while the order is in-progress (pre-invoice) and mirrored to Shopify as a draft order
  shopifyDraftOrderName?: string; // Shopify-assigned draft name (e.g. #D1)
}

/** What an invoice keeps about where it came from when it is edited and saved again. */
const INVOICE_PROVENANCE = [
  'sourceOrderId', 'source', 'notes', 'acquisitionSource', 'shopifyFulfillment', 'shopifyFinancialStatus',
  'shopifyOrderName', 'shopifyOrderId', 'shopifyOrderNumber', 'shopifyDraftOrderId', 'shopifyCheckoutUrl',
  // Which of Shopify's payments are already on it: lose these and its next notice adds them again.
  'shopifyTransactionIds', 'shopifyCancelledAt', 'shopifySyncedAt', 'shopifyDelivery', 'shopifyTracking', 'shopifyDeliveryAt',
  // Its TCS booking from the ERP (op bookTcs): the slip and the tracking survive an edit.
  'tcsConsignmentNo', 'tcsBooking', 'tcsCancelledCns', 'shippingCost',
  // A link already sent to the customer keeps working after the invoice is edited.
  'shareToken',
] as const;
function pickDefined<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') out[k] = obj[k];
  return out;
}

/**
 * Revenue-recognition date for an invoice. Sales are recognized on the date the
 * underlying ORDER was created — NOT the date it happened to be invoiced — so an
 * old order that is invoiced later doesn't inflate the later period's revenue.
 * Falls back to the invoice's own createdAt for direct invoices (walk-in sales
 * with no source order). Pass a Map of order id -> order for O(1) lookup.
 */
export function getInvoiceRevenueDate(
  invoice: Pick<Invoice, 'createdAt' | 'sourceOrderId'>,
  ordersById: Map<string, Pick<Order, 'createdAt'>>
): string {
  if (invoice.sourceOrderId) {
    const order = ordersById.get(invoice.sourceOrderId);
    if (order?.createdAt) return order.createdAt;
  }
  return invoice.createdAt;
}

export type HisaabEntityType = 'customer' | 'karigar';

export interface HisaabEntry {
  id: string;
  entityId: string; // Customer or Karigar ID
  entityType: HisaabEntityType;
  entityName: string;
  date: string; // ISO string
  description: string;
  // Amount customer/karigar owes us.
  // This increases when we give them goods/services on credit (e.g. invoice).
  cashDebit: number;
  // Amount we owe customer/karigar.
  // This increases when they pay us, give us goods.
  cashCredit: number;
  goldDebitGrams: number; // Gold we gave them
  goldCreditGrams: number; // Gold they gave us
  linkedInvoiceId?: string; // Set for auto-managed outstanding balance entries
}

// This shop's expense categories — a per-house variable, see lib/expense-categories.ts.
export { EXPENSE_CATEGORIES, type ExpenseCategory } from '@/lib/expense-categories';
import type { ExpenseCategory } from '@/lib/expense-categories';

export type PaidBy = 'business' | 'ammar' | 'mina';

export interface Expense {
  id: string;
  date: string; // ISO String
  category: ExpenseCategory | string; // Allow 'Other' as custom string
  description: string;
  amount: number;
  karigarId?: string; // Links this expense to a karigar payment
  batchId?: string;   // Links this expense to a karigar hisaab batch
  paidBy?: PaidBy;    // Who fronted the cash; defaults to 'business'
  shareholderId?: string; // Set on partner salary rows — which partner it paid
  ledgerEntryId?: string; // Auto-created entry on {paidBy}_ledger when paidBy !== 'business'
}

export interface KarigarBatch {
  id: string;
  karigarId: string;
  label: string;       // e.g., "March 2026"
  startDate: string;   // ISO
  closedDate?: string; // ISO — undefined means open/current
  totalPaid?: number;  // Stored when closed for quick display
}

export const KARIGAR_JOB_STATUSES = ['pending', 'in-progress', 'completed'] as const;
export type KarigarJobStatus = typeof KARIGAR_JOB_STATUSES[number];

/**
 * A standalone piece of work assigned to a karigar that does NOT come from a
 * customer order — e.g. stock pieces, repairs, samples, re-polish jobs.
 * Order-sourced work is derived from OrderItem.karigarId instead; the Workshop
 * dashboard merges both into one view (see src/lib/workshop.ts).
 */
export interface KarigarJob {
  id: string;
  karigarId: string;
  karigarName: string;
  description: string;
  itemCategory?: string;
  metalType?: MetalType;
  karat?: KaratValue;
  weightG?: number;
  quantity?: number;
  size?: string;
  status: KarigarJobStatus;
  assignedDate: string;    // ISO — when the work was handed over
  /** See OrderItem.givenAt. assignedDate is when it was written up; this is when it left. */
  givenAt?: string;
  completedDate?: string;  // ISO — set when marked completed
  agreedCost?: number;     // making charges agreed with the karigar
  notes?: string;
}

export interface SilverTransaction {
  id: string;
  karigarId: string;
  karigarName: string;
  date: string;        // ISO
  silverGrams: number;
  surchargePerGram: number;
  totalSurcharge: number;
  description?: string;
}

export interface AdditionalRevenue {
  id: string;
  date: string; // ISO String
  description: string;
  amount: number;
  /** Set when the money was taken for a repair — see Repair.payments. */
  repairId?: string;
}

// --- Repairs ---------------------------------------------------------------
/**
 * A repair ticket: one customer, one visit, any number of pieces.
 *
 * Not an order (nothing is made or sold) and not a given item (the pieces are
 * the customer's). Kept deliberately small: each piece is what it is, what to
 * do, its weight and its price; the ticket has a ready-by date and the money.
 * Money taken — an advance, the balance on collection — is written to Extra
 * Revenue in the same transaction, so the dashboard and analytics count it
 * without knowing repairs exist.
 */
// The statuses and their labels, and the ticket's sums, are lib/repairs.ts's (the server writes repairs too).
export { REPAIR_STATUSES, REPAIR_STATUS_LABELS, repairTotal, repairPaid, repairBalance, repairSummary } from '@/lib/repairs';
import { REPAIR_STATUS_LABELS, repairSummary, type RepairStatus } from '@/lib/repairs';
export type { RepairStatus } from '@/lib/repairs';

export interface RepairPiece {
  item: string;              // "Gold ring"
  work: string;              // "resize to 14"
  weightG?: number;          // weighed at the counter
  price?: number;            // what this piece's repair costs
}

export interface RepairPayment {
  amount: number;
  date: string;              // ISO
  method?: PaymentType;
  /** The Extra Revenue row this payment wrote. */
  revenueId?: string;
  note?: string;
}

export interface Repair {
  id: string;                // REP-000001
  customerId?: string;
  customerName: string;
  customerContact?: string;
  pieces: RepairPiece[];
  payments: RepairPayment[];
  status: RepairStatus;
  receivedAt: string;        // ISO
  promisedDate?: string;     // yyyy-MM-dd
  readyAt?: string;
  collectedAt?: string;
  karigarId?: string;
  karigarName?: string;
  takenBy?: TakenBy;
  /** For the shop only. Never printed, never sent. */
  internalNote?: string;
}

export type GivenItemStatus = 'out' | 'returned';
export type GivenItemRecipientType = 'karigar' | 'customer' | 'other';

export interface GivenItem {
  id: string;
  date: string;           // ISO – date given
  description: string;    // what was given (e.g. "gold ring sample", "repair bangle")
  recipientType: GivenItemRecipientType;
  recipientName: string;  // free-text or resolved name
  recipientId?: string;   // karigarId or customerId if linked
  /** Who at the shop handed it over (a TAKEN_BY name; the owner, 2026-10-10). Starts on the signed-in person. */
  givenBy?: TakenBy;
  notes?: string;
  status: GivenItemStatus;
  returnedDate?: string;  // ISO – when it came back
}

// --- Product Tag Format Definitions ---
export interface ProductTagFormat {
  id: string;
  name: string;
  widthMillimeters: number;
  heightMillimeters: number;
  layoutType: 'dumbbell' | 'rectangle';
  // Future enhancements:
  // includePrice?: boolean;
  // includeLogo?: boolean; // Can be inferred if shopLogoUrl exists and space permits
  // qrCodeSize?: number; // Could be a proportion of tag size
}

export const DEFAULT_TAG_FORMAT_ID = 'dumbbell-20x50';

export const AVAILABLE_TAG_FORMATS: ProductTagFormat[] = [
  {
    id: 'dumbbell-20x50',
    name: 'Dumbbell Tag (20mm x 50mm)',
    widthMillimeters: 20,
    heightMillimeters: 50,
    layoutType: 'dumbbell',
  },
  {
    id: 'rectangle-25x15',
    name: 'Small Rectangular Label (25mm x 15mm)',
    widthMillimeters: 25,
    heightMillimeters: 15,
    layoutType: 'rectangle',
  },
  {
    id: 'rectangle-30x20',
    name: 'Medium Rectangular Label (30mm x 20mm)',
    widthMillimeters: 30,
    heightMillimeters: 20,
    layoutType: 'rectangle',
  },
];


// --- SKU Prefixes: lib/writes/products.ts CATEGORY_SKU_PREFIXES, with the rest of the numbering ---

// --- Initial Data Definitions (For reference or one-time seeding, not for store initial state) ---
const initialSettingsData: Settings = {
  goldRatePerGram24k: 240000, goldRatePerGram22k: 220000, goldRatePerGram21k: 210000, goldRatePerGram18k: 180000,
  palladiumRatePerGram: 22000, palladiumRatePerGram18k: 0, palladiumRatePerGram12k: 0,
  platinumRatePerGram: 25000, silverRatePerGram: 250,
  // Falls back to this shop's own name, not the other one's. Settings normally come
  // from Firestore; this is what shows in the moment before they arrive, or if the
  // read is denied — and it read "MINA" on Taheri's dashboard for exactly that long.
  shopName: STORE_CONFIG.name, shopAddress: "",
  shopContact: "contact@taheri.com | (021) 123-4567",
  shopLogoUrl: "", shopLogoUrlBlack: "", lastInvoiceNumber: 0,
  lastOrderNumber: 0,
  allowedDeviceIds: ["device-1761585988934-qghkiup"],
  weprintApiSkus: [],
  paymentMethods: [],
  theme: 'slate',
  uiStyle: 'standard',
  databaseLocked: false,
  // On by default: losing a half-entered custom order costs more than an
  // occasional prompt offering it back.
  autoDraftForms: true,
  notifEnabled: false,
  notifPhones: [],
  notifNewOrder: true,
  notifOrderCompleted: true,
  notifOrderCancelled: true,
  notifNewInvoice: true,
  notifPaymentReceived: true,
  notifDailyReport: true,
  notifDailyChecklist: true,
  notifEndOfDay: false,
  notifWeeklyReport: true,
  notifOrderOverdue: true,
  notifGivenItems: true,
  notifKarigarPayment: true,
  notifDailyChecklistTime: '09:00',
  notifEndOfDayTime: '19:00',
  notifDailyReportTime: '21:00',
  firebaseConfig: {
    projectId: firebaseConfig.projectId, // this house's own, never the other one's
  }
};


// ─── Size scales ─────────────────────────────────────────────────────────────
// Pre-canned size options per category so users pick from a standard list
// instead of free-typing. Each scale also drives the field label shown.

const RING_SIZES_INDIAN: string[] = Array.from({ length: 51 }, (_, i) => {
  // 0, 0.5, 1, 1.5, ... 25  (51 values total)
  const v = i / 2;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
});
const BANGLE_SIZES: string[] = (() => {
  const out: string[] = [];
  for (let i = 11; i <= 30; i++) out.push((i / 10).toFixed(1)); // 1.1 .. 3.0
  return out;
})();
/**
 * A loose bracelet is sized in inches, 4.5" to 9" in quarter inches (4.5", 4.75", 5", … 9"). Only the
 * loose bracelet: the owner, 2026-10-05 — "only do inches for loose bracelets" — so Bracelets and a
 * set's bracelet keep the 1.1–3.0 scale they share with bangles.
 */
const LOOSE_BRACELET_SIZES: string[] = (() => {
  const out: string[] = [];
  for (let q = 18; q <= 36; q++) out.push(`${q / 4}"`);
  return out;
})();
const NECKLACE_SIZES: string[] = ['14"', '16"', '18"', '20"', '22"', '24"', '26"', '28"', '30"'];

export type SizeScalePart = {
  key: string;       // 'ring' | 'bangle' | etc — used as the prefix in the combined string
  label: string;
  options: string[];
};

export type SizeScale =
  | { label: string; options: string[] }                  // single-dropdown
  | { label: string; parts: SizeScalePart[]; legacyPartKey?: string };            // multi-part (e.g. ring + bangle)

/** Per-category size scale. If a category isn't in this map, the size input
 * falls back to a free-text field (when SIZE_ELIGIBLE_CATEGORY_IDS includes it). */
export const SIZE_SCALES: Record<string, SizeScale> = {
  'cat001': { label: 'Indian ring size (0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat018': { label: 'Indian ring size (0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat009': { label: 'Band size (Indian 0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat010': { label: 'Ring size (Indian 0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat005': { label: 'Bracelet size (1.1–3.0)',                 options: BANGLE_SIZES },
  'cat006': {
    label: 'Ring + Bracelet size',
    legacyPartKey: 'Bracelet',
    parts: [
      { key: 'Ring',     label: 'Ring size (Indian 0–25, 0.5 steps)', options: RING_SIZES_INDIAN },
      { key: 'Bracelet', label: 'Bracelet size (1.1–3.0)',            options: BANGLE_SIZES },
    ],
  },
  'cat007': { label: 'Bangle size (1.1–3.0)',                   options: BANGLE_SIZES },
  'cat014': {
    label: 'Ring + Bracelet size',
    legacyPartKey: 'Bracelet',
    parts: [
      { key: 'Ring',     label: 'Ring size (Indian 0–25, 0.5 steps)', options: RING_SIZES_INDIAN },
      { key: 'Bracelet', label: 'Bracelet size (1.1–3.0)',            options: BANGLE_SIZES },
    ],
  },
  'cat015': {
    label: 'Ring + Bracelet size',
    legacyPartKey: 'Bracelet',
    parts: [
      { key: 'Ring',     label: 'Ring size (Indian 0–25, 0.5 steps)', options: RING_SIZES_INDIAN },
      { key: 'Bracelet', label: 'Bracelet size (1.1–3.0)',            options: BANGLE_SIZES },
    ],
  },
  // Necklace sets without bracelets can still include a ring.
  'cat013': { label: 'Ring size (Indian 0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat016': { label: 'Ring size (Indian 0–25, 0.5 steps)',      options: RING_SIZES_INDIAN },
  'cat019': { label: 'Loose bracelet (inches)',                 options: LOOSE_BRACELET_SIZES },
  'cat012': { label: 'String length (inches)',                  options: NECKLACE_SIZES },
  'cat011': {
    label: 'Ring + Bangle size',
    parts: [
      { key: 'Ring',   label: 'Ring size (Indian 0–25, 0.5 steps)', options: RING_SIZES_INDIAN },
      { key: 'Bangle', label: 'Bangle size (1.1–3.0)',              options: BANGLE_SIZES },
    ],
  },
};

export function isMultiPartScale(s: SizeScale | undefined): s is { label: string; parts: SizeScalePart[]; legacyPartKey?: string } {
  return !!s && 'parts' in s;
}

/** Which part a pre-multi-part size string belonged to, e.g. "2.2" on a
 *  Bracelet-and-Ring set was always the bracelet. */
export function legacyPartKeyFor(s: SizeScale | undefined): string | undefined {
  return isMultiPartScale(s) ? (s as { legacyPartKey?: string }).legacyPartKey : undefined;
}

/** Compose a combined size string from a multi-part scale's values.
 *  e.g. { Ring: "10", Bangle: "2.4" } → "Ring: 10 · Bangle: 2.4" */
export function composeMultiSize(values: Record<string, string>): string {
  const filled = Object.entries(values).filter(([_, v]) => v && v.trim());
  return filled.map(([k, v]) => `${k}: ${v}`).join(' · ');
}

/** Parse "Ring: 10 · Bangle: 2.4" → { Ring: "10", Bangle: "2.4" } */
export function parseMultiSize(value: string | undefined, legacyKey?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value) return out;
  for (const chunk of value.split('·')) {
    const m = chunk.match(/^\s*([^:]+?)\s*:\s*(.+?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  // Sizes saved before a category gained a second part are stored bare
  // ("2.2" rather than "Bracelet: 2.2") — keep them attached to their part
  // instead of silently dropping them from the form.
  if (Object.keys(out).length === 0 && legacyKey && value.trim()) {
    out[legacyKey] = value.trim();
  }
  return out;
}

/**
 * Categories whose products have a wearable size. Auto-derived from
 * SIZE_SCALES so adding a new scale entry automatically enables the field.
 */
export const SIZE_ELIGIBLE_CATEGORY_IDS: ReadonlySet<string> = new Set(Object.keys(SIZE_SCALES));

/**
 * Finishes applied to 925 sterling silver. Only offered when the metal is
 * silver — plating is meaningless on a solid gold piece.
 */
export const PLATING_TYPES = [
  'White Rhodium',
  '21K Gold Plating',
  '18K Gold Plating',
  'Chandi White Plating',
  'Other',
] as const;
export type PlatingType = typeof PLATING_TYPES[number];

/** Plating only applies to silver. */
export function metalSupportsPlating(metalType?: string): boolean {
  return metalType === 'silver';
}

export function categoryNeedsSize(categoryId?: string): boolean {
  return !!categoryId && SIZE_ELIGIBLE_CATEGORY_IDS.has(categoryId);
}

export function sizeScaleFor(categoryId?: string): SizeScale | undefined {
  return categoryId ? SIZE_SCALES[categoryId] : undefined;
}

export const LOG_EVENT_TYPES = ['product', 'customer', 'karigar', 'invoice', 'order', 'expense', 'repair', 'rates', 'ai'] as const;
export type LogEventType = 
  | 'product.create' | 'product.update' | 'product.delete'
  | 'customer.create' | 'customer.update' | 'customer.delete'
  | 'karigar.create' | 'karigar.update' | 'karigar.delete'
  | 'invoice.create' | 'invoice.update' | 'invoice.payment' | 'invoice.refund' | 'invoice.delete'
  | 'order.create' | 'order.update' | 'order.delete' | 'order.revert' | 'order.refund'
  | 'expense.create' | 'expense.update' | 'expense.delete'
  | 'revenue.create' | 'revenue.update' | 'revenue.delete'
  | 'given.create' | 'given.update' | 'given.delete' | 'given.returned'
  | 'job.create' | 'job.update' | 'job.delete'
  | 'repair.create' | 'repair.update' | 'repair.status' | 'repair.payment' | 'repair.delete'
  | 'rates.update'
  // An AI key's own calls (lib/agent/call.ts): what it read, made or changed, and what was refused; its writes
  // to the books log as the write's own type with "· via <label>".
  | 'ai.read' | 'ai.post' | 'ai.write' | 'ai.refused' | 'ai.key';

export interface ActivityLog {
    id: string;
    timestamp: string; // ISO string
    eventType: LogEventType;
    description: string; // e.g., "Created new product: RIN-000001"
    details: string; // e.g., "Product: Gold Ring | By: Murtaza"
    entityId: string; // ID of the product, customer, etc.
}

export interface PrintHistoryEntry {
  sku: string;
  timestamp: string; // ISO string
}

// NOTE: activity logging must stay OUTSIDE runTransaction. addActivityLog is a
// plain addDoc, not a transactional write, and Firestore re-runs a transaction
// callback on contention — so logging inside it writes one log per attempt
// while the document is written once. That is how INV-000319 ended up with six
// "Created invoice" lines against a single invoice.
/**
 * One line in the activity log. Never waited on (2026-10-01, "why is every update so slow"): every
 * save used to stop for its own log line — one more trip to Iowa before the screen moved on, two on
 * a karigar assignment. The write is queued on the device's Firestore cache at once and goes on its
 * own; a callers' `await` returns immediately.
 */
async function addActivityLog(
  eventType: LogEventType,
  description: string,
  details: string,
  entityId: string
) {
    const logEntry: Omit<ActivityLog, 'id'> = {
        timestamp: new Date().toISOString(),
        eventType,
        description,
        details,
        entityId,
    };
    addDoc(collection(db, FIRESTORE_COLLECTIONS.ACTIVITY_LOG), logEntry)
        .catch(error => console.error("Failed to add activity log:", error));
}


/** The signed-in person as the shop knows them: their counter name, else their email. */
function signedInName(): string {
  const email = firebaseAuth?.currentUser?.email || '';
  return personFor(email) || email || 'unknown';
}

// The log's words are lib/writes/rates.ts's, which the iPhone app's rate sheet writes through too.
async function logRateChange(moved: RateKey[], before: Partial<Settings>, after: Partial<Settings>, source?: string) {
  const { title, detail } = rateChangeLog(moved, before, after, mainRate(STORE_CONFIG.defaultMetal).key, source);
  await addActivityLog('rates.update', title, detail, 'rates');
}

/** Thrown when an Extra revenue row belongs to a repair and must be changed there. */
export class RepairRevenueError extends Error {
  constructor(readonly repairId: string) { super('Change this on the repair'); this.name = 'RepairRevenueError'; }
}

// --- Store State and Actions ---
type ProductDataForAdd = Omit<Product, 'sku' | 'qrCodeDataUrl'>;
type OrderDataForAdd = Omit<Order, 'id' | 'createdAt' | 'status'> & { /** One name for this save (hooks/use-intent-id.ts). */ requestId?: string };
/** One piece as Finalize & invoice sends it (lib/order-finalize.ts). */
type FinalizedOrderItemData = FinalizedItem;


export interface CartItem extends Product {
  // A cart item is a full, editable copy of a product.
  // It includes all product fields.
  quantity: 1; // Quantity is always 1 for this POS model.
}

export interface AppState {
  settings: Settings;
  categories: Category[]; // Still local for now
  products: Product[];
  customers: Customer[];
  /** Removed but recoverable — Settings > Recently removed. */
  removedCustomers: Customer[];
  cart: CartItem[]; // This will be persisted
  generatedInvoices: Invoice[];
  karigars: Karigar[];
  removedKarigars: Karigar[];
  voiceAliases: VoiceAlias[];
  karigarBatches: KarigarBatch[];
  silverTransactions: SilverTransaction[];
  orders: Order[];
  hisaabEntries: HisaabEntry[];
  expenses: Expense[];
  additionalRevenues: AdditionalRevenue[];
  givenItems: GivenItem[];
  repairs: Repair[];
  karigarJobs: KarigarJob[];
  soldProducts: Product[];
  activityLog: ActivityLog[];
  printHistory: PrintHistoryEntry[];

  // Loading states
  isSettingsLoading: boolean;
  isProductsLoading: boolean;
  isSoldProductsLoading: boolean;
  isCustomersLoading: boolean;
  isKarigarsLoading: boolean;
  isKarigarBatchesLoading: boolean;
  isSilverTransactionsLoading: boolean;
  isInvoicesLoading: boolean;
  isOrdersLoading: boolean;
  isHisaabLoading: boolean;
  isExpensesLoading: boolean;
  isAdditionalRevenueLoading: boolean;
  isGivenItemsLoading: boolean;
  isRepairsLoading: boolean;
  isKarigarJobsLoading: boolean;
  isActivityLogLoading: boolean;
  
  // Data loaded flags
  hasSettingsLoaded: boolean;
  hasProductsLoaded: boolean;
  hasSoldProductsLoaded: boolean;
  hasCustomersLoaded: boolean;
  hasKarigarsLoaded: boolean;
  hasKarigarBatchesLoaded: boolean;
  hasSilverTransactionsLoaded: boolean;
  hasInvoicesLoaded: boolean;
  hasOrdersLoaded: boolean;
  hasHisaabLoaded: boolean;
  hasExpensesLoaded: boolean;
  hasAdditionalRevenueLoaded: boolean;
  hasGivenItemsLoaded: boolean;
  hasRepairsLoaded: boolean;
  hasKarigarJobsLoaded: boolean;
  hasActivityLogLoaded: boolean;

  // Error states
  settingsError: string | null;
  productsError: string | null;
  soldProductsError: string | null;
  customersError: string | null;
  invoicesError: string | null;
  ordersError: string | null;
  karigarsError: string | null;
  karigarBatchesError: string | null;
  silverTransactionsError: string | null;
  hisaabError: string | null;
  expensesError: string | null;
  additionalRevenueError: string | null;
  givenItemsError: string | null;
  repairsError: string | null;
  karigarJobsError: string | null;
  activityLogError: string | null;


  // Zustand specific hydration state
  _hasHydrated: boolean;
  setHasHydrated: (hydrated: boolean) => void;

  // Actions
  loadSettings: () => Promise<void>;
  /** `source` names where a rate change came from, for the activity log (the rate form, gold.pk, the cart). */
  updateSettings: (newSettings: Partial<Pick<Settings, keyof Settings>>, opts?: { source?: string }) => Promise<void>;
  /** Today's rate is yesterday's: stamp it as set now, by whoever is signed in, and change nothing else. */
  confirmRates: () => Promise<void>;

  addCategory: (title: string) => void; // Local category management
  updateCategory: (id: string, title: string) => void;
  deleteCategory: (id: string) => void;

  loadProducts: () => void;
  loadSoldProducts: () => void;
  reAddSoldProductToInventory: (soldProduct: Product) => Promise<Product | null>;
  addProduct: (productData: ProductDataForAdd) => Promise<Product | null>;
  updateProduct: (sku: string, updatedProductData: Partial<Omit<Product, 'sku'>>) => Promise<void>;
  deleteProduct: (sku: string) => Promise<void>;
  deleteLatestProducts: (count: number) => Promise<number>;
  setProductQrCode: (sku: string, qrCodeDataUrl: string) => Promise<void>; // Will update Firestore then local

  loadCustomers: () => void;
  addCustomer: (customerData: Omit<Customer, 'id'>) => Promise<Customer | null>;
  updateCustomer: (id: string, updatedCustomerData: Partial<Omit<Customer, 'id'>>) => Promise<void>;
  /** Hides the customer. Their history is untouched. */
  deleteCustomer: (id: string) => Promise<void>;
  restoreCustomer: (id: string) => Promise<void>;
  mergeCustomers: (keepId: string, deleteId: string) => Promise<{ updatedDocs: number }>;
  normalizeCustomerPhones: () => Promise<number>;


  loadKarigars: () => void;
  addKarigar: (karigarData: Omit<Karigar, 'id'>) => Promise<Karigar | null>;
  updateKarigar: (id: string, updatedKarigarData: Partial<Omit<Karigar, 'id'>>) => Promise<void>;
  deleteKarigar: (id: string) => Promise<void>;
  restoreKarigar: (id: string) => Promise<void>;
  /**
   * The only thing in the app that actually destroys a record. Removes every soft-deleted
   * customer and karigar for good; their ledger entries and orders are orphaned.
   */
  purgeRemoved: () => Promise<{ customers: number; karigars: number }>;

  loadVoiceAliases: () => void;
  /** Write down that `heard` means this person. Being told once should be enough. */
  teachVoiceAlias: (heard: string, kind: HisaabEntityType, refId: string, refName: string) => Promise<void>;
  forgetVoiceAlias: (id: string) => Promise<void>;
  loadKarigarBatches: () => void;
  createKarigarBatch: (data: Omit<KarigarBatch, 'id'>) => Promise<KarigarBatch | null>;
  closeKarigarBatch: (batchId: string, closedDate: string, totalPaid: number) => Promise<void>;
  deleteKarigarBatch: (batchId: string) => Promise<void>;

  loadSilverTransactions: () => void;
  addSilverTransaction: (data: Omit<SilverTransaction, 'id'>) => Promise<SilverTransaction | null>;
  deleteSilverTransaction: (id: string) => Promise<void>;

  addToCart: (sku: string) => void;
  addProductToCart: (product: Product) => void;
  removeFromCart: (sku: string) => void;
  updateCartItem: (sku: string, updatedProductData: Partial<Product>) => void;
  clearCart: () => void;
  loadCartFromInvoice: (invoice: Invoice) => void;


  loadGeneratedInvoices: () => void;
  generateInvoice: (
    customerInfo: { id?: string; name: string; phone?: string },
    invoiceRates: Partial<Settings>,
    discountAmount: number,
    /** What the customer handed over, one row each (lib/exchange.ts). */
    exchanges?: ExchangeEntry[],
    existingInvoiceId?: string,
    delivery?: DeliveryInfo,
    takenBy?: TakenBy,
    hideRates?: boolean,
    internalNote?: string,
    /** Payments taken as the invoice is written; added to any it already had. */
    payments?: SalePayment[],
    /** The 24k rate typed for the shop's margin (lib/margin.ts); none, and the sale is taken at 10%. */
    costRate24k?: number,
    /** One name for this save (hooks/use-intent-id.ts): the same sale sent twice is written once. */
    requestId?: string
  ) => Promise<Invoice | null>;
  updateInvoicePayment: (invoiceId: string, paymentAmount: number, paymentDate: string, method?: PaymentType, reference?: string, requestId?: string) => Promise<Invoice | null>;
  /** One payment off an invoice (an advance carried over, a payment, a partial refund); asks for the delete code. */
  /** Hand a customer their invoice's credit back (the whole of it unless an amount is given); owner only; throws the refusal. */
  payBackCredit: (invoiceId: string, amount?: number, method?: PaymentType, requestId?: string) => Promise<Invoice>;
  deleteInvoicePayment: (invoiceId: string, index: number, payment: { amount: number; date: string }) => Promise<Invoice>;
  refundInvoicePartial: (invoiceId: string, refundAmount: number, reason?: string) => Promise<Invoice | null>;
  updateInvoiceDiscount: (invoiceId: string, newDiscountAmount: number) => Promise<Invoice | null>;
  /** "Settle": a payment and the discount raised by `extra`, ONE commit (lib/writes/settle.ts). Owners only; throws on a refusal. */
  settleInvoicePayment: (invoiceId: string, paymentAmount: number, extra: number, method?: PaymentType, reference?: string) => Promise<Invoice>;
  /** "Settle" on an open order: the advance and the discount raised by `extra`, ONE commit; the stage is untouched. Owners only. */
  settleOrderAdvance: (orderId: string, amount: number, extra: number, notes: string, method?: PaymentType) => Promise<Order>;
  /** Name a saved sale (a walk-in, or the wrong person) without re-pricing it; its ledger line moves with it. */
  setInvoiceCustomer: (invoiceId: string, who: { customerId?: string; name: string; phone?: string }) => Promise<Invoice | null>;
  syncHisaabOutstandingBalances: () => Promise<void>;
  deleteInvoice: (invoiceId: string, isEditing?: boolean, syncShopify?: boolean) => Promise<void>;
  
  loadOrders: () => void;
  addOrder: (orderData: OrderDataForAdd) => Promise<Order | null>;
  updateOrderStatus: (orderId: string, status: OrderStatus) => Promise<void>;
  updateOrderItemStatus: (orderId: string, itemIndex: number, isCompleted: boolean) => Promise<void>;
  updateOrderItemKarigar: (orderId: string, itemIndex: number, karigarId: string) => Promise<void>;
  updateInvoiceItemKarigar: (invoiceId: string, itemIndex: number, karigarId: string) => Promise<void>;
  updateInvoiceItemStatus: (invoiceId: string, itemIndex: number, isCompleted: boolean) => Promise<void>;
  /** Record (or take back) that the piece has physically gone to its karigar. null clears it. */
  updateOrderItemGiven: (orderId: string, itemIndex: number, givenAt: string | null) => Promise<void>;
  updateInvoiceItemGiven: (invoiceId: string, itemIndex: number, givenAt: string | null) => Promise<void>;
  setKarigarJobGiven: (id: string, givenAt: string | null) => Promise<void>;
  updateOrderItemDetails: (orderId: string, itemIndex: number, patch: {
    description?: string; size?: string; stoneDetails?: string; diamondDetails?: string;
    adminNote?: string; referenceSku?: string; estimatedWeightG?: number; sampleImageDataUri?: string;
  }) => Promise<void>;
  /** A sold piece's making details, from the Workshop: its name and size (both print on the bill) and the instructions. */
  updateInvoiceItemDetails: (invoiceId: string, itemIndex: number, patch: InvoiceItemDetails) => Promise<void>;
  /** A hand-made job's details. A blank size or instructions is removed, which updateKarigarJob cannot do. */
  updateKarigarJobDetails: (id: string, patch: { description?: string; size?: string; notes?: string; weightG?: number }) => Promise<void>;
  assignOrderItemsToKarigar: (orderId: string, karigarId: string, onlyUnassigned?: boolean) => Promise<void>;
  /** Internal: the status a Pending order should take once every piece is assigned. */
  _statusAfterAssign: (order: Order, items: OrderItem[]) => OrderStatus | null;
  removeItemFromOrder: (orderId: string, itemIndex: number) => Promise<void>;
  updateOrder: (orderId: string, updatedOrderData: Partial<Order>) => Promise<void>;
  deleteOrder: (orderId: string) => Promise<void>;
  generateInvoiceFromOrder: (
    order: Order,
    finalizedItems: FinalizedOrderItemData[],
    additionalDiscount: number,
    /** The 24k rate typed at Finalize for the shop's margin; none, and the sale is taken at 10%. */
    costRate24k?: number,
    /** Rates typed at Finalize (PKR per gram) over the order's booked ones; none, and it prices as booked. */
    ratesApplied?: Partial<Record<RateField, number>>
  ) => Promise<Invoice | null>;
  revertOrderFromInvoice: (orderId: string, invoiceId: string) => Promise<void>;
  refundOrder: (orderId: string) => Promise<void>;
  recordOrderAdvance: (orderId: string, amount: number, notes: string, method?: PaymentType, exchanges?: ExchangeEntry[], requestId?: string) => Promise<Order | null>;
  /** One advance off an order not yet invoiced, as its page lists them; asks for the delete code. */
  deleteOrderAdvance: (orderId: string, lineIndex: number) => Promise<Order>;

  loadHisaab: () => void;
  addHisaabEntry: (entryData: Omit<HisaabEntry, 'id'>) => Promise<HisaabEntry | null>;
  deleteHisaabEntry: (entryId: string) => Promise<void>;
  
  loadExpenses: () => void;
  addExpense: (expenseData: Omit<Expense, 'id'>) => Promise<Expense | null>;
  updateExpense: (id: string, updatedExpenseData: Partial<Omit<Expense, 'id'>>) => Promise<void>;
  deleteExpense: (id: string) => Promise<void>;

  loadAdditionalRevenues: () => void;
  addAdditionalRevenue: (data: Omit<AdditionalRevenue, 'id'>) => Promise<AdditionalRevenue | null>;
  updateAdditionalRevenue: (id: string, data: Partial<Omit<AdditionalRevenue, 'id'>>) => Promise<void>;
  deleteAdditionalRevenue: (id: string) => Promise<void>;

  loadKarigarJobs: () => void;
  addKarigarJob: (data: Omit<KarigarJob, 'id'>) => Promise<KarigarJob | null>;
  updateKarigarJob: (id: string, data: Partial<Omit<KarigarJob, 'id'>>) => Promise<void>;
  deleteKarigarJob: (id: string) => Promise<void>;
  setKarigarJobStatus: (id: string, status: KarigarJobStatus) => Promise<void>;
  loadGivenItems: () => void;
  addGivenItem: (data: Omit<GivenItem, 'id'>) => Promise<GivenItem | null>;
  updateGivenItem: (id: string, data: Partial<Omit<GivenItem, 'id'>>) => Promise<void>;
  deleteGivenItem: (id: string) => Promise<void>;
  markGivenItemReturned: (id: string, returnedDate: string) => Promise<void>;
  loadRepairs: () => void;
  /** Writes the repair, and its advance (if any) to Extra Revenue, in one transaction. */
  addRepair: (data: Omit<Repair, 'id' | 'payments' | 'status'> & { advance?: number; advanceMethod?: PaymentType }) => Promise<Repair>;
  updateRepair: (id: string, data: Partial<Omit<Repair, 'id' | 'payments'>>) => Promise<void>;
  setRepairStatus: (id: string, status: RepairStatus) => Promise<void>;
  /** `id`: names the payment, so the same one sent twice (a retried hand-back) is taken once. */
  recordRepairPayment: (id: string, payment: Omit<RepairPayment, 'revenueId'> & { id?: string }) => Promise<void>;
  /** Deletes the repair and the Extra Revenue rows its payments wrote. */
  deleteRepair: (id: string) => Promise<void>;

  loadActivityLog: () => void;
  addPrintHistory: (sku: string) => void;
}

export type EnrichedCartItem = Product & {
  quantity: number; // Always 1
  totalPrice: number; // Price for one unit at current store rates
  lineItemTotal: number; // totalPrice * quantity
};

const ssrDummyStorage: StateStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, };

// Helper function to recursively remove undefined values from an object
function cleanObject<T extends object>(obj: T): T {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  
  // If it's an array, map over it and clean each item
  if (Array.isArray(obj)) {
    // @ts-ignore
    return obj.map(item => cleanObject(item));
  }
  
  const newObj: { [key: string]: any } = {};
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const value = obj[key];
      if (value !== undefined) {
        newObj[key] = (typeof value === 'object' && value !== null) ? cleanObject(value) : value;
      }
    }
  }
  return newObj as T;
}

const createDataLoader = <T, K extends keyof AppState>(
  collectionName: string,
  stateKey: K,
  loadingKey: 'isProductsLoading' | 'isCustomersLoading' | 'isKarigarsLoading' | 'isKarigarBatchesLoading' | 'isSilverTransactionsLoading' | 'isInvoicesLoading' | 'isOrdersLoading' | 'isHisaabLoading' | 'isExpensesLoading' | 'isAdditionalRevenueLoading' | 'isGivenItemsLoading' | 'isRepairsLoading' | 'isKarigarJobsLoading' | 'isSoldProductsLoading' | 'isActivityLogLoading',
  errorKey: 'productsError' | 'customersError' | 'karigarsError' | 'karigarBatchesError' | 'silverTransactionsError' | 'invoicesError' | 'ordersError' | 'hisaabError' | 'expensesError' | 'additionalRevenueError' | 'givenItemsError' | 'repairsError' | 'karigarJobsError' | 'soldProductsError' | 'activityLogError',
  loadedKey: 'hasProductsLoaded' | 'hasCustomersLoaded' | 'hasKarigarsLoaded' | 'hasKarigarBatchesLoaded' | 'hasSilverTransactionsLoaded' | 'hasInvoicesLoaded' | 'hasOrdersLoaded' | 'hasHisaabLoaded' | 'hasExpensesLoaded' | 'hasAdditionalRevenueLoaded' | 'hasGivenItemsLoaded' | 'hasRepairsLoaded' | 'hasKarigarJobsLoaded' | 'hasSoldProductsLoaded' | 'hasActivityLogLoaded',
  orderByField: string = "name",
  orderByDirection: "asc" | "desc" = "asc",
  onData?: (list: T[], get: () => AppState) => void,
  /**
   * Derive extra state from the raw collection, and optionally narrow what lands in
   * stateKey. Used by customers and karigars to keep removed rows out of every list in the
   * app without each list having to remember to filter them.
   */
  transform?: (list: T[]) => Partial<AppState>
) => {
  return (set: (fn: Partial<AppState> | ((state: AppState) => void)) => void, get: () => AppState) => {
    if (get()[loadedKey]) return;

    set({ [loadingKey]: true, [errorKey]: null } as unknown as Partial<AppState>);

    // Shop-floor staff have no Firestore access at all (firestore.rules), so
    // for them this collection is filled from /api/staff/*, which strips the
    // cost side server-side. Polled rather than live: losing realtime is the
    // price of the filter, and a shop needs minutes-fresh, not seconds-fresh.
    if (readsThroughServer()) {
      attachStaffPoll(collectionName, stateKey, loadingKey, errorKey, loadedKey, orderByField, orderByDirection, set);
      return;
    }

    const q = query(collection(db, collectionName), orderBy(orderByField, orderByDirection));

    const attachListener = (retryCount = 0) => {
      // The objects the previous snapshot produced, by id. A snapshot rebuilt every row of the collection, so every
      // memoised row and every useMemo over the list saw "new data" when one document changed (or nothing did: the
      // cache -> server hand-over). Rows Firestore reports as unchanged now keep their object.
      let previous: Map<string, T> | null = null;
      const unsubscribe = onSnapshot(q,
        (serverSnapshot) => {
          const changed = previous ? new Set(serverSnapshot.docChanges().map(c => c.doc.id)) : null;
          if (previous && changed && changed.size === 0 && previous.size === serverSnapshot.size) {
            const st = get();
            if (st[loadedKey] && !st[errorKey]) return; // nothing changed: no new array, no re-render
          }
          const list = serverSnapshot.docs.map(doc => {
            const old = previous && !changed!.has(doc.id) ? previous.get(doc.id) : undefined;
            return old ?? ({ ...doc.data(), id: doc.id } as T);
          });
          previous = new Map(list.map(row => [(row as { id: string }).id, row]));

          set({
            [stateKey]: list,
            ...(transform ? transform(list) : {}),
            [loadingKey]: false,
            [loadedKey]: true,
            [errorKey]: null,
          } as unknown as Partial<AppState>);

          const source = serverSnapshot.metadata.fromCache ? "cache" : "server";
          console.log(`[GemsTrack Store] Data for ${collectionName} loaded from ${source}. Count: ${list.length}`);

          if (onData) onData(list, get);
        },
        (error) => {
          // Retry on permission-denied if the user is authenticated — this is a transient
          // timing issue where the Firestore SDK hasn't received the auth token yet.
          if (error.code === 'permission-denied' && auth.currentUser && retryCount < 4) {
            const delay = 500 * Math.pow(2, retryCount); // 500ms, 1s, 2s, 4s
            console.warn(`[GemsTrack Store] permission-denied on ${collectionName}, retrying in ${delay}ms (attempt ${retryCount + 1})`);
            setTimeout(() => attachListener(retryCount + 1), delay);
            return;
          }
          console.error(`[GemsTrack Store] Error in ${collectionName} real-time listener:`, error);
          set({
            [loadingKey]: false,
            [errorKey]: error.message || (`Failed to listen for ${collectionName} updates.`),
          } as unknown as Partial<AppState>);
        }
      );
    };

    attachListener();
  };
};

/**
 * Post one named operation to the staff write path.
 *
 * Returns false when the caller is not staff, so a write function can branch
 * with `if (await staffWrite(...)) return;` and leave the owner path below
 * completely untouched.
 */
/**
 * Show an order's change on screen before the write is acknowledged (a status, a ticked piece: never money).
 * Returns the undo, which puts back the fields as they were unless the order moved on since.
 */
function optimisticOrder(set: (fn: (s: AppState) => Partial<AppState>) => void, orderId: string, patch: Record<string, unknown>): () => void {
  let before: Order | undefined;
  set(state => {
    before = state.orders.find(o => o.id === orderId);
    return { orders: state.orders.map(o => (o.id === orderId ? ({ ...o, ...patch } as Order) : o)) } as Partial<AppState>;
  });
  return () => {
    const prior = before;
    if (!prior) return;
    set(state => ({
      orders: state.orders.map(o => {
        if (o.id !== orderId) return o;
        const back: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) back[k] = (prior as unknown as Record<string, unknown>)[k];
        return { ...o, ...back } as Order;
      }),
    }) as Partial<AppState>);
  };
}

async function staffWriteJson(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = await auth?.currentUser?.getIdToken();
  const res = await fetch('/api/staff/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...(devRole() && { [DEV_ROLE_HEADER]: 'staff' }) },
    body: JSON.stringify({ op, ...payload }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Could not save (HTTP ${res.status})`);
  }
  return res.json();
}

async function staffWrite(op: string, payload: Record<string, unknown>): Promise<boolean> {
  if (effectiveRole() !== 'staff') return false;
  const token = await auth?.currentUser?.getIdToken();
  const res = await fetch('/api/staff/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...(devRole() && { [DEV_ROLE_HEADER]: 'staff' }) },
    body: JSON.stringify({ op, ...payload }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    // A refused move (lib/machines) keeps its kind, so a screen can show the machine's reason.
    if (res.status === 409 && body.machine) throw new MoveRefused(body.machine, body.from, body.to, body.allowed ?? [], body.error);
    throw new Error(body.error || `Could not save (HTTP ${res.status})`);
  }
  return true;
}

/**
 * A staff member's write through the server's write path (/api/app/write, the iPhone app's, the same lib/writes
 * function on the Admin SDK). Staff have no direct Firestore access, so every web write that went straight to the
 * database failed for them ("Missing or insufficient permissions"; the owner, 2026-12-08: Iqra, House of Mina,
 * could not edit an order, tick a piece, give one to a karigar, take an advance or make a sale). Null when the
 * caller is not staff, so a write function can branch on it and leave the owner's path as it was.
 */
async function appWriteJson(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (effectiveRole() !== 'staff') return null;
  const token = await auth?.currentUser?.getIdToken();
  const res = await fetch('/api/app/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ op, ...payload }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 409 && body.machine) throw new MoveRefused(body.machine, body.from, body.to, body.allowed ?? [], body.error);
    throw new Error(body.error || `Could not save (HTTP ${res.status})`);
  }
  return body as Record<string, unknown>;
}

/**
 * The staff read path: poll /api/staff/collections instead of listening.
 *
 * A collection staff are not allowed settles as an empty list rather than
 * erroring or spinning — the pages that use it are not reachable for them
 * anyway, and a permanent spinner in the corner of an app is worse than an
 * empty one.
 *
 * `onData` is deliberately NOT run here. Those callbacks write back to
 * Firestore (the customer phone normalisation, for one), which staff cannot do
 * and should not trigger.
 */
function attachStaffPoll(
  collectionName: string,
  stateKey: string,
  loadingKey: string,
  errorKey: string,
  loadedKey: string,
  orderByField: string,
  orderByDirection: 'asc' | 'desc',
  set: (fn: Partial<AppState> | ((state: AppState) => void)) => void,
) {
  const settle = (list: unknown[], error: string | null = null) =>
    set({
      [stateKey]: list, [loadingKey]: false, [loadedKey]: true, [errorKey]: error,
    } as unknown as Partial<AppState>);

  if (!isStaffCollection(collectionName)) { settle([]); return; }
  // A marketing account is refused everything but the settings and the pieces; settle the rest as empty.
  if (effectiveRole() === 'marketing' && !(MARKETING_COLLECTIONS as readonly string[]).includes(collectionName)) { settle([]); return; }

  const dir = orderByDirection === 'desc' ? -1 : 1;
  const sortByField = (list: Record<string, unknown>[]) =>
    [...list].sort((a, b) => {
      const x = a?.[orderByField], y = b?.[orderByField];
      if (x === y) return 0;
      if (x === undefined || x === null) return 1;
      if (y === undefined || y === null) return -1;
      return (x < y ? -1 : 1) * dir;
    });

  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const token = await auth?.currentUser?.getIdToken();
      if (!token) return;                       // signed out mid-flight
      const res = await fetch(`/api/staff/collections?name=${encodeURIComponent(collectionName)}`, {
        headers: { Authorization: `Bearer ${token}`, ...(devRole() && { [DEV_ROLE_HEADER]: 'staff' }) },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { docs } = await res.json();
      settle(sortByField(Array.isArray(docs) ? docs : []));
    } catch (e) {
      // Keep whatever is already on screen; a dropped poll is not a reason to
      // blank the order the operator is reading.
      console.error(`[GemsTrack Store] staff poll failed for ${collectionName}`, e);
      set({ [loadingKey]: false, [loadedKey]: true } as unknown as Partial<AppState>);
    }
  };

  void tick();
  // Asleep while the page is hidden, one catch-up poll on return (lib/visible-interval.ts).
  const stopPolling = visibleInterval(tick, STAFF_POLL_MS);
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => { stopped = true; stopPolling(); });
  }
}

/** Slow enough not to hammer the API, fast enough for a shop counter. */
const STAFF_POLL_MS = 25_000;

const loadProducts = createDataLoader<Product, 'products'>('products', 'products', 'isProductsLoading', 'productsError', 'hasProductsLoaded', 'sku', 'asc');
// Runs once per session, the first time customers are loaded: silently rewrites any
// legacy phone numbers that lack a country code to E.164 (+92 default). Idempotent —
// after the first pass every stored number already matches, so it never writes again.
let hasNormalizedCustomerPhones = false;
let voiceAliasesAttached = false;
/**
 * Removal hides a person; it does not destroy them.
 *
 * Split here, at the one place the collection arrives, rather than in each list that shows
 * it. Every screen that reads `customers` gets the live book for free, and a screen added
 * later cannot forget to exclude somebody who was removed last week.
 */
const splitRemoved = <T extends { deletedAt?: string }>(list: T[]) => ({
  live: list.filter((r) => !r.deletedAt),
  removed: list.filter((r) => Boolean(r.deletedAt)),
});

const loadCustomers = createDataLoader<Customer, 'customers'>(
  'customers', 'customers', 'isCustomersLoading', 'customersError', 'hasCustomersLoaded', 'name', 'asc',
  (list, get) => {
    if (hasNormalizedCustomerPhones) return;
    if (get().settings?.databaseLocked) return;
    const needsFix = list.some((c) => {
      const n = normalizePhoneNumber(c.phone);
      return n && n !== (c.phone || '');
    });
    hasNormalizedCustomerPhones = true;
    if (!needsFix) return;
    get().normalizeCustomerPhones().catch((err) => {
      console.error('[GemsTrack Store] Auto phone normalization failed:', err);
      hasNormalizedCustomerPhones = false; // allow a retry on the next load
    });
  },
  (list) => {
    const { live, removed } = splitRemoved(list);
    return { customers: live, removedCustomers: removed };
  }
);
const loadKarigars = createDataLoader<Karigar, 'karigars'>(
  'karigars', 'karigars', 'isKarigarsLoading', 'karigarsError', 'hasKarigarsLoaded', 'name', 'asc',
  undefined,
  (list) => {
    const { live, removed } = splitRemoved(list);
    return { karigars: live, removedKarigars: removed };
  }
);
const loadKarigarBatches = createDataLoader<KarigarBatch, 'karigarBatches'>('karigar_batches', 'karigarBatches', 'isKarigarBatchesLoading', 'karigarBatchesError', 'hasKarigarBatchesLoaded', 'startDate', 'asc');
const loadSilverTransactions = createDataLoader<SilverTransaction, 'silverTransactions'>('silver_transactions', 'silverTransactions', 'isSilverTransactionsLoading', 'silverTransactionsError', 'hasSilverTransactionsLoaded', 'date', 'desc');
const loadInvoices = createDataLoader<Invoice, 'generatedInvoices'>('invoices', 'generatedInvoices', 'isInvoicesLoading', 'invoicesError', 'hasInvoicesLoaded', 'createdAt', 'desc');
const loadOrders = createDataLoader<Order, 'orders'>('orders', 'orders', 'isOrdersLoading', 'ordersError', 'hasOrdersLoaded', 'createdAt', 'desc');
const loadHisaab = createDataLoader<HisaabEntry, 'hisaabEntries'>('hisaab', 'hisaabEntries', 'isHisaabLoading', 'hisaabError', 'hasHisaabLoaded', 'date', 'desc');
const loadExpenses = createDataLoader<Expense, 'expenses'>('expenses', 'expenses', 'isExpensesLoading', 'expensesError', 'hasExpensesLoaded', 'date', 'desc');
const loadAdditionalRevenues = createDataLoader<AdditionalRevenue, 'additionalRevenues'>('additional_revenue', 'additionalRevenues', 'isAdditionalRevenueLoading', 'additionalRevenueError', 'hasAdditionalRevenueLoaded', 'date', 'desc');
const loadGivenItems = createDataLoader<GivenItem, 'givenItems'>('given_items', 'givenItems', 'isGivenItemsLoading', 'givenItemsError', 'hasGivenItemsLoaded', 'date', 'desc');
const loadRepairs = createDataLoader<Repair, 'repairs'>('repairs', 'repairs', 'isRepairsLoading', 'repairsError', 'hasRepairsLoaded', 'receivedAt', 'desc');
const loadKarigarJobs = createDataLoader<KarigarJob, 'karigarJobs'>('karigar_jobs', 'karigarJobs', 'isKarigarJobsLoading', 'karigarJobsError', 'hasKarigarJobsLoaded', 'assignedDate', 'desc');
const loadSoldProducts = createDataLoader<Product, 'soldProducts'>('sold_products', 'soldProducts', 'isSoldProductsLoading', 'soldProductsError', 'hasSoldProductsLoaded', 'sku', 'asc');
const loadActivityLog = createDataLoader<ActivityLog, 'activityLog'>('activity_log', 'activityLog', 'isActivityLogLoading', 'activityLogError', 'hasActivityLogLoaded', 'timestamp', 'desc');


export const useAppStore = create<AppState>()(
  persist(
    immer((set, get) => ({
      _hasHydrated: false,
      setHasHydrated: (hydrated) => {
        set({
          _hasHydrated: hydrated,
        });
      },
      settings: initialSettingsData, // Fallback, will be overwritten by loadSettings
      categories: staticCategories, // Categories remain local for now
      products: [],
      soldProducts: [],
      customers: [],
      removedCustomers: [],
      cart: [], // This will be persisted
      generatedInvoices: [],
      karigars: [],
      removedKarigars: [],
      voiceAliases: [],
      karigarBatches: [],
      silverTransactions: [],
      orders: [],
      hisaabEntries: [],
      expenses: [],
      additionalRevenues: [],
      givenItems: [],
      repairs: [],
      karigarJobs: [],
      activityLog: [],
      printHistory: [],

      isSettingsLoading: true,
      isProductsLoading: true,
      isSoldProductsLoading: true,
      isCustomersLoading: true,
      isKarigarsLoading: true,
      isKarigarBatchesLoading: true,
      isSilverTransactionsLoading: true,
      isInvoicesLoading: true,
      isOrdersLoading: true,
      isHisaabLoading: true,
      isExpensesLoading: true,
      isAdditionalRevenueLoading: true,
      isGivenItemsLoading: true,
      isRepairsLoading: true,
      isKarigarJobsLoading: true,
      isActivityLogLoading: true,
      
      hasSettingsLoaded: false,
      hasProductsLoaded: false,
      hasSoldProductsLoaded: false,
      hasCustomersLoaded: false,
      hasKarigarsLoaded: false,
      hasKarigarBatchesLoaded: false,
      hasSilverTransactionsLoaded: false,
      hasInvoicesLoaded: false,
      hasOrdersLoaded: false,
      hasHisaabLoaded: false,
      hasExpensesLoaded: false,
      hasAdditionalRevenueLoaded: false,
      hasGivenItemsLoaded: false,
      hasRepairsLoaded: false,
      hasKarigarJobsLoaded: false,
      hasActivityLogLoaded: false,

      settingsError: null,
      productsError: null,
      soldProductsError: null,
      customersError: null,
      invoicesError: null,
      ordersError: null,
      karigarsError: null,
      karigarBatchesError: null,
      silverTransactionsError: null,
      hisaabError: null,
      expensesError: null,
      additionalRevenueError: null,
      givenItemsError: null,
      repairsError: null,
      karigarJobsError: null,
      activityLogError: null,


      loadSettings: async () => {
        if (get().hasSettingsLoaded) return;
        set({ isSettingsLoading: true, settingsError: null });

        // Staff cannot read this document either, and the whole app gates on
        // it — appReady never turns true without settings, so without this
        // branch a staff sign-in lands on a spinner that never resolves.
        if (readsThroughServer()) {
          const pull = async () => {
            try {
              const token = await auth?.currentUser?.getIdToken();
              if (!token) return;
              const res = await fetch('/api/staff/collections?name=settings', {
                headers: { Authorization: `Bearer ${token}`, ...(devRole() && { [DEV_ROLE_HEADER]: 'staff' }) }, cache: 'no-store',
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const { doc: fields } = await res.json();
              set({
                settings: { ...initialSettingsData, ...(fields || {}) } as Settings,
                isSettingsLoading: false, hasSettingsLoaded: true, settingsError: null,
              });
            } catch (e) {
              console.error('[GemsTrack Store] staff settings fetch failed', e);
              // Fall back to defaults rather than stranding the app: wrong
              // rates are visible and correctable, a permanent spinner is not.
              set({
                settings: initialSettingsData as Settings,
                isSettingsLoading: false, hasSettingsLoaded: true,
                settingsError: 'Could not load shop settings.',
              });
            }
          };
          void pull();
          visibleInterval(pull, STAFF_POLL_MS);
          return;
        }

        const settingsDocRef = doc(db, FIRESTORE_COLLECTIONS.SETTINGS, GLOBAL_SETTINGS_DOC_ID);
        
        onSnapshot(settingsDocRef,
            (docSnap) => {
                let loadedSettings: Settings;
                if (docSnap.exists()) {
                    const firestoreSettings = docSnap.data() as Partial<Settings>;
                    loadedSettings = {
                        ...initialSettingsData,
                        ...firestoreSettings,
                        firebaseConfig: firebaseConfig,
                        allowedDeviceIds: Array.isArray(firestoreSettings.allowedDeviceIds) ? firestoreSettings.allowedDeviceIds : [],
                        weprintApiSkus: Array.isArray(firestoreSettings.weprintApiSkus) ? firestoreSettings.weprintApiSkus : [],
                        paymentMethods: Array.isArray(firestoreSettings.paymentMethods) ? firestoreSettings.paymentMethods : [],
                        theme: firestoreSettings.theme || 'slate',
                    };
                } else {
                    console.log("[GemsTrack Store loadSettings] No settings found, creating with initial data.");
                    const settingsWithConfig = { ...initialSettingsData, firebaseConfig: firebaseConfig };
                    setDoc(settingsDocRef, settingsWithConfig); // set and forget
                    loadedSettings = settingsWithConfig;
                }

                if (loadedSettings.databaseLocked) {
                    set({ settingsError: "Database access is locked by an administrator." });
                }

                // Self-healing: if the invoice counter is 0 or missing, scan actual
                // invoices to recalibrate so the first new invoice never overwrites
                // a real historical record.
                if (!loadedSettings.lastInvoiceNumber) {
                    getDocs(collection(db, FIRESTORE_COLLECTIONS.INVOICES))
                        .then(snap => {
                            let maxNum = 0;
                            snap.forEach(d => {
                                const match = d.id.match(/^INV-(\d+)$/);
                                if (match) maxNum = Math.max(maxNum, parseInt(match[1], 10));
                            });
                            if (maxNum > 0) {
                                console.warn(`[loadSettings] lastInvoiceNumber was 0/missing — recalibrating to ${maxNum}`);
                                updateDoc(settingsDocRef, { lastInvoiceNumber: maxNum }).catch(console.error);
                            }
                        })
                        .catch(console.error);
                }

                // Self-healing: if the order counter is 0 or missing (or stale/lower
                // than actual max), scan orders and recalibrate to prevent collisions.
                if (!loadedSettings.lastOrderNumber) {
                    getDocs(collection(db, FIRESTORE_COLLECTIONS.ORDERS))
                        .then(snap => {
                            let maxNum = 0;
                            snap.forEach(d => {
                                const match = d.id.match(/^ORD-(\d+)$/);
                                if (match) maxNum = Math.max(maxNum, parseInt(match[1], 10));
                            });
                            if (maxNum > 0) {
                                console.warn(`[loadSettings] lastOrderNumber was 0/missing — recalibrating to ${maxNum}`);
                                updateDoc(settingsDocRef, { lastOrderNumber: maxNum }).catch(console.error);
                            }
                        })
                        .catch(console.error);
                }

                set((state) => {
                    state.settings = loadedSettings;
                    state.isSettingsLoading = false;
                    state.hasSettingsLoaded = true;
                    state.settingsError = null;
                });
                console.log("[GemsTrack Store loadSettings] Real-time settings update received.");
            },
            (error: any) => {
                console.error("[GemsTrack Store loadSettings] Error in real-time listener:", error);
                set({
                    settingsError: error.message || 'Failed to connect to settings database.',
                    isSettingsLoading: false,
                    hasSettingsLoaded: true, // Mark as loaded even on error to unblock UI
                    settings: initialSettingsData, // Fallback
                });
            }
        );
      },
      updateSettings: async (patch, opts) => {
        const {databaseLocked} = get().settings;
        if(databaseLocked) {
            console.warn("[updateSettings] Blocked: Database is locked.");
            return;
        }

        const currentSettings = get().settings;
        // A rate that moves is stamped with when and who, whichever screen moved it (lib/rates.ts).
        const movedRates = changedRates(patch, currentSettings);
        const newSettings: typeof patch = movedRates.length
          ? { ...patch, ratesUpdatedAt: new Date().toISOString(), ratesUpdatedBy: signedInName() }
          : patch;
        console.log("[GemsTrack Store updateSettings] Attempting to update settings:", newSettings);
        
        // Optimistic update: merge in-memory
        set((state) => { state.settings = { ...state.settings, ...newSettings }; });

        try {
          const settingsDocRef = doc(db, FIRESTORE_COLLECTIONS.SETTINGS, GLOBAL_SETTINGS_DOC_ID);
          // Write only the delta (newSettings) — merge:true ensures other fields are preserved.
          // Never spread currentSettings into the write: stale in-memory defaults could overwrite real Firestore values.
          await setDoc(settingsDocRef, cleanObject(newSettings), { merge: true });
          console.log("[GemsTrack Store updateSettings] Settings updated successfully in Firestore.");
          if (movedRates.length) void logRateChange(movedRates, currentSettings, newSettings, opts?.source);
        } catch (error) {
          console.error("[GemsTrack Store updateSettings] Error updating settings in Firestore:", error);
          // Revert on error to keep UI consistent with the database
          set((state) => { state.settings = currentSettings; });
          throw error;
        }
      },

      // A rate that did not move still has to be set each day: taheri.shop sells only at a rate set in
      // the last 36 hours (lib/website/config.ts ratesFresh), and Save does nothing when no figure changed.
      confirmRates: async () => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        const before = get().settings;
        const stamp = { ratesUpdatedAt: new Date().toISOString(), ratesUpdatedBy: signedInName() };
        set((state) => { state.settings = { ...state.settings, ...stamp }; });
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.SETTINGS, GLOBAL_SETTINGS_DOC_ID), stamp, { merge: true });
        } catch (error) {
          set((state) => { state.settings = before; });
          throw error;
        }
        const { title, detail } = rateConfirmLog(before, mainRate(STORE_CONFIG.defaultMetal).key, stamp.ratesUpdatedBy);
        await addActivityLog('rates.update', title, detail, 'rates');
      },

      addCategory: (title) => set((state) => {
          // A category typed in at runtime has no hand-written singular; a plain trailing s
          // is the best guess available, and the bill falls back to the title if that is wrong.
          const newCategory: Category = { id: `cat-${Date.now()}`, title, singular: title.replace(/s$/, '') };
          state.categories.push(newCategory);
          console.log("[GemsTrack Store addCategory] Added category:", newCategory);
      }),
      updateCategory: (id, title) => set((state) => {
          const category = state.categories.find((c) => c.id === id);
          if (category) category.title = title;
          console.log("[GemsTrack Store updateCategory] Updated category:", category);
      }),
      deleteCategory: (id) => set((state) => {
          state.categories = state.categories.filter((c) => c.id !== id);
          console.log("[GemsTrack Store deleteCategory] Deleted category with ID:", id);
      }),

      loadProducts: () => loadProducts(set, get),
      loadSoldProducts: () => loadSoldProducts(set, get),
      loadCustomers: () => loadCustomers(set, get),
      loadKarigars: () => loadKarigars(set, get),
      loadKarigarBatches: () => loadKarigarBatches(set, get),
      loadSilverTransactions: () => loadSilverTransactions(set, get),
      addSilverTransaction: async (data) => {
        if (get().settings.databaseLocked) return null;
        try {
          // Strip undefined fields — Firestore addDoc rejects them
          const payload = cleanObject({ ...data });
          const docRef = await addDoc(collection(db, FIRESTORE_COLLECTIONS.SILVER_TRANSACTIONS), payload);
          return { id: docRef.id, ...data };
        } catch (error) {
          console.error("[addSilverTransaction] Error:", error);
          return null;
        }
      },
      deleteSilverTransaction: async (id) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete this silver entry`);
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.SILVER_TRANSACTIONS, id));
        } catch (error) {
          console.error("[deleteSilverTransaction] Error:", error);
          throw error;
        }
      },
      loadGeneratedInvoices: () => loadInvoices(set, get),
      loadOrders: () => loadOrders(set, get),
      loadHisaab: () => loadHisaab(set, get),
      loadExpenses: () => loadExpenses(set, get),
      loadAdditionalRevenues: () => loadAdditionalRevenues(set, get),
      loadGivenItems: () => loadGivenItems(set, get),
      loadRepairs: () => loadRepairs(set, get),
      loadKarigarJobs: () => loadKarigarJobs(set, get),
      loadActivityLog: () => loadActivityLog(set, get),

       reAddSoldProductToInventory: async (soldProduct) => {
        console.log(`[reAddSoldProductToInventory] Attempting to re-add based on SKU: ${soldProduct?.sku}`);
        if (!soldProduct) {
             throw new Error(`Sold product not found.`);
        }
        // Create a new product object, omitting the SKU, and add it.
        const { sku, qrCodeDataUrl, ...productDataForAdd } = soldProduct;
        const newProduct = await get().addProduct(productDataForAdd);
        if (!newProduct) {
            throw new Error("Failed to create a new product in the inventory from the sold item.");
        }
        console.log(`[reAddSoldProductToInventory] Successfully re-added product with new SKU: ${newProduct.sku}`);
        return newProduct;
    },
      addProduct: async (productData) => {
        if(get().settings.databaseLocked) return null;
        const { categories, products } = get();
        try {
          // The one copy (lib/writes/products.ts), which the iPhone app runs on the server too: the SKU from
          // the category's prefix and the stock held here, a number taken meanwhile passed over, never written over.
          // Intentionally NOT pushing products to Shopify — the Shopify product
          // catalog is managed manually. POS products / cart-added items must
          // never auto-create entries in Shopify inventory.
          const newProduct = await writeAddProduct(clientPort, productData, { skus: products.map(p => p.sku), categories },
            { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          console.log("[GemsTrack Store addProduct] Product added successfully to Firestore:", newProduct.sku);
          return newProduct;
        } catch (error) {
          console.error("[GemsTrack Store addProduct] Error adding product to Firestore:", error);
          return null;
        }
      },
      updateProduct: async (sku, updatedProductData) => {
        if(get().settings.databaseLocked) return;
        console.log(`[GemsTrack Store updateProduct] Attempting to update product SKU ${sku} with:`, updatedProductData);
        try {
            const currentProduct = get().products.find(p => p.sku === sku);
            if (!currentProduct) throw new Error("Product not found for update");
            // The one copy (lib/writes/products.ts), which the iPhone app runs on the server too: the name, the
            // gold coin's charges and gold's karat as this store always set them, merged into the document.
            await writeUpdateProduct(clientPort, sku, updatedProductData, { current: currentProduct, categories: get().categories },
              { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
            console.log(`[GemsTrack Store updateProduct] Product SKU ${sku} updated successfully.`);
            // Product catalog is managed manually on Shopify — no auto-push.
        } catch (error) {
          console.error(`[GemsTrack Store updateProduct] Error updating product SKU ${sku} in Firestore:`, error);
        }
      },
      deleteProduct: async (sku) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(deleteProductWhat(sku, get().products.find(p => p.sku === sku)?.name));
        console.log(`[GemsTrack Store deleteProduct] Attempting to delete product SKU ${sku}.`);
        try {
          // The one copy the phone runs too (lib/writes/product-delete.ts), with its log line.
          await writeDeleteProduct(clientPort, sku, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          set(state => {
            state.cart = state.cart.filter(item => item.sku !== sku);
          });
          console.log(`[GemsTrack Store deleteProduct] Product SKU ${sku} deleted successfully.`);
        } catch (error) {
          console.error(`[GemsTrack Store deleteProduct] Error deleting product SKU ${sku} from Firestore:`, error);
        }
      },
       deleteLatestProducts: async (count: number) => {
            if (get().settings.databaseLocked || count <= 0) return 0;
            await requireDeleteCode(`Delete the latest ${count} products`);
            console.log(`[deleteLatestProducts] Attempting to delete the latest ${count} products.`);
            try {
                const productsRef = collection(db, FIRESTORE_COLLECTIONS.PRODUCTS);
                const q = query(productsRef, orderBy('__name__', 'desc')); // Firestore sorts document IDs lexicographically.
                const snapshot = await getDocs(q);

                const productsToDelete = snapshot.docs.slice(0, count);

                if (productsToDelete.length === 0) {
                    console.log("[deleteLatestProducts] No products found to delete.");
                    return 0;
                }

                const batch = writeBatch(db);
                productsToDelete.forEach(doc => {
                    batch.delete(doc.ref);
                    addActivityLog('product.delete', `Deleted product: ${doc.data().name}`, `SKU: ${doc.id}`, doc.id);
                });
                await batch.commit();
                
                console.log(`[deleteLatestProducts] Successfully deleted ${productsToDelete.length} products.`);
                return productsToDelete.length;
            } catch (error) {
                console.error("[deleteLatestProducts] Error deleting latest products:", error);
                throw error;
            }
        },
       setProductQrCode: async (sku, qrCodeDataUrl) => {
        if(get().settings.databaseLocked) return;
        console.log(`[GemsTrack Store setProductQrCode] Setting QR for SKU ${sku}.`);
        try {
            await setDoc(doc(db, FIRESTORE_COLLECTIONS.PRODUCTS, sku), { qrCodeDataUrl }, { merge: true });
        } catch (error) {
            console.error(`[GemsTrack Store setProductQrCode] Error saving QR code URL for SKU ${sku} to Firestore:`, error);
        }
      },

      addCustomer: async (customerData) => {
        if(get().settings.databaseLocked) return null;
        const newCustomerId = `cust-${Date.now()}`;
        const newCustomer: Customer = {
          id: newCustomerId,
          name: customerData.name || 'Unnamed Customer',
          phone: normalizePhoneNumber(customerData.phone) || '',
          email: customerData.email || '',
          address: customerData.address || '',
        };
        console.log("[GemsTrack Store addCustomer] Attempting to add customer:", newCustomer);
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.CUSTOMERS, newCustomerId), newCustomer);
          await addActivityLog('customer.create', `Created customer: ${newCustomer.name}`, `ID: ${newCustomerId}`, newCustomerId);
          if (typeof window !== 'undefined' && !newCustomerId.startsWith('shopify-')) {
            if (PUSH_TO_SHOPIFY) postShopify('/api/shopify/push/customer', { customerId: newCustomerId });
          }
          console.log("[GemsTrack Store addCustomer] Customer added successfully:", newCustomerId);
          return newCustomer;
        } catch (error) {
          console.error("[GemsTrack Store addCustomer] Error adding customer to Firestore:", error);
          return null;
        }
      },
      updateCustomer: async (id, updatedCustomerData) => {
        if(get().settings.databaseLocked) return;
        console.log(`[GemsTrack Store updateCustomer] Attempting to update customer ID ${id} with:`, updatedCustomerData);
        try {
          // The one copy (lib/writes/people.ts), which the iPhone app runs on the server too. It makes the
          // phone E.164 (with country code, default +92) on every save so numbers stay consistent
          // regardless of which form did the edit.
          await writeUpdateCustomer(clientPort, id, updatedCustomerData, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          if (typeof window !== 'undefined' && !id.startsWith('shopify-')) {
            if (PUSH_TO_SHOPIFY) postShopify('/api/shopify/push/customer', { customerId: id });
          }
          console.log(`[GemsTrack Store updateCustomer] Customer ID ${id} updated successfully.`);
        } catch (error) {
          console.error(`[GemsTrack Store updateCustomer] Error updating customer ID ${id} in Firestore:`, error);
        }
      },
      normalizeCustomerPhones: async () => {
        // One-shot data fix: rewrite every customer's stored phone to E.164 (default +92)
        // so legacy numbers entered without a country code get corrected in place.
        // Writes directly via a batch (no per-row Shopify push) to avoid spamming the
        // sync endpoint, and only touches rows whose number actually changes.
        if (get().settings.databaseLocked) return 0;
        const { customers } = get();
        const batch = writeBatch(db);
        let fixed = 0;
        customers.forEach((c) => {
          const normalized = normalizePhoneNumber(c.phone);
          if (normalized && normalized !== (c.phone || '')) {
            batch.update(doc(db, FIRESTORE_COLLECTIONS.CUSTOMERS, c.id), { phone: normalized });
            fixed++;
          }
        });
        if (fixed > 0) {
          try {
            await batch.commit();
            await addActivityLog('customer.update', `Normalized ${fixed} customer phone number(s) to international format`, '', '');
          } catch (error) {
            console.error('[GemsTrack Store normalizeCustomerPhones] Error committing phone normalization batch:', error);
            throw error;
          }
        }
        return fixed;
      },
      /**
       * Removing a customer hides them; it does not destroy anything.
       *
       * Their ledger, orders and invoices stay exactly where they are, still pointing at
       * this id, so putting them back restores a complete account rather than a bare name.
       * Settings > Recently removed is the way back, and emptying that list is the only
       * thing in the app that genuinely deletes.
       */
      deleteCustomer: async (id) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete customer ${get().customers.find(c => c.id === id)?.name || id}`);
        const customerName = get().customers.find(c => c.id === id)?.name || id;
        try {
          await updateDoc(doc(db, FIRESTORE_COLLECTIONS.CUSTOMERS, id), { deletedAt: new Date().toISOString() });
          await addActivityLog('customer.delete', `Removed customer: ${customerName}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store deleteCustomer] Error removing customer ID ${id}:`, error);
          throw error;
        }
      },

      restoreCustomer: async (id) => {
        if(get().settings.databaseLocked) return;
        const customerName = get().removedCustomers.find(c => c.id === id)?.name || id;
        try {
          await updateDoc(doc(db, FIRESTORE_COLLECTIONS.CUSTOMERS, id), { deletedAt: deleteField() });
          await addActivityLog('customer.update', `Restored customer: ${customerName}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store restoreCustomer] Error restoring customer ID ${id}:`, error);
          throw error;
        }
      },

      mergeCustomers: async (keepId, deleteId) => {
        if(get().settings.databaseLocked) return { updatedDocs: 0 };
        await requireDeleteCode(`Merge, and delete customer ${get().customers.find(c => c.id === deleteId)?.name || deleteId}`);
        // The one copy (lib/writes/customer-admin.ts), which the iPhone app runs on the server too: the
        // duplicate's invoices, orders, repairs, hisaab and given items move, and the kept record takes the
        // details only the duplicate had.
        const { updatedDocs } = await writeMergeCustomers(clientPort, keepId, deleteId, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
        return { updatedDocs };
      },


      addKarigar: async (karigarData) => {
        if(get().settings.databaseLocked) return null;
        console.log("[GemsTrack Store addKarigar] Attempting to add karigar:", karigarData);
        try {
          // The one copy (lib/writes/people.ts), which the iPhone app runs on the server too.
          const newKarigar = await writeAddKarigar(clientPort, karigarData, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          console.log("[GemsTrack Store addKarigar] Karigar added successfully:", newKarigar.id);
          return newKarigar;
        } catch (error) {
          console.error("[GemsTrack Store addKarigar] Error adding karigar to Firestore:", error);
          return null;
        }
      },
      updateKarigar: async (id, updatedKarigarData) => {
        if(get().settings.databaseLocked) return;
        console.log(`[GemsTrack Store updateKarigar] Attempting to update karigar ID ${id} with:`, updatedKarigarData);
         try {
          // The one copy (lib/writes/people.ts), which the iPhone app runs on the server too.
          await writeUpdateKarigar(clientPort, id, updatedKarigarData, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          console.log(`[GemsTrack Store updateKarigar] Karigar ID ${id} updated successfully.`);
        } catch (error) {
          console.error(`[GemsTrack Store updateKarigar] Error updating karigar ID ${id} in Firestore:`, error);
        }
      },
      /** See deleteCustomer — this hides, it does not destroy. */
      deleteKarigar: async (id) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete karigar ${get().karigars.find(k => k.id === id)?.name || id}`);
        const karigarName = get().karigars.find(k => k.id === id)?.name || id;
        try {
          await updateDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGARS, id), { deletedAt: new Date().toISOString() });
          await addActivityLog('karigar.delete', `Removed karigar: ${karigarName}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store deleteKarigar] Error removing karigar ID ${id}:`, error);
          throw error;
        }
      },

      restoreKarigar: async (id) => {
        if(get().settings.databaseLocked) return;
        const karigarName = get().removedKarigars.find(k => k.id === id)?.name || id;
        try {
          await updateDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGARS, id), { deletedAt: deleteField() });
          await addActivityLog('karigar.update', `Restored karigar: ${karigarName}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store restoreKarigar] Error restoring karigar ID ${id}:`, error);
          throw error;
        }
      },

      /**
       * Empty the Recently removed list for good.
       *
       * This is the one place a record actually leaves the database. Everything else in the
       * app that says "delete" only sets deletedAt, which is why this is worth confirming
       * loudly and counting out loud before it runs.
       */
      purgeRemoved: async () => {
        if(get().settings.databaseLocked) return { customers: 0, karigars: 0 };
        await requireDeleteCode(`Delete every removed customer and karigar for good`);
        const customers = get().removedCustomers;
        const karigars = get().removedKarigars;
        for (const c of customers) await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.CUSTOMERS, c.id));
        for (const k of karigars) await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGARS, k.id));
        if (customers.length || karigars.length) {
          await addActivityLog(
            'customer.delete',
            `Permanently deleted ${customers.length} customer(s) and ${karigars.length} karigar(s)`,
            'Emptied Recently removed',
            'recently-removed',
          );
        }
        return { customers: customers.length, karigars: karigars.length };
      },

      /**
       * The names this shop has already corrected once.
       *
       * Small, read on every voice turn, and worth having in memory rather than fetched
       * mid-sentence — so it rides the same real-time listener as everything else.
       */
      loadVoiceAliases: () => {
        if (voiceAliasesAttached) return;
        voiceAliasesAttached = true;
        try {
          onSnapshot(
            query(collection(db, FIRESTORE_COLLECTIONS.VOICE_ALIASES), orderBy('createdAt', 'desc')),
            (snap) => set({ voiceAliases: snap.docs.map((d) => ({ ...d.data(), id: d.id } as VoiceAlias)) }),
            (error) => {
              console.error('[GemsTrack Store] voice_aliases listener:', error);
              voiceAliasesAttached = false; // allow a retry
            },
          );
        } catch (error) {
          console.error('[GemsTrack Store loadVoiceAliases]', error);
          voiceAliasesAttached = false;
        }
      },

      /**
       * Being told once should be enough, and it is only enough if it is written down.
       *
       * Keyed on the SOUND of what was heard rather than its spelling, so the correction
       * survives the transcriber spelling it differently the next time — which it will.
       */
      teachVoiceAlias: async (heard, kind, refId, refName) => {
        if (get().settings.databaseLocked) return;
        const key = phoneticKey(heard).join(' ');
        if (!key) return;
        const existing = get().voiceAliases.find(
          (a) => a.heardKey === key && a.kind === kind && a.refId === refId,
        );
        try {
          if (existing) {
            // Same correction again — count it rather than filling the list with duplicates.
            await updateDoc(doc(db, FIRESTORE_COLLECTIONS.VOICE_ALIASES, existing.id), {
              uses: (existing.uses ?? 1) + 1,
            });
            return;
          }
          await addDoc(collection(db, FIRESTORE_COLLECTIONS.VOICE_ALIASES), cleanObject({
            heard: String(heard).slice(0, 120),
            heardKey: key,
            kind,
            refId,
            refName,
            uses: 1,
            createdAt: new Date().toISOString(),
          }));
        } catch (error) {
          console.error('[GemsTrack Store teachVoiceAlias]', error);
        }
      },

      forgetVoiceAlias: async (id) => {
        if (get().settings.databaseLocked) return;
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.VOICE_ALIASES, id));
        } catch (error) {
          console.error('[GemsTrack Store forgetVoiceAlias]', error);
          throw error;
        }
      },

      // The same write the iPhone app runs on the server (lib/writes/workshop-admin.ts): one transaction, one open batch per karigar.
      createKarigarBatch: async (data) => {
        if(get().settings.databaseLocked) return null;
        try {
          const started = await writeStartPayBatch(clientPort, { karigarId: data.karigarId, label: data.label, startDate: data.startDate }, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          const newBatch: KarigarBatch = { ...data, ...started };
          set(state => { state.karigarBatches.push(newBatch); });
          return newBatch;
        } catch (error) {
          console.error('[GemsTrack Store createKarigarBatch] Error:', error);
          // A refusal (a second open batch) is said to the person; any other failure stays the null it always was.
          if (error instanceof MoveRefused || error instanceof WorkshopRefusal) throw error;
          return null;
        }
      },

      // `totalPaid` is kept for the callers' signature: the total is worked out from the batch's payments in the write, never taken from here.
      closeKarigarBatch: async (batchId, closedDate, _totalPaid) => {
        if(get().settings.databaseLocked) return;
        try {
          const settled = await writeSettlePayBatch(clientPort, { batchId, closedDate }, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
          set(state => {
            const idx = state.karigarBatches.findIndex(b => b.id === batchId);
            if (idx !== -1) {
              state.karigarBatches[idx].closedDate = settled.closedDate;
              state.karigarBatches[idx].totalPaid = settled.totalPaid;
            }
          });
        } catch (error) {
          console.error('[GemsTrack Store closeKarigarBatch] Error:', error);
          throw error;
        }
      },

      deleteKarigarBatch: async (batchId) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete this karigar batch`);
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_BATCHES, batchId));
          set(state => { state.karigarBatches = state.karigarBatches.filter(b => b.id !== batchId); });
        } catch (error) {
          console.error('[GemsTrack Store deleteKarigarBatch] Error:', error);
          throw error;
        }
      },

      addToCart: (sku) => set((state) => {
          const existingItem = state.cart.find((item) => item.sku === sku);
          if (!existingItem) {
            const productToAdd = state.products.find(p => p.sku === sku);
            if(productToAdd) {
                state.cart.push({ ...productToAdd, quantity: 1 });
            }
          }
      }),
      addProductToCart: (product) => set((state) => {
          const existingItem = state.cart.find((item) => item.sku === product.sku);
          if (!existingItem) {
              state.cart.push({ ...product, quantity: 1 });
          }
      }),
      removeFromCart: (sku) => set((state) => { state.cart = state.cart.filter((item) => item.sku !== sku); }),
      updateCartItem: (sku, updatedProductData) => set(state => {
        const cartIndex = state.cart.findIndex(item => item.sku === sku);
        if (cartIndex !== -1) {
            state.cart[cartIndex] = { ...state.cart[cartIndex], ...updatedProductData };
        }
      }),
      clearCart: () => set((state) => { state.cart = []; }),
      loadCartFromInvoice: (invoice) => set(state => {
        state.cart = invoice.items.map(item => {
            // Treat both isCustomPrice (product-based) and isManualPrice (order-based)
            // as manual price overrides so the original price is preserved.
            const hasManualPrice = !!(item.isCustomPrice || item.isManualPrice);
            return {
                sku: item.sku,
                name: item.name,
                categoryId: item.categoryId,
                metalType: item.metalType,
                karat: item.karat,
                metalWeightG: item.metalWeightG,
                secondaryMetalType: undefined, // These fields are not on InvoiceItem
                secondaryMetalKarat: undefined,
                secondaryMetalWeightG: undefined,
                // A fixed-price line's charges are 0, so its own flags and details say what is set in it.
                hasStones: !!(item.stoneChargesIfAny || item.hasStones || item.stoneDetails?.trim()),
                stoneWeightG: item.stoneWeightG,
                wastagePercentage: item.wastagePercentage,
                makingCharges: item.makingCharges,
                hasDiamonds: !!(item.diamondChargesIfAny || item.hasDiamonds || item.diamondDetails?.trim()),
                diamondCharges: item.diamondChargesIfAny,
                stoneCharges: item.stoneChargesIfAny,
                miscCharges: item.miscChargesIfAny,
                stoneDetails: item.stoneDetails,
                diamondDetails: item.diamondDetails,
                size: item.size,
                // Restore manual price override — without this the price gets
                // recalculated from metal weights giving a different (or zero) total.
                isCustomPrice: hasManualPrice,
                customPrice: hasManualPrice ? item.unitPrice : undefined,
                ...(item.silverRatePerGram ? { silverRatePerGram: item.silverRatePerGram } : {}),
                ...(item.platingType ? { platingType: item.platingType } : {}),
                ...(item.platingNote ? { platingNote: item.platingNote } : {}),
                ...(item.printReference ? { printReference: true, ...(item.referenceImage ? { referenceImage: item.referenceImage } : {}) } : {}),
                quantity: 1
            };
        });
      }),

      generateInvoice: async (customerInfo, invoiceRates, discountAmount, exchanges?, existingInvoiceId?, delivery?, takenBy?, hideRates?, internalNote?, payments?, costRate24k?, requestId?) => {
        if(get().settings.databaseLocked) return null;
        const { cart } = get();
        if (cart.length === 0) return null;
        console.log("[GemsTrack Store generateInvoice] Starting invoice generation...");
        try {
            const viaServer = await appWriteJson('createInvoice', {
              cart, customer: customerInfo, rates: invoiceRates, discountAmount, exchanges, existingInvoiceId, delivery,
              takenBy, hideRates, internalNote, payments, costRate24k, requestId,
            });
            if (viaServer) {
              const made = viaServer.invoice as Invoice;
              set(state => { state.cart = []; state.generatedInvoices = [made, ...state.generatedInvoices.filter(i => i.id !== made.id)]; });
              return made;
            }
            // The one copy (lib/writes/create-invoice.ts), which the iPhone app runs on the server too.
            const result = await createInvoiceWrite(clientPort, {
              cart, customer: customerInfo, rates: invoiceRates, discountAmount, exchanges, existingInvoiceId, delivery,
              takenBy, hideRates, internalNote, payments, costRate24k, requestId,
              lastInvoiceNumber: get().settings.lastInvoiceNumber || 0,
            }, {
              log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
              syncInvoiceShopify: (id, mode) => { syncInvoiceShopify(id, mode); },
              notify: (id) => notifyAlert({ event: 'sale', id }),
            });
            set(state => { state.cart = []; });
            return result;
        } catch (error) {
            console.error("[GemsTrack Store generateInvoice] Transaction failed: ", error);
            return null;
        }
      },
      updateInvoicePayment: async (invoiceId, paymentAmount, paymentDate, method, reference, requestId) => {
        if(get().settings.databaseLocked) return null;

        // Staff have no database access, so their payment goes through the
        // server — which runs THIS SAME function against the Admin SDK. The
        // logic is not mirrored; only the driver differs.
        if (effectiveRole() === 'staff') {
          try {
            const res = await staffWriteJson('recordPayment', {
              invoiceId, amount: paymentAmount, date: paymentDate, method, reference,
            });
            const updated = res.invoice as Invoice;
            set(state => ({
              generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...updated } : i),
            }) as Partial<AppState>);
            notifyAlert({ event: 'payment', id: invoiceId, payment: { amount: paymentAmount, date: paymentDate } });
            return updated;
          } catch (error) {
            console.error(`Error updating invoice payment for ${invoiceId}:`, error);
            return null;
          }
        }

        try {
          const updated = await recordInvoicePayment(
            clientPort,
            { invoiceId, amount: paymentAmount, date: paymentDate, method, reference, requestId },
            {
              // The port keeps its action as a plain string; the store's own log
              // is typed, and the value is one of its members.
              log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
              syncInvoiceShopify: (id, mode) => { syncInvoiceShopify(id, mode); },
              notify: () => notifyAlert({ event: 'payment', id: invoiceId, payment: { amount: paymentAmount, date: paymentDate } }),
            },
          );
          return updated as unknown as Invoice;
        } catch (error) {
          console.error(`Error updating invoice payment for ${invoiceId}:`, error);
          return null;
        }
      },
      settleInvoicePayment: async (invoiceId, paymentAmount, extra, method, reference) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        // Giving a discount is the owner's: refused before any money moves (the server's op is owner-only too).
        if (effectiveRole() !== 'owner') throw new Error('Only an owner can give a discount.');
        const date = new Date().toISOString();
        const updated = await writeSettleInvoice(clientPort, { invoiceId, amount: paymentAmount, date, method, reference, extra }, {
          log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
          syncInvoiceShopify: (id, mode) => { syncInvoiceShopify(id, mode); },
          notify: () => notifyAlert({ event: 'payment', id: invoiceId, payment: { amount: paymentAmount, date } }),
        }) as unknown as Invoice;
        set(state => ({ generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...updated } : i) }) as Partial<AppState>);
        return updated;
      },
      payBackCredit: async (invoiceId, amount, method, requestId) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        if (effectiveRole() !== 'owner') throw new Error('Only an owner can give credit back.');
        // A payment, not a refund of the sale: no delete code, nothing for Shopify (lib/writes/invoice-credit-payback.ts).
        const out = await writePayBackCredit(clientPort, { invoiceId, amount, method, requestId }, {
          log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
        });
        const { paidBack: _paidBack, ...updated } = out;
        set(state => ({ generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...updated } : i) }) as Partial<AppState>);
        return updated as unknown as Invoice;
      },
      deleteInvoicePayment: async (invoiceId, index, payment) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        await requireDeleteCode(`Delete the payment of PKR ${payment.amount.toLocaleString(undefined, { maximumFractionDigits: 0 })} on ${invoiceId}`);
        // The same transaction that records a payment, run backwards (writes/invoice-payment.ts).
        const updated = await removeInvoicePayment(clientPort, { invoiceId, index, amount: payment.amount, date: payment.date }, {
          log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
          syncInvoiceShopify: (id, mode) => { syncInvoiceShopify(id, mode); },
        });
        set(state => ({
          generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId
            ? { ...i, paymentHistory: updated.paymentHistory as Payment[], amountPaid: updated.amountPaid, balanceDue: updated.balanceDue } : i),
        }) as Partial<AppState>);
        return { ...(get().generatedInvoices.find(i => i.id === invoiceId) ?? {}), ...updated } as unknown as Invoice;
      },

      /**
       * Record a partial refund on an invoice. Adds a negative entry to
       * paymentHistory and recalculates amountPaid + balanceDue. Mirrors the
       * refund onto Shopify (issuing a refund transaction for `refundAmount`).
       */
      refundInvoicePartial: async (invoiceId, refundAmount, reason) => {
        if (get().settings.databaseLocked) return null;
        if (!(refundAmount > 0)) return null;
        await requireDeleteCode(`Refund PKR ${refundAmount.toLocaleString(undefined, { maximumFractionDigits: 0 })} on ${invoiceId}`);

        const invoiceRef = doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId);
        // The ledger rows are looked up while the transaction reads, and follow in its commit.
        const linked = getDocs(query(collection(db, FIRESTORE_COLLECTIONS.HISAAB), where('linkedInvoiceId', '==', invoiceId)));
        linked.catch(() => { /* surfaced inside the transaction */ });
        try {
          const updatedInvoice = await runTransaction(db, async (transaction) => {
            const [invoiceDoc, hisaabSnap] = await Promise.all([transaction.get(invoiceRef), linked]);
            if (!invoiceDoc.exists()) throw new Error('Invoice not found');
            const invoiceData = invoiceDoc.data() as Invoice;

            const refundEntry: Payment = {
              amount: -Math.abs(rupees(refundAmount)),
              date: new Date().toISOString(),
              notes: reason ? `Refund: ${reason}` : 'Refund',
            };
            const newPaymentHistory = [...(invoiceData.paymentHistory || []), refundEntry];
            const newAmountPaid = rupees(newPaymentHistory.reduce((s, p) => s + Number(p.amount || 0), 0));
            const newBalanceDue = rupees((invoiceData.grandTotal || 0) - newAmountPaid);

            transaction.update(invoiceRef, {
              paymentHistory: newPaymentHistory,
              amountPaid: newAmountPaid,
              balanceDue: newBalanceDue,
            });

            // Reconcile linked hisaab debit entries (the customer owes again).
            const debitDocs = hisaabSnap.docs.filter(d => Number(d.data().cashDebit ?? 0) > 0);
            if (owesMoney(newBalanceDue)) {
              if (debitDocs.length > 0) {
                transaction.update(debitDocs[0].ref, { cashDebit: newBalanceDue });
                debitDocs.slice(1).forEach(d => transaction.delete(d.ref));
              } else if (invoiceData.customerId && invoiceData.customerId !== 'walk-in') {
                transaction.set(doc(collection(db, FIRESTORE_COLLECTIONS.HISAAB)), {
                  entityId: invoiceData.customerId,
                  entityType: 'customer',
                  entityName: invoiceData.customerName || 'Customer',
                  date: invoiceData.createdAt,
                  description: `Outstanding balance for Invoice ${invoiceId}`,
                  cashDebit: newBalanceDue,
                  cashCredit: 0,
                  goldDebitGrams: 0,
                  goldCreditGrams: 0,
                  linkedInvoiceId: invoiceId,
                });
              }
            }

            return { ...invoiceData, id: invoiceId, paymentHistory: newPaymentHistory, amountPaid: newAmountPaid, balanceDue: newBalanceDue } as Invoice;
          });

          if (updatedInvoice) {
            addActivityLog('invoice.refund', `Partial refund on invoice ${invoiceId}`,
              `Amount: ${refundAmount.toLocaleString()}${reason ? ` | ${reason}` : ''}`, invoiceId);
            set(state => ({
              generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...updatedInvoice } : i),
            }) as Partial<AppState>);

            // Mirror to Shopify: issue a refund for this exact amount.
            if (typeof window !== 'undefined' && !invoiceId.startsWith('SHOPIFY-')) {
              postShopify('/api/shopify/sync/invoice', { invoiceId, action: 'refund', amount: refundAmount, reason });
            }
          }
          return updatedInvoice;
        } catch (error) {
          console.error(`[refundInvoicePartial] ${invoiceId}:`, error);
          return null;
        }
      },

      setInvoiceCustomer: async (invoiceId, who) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        // A quarter of invoices were re-saved after the sale, a quarter of those only to change who
        // it was for (the audit of 2026-10-04): a full edit re-priced everything to change one name.
        // This changes the name, the customer and the ledger line it owes on, nothing else:
        // lib/writes/invoice-customer.ts, the one copy the iPhone app runs on the server too.
        const invoice = await writeInvoiceCustomer(clientPort, invoiceId, who, {
          log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? ''),
          syncInvoiceShopify,
        });
        set(state => ({ generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...invoice } : i) }) as Partial<AppState>);
        return invoice;
      },
      updateInvoiceDiscount: async (invoiceId, newDiscountAmount) => {
        if (get().settings.databaseLocked) return null;

        const invoiceRef = doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId);
        // The ledger rows are looked up while the transaction reads; ledger and order follow in its commit.
        const linked = getDocs(query(collection(db, FIRESTORE_COLLECTIONS.HISAAB), where('linkedInvoiceId', '==', invoiceId)));
        linked.catch(() => { /* surfaced inside the transaction */ });

        try {
          const updatedInvoice = await runTransaction(db, async (transaction) => {
            const [invoiceDoc, hisaabSnap] = await Promise.all([transaction.get(invoiceRef), linked]);
            if (!invoiceDoc.exists()) throw new Error("Invoice not found!");

            const invoiceData = invoiceDoc.data() as Invoice;

            // Whole rupees, worked as the server's copy works it (lib/invoice-actions.ts).
            const updatedFields = withDiscount(invoiceData, newDiscountAmount);
            const newBalanceDue = updatedFields.balanceDue;

            transaction.update(invoiceRef, updatedFields);

            // Update linked hisaab entries
            const debitDocs = hisaabSnap.docs.filter(d => (d.data().cashDebit ?? 0) > 0);
            if (!owesMoney(newBalanceDue)) {
              debitDocs.forEach(d => transaction.delete(d.ref));
            } else if (debitDocs.length > 0) {
              transaction.update(debitDocs[0].ref, { cashDebit: newBalanceDue });
              debitDocs.slice(1).forEach(d => transaction.delete(d.ref));
            } else if (invoiceData.customerId && invoiceData.customerId !== 'walk-in') {
              transaction.set(doc(collection(db, FIRESTORE_COLLECTIONS.HISAAB)), {
                entityId: invoiceData.customerId,
                entityType: 'customer',
                entityName: invoiceData.customerName || 'Customer',
                date: invoiceData.createdAt,
                description: `Outstanding balance for Invoice ${invoiceId}`,
                cashDebit: newBalanceDue,
                cashCredit: 0,
                goldDebitGrams: 0,
                goldCreditGrams: 0,
                linkedInvoiceId: invoiceId,
              });
            }

            // Sync source order grandTotal
            if (invoiceData.sourceOrderId) {
              transaction.update(doc(db, FIRESTORE_COLLECTIONS.ORDERS, invoiceData.sourceOrderId), { grandTotal: newBalanceDue });
            }

            return { ...invoiceData, ...updatedFields, id: invoiceId };
          });

          if (updatedInvoice) {
            addActivityLog('invoice.update', `Discount updated on invoice ${invoiceId}`,
              `Discount: ${Number(updatedInvoice.discountAmount || 0).toLocaleString()} | New total: ${Number(updatedInvoice.grandTotal || 0).toLocaleString()}`, invoiceId);
            set(state => ({
              generatedInvoices: state.generatedInvoices.map(i => i.id === invoiceId ? { ...i, ...updatedInvoice } : i),
            }) as Partial<AppState>);
            syncInvoiceShopify(invoiceId, 'upsert');
          }

          return updatedInvoice;
        } catch (error) {
          console.error(`Error updating invoice discount for ${invoiceId}:`, error);
          return null;
        }
      },

      syncHisaabOutstandingBalances: async () => {
        // The plan is lib/writes/hisaab-sync.ts, shared with the server (the iPhone app's Hisaab asks for it).
        try {
          const [invoicesSnap, hisaabSnap, customersSnap] = await Promise.all([
            getDocs(collection(db, FIRESTORE_COLLECTIONS.INVOICES)),
            getDocs(collection(db, FIRESTORE_COLLECTIONS.HISAAB)),
            getDocs(collection(db, FIRESTORE_COLLECTIONS.CUSTOMERS)),
          ]);
          const plan = planHisaabSync(
            invoicesSnap.docs.map(d => ({ ...(d.data() as Record<string, unknown>), id: d.id })),
            hisaabSnap.docs.map(d => ({ ...(d.data() as Record<string, unknown>), id: d.id })),
            customersSnap.docs.map(d => ({ ...(d.data() as Record<string, unknown>), id: d.id })),
          );
          const writes: ((b: ReturnType<typeof writeBatch>) => void)[] = [
            ...plan.deletes.map(id => (b: ReturnType<typeof writeBatch>) => b.delete(doc(db, FIRESTORE_COLLECTIONS.HISAAB, id))),
            ...plan.updates.map(u => (b: ReturnType<typeof writeBatch>) => b.update(doc(db, FIRESTORE_COLLECTIONS.HISAAB, u.id), u.patch)),
            ...plan.creates.map(r => (b: ReturnType<typeof writeBatch>) => b.set(doc(collection(db, FIRESTORE_COLLECTIONS.HISAAB)), r)),
          ];
          // Firestore takes 500 writes a commit: a long-neglected book is put right in several.
          for (let i = 0; i < writes.length; i += 450) {
            const b = writeBatch(db);
            writes.slice(i, i + 450).forEach(w => w(b));
            await b.commit();
          }
          console.log(writes.length ? `[syncHisaab] Done — applied ${writes.length} corrections.` : '[syncHisaab] Already in sync, nothing to do.');
        } catch (error) {
          console.error('[syncHisaab] Error:', error);
        }
      },

      deleteInvoice: async (invoiceId, isEditing = false, syncShopify = true) => {
          if(get().settings.databaseLocked) return;
          if (!isEditing) await requireDeleteCode(`Delete invoice ${invoiceId}`);
          console.log(`[deleteInvoice] Attempting to delete invoice ${invoiceId}. Is editing flow: ${isEditing}. Sync Shopify: ${syncShopify}`);
          try {
              const invoiceDocRef = doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId);
              const invoiceDoc = await getDoc(invoiceDocRef);
              if (!invoiceDoc.exists()) {
                  console.warn(`Invoice ${invoiceId} not found for deletion.`);
                  return;
              }
              const invoiceData = invoiceDoc.data() as Invoice;
              const hadShopifyLink = !!invoiceData.shopifyOrderId;

              const batch = writeBatch(db);
              
              // Only move products back if it's NOT an edit-and-replace operation
              // Order-generated items (SKU starts with 'ORD-') were never in the products collection, skip them
              // A piece another invoice also sold (a sale entered twice) stays sold.
              const soldElsewhere = (sku: string) => get().generatedInvoices.some(inv =>
                  inv.id !== invoiceId && (Array.isArray(inv.items) ? inv.items : []).some(i => i.sku === sku));
              if (!isEditing) {
                  for(const item of invoiceData.items) {
                      if (item.sku.startsWith('ORD-')) continue;
                      if (soldElsewhere(item.sku)) continue;
                      const soldProductRef = doc(db, FIRESTORE_COLLECTIONS.SOLD_PRODUCTS, item.sku);
                      const productData = {
                          sku: item.sku, name: item.name, categoryId: item.categoryId,
                          metalType: item.metalType, karat: item.karat, metalWeightG: item.metalWeightG,
                          hasStones: item.stoneChargesIfAny > 0,
                          stoneWeightG: item.stoneWeightG, wastagePercentage: item.wastagePercentage,
                          makingCharges: item.makingCharges, hasDiamonds: item.diamondChargesIfAny > 0,
                          diamondCharges: item.diamondChargesIfAny, stoneCharges: item.stoneChargesIfAny,
                          miscCharges: item.miscChargesIfAny, stoneDetails: item.stoneDetails, diamondDetails: item.diamondDetails,
                          // Restore custom price override so refunded inventory keeps its price
                          ...(item.isCustomPrice && { isCustomPrice: true, customPrice: item.unitPrice }),
                      };
                      batch.set(doc(db, FIRESTORE_COLLECTIONS.PRODUCTS, item.sku), cleanObject(productData));
                      batch.delete(soldProductRef);
                  }
              }

              const hisaabSnapshot = await getDocs(query(
                  collection(db, FIRESTORE_COLLECTIONS.HISAAB),
                  where('linkedInvoiceId', '==', invoiceId)
              ));
              hisaabSnapshot.docs.forEach(doc => batch.delete(doc.ref));

              // If this invoice was created from an order, clear the invoiceId on that order
              // so it re-appears in revenue calculations.
              // When the order still has another invoice (a sale entered twice), it keeps that one:
              // clearing it would count the order's advance as revenue again beside the invoice.
              // Only the order's link to THIS invoice is touched.
              if (invoiceData.sourceOrderId) {
                  const orderRef = doc(db, FIRESTORE_COLLECTIONS.ORDERS, invoiceData.sourceOrderId);
                  const [orderSnap, siblings] = await Promise.all([
                      getDoc(orderRef).catch(() => null),
                      isEditing ? Promise.resolve(null) : getDocs(query(collection(db, FIRESTORE_COLLECTIONS.INVOICES), where('sourceOrderId', '==', invoiceData.sourceOrderId))).catch(() => null),
                  ]);
                  const other = siblings?.docs.find(d => d.id !== invoiceId)?.id;
                  // An order that is gone is left gone (a merge-set would make an empty one); one
                  // that could not be read is cleared as before.
                  const linked = orderSnap === null ? invoiceId : orderSnap.exists() ? orderSnap.data()?.invoiceId : undefined;
                  if (orderSnap === null || orderSnap.exists()) {
                      if (!linked || linked === invoiceId) batch.set(orderRef, { invoiceId: other ?? deleteField() }, { merge: true });
                  }
              }

              batch.delete(invoiceDocRef);
              await batch.commit();

              await addActivityLog('invoice.delete', `Deleted invoice ${invoiceId}`, `Customer: ${invoiceData.customerName}`, invoiceId);
              console.log(`Successfully deleted invoice ${invoiceId} and related data.`);

              // Cancel the matching Shopify order, but only when this is a true
              // delete — not the edit/revert flow (which carries the link forward)
              // and not when the caller (e.g. refundOrder) handles Shopify itself.
              if (!isEditing && syncShopify && hadShopifyLink && !invoiceId.startsWith('SHOPIFY-')) {
                  syncInvoiceShopify(invoiceId, 'cancel');
              }
          } catch (e) {
              console.error(`Failed to delete invoice ${invoiceId}:`, e);
              throw e;
          }
      },

      addOrder: async (orderData) => {
        if(get().settings.databaseLocked) return null;

        // Staff post to the server, which runs THIS SAME createOrder against
        // the Admin SDK. One copy of the numbering and the rate snapshot.
        if (effectiveRole() === 'staff') {
          try {
            const res = await staffWriteJson('createOrder', { order: orderData });
            const created = res.order as Order;
            set(state => ({ orders: [created, ...state.orders] }) as Partial<AppState>);
            notifyAlert({ event: 'order', id: created.id });
            return created;
          } catch (error) {
            console.error('[GemsTrack Store addOrder] staff write failed:', error);
            return null;
          }
        }

        try {
          const created = await createOrder(
            clientPort,
            orderData as unknown as Parameters<typeof createOrder>[1],
            {
              createCustomer: async (c) => {
                const made = await get().addCustomer({ name: c.name, phone: c.phone, email: '', address: '' });
                return made ? { id: made.id, name: made.name } : null;
              },
              normalizePhone: (v) => normalizePhoneNumber(v),
              clean: cleanObject,
              expectedNumber: (get().settings.lastOrderNumber || 0) + 1,
            },
            {
              log: (action, title, detail, ref) => { addActivityLog(action as LogEventType, title, detail, ref ?? ''); },
              notify: (id) => notifyAlert({ event: 'order', id }),
            },
          );
          syncOrderShopify(created.id, 'upsert');
          return created as unknown as Order;
        } catch (error) {
          console.error(`[GemsTrack Store addOrder] Error saving order to Firestore:`, error);
          return null;
        }
      },
      updateOrder: async (orderId, updatedOrderData) => {
        if(get().settings.databaseLocked) return;
        // Staff: the server's edit (lib/writes/update-order.ts, the same rule), which also recomputes the balance.
        const staffSaved = await appWriteJson('updateOrder', { orderId, order: updatedOrderData as Record<string, unknown> });
        if (staffSaved) {
          set(state => ({ orders: state.orders.map(o => (o.id === orderId ? ({ ...o, ...updatedOrderData, ...((staffSaved.order as { status?: string })?.status && { status: (staffSaved.order as { status: string }).status }) } as Order) : o)) }) as Partial<AppState>);
          return;
        }
        const orderRef = doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId);
        const existing = get().orders.find(o => o.id === orderId);
        // The pieces move the order on, and more advance typed into the form is money taken today:
        // lib/writes/update-order.ts, the rule the iPhone app's edit writes too.
        const edited = orderEditPatch(existing as never, updatedOrderData as never, new Date().toISOString(), cleanObject);
        const { addedAdvance, movedTo } = edited;
        updatedOrderData = edited.patch as Partial<Order>;
        // A new sample photo becomes a document of its own, in the same commit (lib/order-photos.ts):
        // the order itself stays a few KB however many photos it has.
        const split = Array.isArray(updatedOrderData.items) ? splitItemPhotos(updatedOrderData.items) : null;
        const cleanData = cleanObject(split ? { ...updatedOrderData, items: split.items } : updatedOrderData);
        const batch = writeBatch(db);
        batch.set(orderRef, cleanData, { merge: true });
        const at = new Date().toISOString();
        for (const ph of split?.photos ?? []) batch.set(doc(db, ORDER_PHOTOS, ph.id), { dataUri: ph.dataUri, hash: ph.hash, orderId, createdAt: at });
        if (split) for (const id of droppedPhotoIds(existing?.items, split.items)) batch.delete(doc(db, ORDER_PHOTOS, id));
        await batch.commit();
        addActivityLog('order.update', `Updated order: ${orderId}`, `Details updated`, orderId);
        if (addedAdvance) addActivityLog('order.update', `Advance recorded for Order ${orderId}`, `Amount: ${addedAdvance.amount.toLocaleString()}${addedAdvance.method ? ` (${addedAdvance.method})` : ''} | in the order form`, orderId);
        if (movedTo) {
          addActivityLog('order.update', `${orderId} → ${movedTo}`, movedTo === 'Completed' ? 'Every piece is finished' : 'Every piece now has a karigar', orderId);
          if (movedTo === 'Completed') notifyAlert({ event: 'order-status', id: orderId, status: movedTo });
        }
        syncOrderShopify(orderId, 'upsert');
      },
      deleteOrder: async (orderId: string) => {
        if(get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) {
            console.error(`Order ${orderId} not found for deletion.`);
            return;
        }
        // An invoiced order is the invoice's history: deleting it alone left the invoice pointing at nothing.
        if (order.invoiceId) throw new Error(`${orderId} has invoice ${order.invoiceId}. Delete or undo the invoice first.`);
        await requireDeleteCode(`Delete order ${orderId}`);
        console.log(`[GemsTrack Store deleteOrder] Attempting to delete order ID ${orderId}.`);
        try {
          // Cancel the Shopify draft FIRST while we still have orderId mapping in Firestore.
          if (order.shopifyDraftOrderId) syncOrderShopify(orderId, 'cancel');
          // Its sample photos go with it (order_photos, lib/order-photos.ts), in the same commit.
          const photos = await getDocs(query(collection(db, ORDER_PHOTOS), where('orderId', '==', orderId))).catch(() => null);
          const batch = writeBatch(db);
          photos?.docs.forEach(d => batch.delete(d.ref));
          batch.delete(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId));
          await batch.commit();
          await addActivityLog('order.delete', `Deleted order: ${orderId}`, `Customer: ${order.customerName}`, orderId);
          console.log(`[GemsTrack Store deleteOrder] Order ID ${orderId} deleted successfully.`);
        } catch (error) {
          console.error(`[GemsTrack Store deleteOrder] Error deleting order ID ${orderId} from Firestore:`, error);
          throw error;
        }
      },
      updateOrderStatus: async (orderId, status) => {
        if(get().settings.databaseLocked) return;
        // The order machine (lib/machines): a reopen over an invoice, a relabel as Refunded and a move out of Refunded are
        // refused with its reason (the caller's toast shows it). The server asks again inside the write.
        const cached = get().orders.find(o => o.id === orderId);
        if (cached) {
          assertMove(ORDER, cached.status, status, 'set', { invoiced: !!cached.invoiceId });
        }
        // Staff cannot touch Firestore; the same rules are applied server-side.
        if (await staffWrite('updateOrderStatus', { orderId, status })) {
          set(state => ({
            orders: state.orders.map(o => o.id === orderId
              ? { ...o, status, items: status === 'Completed'
                  ? (o.items || []).map(i => ({ ...i, isCompleted: true })) : o.items }
              : o),
          }) as Partial<AppState>);
          if (status === 'Completed' || status === 'Cancelled' || status === 'Refunded') notifyAlert({ event: 'order-status', id: orderId, status });
          return;
        }
        console.log(`[GemsTrack Store updateOrderStatus] Updating order ${orderId} to status: ${status}`);
        try {
          const orderDocRef = doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId);

          // Completing an order completes every piece in it — nobody ticks the
          // per-item boxes one by one, and leaving them unticked makes finished
          // work linger as "pending" on the Workshop dashboard forever.
          // The patch is lib/writes/order-status.ts's, the rule every path writes.
          const existing = get().orders.find(o => o.id === orderId);
          const { patch: payload, ticked } = orderStatusPatch({ status: existing?.status ?? status, items: existing?.items, invoiceId: existing?.invoiceId }, status);

          // Not money: the screen shows the new stage at once, and goes back (the caller's error toast says why)
          // if the write fails. A refund's own screen is the one that moves money, so Refunded waits.
          const restore = existing && status !== 'Refunded' ? optimisticOrder(set, orderId, payload) : null;
          try { await setDoc(orderDocRef, payload, { merge: true }); } catch (e) { restore?.(); throw e; }
          await addActivityLog('order.update', `Order ${orderId} status changed`, `New status: ${status}`, orderId);
          if (ticked) {
            await addActivityLog('order.update', `All items marked complete on ${orderId}`,
              `${ticked} item(s) auto-completed`, orderId);
          }
          // Cancelled / Refunded → drop the Shopify draft. Other statuses just update.
          if (status === 'Cancelled' || status === 'Refunded') {
            syncOrderShopify(orderId, 'cancel');
          } else {
            syncOrderShopify(orderId, 'upsert');
          }
          console.log(`[GemsTrack Store updateOrderStatus] Successfully updated status for order ${orderId}.`);

          // The WhatsApp alert for an order completed, cancelled or refunded (Settings decides whether).
          if (alertsOnStatus(status)) notifyAlert({ event: 'order-status', id: orderId, status });
        } catch (error) {
          console.error(`[GemsTrack Store updateOrderStatus] Error updating status for order ${orderId}:`, error);
          throw error;
        }
      },

      updateOrderItemStatus: async (orderId, itemIndex, isCompleted) => {
        if(get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) {
          console.error(`Order with ID ${orderId} not found.`);
          throw new Error("Order not found");
        }
        // The last piece finished finishes the order; a piece unticked on a finished one sends it back
        // (lib/writes/order-status.ts, the rule every path writes).
        const { patch, nextStatus } = pieceDonePatch(order, itemIndex, isCompleted);
        if (effectiveRole() === 'staff') {
          const restore = optimisticOrder(set, orderId, patch);
          try { await appWriteJson('setPieceDone', { orderId, index: itemIndex, done: isCompleted }); } catch (e) { restore(); throw e; }
          return;
        }

        try {
          const orderDocRef = doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId);
          // Not money: the tick shows at once and is undone if the write fails (the caller toasts the error).
          const restore = optimisticOrder(set, orderId, patch);
          try { await setDoc(orderDocRef, patch, { merge: true }); } catch (e) { restore(); throw e; }
          console.log(`Successfully updated item #${itemIndex} status for order ${orderId}.`);
          if (nextStatus) {
            addActivityLog('order.update', `${orderId} → ${nextStatus}`, nextStatus === 'Completed' ? 'Every piece is finished' : `${order.items[itemIndex]?.description || `Item ${itemIndex + 1}`} is not finished`, orderId);
            if (nextStatus === 'Completed') notifyAlert({ event: 'order-status', id: orderId, status: nextStatus });
          }
          syncOrderShopify(orderId, 'upsert');
        } catch (error) {
          console.error(`Error updating item status for order ${orderId}:`, error);
          throw error;
        }
      },
      /** Assign (or clear) the karigar on a single order item, without opening the order form. */
      /**
       * A Pending order whose every piece now has a karigar has, by
       * definition, been handed out — so it moves itself to In Progress.
       * Returns the status to write, or null to leave it alone. Only ever
       * promotes Pending; it will not touch Completed, Cancelled or Refunded.
       */
      _statusAfterAssign: (order: Order, items: OrderItem[]): OrderStatus | null =>
        // Only the assignment's own step: a karigar given never finishes an order by itself.
        (order.status === 'Pending' && statusFromPieces(order.status, items.map(i => ({ ...i, isCompleted: false })), !!order.invoiceId)) || null,

      updateOrderItemKarigar: async (orderId, itemIndex, karigarId) => {
        if (get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) throw new Error('Order not found');

        const clearing = !karigarId || karigarId === 'none';
        // The rule every path writes (lib/writes/order-status.ts pieceKarigarPatch).
        const { patch, nextStatus } = pieceKarigarPatch(order, itemIndex, karigarId);
        if (effectiveRole() === 'staff') {
          const restore = optimisticOrder(set, orderId, patch);
          try { await appWriteJson('setPieceKarigar', { orderId, index: itemIndex, karigarId: clearing ? null : karigarId }); } catch (e) { restore(); throw e; }
          return;
        }

        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId), patch, { merge: true });
          const name = clearing ? 'Unassigned' : (get().karigars.find(k => k.id === karigarId)?.name || karigarId);
          await addActivityLog('order.update', `Karigar assigned on ${orderId}`,
            `${order.items[itemIndex]?.description || `Item ${itemIndex + 1}`} → ${name}`, orderId);
          if (nextStatus) {
            await addActivityLog('order.update', `${orderId} → ${nextStatus}`,
              'Every piece now has a karigar', orderId);
          }
          syncOrderShopify(orderId, 'upsert');
        } catch (error) {
          console.error(`Error assigning karigar for order ${orderId}:`, error);
          throw error;
        }
      },

      /**
       * Update only the making details of an order item — the fields a karigar
       * needs. Deliberately cannot touch price, customer or quantity, so this
       * can be exposed on the Workshop dashboard without risk of editing the
       * commercial side of an order by accident.
       */
      updateOrderItemDetails: async (orderId, itemIndex, patch) => {
        if (get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) throw new Error('Order not found');

        // The rule the iPhone app's Details writes too (lib/writes/piece-details.ts).
        const updatedItems = withOrderItemDetails(order.items, itemIndex, patch);
        const split = splitItemPhotos(updatedItems);

        try {
          const batch = writeBatch(db);
          batch.set(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId), { items: split.items }, { merge: true });
          const at = new Date().toISOString();
          for (const ph of split.photos) batch.set(doc(db, ORDER_PHOTOS, ph.id), { dataUri: ph.dataUri, hash: ph.hash, orderId, createdAt: at });
          for (const id of droppedPhotoIds(order.items, split.items)) batch.delete(doc(db, ORDER_PHOTOS, id));
          await batch.commit();
          await addActivityLog('order.update', `Making details updated on ${orderId}`,
            `${order.items[itemIndex]?.description || `Item ${itemIndex + 1}`}`, orderId);
          syncOrderShopify(orderId, 'upsert');
        } catch (error) {
          console.error(`Error updating item details for ${orderId}:`, error);
          throw error;
        }
      },

      updateInvoiceItemDetails: async (invoiceId, itemIndex, patch) => {
        if (get().settings.databaseLocked) return;
        const inv = get().generatedInvoices.find(i => i.id === invoiceId);
        if (!inv) throw new Error('Invoice not found');
        const items = (Array.isArray(inv.items) ? inv.items : Object.values(inv.items || {})) as InvoiceItem[];
        const updated = withItemDetails(items, itemIndex, patch);
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId), { items: updated }, { merge: true });
          await addActivityLog('invoice.update', `Making details updated on ${invoiceId}`,
            `${items[itemIndex]?.name || `Item ${itemIndex + 1}`}`, invoiceId);
        } catch (error) {
          console.error(`Error updating item details for ${invoiceId}:`, error);
          throw error;
        }
      },

      updateKarigarJobDetails: async (id, patch) => {
        if (get().settings.databaseLocked) return;
        const blankOr = (v?: string) => (v ?? '').trim() || deleteField();
        const data: Record<string, string | number | ReturnType<typeof deleteField>> = {};
        if (patch.description !== undefined && patch.description.trim()) data.description = patch.description.trim();
        if ('size' in patch) data.size = blankOr(patch.size);
        if ('notes' in patch) data.notes = blankOr(patch.notes);
        if (patch.weightG !== undefined) data.weightG = Number(patch.weightG) || 0;
        // updateDoc, not a merge: a job that does not exist is an error, never a new document.
        await updateDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS, id), data);
        await addActivityLog('job.update', `Updated workshop job`, `ID: ${id}`, id);
      },

      /** Assign a karigar to a sold item — resizing, replating, repairs, and
       *  Shopify orders (which land as invoices, not orders). */
      updateInvoiceItemKarigar: async (invoiceId, itemIndex, karigarId) => {
        if (get().settings.databaseLocked) return;
        const inv = get().generatedInvoices.find(i => i.id === invoiceId);
        if (!inv) throw new Error('Invoice not found');
        const items = (Array.isArray(inv.items) ? inv.items : Object.values(inv.items || {})) as InvoiceItem[];
        const clearing = !karigarId || karigarId === 'none';
        const updated = items.map((item, i) => {
          if (i !== itemIndex) return item;
          const next = { ...item };
          if (clearing) delete next.karigarId; else next.karigarId = karigarId;
          return next;
        });
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId), { items: updated }, { merge: true });
          const name = clearing ? 'Unassigned' : (get().karigars.find(k => k.id === karigarId)?.name || karigarId);
          await addActivityLog('invoice.update', `Karigar assigned on ${invoiceId}`,
            `${items[itemIndex]?.name || `Item ${itemIndex + 1}`} → ${name}`, invoiceId);
        } catch (error) {
          console.error(`Error assigning karigar on invoice ${invoiceId}:`, error);
          throw error;
        }
      },

      updateInvoiceItemStatus: async (invoiceId, itemIndex, isCompleted) => {
        if (get().settings.databaseLocked) return;
        const inv = get().generatedInvoices.find(i => i.id === invoiceId);
        if (!inv) throw new Error('Invoice not found');
        const items = (Array.isArray(inv.items) ? inv.items : Object.values(inv.items || {})) as InvoiceItem[];
        const updated = items.map((item, i) => (i === itemIndex ? { ...item, isCompleted } : item));
        if (await appWriteJson('setInvoicePieceDone', { invoiceId, index: itemIndex, done: isCompleted })) {
          set(state => ({ generatedInvoices: state.generatedInvoices.map(i => (i.id === invoiceId ? ({ ...i, items: updated } as Invoice) : i)) }) as Partial<AppState>);
          return;
        }
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId), { items: updated }, { merge: true });
        } catch (error) {
          console.error(`Error updating invoice item status on ${invoiceId}:`, error);
          throw error;
        }
      },

      /*
       * "Given" is written the same way "done" is: the item array is rewritten with the
       * one field changed and merged over the document. Clearing deletes the key rather
       * than writing null, so an item that was never handed over and one whose handover
       * was taken back look the same, which they are.
       */
      updateOrderItemGiven: async (orderId, itemIndex, givenAt) => {
        if (get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) throw new Error('Order not found');
        if (effectiveRole() === 'staff') {
          const restore = optimisticOrder(set, orderId, pieceGivenPatch(order, itemIndex, givenAt).patch as Record<string, unknown>);
          try { await appWriteJson('setPieceGiven', { orderId, index: itemIndex, given: !!givenAt, ...(givenAt && { givenAt }) }); } catch (e) { restore(); throw e; }
          return;
        }
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId), pieceGivenPatch(order, itemIndex, givenAt).patch, { merge: true });
        } catch (error) {
          console.error(`Error updating given state for order ${orderId}:`, error);
          throw error;
        }
      },
      updateInvoiceItemGiven: async (invoiceId, itemIndex, givenAt) => {
        if (get().settings.databaseLocked) return;
        const inv = get().generatedInvoices.find(i => i.id === invoiceId);
        if (!inv) throw new Error('Invoice not found');
        const items = (Array.isArray(inv.items) ? inv.items : Object.values(inv.items || {})) as InvoiceItem[];
        const updated = items.map((item, i) => {
          if (i !== itemIndex) return item;
          const next: InvoiceItem = { ...item };
          if (givenAt) next.givenAt = givenAt; else delete next.givenAt;
          return next;
        });
        if (await appWriteJson('setInvoicePieceGiven', { invoiceId, index: itemIndex, given: !!givenAt, ...(givenAt && { givenAt }) })) {
          set(state => ({ generatedInvoices: state.generatedInvoices.map(i => (i.id === invoiceId ? ({ ...i, items: updated } as Invoice) : i)) }) as Partial<AppState>);
          return;
        }
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId), { items: updated }, { merge: true });
        } catch (error) {
          console.error(`Error updating given state for invoice ${invoiceId}:`, error);
          throw error;
        }
      },
      // Not through updateKarigarJob: that strips undefined, so it can set the field
      // but never remove it, and un-ticking the box has to remove it.
      setKarigarJobGiven: async (id, givenAt) => {
        if (get().settings.databaseLocked) return;
        try {
          await updateDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS, id), { givenAt: givenAt ?? deleteField() });
        } catch (error) {
          console.error(`Error updating given state for job ${id}:`, error);
          throw error;
        }
      },

      /** Assign every item on an order to one karigar. `onlyUnassigned` leaves existing assignments alone. */
      assignOrderItemsToKarigar: async (orderId, karigarId, onlyUnassigned = false) => {
        if (get().settings.databaseLocked) return;
        const order = get().orders.find(o => o.id === orderId);
        if (!order) throw new Error('Order not found');

        const clearing = !karigarId || karigarId === 'none';
        let changed = 0;
        const updatedItems = order.items.map(item => {
          const assigned = item.karigarId && item.karigarId !== 'none';
          if (onlyUnassigned && assigned) return item;
          const next = { ...item };
          if (clearing) delete next.karigarId; else next.karigarId = karigarId;
          changed++;
          return next;
        });
        if (!changed) return;

        const nextStatus = get()._statusAfterAssign(order, updatedItems);

        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId),
            { items: updatedItems, ...(nextStatus && { status: nextStatus }) }, { merge: true });
          const name = clearing ? 'Unassigned' : (get().karigars.find(k => k.id === karigarId)?.name || karigarId);
          await addActivityLog('order.update', `Bulk karigar assign on ${orderId}`, `${changed} item(s) → ${name}`, orderId);
          if (nextStatus) {
            await addActivityLog('order.update', `${orderId} → ${nextStatus}`,
              'Every piece now has a karigar', orderId);
          }
          syncOrderShopify(orderId, 'upsert');
        } catch (error) {
          console.error(`Error bulk-assigning karigar for order ${orderId}:`, error);
          throw error;
        }
      },

      removeItemFromOrder: async (orderId, itemIndex) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Remove item ${itemIndex + 1} from ${orderId}`);
        const order = get().orders.find(o => o.id === orderId);
        if (!order) throw new Error("Order not found");
        if (order.items.length <= 1) throw new Error("Cannot remove the last item from an order. Delete the order instead.");

        try {
          // The one copy (lib/writes/order-pieces.ts), the iPhone app's too: the piece shown is the piece taken.
          await writeRemoveOrderPiece(clientPort, { orderId, index: itemIndex, description: order.items[itemIndex]?.description || '' }, {
            log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? ''),
          });
          syncOrderShopify(orderId, 'upsert');
        } catch (error) {
          console.error(`Error removing item from order ${orderId}:`, error);
          throw error;
        }
      },

      generateInvoiceFromOrder: async (order, finalizedItems, additionalDiscount, costRate24k, ratesApplied) => {
        if (get().settings.databaseLocked) return null;
        const { settings } = get();
        // The invoice the order becomes, priced as the dialog showed it: lib/writes/finalize-order.ts, the one
        // copy the iPhone app's Finalize runs on the server too.
        const baseInvoiceData = invoiceFromOrder(order, finalizedItems, additionalDiscount, costRate24k, settings, new Date().toISOString(), cleanObject, ratesApplied);

        try {
            const settingsDocRef = doc(db, FIRESTORE_COLLECTIONS.SETTINGS, GLOBAL_SETTINGS_DOC_ID);

            // The number this device expects, read with the settings so the guard below costs no
            // trip of its own unless the counter moved (2026-10-01: every save was 4–6 trips to Iowa).
            const predictedId = `INV-${((get().settings.lastInvoiceNumber || 0) + 1).toString().padStart(6, '0')}`;
            const finalInvoice = await runTransaction(db, async (transaction) => {
                const [settingsDoc, predictedDoc] = await Promise.all([
                    transaction.get(settingsDocRef),
                    transaction.get(doc(db, FIRESTORE_COLLECTIONS.INVOICES, predictedId)),
                ]);
                if (!settingsDoc.exists()) throw new Error("Global settings not found.");
                const currentSettings = settingsDoc.data() as Settings;

                const nextInvoiceNumber = (currentSettings.lastInvoiceNumber || 0) + 1;
                const invoiceId = `INV-${nextInvoiceNumber.toString().padStart(6, '0')}`;

                // Guard: never silently overwrite an existing invoice if the counter is stale
                const targetInvoiceCheck = invoiceId === predictedId
                    ? predictedDoc
                    : await transaction.get(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId));
                if (targetInvoiceCheck.exists()) {
                    throw new Error(`Invoice ${invoiceId} already exists — the invoice counter (lastInvoiceNumber=${currentSettings.lastInvoiceNumber}) is stale. Please contact your administrator to recalibrate it.`);
                }

                const withKey = { ...baseInvoiceData, shareToken: newShareToken() };
                const newInvoice: Invoice = { id: invoiceId, ...withKey };
                const payload = cleanObject({ ...withKey });

                transaction.set(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId), payload);
                transaction.update(settingsDocRef, { lastInvoiceNumber: nextInvoiceNumber });
                transaction.update(doc(db, FIRESTORE_COLLECTIONS.ORDERS, order.id), {
                    status: 'Completed',
                    grandTotal: newInvoice.balanceDue,
                    invoiceId: invoiceId,
                    // The Shopify link now lives on the invoice; clear it from the order.
                    ...(order.shopifyOrderId && { shopifyOrderId: deleteField(), shopifyOrderNumber: deleteField() }),
                    // Draft is being cancelled in parallel — clear its references too.
                    ...(order.shopifyDraftOrderId && { shopifyDraftOrderId: deleteField(), shopifyDraftOrderName: deleteField() }),
                });

                // The ledger in the same commit (it was an add after the transaction): what the
                // customer still owes, or the advance that came to more than the bill.
                const row = finalizeHisaabRow(newInvoice);
                if (row) transaction.set(doc(collection(db, FIRESTORE_COLLECTIONS.HISAAB)), row);

                return newInvoice;
            });

            await addActivityLog('invoice.create', `Created invoice ${finalInvoice.id} from order ${order.id}`, `Customer: ${finalInvoice.customerName} | Total: ${finalInvoice.grandTotal.toLocaleString()}`, finalInvoice.id);

            set(state => { state.clearCart(); });

            if (finalInvoice) {
                // Cancel the in-progress draft (if any) — the real Shopify order
                // for the invoice is the canonical record now.
                if (order.shopifyDraftOrderId) syncOrderShopify(order.id, 'cancel');
                syncInvoiceShopify(finalInvoice.id, 'upsert');
            }

            return finalInvoice;
        } catch (error) {
            console.error("Error finalizing order into invoice:", error);
            return null;
        }
      },
      revertOrderFromInvoice: async (orderId, invoiceId) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Undo invoice ${invoiceId} back to order ${orderId}`);
        try {
            // Carry forward the invoice's Shopify link to the order doc so the
            // next finalize re-uses the same Shopify order instead of creating a new one.
            const invSnap = await getDoc(doc(db, FIRESTORE_COLLECTIONS.INVOICES, invoiceId));
            const invShopId = invSnap.exists() ? (invSnap.data() as any)?.shopifyOrderId : undefined;
            const invShopNum = invSnap.exists() ? (invSnap.data() as any)?.shopifyOrderNumber : undefined;

            await get().deleteInvoice(invoiceId, true);
            // Preserve the order's original status instead of hardcoding 'In Progress',
            // which would upgrade a 'Pending' order incorrectly.
            const existingOrder = get().orders.find(o => o.id === orderId);
            const revertedStatus = existingOrder?.status === 'Completed' ? 'In Progress' : (existingOrder?.status || 'In Progress');
            await setDoc(doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId),
                {
                    status: revertedStatus,
                    invoiceId: deleteField(),
                    ...(invShopId && { shopifyOrderId: invShopId }),
                    ...(invShopNum && { shopifyOrderNumber: invShopNum }),
                },
                { merge: true }
            );
            await addActivityLog('order.revert', `Reverted order ${orderId}`, `Cancelled invoice ${invoiceId}`, orderId);
            // Order is back to in-progress — recreate (or refresh) its Shopify draft.
            syncOrderShopify(orderId, 'upsert');
        } catch (error) {
            console.error("Error reverting order from invoice:", error);
            throw error;
        }
      },
      refundOrder: async (orderId) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Refund order ${orderId}`);
        const order = get().orders.find(o => o.id === orderId);
        if (!order) return;
        try {
            if (order.invoiceId) {
                // Trigger Shopify refund first (using the still-live invoice's link),
                // then delete the invoice locally and tell deleteInvoice not to also
                // cancel on Shopify (refund already covers it).
                syncInvoiceShopify(order.invoiceId, 'refund');
                // Delete invoice AND restore stock (isEditing=false)
                await get().deleteInvoice(order.invoiceId, false, false);
            } else if (order.shopifyOrderId) {
                // Carried-forward state: order has a Shopify link but no invoice
                // (post-revert / pre-finalize). Refund the Shopify order directly.
                syncShopifyOrderById(order.shopifyOrderId, 'refund');
            }
            // Always cancel a draft if one exists (pre-invoice state).
            if (order.shopifyDraftOrderId) syncOrderShopify(orderId, 'cancel');
            await setDoc(
                doc(db, FIRESTORE_COLLECTIONS.ORDERS, orderId),
                {
                    status: 'Refunded',
                    invoiceId: deleteField(),
                    ...(order.shopifyOrderId && { shopifyOrderId: deleteField(), shopifyOrderNumber: deleteField() }),
                },
                { merge: true }
            );
            await addActivityLog('order.refund', `Refunded order ${orderId}`, `Customer: ${order.customerName || 'Unknown'}`, orderId);
        } catch (error) {
            console.error('[refundOrder] Error:', error);
            throw error;
        }
      },
      recordOrderAdvance: async (orderId, amount, notes, method, exchanges, requestId) => {
        if (get().settings.databaseLocked) return null;
        try {
            const viaServer = await appWriteJson('recordOrderAdvance', { orderId, amount, notes, method, exchanges, requestId });
            if (viaServer) {
              const o = viaServer.order as Order;
              if (o) set(state => ({ orders: state.orders.map(x => (x.id === orderId ? ({ ...x, ...o } as Order) : x)) }) as Partial<AppState>);
              return o;
            }
            // The one copy (lib/writes/order-advance.ts), which the iPhone app runs on the server too.
            const updatedOrder = await writeOrderAdvance(clientPort, { orderId, amount, notes, method, exchanges, requestId }, {
              log: (action, title, detail, ref) => addActivityLog(action as LogEventType, title, detail, ref ?? ''),
            }) as unknown as Order;
            syncOrderShopify(orderId, 'upsert');
            return updatedOrder;
        } catch (error) {
            console.error(`Error recording advance for order ${orderId}:`, error);
            throw error;
        }
    },
      settleOrderAdvance: async (orderId, amount, extra, notes, method) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        if (effectiveRole() !== 'owner') throw new Error('Only an owner can give a discount.');
        const updated = await writeSettleOrder(clientPort, { orderId, amount, extra, notes, method }, {
          log: (action, title, detail, ref) => addActivityLog(action as LogEventType, title, detail, ref ?? ''),
        }) as unknown as Order;
        syncOrderShopify(orderId, 'upsert');
        return updated;
      },
      deleteOrderAdvance: async (orderId, lineIndex) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        const local = get().orders.find(o => o.id === orderId);
        const line = local ? orderAdvanceLines(local, '')[lineIndex] : undefined;
        if (!local || !line) throw new Error('That advance is not on this order any more.');
        // Once invoiced, the advances are the invoice's payments, and cash counts them there.
        if (local.invoiceId) throw new Error(`${orderId} is invoiced: delete the payment on ${local.invoiceId} instead.`);
        await requireDeleteCode(deleteAdvanceWhat(orderId, line.amount));
        // The one copy (lib/writes/order-pieces.ts), the iPhone app's too: the line shown is the line taken.
        const updated = await writeDeleteOrderAdvance(clientPort, { orderId, lineIndex, amount: line.amount }, { deleteField }, {
          log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? ''),
        });
        set(state => ({ orders: state.orders.map(o => o.id === orderId ? updated : o) }) as Partial<AppState>);
        syncOrderShopify(orderId, 'upsert');
        return updated;
      },
      
      addHisaabEntry: async (entryData) => {
        if(get().settings.databaseLocked) return null;
        try {
          const docRef = await addDoc(collection(db, FIRESTORE_COLLECTIONS.HISAAB), entryData);
          console.log("[GemsTrack Store addHisaabEntry] Hisaab entry added with ID:", docRef.id);
          return { id: docRef.id, ...entryData };
        } catch (error) {
          console.error("[GemsTrack Store addHisaabEntry] Error adding hisaab entry:", error);
          return null;
        }
      },
      deleteHisaabEntry: async (entryId: string) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete this ledger entry`);
        console.log(`[GemsTrack Store deleteHisaabEntry] Attempting to delete entry ID ${entryId}.`);
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.HISAAB, entryId));
          console.log(`[GemsTrack Store deleteHisaabEntry] Entry ID ${entryId} deleted successfully.`);
        } catch (error) {
          console.error(`[GemsTrack Store deleteHisaabEntry] Error deleting entry ID ${entryId} from Firestore:`, error);
          throw error;
        }
      },
      
      addExpense: async (expenseData) => {
        if(get().settings.databaseLocked) return null;
        try {
          // The one copy (lib/writes/expenses.ts): the expense and a partner's ledger row in one commit.
          return await writeAddExpense(clientPort, expenseData, {
            log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? ''),
          });
        } catch (error) {
          console.error("[GemsTrack Store addExpense] Error adding expense:", error);
          return null;
        }
      },
      updateExpense: async (id, updatedExpenseData) => {
        if(get().settings.databaseLocked) return;
        try {
          const existing = get().expenses.find(e => e.id === id);
          const prevPaidBy: PaidBy = (existing?.paidBy as PaidBy) || 'business';
          const nextPaidBy: PaidBy = (updatedExpenseData.paidBy as PaidBy) || 'business';
          const prevLedgerId = existing?.ledgerEntryId;

          // If the payer changed, clean up the old ledger entry.
          if (prevLedgerId && (prevPaidBy !== nextPaidBy || updatedExpenseData.amount !== existing?.amount || updatedExpenseData.date !== existing?.date)) {
            const prevLedger = prevPaidBy === 'ammar' ? 'ammar_ledger' : prevPaidBy === 'mina' ? 'mina_ledger' : null;
            if (prevLedger) await deleteDoc(doc(db, prevLedger, prevLedgerId)).catch(() => {});
          }

          let newLedgerId: string | undefined;
          if (nextPaidBy === 'ammar' || nextPaidBy === 'mina') {
            const ledger = nextPaidBy === 'ammar' ? 'ammar_ledger' : 'mina_ledger';
            // If the payer + amount + date are unchanged AND we already have a ledger id, keep it
            const samePayer = prevPaidBy === nextPaidBy;
            const sameAmount = updatedExpenseData.amount === existing?.amount;
            const sameDate = updatedExpenseData.date === existing?.date;
            if (samePayer && sameAmount && sameDate && prevLedgerId) {
              newLedgerId = prevLedgerId;
              // Just update description on the existing ledger entry
              await setDoc(doc(db, ledger, prevLedgerId), { description: `Expense paid: ${updatedExpenseData.description || ''}` }, { merge: true });
            } else {
              const ledgerDoc = await addDoc(collection(db, ledger), {
                type: 'payment',
                category: 'loan',
                description: `Expense paid: ${updatedExpenseData.description || ''}`,
                amount: updatedExpenseData.amount,
                date: Timestamp.fromDate(new Date(updatedExpenseData.date as string)),
                createdAt: serverTimestamp(),
                linkedExpenseId: id,
              });
              newLedgerId = ledgerDoc.id;
            }
          }

          const finalData = { ...updatedExpenseData, ...(newLedgerId ? { ledgerEntryId: newLedgerId } : { ledgerEntryId: null }) } as Partial<Expense>;
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.EXPENSES, id), finalData, { merge: true });
          await addActivityLog('expense.update', `Updated expense: ${updatedExpenseData.description}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store updateExpense] Error updating expense ID ${id}:`, error);
        }
      },
      deleteExpense: async (id: string) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete expense "${get().expenses.find(e => e.id === id)?.description || id}"`);
        const existing = get().expenses.find(e => e.id === id);
        const expenseDesc = existing?.description || id;
        try {
          // Clean up paired ledger entry if there is one
          if (existing?.ledgerEntryId && existing.paidBy && existing.paidBy !== 'business') {
            const ledger = existing.paidBy === 'ammar' ? 'ammar_ledger' : 'mina_ledger';
            await deleteDoc(doc(db, ledger, existing.ledgerEntryId)).catch(() => {});
          }
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.EXPENSES, id));
          await addActivityLog('expense.delete', `Deleted expense: ${expenseDesc}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store deleteExpense] Error deleting expense ID ${id}:`, error);
          throw error;
        }
      },

      addAdditionalRevenue: async (data) => {
        if(get().settings.databaseLocked) return null;
        try {
          const docRef = await addDoc(collection(db, FIRESTORE_COLLECTIONS.ADDITIONAL_REVENUE), data);
          await addActivityLog('revenue.create', `Added revenue: ${data.description}`, `Amount: ${data.amount.toLocaleString()}`, docRef.id);
          return { id: docRef.id, ...data };
        } catch (error) {
          console.error('[GemsTrack Store addAdditionalRevenue] Error:', error);
          return null;
        }
      },
      updateAdditionalRevenue: async (id, data) => {
        if(get().settings.databaseLocked) return;
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.ADDITIONAL_REVENUE, id), data, { merge: true });
          await addActivityLog('revenue.update', `Updated revenue: ${data.description}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store updateAdditionalRevenue] Error:`, error);
        }
      },
      deleteAdditionalRevenue: async (id: string) => {
        if(get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete this extra revenue`);
        const row = get().additionalRevenues.find(r => r.id === id);
        // Money taken on a repair is the repair's: deleting the row here left the ticket showing
        // paid (audit, 2026-10-01). It changes on the repair, whose own delete removes these rows.
        if (row?.repairId) throw new RepairRevenueError(row.repairId);
        const desc = row?.description || id;
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.ADDITIONAL_REVENUE, id));
          await addActivityLog('revenue.delete', `Deleted revenue: ${desc}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store deleteAdditionalRevenue] Error:`, error);
          throw error;
        }
      },

      // ── Karigar jobs (standalone workshop work, not from a customer order) ──
      addKarigarJob: async (data) => {
        if (get().settings.databaseLocked) return null;
        try {
          const clean = cleanObject(data as KarigarJob);
          const docRef = await addDoc(collection(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS), clean);
          await addActivityLog('job.create', `Assigned job to ${data.karigarName}`, `${data.description}`, docRef.id);
          return { id: docRef.id, ...data };
        } catch (error) {
          console.error('[GemsTrack Store addKarigarJob] Error:', error);
          return null;
        }
      },
      updateKarigarJob: async (id, data) => {
        if (get().settings.databaseLocked) return;
        try {
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS, id), cleanObject(data as KarigarJob), { merge: true });
          await addActivityLog('job.update', `Updated workshop job`, `ID: ${id}`, id);
        } catch (error) {
          console.error('[GemsTrack Store updateKarigarJob] Error:', error);
        }
      },
      deleteKarigarJob: async (id) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete this karigar job`);
        const job = get().karigarJobs.find(j => j.id === id);
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS, id));
          await addActivityLog('job.delete', `Deleted workshop job: ${job?.description || id}`, `Karigar: ${job?.karigarName || '—'}`, id);
        } catch (error) {
          console.error('[GemsTrack Store deleteKarigarJob] Error:', error);
          throw error;
        }
      },
      setKarigarJobStatus: async (id, status) => {
        if (get().settings.databaseLocked) return;
        const job = get().karigarJobs.find(j => j.id === id);
        try {
          const patch: Partial<KarigarJob> = { status };
          if (status === 'completed') patch.completedDate = new Date().toISOString();
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.KARIGAR_JOBS, id), patch, { merge: true });
          await addActivityLog('job.update', `Job marked ${status}`, `${job?.description || id} — ${job?.karigarName || ''}`, id);
        } catch (error) {
          console.error('[GemsTrack Store setKarigarJobStatus] Error:', error);
        }
      },

      // Like delete and markReturned below, these rethrow: the page reports
      // the failure, rather than toasting "Added" over a write that never landed.
      addGivenItem: async (data) => {
        if (get().settings.databaseLocked) return null;
        try {
          // The one copy (lib/writes/given.ts), which the iPhone app runs on the server too.
          return await writeAddGiven(clientPort, data, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
        } catch (error) {
          console.error('[GemsTrack Store addGivenItem] Error:', error);
          throw error;
        }
      },
      updateGivenItem: async (id, data) => {
        if (get().settings.databaseLocked) return;
        try {
          // An explicit `recipientId: undefined` clears the link (the name no longer resolves).
          const write: Record<string, unknown> = { ...data };
          if ('recipientId' in data && data.recipientId === undefined) write.recipientId = deleteField();
          // Likewise "Given by" set back to nobody.
          if ('givenBy' in data && data.givenBy === undefined) write.givenBy = deleteField();
          await setDoc(doc(db, FIRESTORE_COLLECTIONS.GIVEN_ITEMS, id), write, { merge: true });
          await addActivityLog('given.update', `Updated given item`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store updateGivenItem] Error:`, error);
          throw error;
        }
      },
      deleteGivenItem: async (id) => {
        if (get().settings.databaseLocked) return;
        await requireDeleteCode(`Delete given item "${get().givenItems.find(g => g.id === id)?.description || id}"`);
        const desc = get().givenItems.find(g => g.id === id)?.description || id;
        try {
          await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.GIVEN_ITEMS, id));
          await addActivityLog('given.delete', `Deleted given item: ${desc}`, `ID: ${id}`, id);
        } catch (error) {
          console.error(`[GemsTrack Store deleteGivenItem] Error:`, error);
          throw error;
        }
      },
      markGivenItemReturned: async (id, returnedDate) => {
        if (get().settings.databaseLocked) return;
        const item = get().givenItems.find(g => g.id === id);
        try {
          await writeGivenReturned(clientPort, id, returnedDate, item, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
        } catch (error) {
          console.error(`[GemsTrack Store markGivenItemReturned] Error:`, error);
          throw error;
        }
      },

      // ── Repairs ──────────────────────────────────────────────────────────
      addRepair: async (data) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        // The highest number already on file is a floor for the counter, so a
        // settings document written before repairs existed cannot reissue one.
        const floor = get().repairs.reduce((m, r) => {
          const n = Number(String(r.id).replace(/^REP-/, ''));
          return Number.isFinite(n) && n > m ? n : m;
        }, 0);
        // The one copy (lib/writes/repairs.ts), which the iPhone app runs on the server too.
        return writeAddRepair(clientPort, data, { floor }, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
      },

      updateRepair: async (id, data) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        // A field left empty on the form clears it: undefined becomes a delete,
        // where a plain merge would quietly keep the old karigar or estimate.
        const patch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(data)) patch[k] = v === undefined ? deleteField() : v;
        await setDoc(doc(db, FIRESTORE_COLLECTIONS.REPAIRS, id), patch, { merge: true });
        await addActivityLog('repair.update', `Repair ${id} updated`, data.pieces ? repairSummary({ pieces: data.pieces }) : '', id);
      },

      setRepairStatus: async (id, status) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        await writeRepairStatus(clientPort, id, status, {}, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
      },

      recordRepairPayment: async (id, payment) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        await writeRepairPayment(clientPort, id, payment, { log: (a, t, d, r) => addActivityLog(a as LogEventType, t, d, r ?? '') });
      },

      deleteRepair: async (id) => {
        if (get().settings.databaseLocked) throw new Error('The database is locked. Unlock it in Settings first.');
        await requireDeleteCode(`Delete repair ${id}`);
        const repair = get().repairs.find(r => r.id === id);
        const batch = writeBatch(db);
        for (const p of repair?.payments || []) {
          if (p.revenueId) batch.delete(doc(db, FIRESTORE_COLLECTIONS.ADDITIONAL_REVENUE, p.revenueId));
        }
        batch.delete(doc(db, FIRESTORE_COLLECTIONS.REPAIRS, id));
        await batch.commit();
        await addActivityLog('repair.delete', `Repair ${id} deleted`, repair ? `${repairSummary(repair)} — ${repair.customerName}` : '', id);
      },

      addPrintHistory: (sku) => set(state => {
        const newEntry: PrintHistoryEntry = { sku, timestamp: new Date().toISOString() };
        // Add to the beginning and keep only the last 50 entries
        state.printHistory = [newEntry, ...state.printHistory].slice(0, 50);
      }),
    })),
    {
      name: 'gemstrack-pos-storage',
      storage: createJSONStorage(() => {
        if (typeof window === 'undefined') return ssrDummyStorage;
        return localStorage;
      }),
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
      partialize: (state) => ({
        cart: state.cart,
        printHistory: state.printHistory,
      }),
      version: 17,
      migrate: (persistedState, version) => {
        const oldState = persistedState as any;
        if (version < 15) {
            if (oldState.settings && !oldState.settings.paymentMethods) {
                oldState.settings.paymentMethods = [];
            }
        }
        if (version < 16) {
          if (!oldState.printHistory) {
            oldState.printHistory = [];
          }
        }
        if (version < 17) {
          // Settings are no longer persisted locally; they sync exclusively from Firestore.
          delete oldState.settings;
        }
        return oldState as AppState;
      },
    }
  )
);

// --- Exported Helper Functions ---
export const DEFAULT_KARAT_VALUE_FOR_CALCULATION: KaratValue = DEFAULT_KARAT_VALUE_FOR_CALCULATION_INTERNAL;
export const GOLD_COIN_CATEGORY_ID: string = GOLD_COIN_CATEGORY_ID_INTERNAL;
export const MENS_RING_CATEGORY_ID: string = MENS_RING_CATEGORY_ID_INTERNAL;

// The pricing wrapper lives in lib/pricing.ts (the order form's estimate and the server share it).
export { calculateProductCosts };

// --- SELECTOR DEFINITIONS ---
// Memoised on the cart and settings identities: a selector that built a fresh array on every call made every
// component using it re-render on any collection's snapshot (see docs/performance.md, 2026-11-03).
const NO_CART_ITEMS: EnrichedCartItem[] = [];
let cartDetailsKey: { cart: unknown; settings: unknown } | null = null;
let cartDetailsValue: EnrichedCartItem[] = NO_CART_ITEMS;
export const selectCartDetails = (state: AppState): EnrichedCartItem[] => {
  if (!state.cart || !Array.isArray(state.cart)) {
    return NO_CART_ITEMS;
  }
  if (!state.settings) {
    return NO_CART_ITEMS;
  }
  if (cartDetailsKey && cartDetailsKey.cart === state.cart && cartDetailsKey.settings === state.settings) return cartDetailsValue;

  const value = state.cart.map((cartItem) => {
      const costs = calculateProductCosts(cartItem, state.settings);
      return {
        ...cartItem,
        quantity: 1, // Always 1
        totalPrice: costs.totalPrice,
        lineItemTotal: costs.totalPrice,
      };
    });
  cartDetailsKey = { cart: state.cart, settings: state.settings };
  cartDetailsValue = value;
  return value;
};

export const selectCartSubtotal = (state: AppState): number => {
  const detailedCartItems = selectCartDetails(state);
  if (!Array.isArray(detailedCartItems)) {
    console.error("[GemsTrack selectCartSubtotal] selectCartDetails did not return an array.");
    return 0;
  }
  return detailedCartItems.reduce((total, item) => total + item.lineItemTotal, 0);
};

export const selectCategoryTitleById = (categoryId: string, state: AppState): string => {
    const category = state.categories.find(c => c.id === categoryId);
    return category ? category.title : 'Uncategorized';
};

let productCostsKey: { product: unknown; settings: unknown } | null = null;
let productCostsValue: (Product & ReturnType<typeof calculateProductCosts>) | undefined;
export const selectProductWithCosts = (sku: string, state: AppState): (Product & ReturnType<typeof calculateProductCosts>) | undefined => {
    const product = state.products.find(p => p.sku === sku);
    if (!product) return undefined;
    // Same product object and settings as the last call: the same answer object (a new one re-rendered every listener).
    if (productCostsKey && productCostsKey.product === product && productCostsKey.settings === state.settings && productCostsValue) return productCostsValue;
    const costs = calculateProductCosts(product, state.settings);
    productCostsKey = { product, settings: state.settings };
    productCostsValue = { ...product, ...costs };
    return productCostsValue;
};

console.log("[GemsTrack Store] store.ts: Module fully evaluated.");
