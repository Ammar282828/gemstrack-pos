
"use client";

import { useLingering } from '@/hooks/use-lingering';
import { useIntentId } from '@/hooks/use-intent-id';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useFieldArray, Control, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { SampleImagesInput, type PhotoEntry } from '@/components/shared/sample-image-input';
import { PLATING_TYPES } from '@/lib/store';
import { describeMetal } from '@/lib/materials';
import { SizePicker } from '@/components/shared/size-picker';
import { KarigarPicker } from '@/components/karigar/karigar-picker';
import { DeliveryFields, EMPTY_DELIVERY, knownAddressesFor } from '@/components/shared/delivery-fields';
import { KARAT_VALUES as karatValues, METAL_TYPES as metalTypeValues, metalLabel, karatsFor, metalHasKarat, makingName, SILVER_WITH_GOLD, MENS_RING_CATEGORY } from '@/lib/materials';
import { useAppStore, Settings, KaratValue, DeliveryInfo, Order, OrderItem, Customer, MetalType, Product, Karigar, staticCategories, CUSTOMER_SOURCES, TAKEN_BY, CUSTOMER_SOURCE_LABELS, PAYMENT_TYPES } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DescribeField } from '@/components/order/describe-field';
import { WastageChips } from '@/components/order/wastage-chips';
import { ReferencePicker } from '@/components/order/reference-picker';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { FormSection, PriceModeToggle } from '@/components/shared/piece-form';
import { stockSku } from '@/lib/sku';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogClose } from '@/components/ui/dialog';
import { Loader2, DollarSign, Weight, Zap, Diamond, Gem as GemIcon, FileText, Printer, PencilRuler, PlusCircle, Trash2, Camera, Link as LinkIcon, Hand, List, Upload, X, User, Phone, MessageSquare, Percent, Save, Ban, Search, Briefcase, Lock , ChevronRight, TicketPercent, Truck, CalendarClock, ScanLine } from 'lucide-react';
import { CustomerAutocomplete } from '@/components/customer/customer-autocomplete';
import { useToast } from '@/hooks/use-toast';
import QRCode from 'qrcode.react';
import Image from 'next/image';
import 'react-phone-number-input/style.css'
import { Label } from '@/components/ui/label';
import { cn, normalizePhoneNumber } from '@/lib/utils';
import { CategoryPicker } from '@/components/shared/category-picker';
import { AmountInput } from '@/components/ui/amount-input';
import { ExchangeRows, type ExchangeRow, blankExchangeRow, rowsFromExchanges, exchangesFromRows } from '@/components/shared/exchange-rows';
import { StoreCreditNotice, useOpenCredits } from '@/components/customer/store-credit-notice';
import { ORDER_RATE_FIELD, creditLineDescription, heldRateEntries, heldRatesLine, spendsCredit, type CreditState } from '@/lib/store-credit';
import { rupees } from '@/lib/money';
import { RoundOffChips } from '@/components/shared/round-off-chips';
import { orderExchanges, orderExchangeFields, exchangeTotal, describeExchanges } from '@/lib/exchange';
import { Switch } from '@/components/ui/switch';
import { addDays, differenceInCalendarDays, format as formatDate, parseISO, startOfDay } from 'date-fns';
import { DEFAULT_PROMISE_DAYS, URGENT_WINDOW_DAYS } from '@/lib/order-timing';
import { PageBack } from '@/components/shared/page-back';
import { PhoneField } from '@/components/ui/phone-field';
import { useWorkDraft } from '@/components/drafts/use-work-drafts';
import { DraftsNote } from '@/components/drafts/draft-list';
import { ORDER_DEFAULT_FIELDS, summarizeOrder } from '@/lib/work-drafts';
import { STORE_CONFIG, STORE_SIZE_TO_PROFILE } from '@/lib/store-config';
import { isWalkInName } from '@/lib/walk-in';
import { ToastAction } from '@/components/ui/toast';
import { PROFILE_SIZE_LABEL, sizeSuggestions, type ProfileSizeField, type SizeSuggestion } from '@/lib/customer-sizes';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { OrderScanner } from '@/components/order/order-scanner';
import { wastagePercentOf } from '@/lib/vision/wastage';
import { CostRateField, MarginFigure, SHOP_MARGIN_ON } from '@/components/shared/shop-margin';
import { orderEstimate, orderItemPrice, pricedOrderItems, type OrderFormItem } from '@/lib/order-estimate';
import {
  exchangeValue, describeExchange, reconcileSlip, hasHisaab, karatFor, metalFor,
} from '@/lib/vision/order-draft';
import type { OrderDraft } from '@/lib/vision/order-draft';
import { takeHandoff } from '@/lib/voice/handoff';
import { TakenByPicker } from '@/components/shared/taken-by-picker';
import { FormSkeleton } from '@/components/shared/skeletons';
import { useShallow } from 'zustand/react/shallow';
import { takenByProblem } from '@/lib/taken-by';

// Extend jsPDF interface for the autoTable plugin
declare module 'jspdf' {
  interface jsPDF {
    autoTable: (options: any) => jsPDF;
     lastAutoTable: {
      finalY?: number;
    };
  }
}



// Schema for a single custom order item
const orderItemSchema = z.object({
  itemCategory: z.string().optional(),
  description: z.string().min(3, "Description is required"),
  karat: z.enum(karatValues).optional(),
  estimatedWeightG: z.coerce.number().min(0).default(0),
  wastagePercentage: z.coerce.number().min(0, "Wastage must be non-negative").default(0),
  makingCharges: z.coerce.number().min(0).default(0),
  diamondCharges: z.coerce.number().min(0).default(0),
  stoneCharges: z.coerce.number().min(0).default(0),
  sampleImageDataUri: z.string().optional(),
  // Kept through an edit, which replaces the order's items whole: zod drops what it isn't told
  // about, so a piece's photo link (lib/order-photos.ts) and the date it went to the karigar
  // (the Workshop's "Given") used to vanish on every save of the order form.
  samplePhotoId: z.string().optional(),
  samplePhotoHash: z.string().optional(),
  // Reference photos 2..n of the piece (lib/order-photos.ts), kept through an edit like the first.
  extraPhotos: z.array(z.object({ id: z.string().optional(), dataUri: z.string().optional(), hash: z.string().optional() })).optional(),
  givenAt: z.string().optional(),
  referenceSku: z.string().optional(),
  // The picture printed beside the logo on the bill and the order estimate (lib/reference-image.ts).
  referenceImage: z.string().optional(),
  printReference: z.boolean().optional(),
  sampleGiven: z.boolean().default(false),
  hasDiamonds: z.boolean().default(false),
  hasStones: z.boolean().default(false),
  stoneWeightG: z.coerce.number().min(0).default(0),
  stoneDetails: z.string().optional(),
  diamondDetails: z.string().optional(),
  // Still required — an item cannot be saved without one — but new rows are
  // seeded with the store's default metal rather than left blank. See the
  // blank-item factory below for why this was empty for a while.
  metalType: z.enum(metalTypeValues, { required_error: 'Choose the metal' }),
  isCompleted: z.boolean().default(false),
  karigarId: z.string().optional(),
  isManualPrice: z.boolean().default(false),
  manualPrice: z.coerce.number().min(0).default(0),
  // Optional size (e.g. "10 Indian / 5 US") for rings, bracelets and similar items
  size: z.string().optional(),
  // Internal-only note; never printed on estimates/invoices
  platingType: z.string().optional(),
  platingNote: z.string().optional(),
  nickelFree: z.boolean().default(false),
  adminNote: z.string().optional(),
  // Gold set in silver, a men's ring's metal option (lib/materials.ts); its making line is "Silver + Making".
  silverWithGold: z.boolean().optional(),
  makingLabel: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.isManualPrice) {
    if (data.manualPrice <= 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Manual price must be greater than 0", path: ['manualPrice'] });
  } else {
    if (data.estimatedWeightG <= 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Weight must be a positive number", path: ['estimatedWeightG'] });
  }
});

// Schema for the main form which contains multiple items
/** yyyy-MM-dd for N days from today -- what <input type="date"> wants. */
const promiseIn = (days: number) => formatDate(addDays(startOfDay(new Date()), days), 'yyyy-MM-dd');

/**
 * The quick promises. Seven, ten and fourteen days are what the counter actually
 * says to a customer; a date picker was making people work out which day of the
 * month that landed on, every time, for an answer that is one of three numbers.
 */
const QUICK_PROMISES = [7, 10, 14] as const;

const orderFormSchema = z.object({
    items: z.array(orderItemSchema).min(1, "Add at least one piece to the order."),
    goldRate18k: z.coerce.number().min(0),
    palladiumRate18k: z.coerce.number().min(0).default(0),
    palladiumRate12k: z.coerce.number().min(0).default(0),
    goldRate21k: z.coerce.number().min(0),
    goldRate22k: z.coerce.number().min(0),
    goldRate24k: z.coerce.number().min(0),
    /** Silver's per-gram rate (all-in: it holds making and wastage); 0 falls back to the shop's. */
    silverRate: z.coerce.number().min(0).default(0),
    hideRates: z.boolean().default(false),
    discountAmount: z.coerce.number().min(0).default(0),
    /** The 24k rate now, for the shop's margin (lib/margin.ts); 0 is none, and the order is taken at 10%. */
    costRate24k: z.coerce.number().min(0).default(0),
    advancePayment: z.coerce.number().min(0).default(0),
    /** How the advance taken with the order was paid. Nullish, not optional: an order
     *  saved without an advance stores `advanceMethod: null` (the edit path clears it that
     *  way), and `.optional()` refused null when that order was edited again — with no
     *  message under the field, so Update order simply did nothing (the owner, 2026-09-28:
     *  "paid by how? causing issue when not specified"). */
    advanceMethod: z.enum(PAYMENT_TYPES).nullish(),
    // The exchange rows as typed (components/shared/exchange-rows.tsx). Part of the form so an
    // unfinished order's draft keeps them; the two fields below are their totals, kept in step
    // by setExchangeRows, and are what every total on this form reads.
    exchangeRows: z.array(z.object({
      id: z.string(), description: z.string(), karat: z.string(), weightG: z.string(),
      ratePerGram: z.string(), value: z.string(), valueTyped: z.boolean(),
    })).default([]),
    advanceInExchangeDescription: z.string().optional(),
    advanceInExchangeValue: z.coerce.number().min(0).default(0),
    customerId: z.string().optional(),
    customerName: z.string().optional(),
    customerContact: z.string().optional(),
    source: z.enum(CUSTOMER_SOURCES).optional(),
    // The counter's own list (store-config), so a name off it and nothing else.
    takenBy: z.string().refine((v) => TAKEN_BY.includes(v), 'Choose a name from the list').optional(),
    promisedDate: z.string().optional(),
}).refine(data => {
    const goldItems = data.items.filter(item => item.metalType === 'gold');
    if (goldItems.length === 0) return true; // No gold items, so no gold rate needed

    const has18k = goldItems.some(item => item.karat === '18k');
    if (has18k && data.goldRate18k <= 0) {
        return false;
    }
    const has21k = goldItems.some(item => item.karat === '21k');
     if (has21k && data.goldRate21k <= 0) {
        return false;
    }
    const has22k = goldItems.some(item => item.karat === '22k');
     if (has22k && data.goldRate22k <= 0) {
        return false;
    }
    const has24k = goldItems.some(item => item.karat === '24k');
     if (has24k && data.goldRate24k <= 0) {
        return false;
    }

    return true;
}, {
    message: "A positive gold rate is required for each gold karat type present in the order.",
    path: ["goldRate21k"], // Arbitrarily attach to one field for form-level error display
});


type OrderItemData = z.infer<typeof orderItemSchema>;
type OrderFormData = z.infer<typeof orderFormSchema>;

type EnrichedOrderFormData = OrderFormData & {
    id: string; // The generated order ID
    subtotal: number;
    grandTotal: number;
    items: (OrderItemData & { metalCost: number; totalEstimate: number; wastageCost: number; })[];
};

const WALK_IN_CUSTOMER_VALUE = "__WALK_IN__";

const ProductSearchDialog: React.FC<{ onAddProduct: (product: Product) => void }> = ({ onAddProduct }) => {
    const products = useAppStore(state => state.products);
    const [searchTerm, setSearchTerm] = useState('');
    const [open, setOpen] = useState(false);

    const filteredProducts = useMemo(() => {
        if (!searchTerm) return [];
        return products.filter(p => 
            p.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
            p.sku.toLowerCase().includes(searchTerm.toLowerCase())
        ).slice(0, 50); // Limit results for performance
    }, [products, searchTerm]);

    const handleSelectProduct = (product: Product) => {
        onAddProduct(product);
        setSearchTerm('');
        setOpen(false);
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button type="button" variant="secondary">
                    <PlusCircle className="mr-2 h-4 w-4"/> Add from Inventory
                </Button>
            </DialogTrigger>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>Add Product from Inventory</DialogTitle>
                    <DialogDescription>
                        Search for an existing product to add it as a template for a new custom order item.
                    </DialogDescription>
                </DialogHeader>
                <div className="py-4 space-y-4">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
                        <Input
                            placeholder="Search by name or SKU..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="pl-10"
                         aria-label="Search by name or SKU"/>
                    </div>
                    <ScrollArea className="h-[40vh] border rounded-md">
                        {filteredProducts.length > 0 ? (
                            <div className="p-2">
                                {filteredProducts.map(product => (
                                    <button
                                        key={product.sku}
                                        onClick={() => handleSelectProduct(product)}
                                        className="w-full text-left p-2 rounded-md hover:bg-muted flex items-center gap-3"
                                    >
                                        <Image src={product.imageUrl || `https://placehold.co/40x40.png`} alt={product.name} width={40} height={40} className="rounded-md object-cover border" data-ai-hint="product jewelry" />
                                        <div>
                                            <p className="font-medium">{product.name}</p>
                                            <p className="text-xs text-muted-foreground">{product.sku}</p>
                                        </div>
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <p className="p-4 text-center text-sm text-muted-foreground">
                                {searchTerm ? 'No products found.' : 'Start typing to search...'}
                            </p>
                        )}
                    </ScrollArea>
                </div>
                <DialogFooter>
                    <DialogClose asChild><Button type="button" variant="outline">Close</Button></DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};


interface OrderFormProps {
    order?: Order;
}

/** Map a cart line onto an order item. Same piece, different destination:
 *  the cart bills it now, an order sends it to the bench first. */
function cartItemToOrderItem(p: Product) {
  return {
    itemCategory: p.categoryId || undefined,
    description: p.name || '',
    karat: p.metalType === 'gold' ? (p.karat || '21k') : undefined,
    estimatedWeightG: p.metalWeightG || 0,
    wastagePercentage: p.wastagePercentage || 0,
    makingCharges: p.makingCharges || 0,
    diamondCharges: p.diamondCharges || 0,
    stoneCharges: p.stoneCharges || 0,
    // A one-off key from the cart is not a reference anyone can look up.
    referenceSku: stockSku(p.sku) || '',
    sampleGiven: false,
    hasDiamonds: !!p.hasDiamonds,
    hasStones: !!p.hasStones,
    stoneWeightG: p.stoneWeightG || 0,
    stoneDetails: p.stoneDetails || undefined,
    diamondDetails: p.diamondDetails || undefined,
    metalType: (p.metalType || STORE_CONFIG.defaultMetal) as MetalType,
    isCompleted: false,
    isManualPrice: !!p.isCustomPrice,
    manualPrice: p.isCustomPrice ? (p.customPrice || 0) : 0,
    size: p.size || undefined,
    platingType: p.platingType || undefined,
    platingNote: p.platingNote || undefined,
    nickelFree: !!p.nickelFree,
  };
}

/** Every figure in the order panel is written the same way. */
const money = (n: number) =>
  'PKR ' + (Number(n) || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });

/**
 * One labelled group inside the order panel.
 *
 * The panel was a single flat column headed "Summary" holding the customer,
 * their contact, the referral source, gold rates, delivery, the discount, two
 * kinds of advance payment and the totals — everything the left column had no
 * room for. Nothing said where one concern ended and the next began.
 */
const PanelSection: React.FC<{
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, icon, children }) => (
  <section className="space-y-2.5">
    <h3 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
      {icon}{title}
    </h3>
    {children}
  </section>
);

export const OrderForm: React.FC<OrderFormProps & { seedFromCart?: boolean; draftId?: string | null; openScanner?: boolean; fromVoice?: boolean }> = ({ order, seedFromCart, draftId, openScanner, fromVoice }) => {
  const { toast } = useToast();
  const router = useRouter();
  const { settings, customers, karigars, isSettingsLoading, isCustomersLoading, isKarigarsLoading, loadSettings, loadCustomers, loadKarigars, addOrder, updateOrder, updateCustomer, clearCart } = useAppStore(useShallow(s => ({ settings: s.settings, customers: s.customers, karigars: s.karigars, isSettingsLoading: s.isSettingsLoading, isCustomersLoading: s.isCustomersLoading, isKarigarsLoading: s.isKarigarsLoading, loadSettings: s.loadSettings, loadCustomers: s.loadCustomers, loadKarigars: s.loadKarigars, addOrder: s.addOrder, updateOrder: s.updateOrder, updateCustomer: s.updateCustomer, clearCart: s.clearCart })));
  const cartItems = useAppStore(state => state.cart);
  // Past orders supply the addresses this customer has been delivered to.
  const orders = useAppStore(state => state.orders);
  const isEditMode = !!order;

  useEffect(() => {
    loadSettings();
    loadCustomers();
    loadKarigars();
  }, [loadSettings, loadCustomers, loadKarigars]);

  // Items carried over from the cart, so "create an order" reuses this form
  // rather than a second, divergent order-creation path.
  // Only one item is expanded at a time: twenty fields per piece across a
  // five-piece order is otherwise a hundred fields of uninterrupted scrolling.
  const [openItem, setOpenItem] = React.useState(0);
  // Declared up here with the other state, ABOVE the "Loading Form..." return
  // below. It used to sit after it, so the first render (still loading) had one
  // hook fewer than the second, and React threw #310 -- "rendered more hooks
  // than during the previous render" -- on every direct load or refresh of
  // /orders/add. Reached from inside the app, with settings already in the
  // store, the loading branch was skipped and the page happened to work.
  const [scannerOpen, setScannerOpen] = React.useState(!!openScanner);
  // A draft continued from Drafts: its own rates stand, not today's.
  const draftLoaded = useRef(false);
  // Delivery is held outside the zod form: it is a self-contained block with
  // its own validity, and threading it through the item schema buys nothing.
  const [delivery, setDelivery] = React.useState<DeliveryInfo>(order?.delivery ?? EMPTY_DELIVERY);

  const seededItems = React.useMemo(
    () => (seedFromCart && !order ? cartItems.map(cartItemToOrderItem) : []),
    [seedFromCart, order, cartItems],
  );

  // A new order starts as the signed-in person's (lib/people.ts); an edited one keeps its own.
  const form = useForm<OrderFormData>({
    resolver: zodResolver(orderFormSchema),
    defaultValues: {
      items: seededItems,
      goldRate18k: 0, goldRate21k: 0, goldRate22k: 0, goldRate24k: 0,
      palladiumRate18k: 0, palladiumRate12k: 0, silverRate: 0,
      discountAmount: 0,
      costRate24k: 0,
      advancePayment: 0,
      advanceMethod: 'Cash',
      exchangeRows: [blankExchangeRow()],
      advanceInExchangeDescription: '',
      advanceInExchangeValue: 0,
      customerId: WALK_IN_CUSTOMER_VALUE,
      customerName: '',
      customerContact: '',
      source: undefined,
      // Taken by starts empty (owner, 2026-11-16: no auto-assign): someone picks who took it.
      takenBy: undefined,
      // Fourteen days unless something else is agreed. Blank meant the order was only
      // chased once it was a week old, which is rarely what anyone said at the counter.
      promisedDate: promiseIn(DEFAULT_PROMISE_DAYS),
    },
  });
  
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "items",
  });

  useEffect(() => {
    const rates = order?.ratesApplied || settings;
    if (order) {
      form.reset({
        items: order.items.map(item => ({
            ...item,
            itemCategory: item.itemCategory || '',
            karat: item.karat || undefined,
            sampleImageDataUri: item.sampleImageDataUri || '',
            referenceSku: item.referenceSku || '',
            stoneDetails: item.stoneDetails || '',
            diamondDetails: item.diamondDetails || '',
            karigarId: item.karigarId || '',
            platingType: item.platingType || '', platingNote: item.platingNote || '',
            nickelFree: !!item.nickelFree,
            adminNote: item.adminNote || '',
            // Add stone details stays on for a piece that has stone data.
            hasStones: !!item.hasStones || Number(item.stoneWeightG) > 0 || Number(item.stoneCharges) > 0 || !!item.stoneDetails,
            referenceImage: item.referenceImage || '',
            printReference: !!item.printReference,
        })),
        goldRate18k: rates.goldRatePerGram18k || 0,
        palladiumRate18k: rates.palladiumRatePerGram18k || 0,
        palladiumRate12k: rates.palladiumRatePerGram12k || 0,
        goldRate21k: rates.goldRatePerGram21k || 0,
        goldRate22k: rates.goldRatePerGram22k || 0,
        goldRate24k: rates.goldRatePerGram24k || 0,
        silverRate: rates.silverRatePerGram || 0,
        hideRates: !!order.hideRates,
        discountAmount: Number(order.discountAmount) || 0,
        costRate24k: Number(order.costRate24k) || 0,
        advancePayment: Number(order.advancePayment) || 0,
        advanceMethod: order.advanceMethod ?? undefined,
        exchangeRows: rowsFromExchanges(orderExchanges(order)),
        advanceInExchangeDescription: order.advanceInExchangeDescription || '',
        advanceInExchangeValue: Number(order.advanceInExchangeValue) || 0,
        customerId: order.customerId || WALK_IN_CUSTOMER_VALUE,
        customerName: order.customerName || '',
        customerContact: normalizePhoneNumber(order.customerContact) || '',
        source: order.source,
        takenBy: order.takenBy,
        promisedDate: order.promisedDate || '',
      });
    } else if (!isEditMode && (settings.goldRatePerGram21k > 0 || settings.silverRatePerGram > 0) && !draftLoaded.current) {
      // A draft being continued keeps the rates it was quoted at.
      form.reset({
        ...form.getValues(),
        goldRate18k: settings.goldRatePerGram18k,
        palladiumRate18k: settings.palladiumRatePerGram18k,
        palladiumRate12k: settings.palladiumRatePerGram12k,
        goldRate21k: settings.goldRatePerGram21k,
        goldRate22k: settings.goldRatePerGram22k,
        goldRate24k: settings.goldRatePerGram24k,
        silverRate: settings.silverRatePerGram || 0,
      });
    }
  }, [order, settings, form, isEditMode]);

  // "Change rate" on the order page opens this form at its rates (?rates=1); on a phone they are the last card.
  const wantRates = useRef(typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('rates') === '1');
  useEffect(() => {
    if (!wantRates.current || !order) return;
    const t = setTimeout(() => { wantRates.current = false; document.getElementById('order-rates')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 400);
    return () => clearTimeout(t);
  }, [order]);


  const formValues = form.watch();

  // The exchange rows, and the totals every figure on this form reads, kept in step.
  const setExchangeRows = React.useCallback((rows: ExchangeRow[]) => {
    const list = exchangesFromRows(rows);
    form.setValue('exchangeRows', rows, { shouldDirty: true });
    form.setValue('advanceInExchangeValue', exchangeTotal(list), { shouldDirty: true });
    form.setValue('advanceInExchangeDescription', describeExchanges(list), { shouldDirty: true });
  }, [form]);

  // The customer's store credit (lib/store-credit.ts): Use it holds the promised rate on the order (Finalize starts
  // from the order's own rates, so the invoice keeps it) and takes the credit off as the order's exchange line.
  const creditCustomer = formValues.customerId && formValues.customerId !== WALK_IN_CUSTOMER_VALUE ? formValues.customerId : undefined;
  const openCredits = useOpenCredits(creditCustomer);
  const creditRows = formValues.exchangeRows;
  const creditsOnBill = React.useMemo(() => new Set(openCredits.filter(c => (creditRows ?? []).some(r => spendsCredit({ description: r.description }, c.credit))).map(c => c.credit.id)), [openCredits, creditRows]);
  const applyStoreCredit = (s: CreditState) => {
    const held = heldRateEntries(s.credit.rates);
    for (const [f, v] of held) form.setValue(ORDER_RATE_FIELD[f], v, { shouldDirty: true });
    const rows = (form.getValues('exchangeRows') ?? []) as ExchangeRow[];
    if (!rows.some(r => spendsCredit({ description: r.description }, s.credit))) {
      const kept = rows.filter(r => r.description.trim() || r.value.trim());
      setExchangeRows([...kept, { ...blankExchangeRow(), description: creditLineDescription(s.credit), value: String(s.left), valueTyped: true }]);
    }
    toast({
      title: 'Store credit on this order',
      description: [held.length ? `Priced at ${heldRatesLine(s.credit.rates)}.` : '', `${creditLineDescription(s.credit)} takes PKR ${s.left.toLocaleString()} off; anything over stays as their credit.`].filter(Boolean).join(' '),
    });
  };

  // A new order is kept in Drafts as it is typed (components/drafts/use-work-drafts.ts); one that
  // exists already — being edited — never is. The draft's id rides in the address, so a reload,
  // or the link from Drafts on another device, continues the same one.
  const liveTotal = useRef(0);
  const workDraft = useWorkDraft({
    kind: 'order',
    enabled: settings?.autoDraftForms !== false,
    active: !isEditMode,
    value: { ...formValues, delivery },
    summary: v => summarizeOrder(v as unknown as Record<string, unknown>, liveTotal.current),
    ignore: ORDER_DEFAULT_FIELDS,
    onId: id => {
      if (isEditMode || typeof window === 'undefined') return;
      // A draft first written as the page goes (a link clicked as the first key lands) must not pull it back here.
      if (window.location.pathname !== '/orders/add') return;
      const q = new URLSearchParams(window.location.search);
      if (id) q.set('draft', id); else q.delete('draft');
      const qs = q.toString();
      router.replace(`/orders/add${qs ? `?${qs}` : ''}`, { scroll: false });
    },
  });
  // Continuing a draft: its pieces, customer, money and delivery come back as they were left.
  useEffect(() => {
    // The address gains this form's own draft id once it is first saved: that one is already on screen.
    if (!draftId || isEditMode || draftLoaded.current || draftId === workDraft.id) return;
    let live = true;
    void workDraft.load(draftId).then(d => {
      if (!live) return;
      if (!d) {
        toast({ title: 'That draft is no longer there', description: 'It was saved as an order or discarded. This is a new order.' });
        return;
      }
      draftLoaded.current = true;
      const { delivery: savedDelivery, ...fields } = (d.data || {}) as Record<string, unknown>;
      form.reset(fields as never);
      setDelivery((savedDelivery as DeliveryInfo | undefined) ?? EMPTY_DELIVERY);
      setOpenItem(0);
      toast({ title: 'Draft continued', description: d.leftOut?.includes('photos') ? 'The sample photos were too large to keep in the draft — add them again.' : 'Everything is as it was left.' });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId, isEditMode]);
  const selectedCustomerId = form.watch('customerId');

  useEffect(() => {
    if (selectedCustomerId && selectedCustomerId !== WALK_IN_CUSTOMER_VALUE) {
        const customer = customers.find(c => c.id === selectedCustomerId);
        if (customer) {
            form.setValue('customerName', customer.name);
            form.setValue('customerContact', normalizePhoneNumber(customer.phone) || '');
            // Default the order source to the customer's saved source if not already set
            if (customer.source && !form.getValues('source')) {
                form.setValue('source', customer.source);
            }
        }
    }
  }, [selectedCustomerId, customers, form]);

  /**
   * A ring, bangle or bracelet size the customer's profile doesn't hold: offered for it, once
   * (the owner, 2026-10-05: "show a popup to save the size in the customer bio for the future if the
   * customer size is not already in their bio"; lib/customer-sizes.ts). A customer on file is saved
   * to there and then; one typed here is made with the order, so theirs are kept until it is.
   * Opening an order to edit asks nothing about the sizes it already had.
   */
  const [sizeAsk, setSizeAsk] = React.useState<{ who: string; name: string; rows: SizeSuggestion[]; chosen: Set<ProfileSizeField> } | null>(null);
  const sizeAskShown = useLingering(sizeAsk); // what the dialog shows while it closes (hooks/use-lingering.ts)
  const [sizesDecided, setSizesDecided] = React.useState<Set<string>>(() => new Set());
  const [newCustomerSizes, setNewCustomerSizes] = React.useState<Partial<Record<ProfileSizeField, string>>>({});
  const sizeBaseline = useRef(false);
  const typedName = (form.watch('customerName') || '').trim();
  const sizeWho = selectedCustomerId && selectedCustomerId !== WALK_IN_CUSTOMER_VALUE
    ? selectedCustomerId : typedName && !isWalkInName(typedName) ? `new:${typedName.toLowerCase()}` : '';
  const sizeProfile = sizeWho && !sizeWho.startsWith('new:') ? customers.find(c => c.id === sizeWho) ?? null : null;
  const sizeItems = (form.watch('items') || []).map(it => ({ itemCategory: it?.itemCategory, size: it?.size }));
  const sizeSig = JSON.stringify(sizeItems);
  // A name being typed is not a reason to ask ("Zar…" would be offered a profile): a new customer is
  // asked when a size is picked, a customer on file also when they are chosen.
  const sizeSeen = useRef({ sig: '', who: '' });
  const sizeTrigger = `${sizeSig}|${sizeProfile ? sizeWho : ''}`;
  useEffect(() => {
    if (!STORE_SIZE_TO_PROFILE || isSettingsLoading || isCustomersLoading || !sizeWho || sizeAsk) return;
    if (!sizeWho.startsWith('new:') && !sizeProfile) return; // the customer list is still arriving
    const changed = sizeSeen.current.sig !== sizeSig || (!!sizeProfile && sizeSeen.current.who !== sizeWho);
    if (!changed) return;
    const rows = sizeSuggestions(sizeWho, sizeProfile, sizeItems, sizesDecided)
      .filter(r => !(sizeWho.startsWith('new:') && newCustomerSizes[r.field] === r.value));
    if (isEditMode && !sizeBaseline.current) {
      // What the order already had is not news.
      sizeBaseline.current = true;
      if (rows.length) setSizesDecided(prev => new Set([...prev, ...rows.map(r => r.key)]));
      return;
    }
    if (!rows.length) { sizeSeen.current = { sig: sizeSig, who: sizeWho }; return; }
    // A moment after the last size is picked, so a set's two parts come as one question.
    const t = setTimeout(() => {
      sizeSeen.current = { sig: sizeSig, who: sizeWho };
      setSizeAsk({ who: sizeWho, name: sizeProfile?.name || typedName, rows, chosen: new Set(rows.map(r => r.field)) });
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizeTrigger, sizeProfile, sizesDecided, sizeAsk, isSettingsLoading, isCustomersLoading, newCustomerSizes]);
  const closeSizeAsk = (save: boolean) => {
    if (!sizeAsk) return;
    const { who, name, rows, chosen } = sizeAsk;
    setSizesDecided(prev => new Set([...prev, ...rows.map(r => r.key)]));
    setSizeAsk(null);
    const picked = rows.filter(r => chosen.has(r.field));
    if (!save || !picked.length) return;
    const fields = Object.fromEntries(picked.map(r => [r.field, r.value])) as Partial<Record<ProfileSizeField, string>>;
    const words = picked.map(r => `${PROFILE_SIZE_LABEL[r.field].toLowerCase()} ${r.value}`).join(', ');
    if (who.startsWith('new:')) {
      setNewCustomerSizes(prev => ({ ...prev, ...fields }));
      toast({ title: `Kept for ${name}`, description: `Their ${words} go${picked.length === 1 ? 'es' : ''} on their profile when this order is created.` });
      return;
    }
    void updateCustomer(who, { name, ...fields })
      .then(() => toast({ title: `Saved to ${name}'s profile`, description: `${words[0].toUpperCase()}${words.slice(1)}.` }));
  };

  /** Price one item, exactly the way the subtotal below does (lib/order-estimate.ts). */
  const priceOfItem = React.useCallback((item: OrderFormData['items'][number], rates: Partial<Settings>) =>
    orderItemPrice(item as OrderFormItem, rates), []);

  const liveEstimate = useMemo(() => {
    const ratesForCalc = {
        goldRatePerGram18k: formValues.goldRate18k || 0,
        goldRatePerGram21k: formValues.goldRate21k || 0,
        palladiumRatePerGram18k: formValues.palladiumRate18k || 0,
        palladiumRatePerGram12k: formValues.palladiumRate12k || 0,
        goldRatePerGram22k: formValues.goldRate22k || 0,
        goldRatePerGram24k: formValues.goldRate24k || 0,
        palladiumRatePerGram: settings.palladiumRatePerGram,
        platinumRatePerGram: settings.platinumRatePerGram,
        silverRatePerGram: formValues.silverRate || settings.silverRatePerGram,
    };
    // The money, worked out once for the form and the iPhone app alike (lib/order-estimate.ts).
    const { subtotal, discount, grandTotal, margin } = orderEstimate({
      items: (formValues.items || []) as OrderFormItem[],
      discountAmount: formValues.discountAmount,
      advancePayment: formValues.advancePayment,
      advanceInExchangeValue: formValues.advanceInExchangeValue,
      costRate24k: formValues.costRate24k,
    }, ratesForCalc);
    return { subtotal, discount, grandTotal, margin };
  }, [formValues, settings]);
  liveTotal.current = liveEstimate.grandTotal;


  /** A form this long folds sections away, so a field that refuses is easy to miss; the
   *  first refusal is named where it can be seen. */
  const onInvalid = (errors: Record<string, unknown>) => {
    const first = (node: unknown, path: string[] = []): string | null => {
      if (!node || typeof node !== 'object') return null;
      if (typeof (node as { message?: unknown }).message === 'string') {
        const label = path.filter(k => !/^\d+$/.test(k)).map(k => k.replace(/([A-Z])/g, ' $1').toLowerCase()).join(' ');
        return `${label}: ${(node as { message: string }).message}`;
      }
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) { const m = first(v, [...path, k]); if (m) return m; }
      return null;
    };
    toast({ title: "The order can't be saved yet", description: first(errors) || 'A field needs a look.', variant: 'destructive' });
  };

  // One name for this new order: a double tap or a retry makes one order (hooks/use-intent-id.ts).
  const orderIntent = useIntentId();
  const onSubmit = async (data: OrderFormData) => {
    const { subtotal, discount, grandTotal } = liveEstimate;
    /**
     * The rates this order is priced at, stamped onto it so it reads the same later.
     *
     * The four gold rates come from the form, which is the whole point of showing them
     * there: whatever is on screen when the piece is quoted is what the customer was
     * told. The other metals have no field, so on an EDIT they must come from the order's
     * own stamp rather than from Settings — re-reading Settings here quietly repriced
     * every silver or platinum line in an old order at today's rate, months after it was
     * agreed, with nothing on the screen to say so.
     */
    const prior = order?.ratesApplied;
    const ratesForOrder: Partial<Settings> = {
        goldRatePerGram18k: data.goldRate18k || 0,
        goldRatePerGram21k: data.goldRate21k || 0,
        goldRatePerGram22k: data.goldRate22k || 0,
        goldRatePerGram24k: data.goldRate24k || 0,
        palladiumRatePerGram: prior?.palladiumRatePerGram ?? settings.palladiumRatePerGram,
        palladiumRatePerGram18k: data.palladiumRate18k || 0,
        palladiumRatePerGram12k: data.palladiumRate12k || 0,
        platinumRatePerGram: prior?.platinumRatePerGram ?? settings.platinumRatePerGram,
        // Typed on the order's rate box; blank, the order's own stamp, else the shop's.
        silverRatePerGram: data.silverRate || prior?.silverRatePerGram || settings.silverRatePerGram,
    };

    const enrichedItems: OrderItem[] = pricedOrderItems(data.items as OrderFormItem[], ratesForOrder);

    // No order without a name (lib/taken-by.ts); only one the customer placed online may stay without.
    const takenByMiss = takenByProblem(data.takenBy, isEditMode ? order : null);
    if (takenByMiss) {
        form.setError('takenBy', { type: 'required', message: 'Choose who took this order' });
        toast({ title: 'Taken by is empty', description: 'Choose who took this order, then save.', variant: 'destructive' });
        return;
    }

    if (isEditMode && order) {
        const isWalkIn = data.customerId === WALK_IN_CUSTOMER_VALUE;
        const finalCustomerId = isWalkIn ? undefined : data.customerId;

        let finalCustomerName = data.customerName;
        if (!isWalkIn && finalCustomerId) {
            const customer = customers.find(c => c.id === finalCustomerId);
            if (customer) {
                finalCustomerName = customer.name;
            }
        }
        
        const { exchangeRows: editedRows, advanceMethod: editedMethod, ...fields } = data;
        const updatedOrderData: Partial<Order> = {
            ...fields,
            ...orderExchangeFields(exchangesFromRows(editedRows || [])),
            // With an advance, the method as chosen (or left as stored when none was);
            // without one, cleared — null, which cleanObject keeps, so the old method goes.
            ...(Number(data.advancePayment) > 0
              ? (editedMethod ? { advanceMethod: editedMethod } : {})
              : { advanceMethod: null as unknown as undefined }),
            customerId: finalCustomerId,
            customerName: finalCustomerName || 'Walk-in Customer', // Ensure name is not undefined
            items: enrichedItems,
            ratesApplied: ratesForOrder,
            ...(data.hideRates ? { hideRates: true } : {}),
            // A 24k rate typed now, or none (null clears an old one; cleanObject keeps null).
            costRate24k: (Number(data.costRate24k) > 0 ? Number(data.costRate24k) : null) as unknown as undefined,
            subtotal,
            discountAmount: discount,
            grandTotal,
            // Written either way, unlike the create path. Omitting it here
            // meant delivery details added to an existing order were dropped
            // on save without a word — and unticking the box has to clear what
            // is stored, not leave the old address behind. null rather than
            // undefined, which cleanObject strips before the write.
            delivery: (delivery.required && delivery.address.trim() ? delivery : null) as unknown as undefined,
        };
        try {
            await updateOrder(order.id, updatedOrderData);
            toast({ title: "Order Updated", description: "The custom order has been successfully updated." });
            router.push(`/orders/${order.id}`);
        } catch (err) {
            console.error("Order update error:", err);
            toast({ title: "Order not saved", description: "Failed to update the order. Please try again.", variant: "destructive" });
        }
    } else {
        const finalCustomerId = data.customerId === WALK_IN_CUSTOMER_VALUE ? undefined : data.customerId;
        let finalCustomerName = data.customerName;
        if (finalCustomerId) {
          const customer = customers.find(c => c.id === finalCustomerId);
          if (customer) finalCustomerName = customer.name;
        }

        const orderToSave: Omit<Order, 'id' | 'createdAt' | 'status'> = {
            items: enrichedItems,
            ratesApplied: ratesForOrder,
            ...(data.hideRates ? { hideRates: true } : {}),
            // Listed explicitly, unlike the edit path which spreads `data`. Leaving it out
            // here is how a field ends up saving on edit and vanishing on create.
            ...(data.takenBy ? { takenBy: data.takenBy } : {}),
            advancePayment: data.advancePayment,
            ...(Number(data.advancePayment) > 0 && data.advanceMethod ? { advanceMethod: data.advanceMethod } : {}),
            ...orderExchangeFields(exchangesFromRows(data.exchangeRows || [])),
            ...(Number(data.costRate24k) > 0 ? { costRate24k: Number(data.costRate24k) } : {}),
            subtotal,
            discountAmount: discount,
            grandTotal,
            customerId: finalCustomerId,
            customerName: finalCustomerName,
            customerContact: data.customerContact,
            source: data.source,
            // Absent rather than '' when blank, so orderTiming falls through to
            // the age rule instead of trying to parse an empty date.
            ...(data.promisedDate ? { promisedDate: data.promisedDate } : {}),
            // Only recorded when actually being delivered, so an unticked box
            // does not litter every order with an empty delivery object.
            ...(delivery.required && delivery.address.trim() ? { delivery } : {}),
        };

        try {
            const newOrder = await addOrder({ ...orderToSave, requestId: orderIntent.id() });
            // A customer made with this order: the sizes chosen for their profile go on it now, and any
            // never asked about (picked before the name was typed) are offered once, on the way out.
            if (STORE_SIZE_TO_PROFILE && newOrder?.customerId && !finalCustomerId) {
              const madeName = newOrder.customerName || finalCustomerName || '';
              if (Object.keys(newCustomerSizes).length) void updateCustomer(newOrder.customerId, { name: madeName, ...newCustomerSizes });
              const unasked = sizeSuggestions(sizeWho || `new:${madeName.toLowerCase()}`, newCustomerSizes, sizeItems, sizesDecided);
              if (unasked.length) {
                const fields = Object.fromEntries(unasked.map(r => [r.field, r.value])) as Partial<Record<ProfileSizeField, string>>;
                const words = unasked.map(r => `${PROFILE_SIZE_LABEL[r.field].toLowerCase()} ${r.value}`).join(', ');
                const madeId = newOrder.customerId;
                toast({
                  title: `Save to ${madeName}'s profile?`,
                  description: `Their ${words}, for next time.`,
                  duration: 15000,
                  action: <ToastAction altText="Save the sizes to the customer's profile" onClick={() => {
                    void updateCustomer(madeId, { name: madeName, ...fields }).then(() => toast({ title: `Saved to ${madeName}'s profile` }));
                  }}>Save</ToastAction>,
                });
              }
            }
            if (newOrder) {
                orderIntent.renew();
                // The cart's contents have become the order; leaving them
                // behind would bill the same pieces a second time.
                if (seedFromCart) clearCart();
                // Out of Drafts, and nothing written there again while the page moves on.
                workDraft.finish();
                toast({ title: `Order ${newOrder.id} Created`, description: "Custom order has been saved.", variant: "success" });
                router.push(`/orders/${newOrder.id}`);
            } else {
                toast({ title: "Order not saved", description: "Failed to save the custom order. Please try again.", variant: "destructive" });
            }
        } catch (err) {
            console.error("Order save error:", err);
            toast({ title: "Order not saved", description: "An unexpected error occurred. Please try again.", variant: "destructive" });
        }
    }
  };
  

    const handleAddInventoryProduct = (product: Product) => {
        // A freshly added piece opens straight away — it is what you came to fill in.
        setOpenItem(fields.length);
        append({
            itemCategory: product.categoryId || '',
            description: product.name,
            karat: product.metalType !== 'silver' ? (product.karat || '21k') : undefined,
            estimatedWeightG: product.metalWeightG,
            wastagePercentage: product.wastagePercentage,
            makingCharges: product.makingCharges,
            diamondCharges: product.diamondCharges,
            stoneCharges: product.stoneCharges,
            sampleImageDataUri: product.imageUrl || '',
            referenceSku: product.sku,
            sampleGiven: false,
            hasDiamonds: product.hasDiamonds,
            stoneDetails: product.stoneDetails || '',
            diamondDetails: product.diamondDetails || '',
            metalType: product.metalType,
            isCompleted: false,
            stoneWeightG: product.stoneWeightG || 0,
            hasStones: product.hasStones || false,
            karigarId: '',
            isManualPrice: false,
            manualPrice: 0,
            platingType: '', platingNote: '', nickelFree: false,
        adminNote: '',
        });
    };

  /**
   * Take what was read off a photo and put it in the form.
   *
   * Everything lands as a normal, editable field — there is no "scanned" state a piece can
   * be in. Lines are APPENDED rather than replacing what is already there, because the
   * usual second photo is the other half of the same set, not a correction of the first.
   *
   * How a piece is priced follows what the slip showed, the same fork the bill scanner
   * makes:
   *
   *   A weight          → priced from the rate, like a piece typed at the counter. If the
   *                       slip wrote a rate too, that rate goes in the order's rate box
   *                       for its karat, so the form's arithmetic reproduces the slip's.
   *                       Wastage is whatever the slip's sum used — usually nothing —
   *                       because the slip's total is the one the customer agreed to.
   *   A figure, no      → a fixed price at exactly that figure. Back-solving a weight
   *   weight              from it would put a number on the order that nobody wrote.
   *   Neither           → priced from the rate with the weight left for the form to ask.
   *
   * Cash advance, discount and old gold taken in exchange land in their own boxes. The
   * slip's own totals are not copied anywhere as prices; they were checked against the
   * reading in the scanner, and the form's total is the form's own arithmetic.
   */
  const applyScan = (scan: OrderDraft, photoDataUris: string[]) => {
    if (scan.customer?.pinned) {
      form.setValue('customerId', scan.customer.pinned.id);
      form.setValue('customerName', scan.customer.pinned.name);
    } else if (scan.customer?.heard) {
      // Nobody pinned: carry the name through as a walk-in rather than losing it.
      form.setValue('customerId', WALK_IN_CUSTOMER_VALUE);
      form.setValue('customerName', scan.customer.heard);
    }
    if (scan.customerPhone) form.setValue('customerContact', normalizePhoneNumber(scan.customerPhone) || scan.customerPhone);
    if (Number(scan.advancePayment) > 0) form.setValue('advancePayment', Number(scan.advancePayment));
    if (Number(scan.discount) > 0) form.setValue('discountAmount', Number(scan.discount));
    if (scan.expectedDate && /^\d{4}-\d{2}-\d{2}$/.test(scan.expectedDate)) form.setValue('promisedDate', scan.expectedDate);

    // Old gold against the order. The description carries everything the slip said about
    // it — weight, karat, its own rate — and the value is only what the slip priced it at.
    if (scan.exchange) {
      const x = scan.exchange;
      const ex = exchangeValue(x);
      setExchangeRows([{
        ...blankExchangeRow(),
        description: String(x.description ?? '').trim() || describeExchange(x),
        karat: Number(x.karat) > 0 ? `${Math.round(Number(x.karat))}k` : '',
        weightG: Number(x.weightG) > 0 ? String(x.weightG) : '',
        ratePerGram: Number(x.ratePerGram) > 0 ? String(Math.round(Number(x.ratePerGram))) : '',
        value: ex.value > 0 ? String(ex.value) : '',
        valueTyped: ex.from === 'written',
      }]);
    }

    const karigarId = scan.karigar?.pinned?.id ?? '';
    const lines = scan.items?.length ? scan.items : [{}];
    const RATE_FIELD: Record<string, keyof OrderFormData> = {
      'gold:18k': 'goldRate18k', 'gold:21k': 'goldRate21k', 'gold:22k': 'goldRate22k', 'gold:24k': 'goldRate24k',
      'palladium:18k': 'palladiumRate18k', 'palladium:12k': 'palladiumRate12k',
    };
    const check = reconcileSlip(scan);

    lines.forEach((it, i) => {
      const metal = metalFor(it, STORE_CONFIG.defaultMetal) as MetalType;
      const karat = karatFor(it, STORE_CONFIG.defaultMetal) as KaratValue | null;
      const weight = Number(it.weightG) > 0 ? Number(it.weightG) : 0;
      const written = Number(it.lineTotal) > 0 ? Number(it.lineTotal) : 0;
      const fixed = weight <= 0 && written > 0;
      const rate = Number(it.ratePerGram) > 0 ? Number(it.ratePerGram) : 0;

      // The slip's rate becomes the order's rate for that karat; silver's one all-in rate has its own box.
      const rateField = rate > 0 && karat ? RATE_FIELD[`${metal}:${karat}`] : undefined;
      if (rateField) form.setValue(rateField, rate);
      else if (rate > 0 && metal === 'silver') form.setValue('silverRate', rate);

      // Which photo goes with this piece: the one the reader said shows it, else the
      // first one on the first piece, as the order's reference picture.
      const idx = Number(it.photoIndex);
      const photo = idx >= 1 && idx <= photoDataUris.length ? photoDataUris[idx - 1]
        : i === 0 ? photoDataUris[0] : '';

      setOpenItem(fields.length + i);
      append({
        itemCategory: it.itemCategory || '',
        description: it.description || '',
        karat: karat ?? (metal === 'gold' ? '21k' : undefined),
        estimatedWeightG: weight,
        // A slip that showed its sum used the wastage it wrote, or none; a bare weight
        // is priced the way a new piece is.
        wastagePercentage: hasHisaab(it) ? (wastagePercentOf(it) ?? 0) : 10,
        makingCharges: Number(it.makingCharges) > 0 ? Number(it.makingCharges) : 0,
        diamondCharges: 0,
        stoneCharges: Number(it.stoneCharges) > 0 ? Number(it.stoneCharges) : 0,
        sampleImageDataUri: photo ?? '',
        referenceSku: '',
        sampleGiven: false,
        hasDiamonds: false,
        stoneDetails: it.stoneDetails || '',
        diamondDetails: '',
        metalType: metal,
        isCompleted: false,
        hasStones: Number(it.stoneWeightG) > 0 || Number(it.stoneCharges) > 0,
        stoneWeightG: Number(it.stoneWeightG) > 0 ? Number(it.stoneWeightG) : 0,
        karigarId,
        isManualPrice: fixed,
        manualPrice: fixed ? written : 0,
        platingType: '', platingNote: '', nickelFree: false,
        size: it.size || '',
        adminNote: [
          it.note,
          it.weightWasTola ? 'Weight converted from tola on the slip.' : null,
          it.rateWasPerTola ? 'Rate converted from per tola on the slip.' : null,
          it.makingWasPerGram ? 'Making was written per gram and multiplied by the weight.' : null,
          rate > 0 && !rateField && metal !== 'silver' ? `Slip rate ${rate.toLocaleString('en-PK')}/g could not be applied — no ${it.karat != null ? `${it.karat}k` : 'karat'} rate box.` : null,
          Number(it.karat) > 0 && !karat ? `Slip says ${it.karat}k, which the form does not offer.` : null,
          written > 0 && !fixed ? `Slip writes ${written.toLocaleString('en-PK')} for this piece.` : null,
          check.itemsOff.includes(i) ? 'The slip\'s own sum for this piece does not match its written amount — check it.' : null,
          i === 0 && scan.unreadable ? `Unread on the slip: ${scan.unreadable}` : null,
          i === 0 && Number(scan.balanceDue) > 0 ? `Slip says balance ${Number(scan.balanceDue).toLocaleString('en-PK')}.` : null,
          i === 0 && scan.expectedDate ? `Slip says wanted by ${scan.expectedDate}.` : null,
        ].filter(Boolean).join(' ') || '',
      });
    });
  };

  /**
   * Filled in by voice (lib/voice/commands.ts new_order): the order the shop described, read into
   * the same shape a scanned slip is, and laid into the form the same way. Nothing is created
   * until Create is pressed here.
   */
  const voiceTaken = useRef(false);
  const formLoading = isSettingsLoading || isCustomersLoading || isKarigarsLoading;
  useEffect(() => {
    if (!fromVoice || isEditMode || voiceTaken.current || formLoading) return;
    voiceTaken.current = true;
    const d = takeHandoff<OrderDraft & { advanceMethod?: string }>('order');
    if (!d) return;
    applyScan(d, []);
    if (d.advanceMethod && (PAYMENT_TYPES as readonly string[]).includes(d.advanceMethod)) form.setValue('advanceMethod', d.advanceMethod as typeof PAYMENT_TYPES[number]);
    toast({ title: 'Filled in from what you said', description: 'Check each piece and the money, then press Create.' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromVoice, isEditMode, formLoading]);

  // After every hook, never before one: the voice hook above once sat below this return, and the form
  // crashed ("Rendered more hooks than during the previous render") whenever it opened before the
  // shop's data had loaded — a refresh, a link, voice's new order (decisions.md#hooks, found 2026-10-05).
  if (isSettingsLoading || isCustomersLoading || isKarigarsLoading) {
    return (
      <div className="container mx-auto px-4 py-5 md:py-6 max-w-7xl">
        <FormSkeleton fields={8} columns={2} />
      </div>
    );
  }


  const handleAddNewItem = () => {
    setOpenItem(fields.length);
    append({
        itemCategory: '',
        description: '',
        karat: '21k',
        estimatedWeightG: 0,
        wastagePercentage: 10,
        makingCharges: 0,
        diamondCharges: 0,
        stoneCharges: 0,
        sampleImageDataUri: '',
        referenceSku: '',
        sampleGiven: false,
        hasDiamonds: false,
        stoneDetails: '',
        diamondDetails: '',
        // Pre-answered from the store's own default rather than hardcoded, so
        // the silver shop starts on silver and the gold shop on gold.
        //
        // This was deliberately left unset for a while, because defaulting it
        // is what let 188 order items record as silver without anyone noticing
        // — manual pricing means the price never depends on the metal, so a
        // wrong one surfaces nowhere. The dropdown is still required and still
        // has to be changed for a gold piece; it just no longer starts empty.
        metalType: STORE_CONFIG.defaultMetal as MetalType,
        isCompleted: false,
        /**
         * A new piece starts on the shop's own metal at 21k, priced FROM THE RATE with
         * stones counted — because that is what almost every piece here is, and starting
         * on a manual price meant the weight, the karat and the stone charge were all
         * typed and then quietly ignored.
         *
         * Nothing is removed by this. Manual pricing, the other karats and the other
         * metals are all still one control away; this only decides where the form opens.
         */
        hasStones: false,
        stoneWeightG: 0,
        referenceImage: '', printReference: false,
        karigarId: '',
        isManualPrice: false,
        manualPrice: 0,
        platingType: '', platingNote: '', nickelFree: false,
        adminNote: '',
    });
  };

  return (
    <Form {...form}>
      <PageBack fallback="/orders" label="Back to orders" className="mb-2" />
      {!isEditMode && (
        workDraft.id ? (
          <p className="mb-3 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>
              {workDraft.status === 'saving' ? 'Saving to Drafts…'
                : workDraft.status === 'error' ? 'Not saved to Drafts yet — no connection; it will try again.'
                : `Saved in Drafts${workDraft.savedAt ? ` · ${formatDate(new Date(workDraft.savedAt), 'h:mm a')}` : ''}`}
            </span>
            <button type="button" className="font-medium text-foreground/70 underline-offset-2 hover:underline"
              onClick={() => { workDraft.discard(); draftLoaded.current = false; toast({ title: 'Draft discarded', description: 'This order is no longer in Drafts. What is on screen stays until you leave.' }); }}>
              Discard draft
            </button>
          </p>
        ) : (
          <div className="mb-3"><DraftsNote /></div>
        )
      )}
      {/*
        Three cards, placed twice.

        On a phone they stack in the order the counter works: who it is for, what
        they want, what it costs. On a desktop the pieces take the wide column and
        the two smaller cards sit beside them, pricing pinned so the total and the
        Save button stay in view while the list scrolls. That is one DOM order with
        two placements -- grid coordinates on lg, natural flow below it -- rather
        than the same fields rendered twice and kept in step by hand.

        Before this the phone got the desktop's DOM: every piece first, the
        customer's name at the bottom, Save after everything. Backwards for the
        person typing it in.
      */}
      <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="grid grid-cols-1 lg:grid-cols-3 lg:grid-rows-[auto_1fr] gap-5 lg:gap-8 pb-24 lg:pb-0">

        {/* Who, and when. First on a phone. */}
        <Card className="lg:col-start-3 lg:row-start-1">
            <CardHeader className="pb-4">
                <CardTitle className="flex items-center text-base"><User className="mr-2 h-5 w-5"/>Order for</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
                    <PanelSection title="Customer" icon={<User className="h-3.5 w-3.5" />}>
                        <FormField control={form.control} name="takenBy" render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs">Taken by</FormLabel>
                            <FormControl>
                              <TakenByPicker value={field.value} onChange={field.onChange} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                    <FormItem>
                        <FormLabel className="text-xs">Name</FormLabel>
                        <CustomerAutocomplete
                            customers={customers}
                            value={form.watch('customerName') || ''}
                            placeholder="Type customer name..."
                            onSelect={({ name, customerId, phone }) => {
                                form.setValue('customerName', name);
                                form.setValue('customerId', customerId || WALK_IN_CUSTOMER_VALUE);
                                if (phone !== undefined) form.setValue('customerContact', normalizePhoneNumber(phone));
                            }}
                        />
                        <FormMessage />
                    </FormItem>
                    <StoreCreditNotice customerId={creditCustomer} onUse={applyStoreCredit} usedIds={creditsOnBill} className="sm:col-span-2" />
                    <FormField
                        control={form.control}
                        name="customerContact"
                        render={({ field }) => (
                        <FormItem>
                            <FormLabel className="text-xs">Contact</FormLabel>
                            <FormControl>
                            <PhoneField
                                value={field.value || undefined}
                                onChange={v => field.onChange(v || '')}
                                onBlur={field.onBlur}
                                aria-label="Customer contact" />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                        )}
                    />

                    <FormField
                        control={form.control}
                        name="source"
                        render={({ field }) => (
                        <FormItem>
                            <FormLabel className="text-xs">How they found us <span className="text-muted-foreground font-normal">(optional)</span></FormLabel>
                            <Select
                                value={field.value ?? '__none__'}
                                onValueChange={(v) => { if (v === '') return; field.onChange(v === '__none__' ? undefined : v); }}
                            >
                                <FormControl>
                                    <SelectTrigger><SelectValue placeholder="Referral source" /></SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                    <SelectItem value="__none__">— Not specified —</SelectItem>
                                    {CUSTOMER_SOURCES.map((s) => (
                                        <SelectItem key={s} value={s}>{CUSTOMER_SOURCE_LABELS[s]}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <FormMessage />
                        </FormItem>
                        )}
                    />
                    </PanelSection>

                    <PanelSection title="Promised for" icon={<CalendarClock className="h-3.5 w-3.5" />}>
                    <FormField control={form.control} name="promisedDate" render={({ field }) => {
                      const chosen = field.value ? parseISO(field.value) : null;
                      const daysAway = chosen ? differenceInCalendarDays(startOfDay(chosen), startOfDay(new Date())) : null;
                      // Inside a bench week, or already behind. Shown here, at the moment of
                      // choosing, so the counter sees what it is committing the workshop to.
                      const urgent = daysAway !== null && daysAway <= URGENT_WINDOW_DAYS;
                      return (
                       <FormItem>
                            <div className="flex items-center justify-between gap-2">
                              <FormLabel className="text-xs">Date promised to the customer</FormLabel>
                              {urgent && (
                                <span className="inline-flex items-center rounded-sm bg-destructive px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-destructive-foreground leading-none">
                                  Urgent{daysAway !== null && daysAway < 0 ? ' · past' : daysAway === 0 ? ' · today' : ` · ${daysAway}d`}
                                </span>
                              )}
                            </div>
                            {/* The three answers the counter actually gives, as buttons. The
                                lit one is whichever the date currently matches, so choosing
                                by hand and choosing by button read the same. */}
                            <div className="flex gap-1.5">
                              {QUICK_PROMISES.map(d => {
                                const on = field.value === promiseIn(d);
                                return (
                                  <Button key={d} type="button" size="sm" variant={on ? 'default' : 'outline'}
                                    className={cn('h-8 flex-1 tabular-nums', d <= URGENT_WINDOW_DAYS && !on && 'border-destructive/40 text-destructive')}
                                    onClick={() => field.onChange(promiseIn(d))} aria-pressed={on}>
                                    {d}d
                                  </Button>
                                );
                              })}
                            </div>
                            <FormControl><Input type="date" {...field} value={field.value || ''} className="mt-1.5" /></FormControl>
                            <FormDescription className="text-xs">
                              What the piece is chased against. Within {URGENT_WINDOW_DAYS} days is marked urgent.
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                      );
                    }}/>
                    </PanelSection>

                    {/* Where it goes, beside when. Delivery sat in Pricing, which it is not. */}
                    <PanelSection title="Delivery" icon={<Truck className="h-3.5 w-3.5" />}>
                    <DeliveryFields
                      value={delivery}
                      onChange={setDelivery}
                      knownAddresses={knownAddressesFor(
                        selectedCustomerId && selectedCustomerId !== WALK_IN_CUSTOMER_VALUE ? selectedCustomerId : undefined,
                        customers.find(c => c.id === selectedCustomerId)?.address,
                        orders,
                      )}
                    />
                    </PanelSection>
            </CardContent>
        </Card>

        <div className="lg:col-start-1 lg:col-span-2 lg:row-start-1 lg:row-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center">
                <PencilRuler className="mr-3 h-6 w-6 text-primary"/>
                {isEditMode ? `Edit Order ${order?.id}` : 'Create Custom Order'}
              </CardTitle>
              <CardDescription>
                {isEditMode ? 'Update the details for this custom order.' : 'Add one or more pieces to see the price.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
                {/* No ScrollArea here any more. Radix lays its content out as a table
                    so it can scroll sideways, and a table sizes to its content -- the
                    Category select's longest option pushed it to 519px inside a 311px
                    card on a phone, and with only vertical scrolling enabled the
                    viewport simply clipped the rest. Every field on the right edge was
                    cut off. It was also a 60vh scroll box inside a page that scrolls,
                    which on a phone is two scrollbars fighting over one thumb. The list
                    flows now; on a desktop the pricing card is sticky beside it. */}
                <div>
                <div className="space-y-6">
                {/* Each item is a plain panel, not a Card: it already sits
                    inside the form's Card, and card-in-card reads as two
                    competing surfaces. */}
                {fields.map((field, index) => {
                    const it = (formValues.items || [])[index];
                    const open = openItem === index;
                    const rowPrice = it ? priceOfItem(it, {
                      goldRatePerGram18k: formValues.goldRate18k || 0,
                      goldRatePerGram21k: formValues.goldRate21k || 0,
                      goldRatePerGram22k: formValues.goldRate22k || 0,
                      goldRatePerGram24k: formValues.goldRate24k || 0,
                      palladiumRatePerGram: settings.palladiumRatePerGram,
                      platinumRatePerGram: settings.platinumRatePerGram,
                      silverRatePerGram: formValues.silverRate || settings.silverRatePerGram,
                    }) : 0;
                    const spec = [
                      it?.metalType ? describeMetal(it.metalType, it.karat, it.silverWithGold) : null,
                      it?.estimatedWeightG ? `${it.estimatedWeightG}g` : null,
                      it?.size || null,
                    ].filter(Boolean).join(' · ');
                    return (
                    <div key={field.id} className={cn('rounded-lg border bg-muted/30', open && 'ring-1 ring-primary/30')}>
                        {/* Collapsed, an item still says what it is and what it
                            costs — enough to spot the wrong one without opening it. */}
                        <div className="flex items-center gap-2 p-3">
                          <button type="button" onClick={() => setOpenItem(open ? -1 : index)}
                            className="flex items-center gap-3 min-w-0 flex-1 text-left">
                            <ChevronRight className={cn('h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
                            <span className="text-xs font-mono text-muted-foreground flex-shrink-0">#{index + 1}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block font-semibold truncate">
                                {it?.description?.trim() || <span className="text-muted-foreground font-normal">Untitled piece</span>}
                              </span>
                              {spec && <span className="block text-xs text-muted-foreground truncate">{spec}</span>}
                            </span>
                            {rowPrice > 0 && (
                              <span className="text-sm font-semibold tabular-nums flex-shrink-0">
                                PKR {rowPrice.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                              </span>
                            )}
                          </button>
                          {fields.length > 1 && (
                            <Button type="button" variant="ghost" size="icon"
                              className="h-8 w-8 flex-shrink-0 text-muted-foreground hover:text-destructive"
                              onClick={() => remove(index)} aria-label="Remove item">
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                        <div className={cn('space-y-5 px-4 pb-4 animate-in fade-in-0 slide-in-from-top-1 duration-200 ease-enter', !open && 'hidden')}>
                            {/*
                              One order of things, top to bottom: what the piece is, what it
                              costs, what the bench needs, and what it was copied from. Every
                              field that was here is still here under the same name with the
                              same rules; what changed is where it sits and what it is called.

                              It used to split the price across the workshop section -- in rate
                              mode the "Price" heading held one checkbox, then came the karigar
                              and the instructions, and only after those did weight, wastage and
                              making appear, under no heading at all. The Diamonds charge was
                              disabled by a box that sat beneath it. And the price mode was a
                              negated checkbox: ticked meant "not manual".
                            */}

                            {/* ── The piece ─────────────────────────────────────────── */}
                            <FormSection title="The piece" />
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <FormField control={form.control} name={`items.${index}.itemCategory`} render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Category</FormLabel>
                                        <CategoryPicker
                                          categories={staticCategories}
                                          value={field.value || ''}
                                          onChange={field.onChange}
                                          placeholder="Select category"
                                        />
                                        <FormMessage />
                                    </FormItem>
                                )}/>
                                <div className="md:col-span-2">
                                    <FormField control={form.control} name={`items.${index}.description`} render={({ field }) => (
                                        <FormItem><FormLabel>Description</FormLabel><FormControl><DescribeField value={field.value || ''} onChange={field.onChange} category={form.watch(`items.${index}.itemCategory`)} textareaProps={{ placeholder: 'e.g. Ruby & diamond ring', name: field.name, onBlur: field.onBlur }} /></FormControl><FormMessage /></FormItem>
                                    )}/>
                                </div>
                            </div>

                            {/* Metal and karat directly under the name: after what it is, the
                                second thing anyone asks about a piece is what it is made of. */}
                            <div className="grid grid-cols-2 gap-3 md:gap-4">
                                <FormField control={form.control} name={`items.${index}.metalType`} render={({ field }) => {
                                    // A men's ring may be silver with gold: gold set in silver, priced as its gold, the
                                    // silver in its making (owner, 2026-12-01). Stored as gold + silverWithGold.
                                    const withSilver = !!form.watch(`items.${index}.silverWithGold`) && field.value === 'gold';
                                    const offer = withSilver || form.watch(`items.${index}.itemCategory`) === MENS_RING_CATEGORY;
                                    return (
                                    <FormItem><FormLabel>Metal</FormLabel>
                                    <Select value={withSilver ? SILVER_WITH_GOLD : field.value} defaultValue={field.value} onValueChange={v => {
                                        if (!v) return;
                                        const both = v === SILVER_WITH_GOLD;
                                        field.onChange(both ? 'gold' : v);
                                        form.setValue(`items.${index}.silverWithGold`, both || undefined, { shouldDirty: true });
                                    }}>
                                        <FormControl><SelectTrigger><SelectValue placeholder="Choose the metal" /></SelectTrigger></FormControl>
                                        <SelectContent>
                                            {metalTypeValues.map(m => <SelectItem key={m} value={m}>{metalLabel(m)}</SelectItem>)}
                                            {offer && <SelectItem value={SILVER_WITH_GOLD}>Silver with gold</SelectItem>}
                                        </SelectContent>
                                    </Select><FormMessage /></FormItem>
                                    );
                                }}/>
                                {/* Only for a metal that carries a karat, and only that metal's own
                                    karats, so 24k palladium cannot be chosen. */}
                                {metalHasKarat(form.watch(`items.${index}.metalType`)) &&
                                    <FormField control={form.control} name={`items.${index}.karat`} render={({ field }) => (
                                        <FormItem><FormLabel>Karat</FormLabel>
                                        <Select onValueChange={field.onChange} value={field.value}><FormControl><SelectTrigger><SelectValue/></SelectTrigger></FormControl>
                                            <SelectContent>{karatsFor(form.watch(`items.${index}.metalType`)).map(k => <SelectItem key={k} value={k}>{k.toUpperCase()}</SelectItem>)}</SelectContent>
                                        </Select><FormMessage /></FormItem>
                                    )}/>
                                }
                            </div>

                            {form.watch(`items.${index}.metalType`) === 'silver' && (
                              <div className="rounded-md border p-3 space-y-3">
                                <p className="text-sm font-medium">925 sterling silver finish</p>
                                <FormField control={form.control} name={`items.${index}.platingType`} render={({ field }) => (
                                  <FormItem>
                                    <FormLabel className="text-xs">Plating</FormLabel>
                                    <Select value={field.value || '__none__'} onValueChange={v => { if (v === '') return; field.onChange(v === '__none__' ? '' : v); }}>
                                      <FormControl><SelectTrigger><SelectValue placeholder="No plating" /></SelectTrigger></FormControl>
                                      <SelectContent>
                                        <SelectItem value="__none__">No plating</SelectItem>
                                        {PLATING_TYPES.map(pt => <SelectItem key={pt} value={pt}>{pt}</SelectItem>)}
                                      </SelectContent>
                                    </Select>
                                  </FormItem>
                                )}/>
                                {form.watch(`items.${index}.platingType`) === 'Other' && (
                                  <FormField control={form.control} name={`items.${index}.platingNote`} render={({ field }) => (
                                    <FormItem>
                                      <FormLabel className="text-xs">Describe the plating</FormLabel>
                                      <FormControl><Input placeholder="e.g. Rose gold plating" {...field} /></FormControl>
                                    </FormItem>
                                  )}/>
                                )}
                                <FormField control={form.control} name={`items.${index}.nickelFree`} render={({ field }) => (
                                  <FormItem className="flex flex-row items-center space-x-2 space-y-0">
                                    <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                                    <FormLabel className="font-normal text-sm cursor-pointer">Nickel free</FormLabel>
                                  </FormItem>
                                )}/>
                              </div>
                            )}

                            {/* One SizePicker rather than seventy lines of inline Selects: the
                                order form had its own copy of the scale logic, so a ring size
                                here was a 51-row dropdown while the same field elsewhere had
                                already become a searchable grid. */}
                            <FormField control={form.control} name={`items.${index}.size`} render={({ field }) => (
                              <FormItem>
                                <SizePicker
                                  categoryId={form.watch(`items.${index}.itemCategory`)}
                                  value={field.value || ''}
                                  onChange={field.onChange}
                                />
                                <FormMessage />
                              </FormItem>
                            )}/>

                            {/* ── Price ─────────────────────────────────────────────── */}
                            <FormSection title="Price" />
                            {/* Two ways to price a piece, as two buttons rather than one
                                negated checkbox. Same boolean underneath -- isManualPrice --
                                so nothing about how the order is stored changes. */}
                            <FormField control={form.control} name={`items.${index}.isManualPrice`} render={({ field }) => (
                                <FormItem>
                                  <PriceModeToggle fixed={!!field.value} onChange={field.onChange} />
                                </FormItem>
                            )}/>

                            {form.watch(`items.${index}.isManualPrice`) ? (
                                <FormField control={form.control} name={`items.${index}.manualPrice`} render={({ field }) => (
                                    <FormItem><FormLabel>Price (PKR)</FormLabel><FormControl><AmountInput maxDecimals={0} zeroAsEmpty placeholder="The agreed total for this piece" {...field} /></FormControl><FormMessage /></FormItem>
                                )}/>
                            ) : (
                                <>
                                {/* Weight and wastage together: the two numbers the metal price is
                                    made from. Wastage does not apply to silver. */}
                                <div className="grid grid-cols-2 gap-3 md:gap-4">
                                    <FormField control={form.control} name={`items.${index}.estimatedWeightG`} render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>Weight (g)</FormLabel>
                                            <FormControl><AmountInput zeroAsEmpty {...field} /></FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}/>
                                    {form.watch(`items.${index}.metalType`) !== 'silver' && (
                                        <FormField control={form.control} name={`items.${index}.wastagePercentage`} render={({ field }) => (
                                            <FormItem><FormLabel>Wastage (%)</FormLabel><FormControl><WastageChips value={field.value} onChange={field.onChange} /></FormControl><FormMessage /></FormItem>
                                        )}/>
                                    )}
                                </div>
                                <div className="grid grid-cols-2 gap-3 md:gap-4">
                                    <FormField control={form.control} name={`items.${index}.makingCharges`} render={({ field }) => (
                                        <FormItem><FormLabel>{makingName({ silverWithGold: form.watch(`items.${index}.silverWithGold`), metalType: form.watch(`items.${index}.metalType`), makingLabel: form.watch(`items.${index}.makingLabel`) })} (PKR)</FormLabel><FormControl><AmountInput maxDecimals={0} zeroAsEmpty {...field} /></FormControl><FormMessage /></FormItem>
                                    )}/>
                                    <FormField control={form.control} name={`items.${index}.stoneCharges`} render={({ field }) => (
                                        <FormItem><FormLabel>Stones (PKR)</FormLabel><FormControl><AmountInput maxDecimals={0} zeroAsEmpty {...field} /></FormControl><FormMessage /></FormItem>
                                    )}/>
                                </div>

                                {/* The box comes first and the fields it opens come under it. The
                                    Diamonds charge used to sit disabled ABOVE the box that enabled
                                    it, so the first thing you met was a field you could not type in. */}
                                <FormField control={form.control} name={`items.${index}.hasDiamonds`} render={({ field }) => (
                                    <FormItem className="flex flex-row items-center space-x-2 space-y-0">
                                      <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                                      <FormLabel className="font-normal text-sm cursor-pointer">Has diamonds</FormLabel>
                                    </FormItem>
                                )}/>
                                {form.watch(`items.${index}.hasDiamonds`) && (
                                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4 pl-6 border-l-2 border-muted">
                                    <FormField control={form.control} name={`items.${index}.diamondCharges`} render={({ field }) => (
                                        <FormItem><FormLabel>Diamonds (PKR)</FormLabel><FormControl><AmountInput maxDecimals={0} zeroAsEmpty {...field} /></FormControl><FormMessage /></FormItem>
                                    )}/>
                                    <div className="md:col-span-2">
                                      <FormField control={form.control} name={`items.${index}.diamondDetails`} render={({ field }) => (
                                         <FormItem><FormLabel>Diamond details</FormLabel><FormControl><Textarea rows={2} placeholder="e.g. Centre 1ct VVS1, sides 12 × 0.05ct VS2" {...field} /></FormControl><FormMessage /></FormItem>
                                      )}/>
                                    </div>
                                  </div>
                                )}

                                <FormField control={form.control} name={`items.${index}.hasStones`} render={({ field }) => (
                                    <FormItem className="flex flex-row items-center justify-between space-y-0">
                                      <FormLabel className="font-normal text-sm cursor-pointer">Add stone details</FormLabel>
                                      <FormControl><Switch checked={!!field.value} onCheckedChange={field.onChange} /></FormControl>
                                    </FormItem>
                                )}/>
                                {form.watch(`items.${index}.hasStones`) && (
                                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4 pl-6 border-l-2 border-muted">
                                    <FormField control={form.control} name={`items.${index}.stoneWeightG`} render={({ field }) => (
                                        <FormItem><FormLabel>Stone weight (g)</FormLabel><FormControl><AmountInput zeroAsEmpty placeholder="e.g. 0.5" {...field} /></FormControl><FormMessage /></FormItem>
                                    )}/>
                                    <div className="md:col-span-2">
                                      <FormField control={form.control} name={`items.${index}.stoneDetails`} render={({ field }) => (
                                         <FormItem><FormLabel>Stone details</FormLabel><FormControl><Textarea rows={2} placeholder="e.g. 1 × ruby 2ct, 4 × sapphire 0.5ct" {...field} /></FormControl><FormMessage /></FormItem>
                                      )}/>
                                    </div>
                                  </div>
                                )}
                                </>
                            )}

                            {/* ── For the workshop ──────────────────────────────────── */}
                            <FormSection title="For the workshop" />
                            <FormField control={form.control} name={`items.${index}.adminNote`} render={({ field }) => (
                               <FormItem className="rounded-md border border-warning/40 bg-warning/10 p-3">
                                  <FormLabel className="flex items-center text-warning"><Lock className="mr-2 h-4 w-4"/>Instructions for the karigar</FormLabel>
                                  <FormControl><Textarea placeholder="Stones, plating, sizing, or other specifications" {...field} rows={2} /></FormControl>
                                  <FormDescription className="text-warning">Never printed on a customer estimate or invoice.</FormDescription>
                                  <FormMessage />
                               </FormItem>
                            )}/>
                            <FormField control={form.control} name={`items.${index}.karigarId`} render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Karigar</FormLabel>
                                  <KarigarPicker
                                    value={field.value || ''}
                                    onChange={field.onChange}
                                    clearLabel="No karigar yet"
                                    aria-label="Assign to karigar"
                                  />
                                  <FormMessage />
                                </FormItem>
                            )}/>
                            {/* Completion is a workshop fact, so it lives here and not among the
                                references it used to sit under. Edit mode only, as before. */}
                            {isEditMode && <FormField control={form.control} name={`items.${index}.isCompleted`} render={({ field }) => (
                                <FormItem className="flex flex-row items-center space-x-2 space-y-0">
                                  <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                                  <FormLabel className="font-normal text-sm cursor-pointer">Piece is finished</FormLabel>
                                </FormItem>
                            )}/>}

                            {/* ── References ────────────────────────────────────────── */}
                            <FormSection title="References" hint="optional" />
                            <div>
                                <FormLabel>Reference pictures</FormLabel>
                                <ItemSamplesField form={form} index={index} />
                            </div>
                            <ReferencePicker
                              category={form.watch(`items.${index}.itemCategory`)}
                              referenceImage={form.watch(`items.${index}.referenceImage`)}
                              printReference={form.watch(`items.${index}.printReference`)}
                              onChange={n => { form.setValue(`items.${index}.referenceImage`, n.referenceImage, { shouldDirty: true }); form.setValue(`items.${index}.printReference`, n.printReference, { shouldDirty: true }); }}
                            />
                            <FormField control={form.control} name={`items.${index}.referenceSku`} render={({ field }) => (
                               <FormItem><FormLabel>Reference SKU</FormLabel><FormControl><Input placeholder="e.g. RIN-123456" {...field} /></FormControl><FormMessage /></FormItem>
                            )}/>
                            <FormField control={form.control} name={`items.${index}.sampleGiven`} render={({ field }) => (
                                <FormItem className="flex flex-row items-center space-x-2 space-y-0">
                                  <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                                  <FormLabel className="font-normal text-sm cursor-pointer">Customer provided a physical sample</FormLabel>
                                </FormItem>
                            )}/>
                        </div>
                    </div>
                    );
                })}
                </div>
                </div>
            </CardContent>
            <CardFooter className="flex gap-2 flex-wrap">
                 <Button type="button" onClick={handleAddNewItem}>
                    <PlusCircle className="mr-2 h-4 w-4"/> Add piece
                </Button>
                <ProductSearchDialog onAddProduct={handleAddInventoryProduct} />
                <Button type="button" variant="outline" onClick={() => setScannerOpen(true)}>
                    <ScanLine className="mr-2 h-4 w-4"/> Scan a parchi
                </Button>
                <OrderScanner open={scannerOpen} onOpenChange={setScannerOpen} onAccept={applyScan} />
                <span className="text-xs text-muted-foreground ml-auto self-center">
                  {fields.length} piece{fields.length === 1 ? '' : 's'} on this order
                </span>
            </CardFooter>
          </Card>
        </div>
        
        {/* What it costs. Last on a phone; pinned beside the list on a desktop. */}
        <div className="lg:col-start-3 lg:row-start-2 lg:sticky lg:top-[4.5rem] lg:self-start lg:max-h-[calc(100dvh-5.5rem)] lg:overflow-y-auto">
            <Card id="order-rates">
                <CardHeader className="pb-4">
                    <CardTitle className="flex items-center text-base"><List className="mr-2 h-5 w-5"/>Pricing</CardTitle>
                </CardHeader>
                <CardContent className="space-y-5">
                    {(() => {
                      // Only the rates this order actually uses. Every karat of gold and
                      // both palladium grades used to show regardless -- six boxes for a
                      // 21k ring -- and a box that is on screen looks like a box that must
                      // be checked. The list follows the pieces: add an 18k item and the
                      // 18k rate appears; remove it and it goes.
                      const items = (formValues.items || []) as Array<{ metalType?: string; karat?: string }>;
                      const goldKarats = new Set(items.filter(i => i.metalType === 'gold').map(i => i.karat).filter(Boolean));
                      const pdKarats = new Set(items.filter(i => i.metalType === 'palladium').map(i => i.karat).filter(Boolean));
                      const hasPalladium = items.some(i => i.metalType === 'palladium');
                      const hasSilver = items.some(i => i.metalType === 'silver');
                      if (goldKarats.size === 0 && !hasPalladium && !hasSilver) return null;
                      const gold = ([['24k','goldRate24k'],['22k','goldRate22k'],['21k','goldRate21k'],['18k','goldRate18k']] as const).filter(([k]) => goldKarats.has(k));
                      const pd = ([['18k','palladiumRate18k'],['12k','palladiumRate12k']] as const).filter(([k]) => pdKarats.size === 0 || pdKarats.has(k));
                      return (
                    <PanelSection title="Metal rates (PKR / gram)" icon={<DollarSign className="h-3.5 w-3.5" />}>
                        {gold.length > 0 && (
                          <div className={cn('grid gap-x-4 gap-y-2 p-3 border rounded-md', gold.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
                            {gold.map(([k, name]) => (
                              <FormField key={name} control={form.control} name={name} render={({ field }) => (<FormItem><FormLabel className="text-xs">Gold {k}</FormLabel><FormControl><AmountInput {...field} /></FormControl><FormMessage /></FormItem>)}/>
                            ))}
                          </div>
                        )}
                        {hasPalladium && (
                          <div className={cn('grid gap-x-4 gap-y-2 p-3 border rounded-md', gold.length > 0 && 'mt-2', pd.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
                            {pd.map(([k, name]) => (
                              <FormField key={name} control={form.control} name={name} render={({ field }) => (<FormItem><FormLabel className="text-xs">Palladium {k}</FormLabel><FormControl><AmountInput {...field} /></FormControl><FormMessage /></FormItem>)}/>
                            ))}
                          </div>
                        )}
                        {hasSilver && (
                          <div className={cn('grid grid-cols-1 gap-x-4 gap-y-2 p-3 border rounded-md', (gold.length > 0 || hasPalladium) && 'mt-2')}>
                            {/* Silver's rate is all-in: it holds the making and the wastage, so only the number changes. */}
                            <FormField control={form.control} name="silverRate" render={({ field }) => (<FormItem><FormLabel className="text-xs">Silver (all-in)</FormLabel><FormControl><AmountInput {...field} /></FormControl><FormMessage /></FormItem>)}/>
                          </div>
                        )}
                        <FormDescription className="text-xs">
                          Applies to every piece on this order.{hasSilver && ' Silver\u2019s rate already holds its making and wastage.'}{hasPalladium && ' A palladium rate left at zero falls back to the shop\u2019s flat palladium rate.'}
                        </FormDescription>

                        {/* The rates still price the order; this only decides whether the
                            paper says what they were. Some customers are quoted a piece and
                            not a gold price, and a rate line on the slip reopens a
                            conversation the counter has already closed. */}
                        <FormField control={form.control} name="hideRates" render={({ field }) => (
                            <FormItem className="mt-3 flex items-center justify-between gap-3 rounded-md border px-3 py-2">
                                <div className="space-y-0.5">
                                    <FormLabel className="text-xs font-medium cursor-pointer">Leave rates off the printed bill</FormLabel>
                                    <FormDescription className="text-2xs">Prices stay the same. The slip and the invoice just won&apos;t show the per-gram rate.</FormDescription>
                                </div>
                                <FormControl>
                                    <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Leave rates off the printed bill" />
                                </FormControl>
                            </FormItem>
                        )}/>
                    </PanelSection>
                      );
                    })()}

                    <PanelSection title="Payment" icon={<TicketPercent className="h-3.5 w-3.5" />}>
                    <FormField control={form.control} name="discountAmount" render={({ field }) => (
                       <FormItem>
                            <FormLabel className="text-xs">Discount (PKR)</FormLabel>
                            <FormControl><AmountInput maxDecimals={0} {...field} placeholder="0" /></FormControl>
                            <RoundOffChips className="pt-1"
                              payable={liveEstimate.subtotal - rupees(formValues.advanceInExchangeValue)}
                              discount={liveEstimate.discount}
                              onDiscountChange={(n) => form.setValue('discountAmount', n, { shouldDirty: true })} />
                            <FormDescription className="text-xs">
                              Carried onto the invoice when this order is finalised.
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}/>

                    <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                    <FormField control={form.control} name="advancePayment" render={({ field }) => (
                       <FormItem>
                            <FormLabel className="text-xs">Advance paid</FormLabel>
                            <FormControl><AmountInput maxDecimals={0} {...field} /></FormControl><FormMessage />
                        </FormItem>
                    )}/>
                    <FormField control={form.control} name="advanceMethod" render={({ field }) => (
                       <FormItem>
                            <FormLabel className="text-xs">Paid by</FormLabel>
                            <Select value={field.value ?? ''} onValueChange={field.onChange}>
                              <FormControl><SelectTrigger className="w-36" aria-label="Advance paid by"><SelectValue placeholder="Not recorded" /></SelectTrigger></FormControl>
                              <SelectContent>{PAYMENT_TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                            </Select>
                            <FormMessage />
                        </FormItem>
                    )}/>
                    </div>
                    
                    <div className="p-3 border rounded-md bg-muted/30">
                        <p className="text-xs font-medium mb-2">Exchange / trade-in</p>
                        <ExchangeRows rows={formValues.exchangeRows?.length ? formValues.exchangeRows : [blankExchangeRow()]} onChange={setExchangeRows} />
                    </div>
                    </PanelSection>

                    {/* The arithmetic, laid out as a running deduction: what the
                        pieces come to, what comes off, and what is left. Each
                        line names where its figure was entered. */}
                    <div className="rounded-lg border bg-muted/40 overflow-hidden">
                        <dl className="divide-y text-sm">
                            <div className="flex justify-between items-baseline gap-3 px-3 py-2">
                                <dt className="text-muted-foreground">
                                    Items
                                    <span className="block text-2xs">{(formValues.items || []).length} piece{(formValues.items || []).length === 1 ? '' : 's'}</span>
                                </dt>
                                <dd className="font-medium tabular-nums">{money(liveEstimate.subtotal)}</dd>
                            </div>

                            {liveEstimate.discount > 0 && (
                              <div className="flex justify-between items-baseline gap-3 px-3 py-2">
                                <dt className="text-muted-foreground">Discount</dt>
                                <dd className="font-medium tabular-nums text-destructive">− {money(liveEstimate.discount)}</dd>
                              </div>
                            )}

                            {(Number(formValues.advancePayment) || 0) > 0 && (
                              <div className="flex justify-between items-baseline gap-3 px-3 py-2">
                                <dt className="text-muted-foreground">Advance paid</dt>
                                <dd className="font-medium tabular-nums text-destructive">− {money(Number(formValues.advancePayment) || 0)}</dd>
                              </div>
                            )}

                            {(Number(formValues.advanceInExchangeValue) || 0) > 0 && (
                              <div className="flex justify-between items-baseline gap-3 px-3 py-2">
                                <dt className="text-muted-foreground">
                                    Taken in exchange
                                    {formValues.advanceInExchangeDescription && (
                                      <span className="block text-2xs truncate max-w-[11rem]">{formValues.advanceInExchangeDescription}</span>
                                    )}
                                </dt>
                                <dd className="font-medium tabular-nums text-destructive">− {money(Number(formValues.advanceInExchangeValue) || 0)}</dd>
                              </div>
                            )}
                        </dl>

                        <div className="flex justify-between items-baseline gap-3 px-3 py-3 bg-primary/5 border-t">
                            <span className="font-semibold">Balance due</span>
                            <span className="text-xl font-bold text-primary tabular-nums">{money(liveEstimate.grandTotal)}</span>
                        </div>
                    </div>
                    {/* The shop's margin on this order (lib/margin.ts): the 24k rate now, and what it
                        comes to — blurred until tapped, never on the slip or the invoice. */}
                    {SHOP_MARGIN_ON && (
                      <div className="mt-3 space-y-2">
                        <FormField control={form.control} name="costRate24k" render={({ field }) => (
                          <CostRateField id="order-cost-rate-24k" value={field.value} onChange={v => field.onChange(v ?? 0)} sheetRate24k={settings.goldRatePerGram24k} />
                        )}/>
                        <MarginFigure margin={liveEstimate.margin} />
                      </div>
                    )}
                </CardContent>
                <CardFooter className="flex-col gap-2">
                    <Button type="button" variant="outline" onClick={() => router.back()} className="w-full">
                        <Ban className="mr-2 h-4 w-4" /> Cancel
                    </Button>
                    <Button type="submit" size="lg" className="w-full" disabled={form.formState.isSubmitting} aria-label="Save">
                        {form.formState.isSubmitting ? <Loader2 className="mr-2 h-5 w-5 animate-spin"/> : <Save className="mr-2 h-5 w-5" />}
                         {form.formState.isSubmitting ? "Saving..." : (isEditMode ? 'Save Changes' : 'Save Order')}
                    </Button>
                </CardFooter>
            </Card>
        </div>

        {/* On a phone the Save button was the last thing on a long page. This keeps it
            under the thumb with the running total beside it. Inside the <form>, so it
            submits the same way; fixed, so it does not scroll away. Right padding leaves
            the voice button its corner. */}
        <div className="glass-bar lg:hidden fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 px-4 py-2.5 pr-20 pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                    <p className="text-2xs uppercase tracking-wide text-muted-foreground leading-none">Total</p>
                    <p className="text-base font-semibold tabular-nums truncate">
                        PKR {liveEstimate.grandTotal.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </p>
                </div>
                <Button type="submit" size="lg" className="shrink-0" disabled={form.formState.isSubmitting} aria-label="Save">
                    {form.formState.isSubmitting ? <Loader2 className="mr-2 h-5 w-5 animate-spin"/> : <Save className="mr-2 h-5 w-5" />}
                    {form.formState.isSubmitting ? 'Saving…' : (isEditMode ? 'Save' : 'Create')}
                </Button>
            </div>
        </div>
      </form>
      {/* Save a size to the customer's profile? (lib/customer-sizes.ts) — portalled, so its buttons never submit the order. */}
      <AlertDialog open={!!sizeAsk} onOpenChange={open => { if (!open) closeSizeAsk(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save to {sizeAskShown?.name || 'the customer'}&apos;s profile?</AlertDialogTitle>
            <AlertDialogDescription>So the size is there next time, on any order or sale for them.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            {sizeAskShown?.rows.map(r => (
              <label key={r.field} className="flex items-center gap-3 rounded-md border p-3 text-sm cursor-pointer">
                <Checkbox
                  checked={sizeAskShown.chosen.has(r.field)}
                  onCheckedChange={c => setSizeAsk(a => a && ({ ...a, chosen: new Set(c ? [...a.chosen, r.field] : [...a.chosen].filter(f => f !== r.field)) }))}
                />
                <span className="flex-1">
                  <span className="font-medium">{PROFILE_SIZE_LABEL[r.field]}: {r.value}</span>
                  <span className="block text-xs text-muted-foreground">{r.current ? `The profile says ${r.current} — this replaces it.` : 'Not in the profile yet.'}</span>
                </span>
              </label>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => closeSizeAsk(false)}>Not now</AlertDialogCancel>
            <AlertDialogAction onClick={() => closeSizeAsk(true)} disabled={!sizeAskShown?.chosen.size}>Save to profile</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Form>
  );
};

/**
 * The piece's reference pictures (up to 8). The first stays in the legacy fields (`sampleImageDataUri` /
 * `samplePhotoId` / `samplePhotoHash`) and the rest in `extraPhotos`, so older readers still see the first
 * (lib/order-photos.ts); a new picture is moved out of the order on save, in the same commit.
 */
function ItemSamplesField({ form, index }: { form: UseFormReturn<OrderFormData>; index: number }) {
  const first = form.watch(`items.${index}.sampleImageDataUri`);
  const firstId = form.watch(`items.${index}.samplePhotoId`);
  const firstHash = form.watch(`items.${index}.samplePhotoHash`);
  const extras = form.watch(`items.${index}.extraPhotos`);
  const photos: PhotoEntry[] = [
    ...(first || firstId ? [{ dataUri: first || undefined, id: firstId, hash: firstHash }] : []),
    ...(extras ?? []),
  ];
  const opts = { shouldValidate: true, shouldDirty: true };
  return (
    <SampleImagesInput photos={photos} onChange={(list) => {
      const [head, ...rest] = list;
      form.setValue(`items.${index}.sampleImageDataUri`, head?.dataUri ?? '', opts);
      form.setValue(`items.${index}.samplePhotoId`, head?.dataUri ? undefined : head?.id, opts);
      form.setValue(`items.${index}.samplePhotoHash`, head?.dataUri ? undefined : head?.hash, opts);
      form.setValue(`items.${index}.extraPhotos`, rest.map(e => (e.dataUri ? { dataUri: e.dataUri } : { id: e.id, hash: e.hash }))  /* [] clears: absent means "keep" */, opts);
    }} />
  );
}
