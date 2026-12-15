

"use client";

import { isSale } from '@/lib/analytics/sale-value';
import { StoreCreditNotice } from '@/components/customer/store-credit-notice';
import { useSeesMoney } from '@/lib/use-sees-money';
import { orderFullAmount } from '@/lib/order-payment';
import React, { useEffect, useState } from 'react';
import { DetailSkeleton } from '@/components/shared/skeletons';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAppStore, Customer, Invoice, Order } from '@/lib/store';
import { useIsStoreHydrated } from '@/hooks/use-store';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Monogram, Pill, HeroAmount, LedgerSection, EmptyState, type Tone } from '@/components/ledger';
import { CustomerContact } from '@/components/customer/contact-actions';
import { owedToYou } from '@/lib/owed';
import { GiveBackCredit, creditHeld } from '@/components/invoice/give-back-credit';
import { Edit3, Trash2, Phone, Mail, MapPin, BookUser, ClipboardList, FileText, Ruler, Cake, CalendarHeart, Heart, StickyNote } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { format, parseISO } from 'date-fns';
import { ORDER } from '@/lib/machines';
import { PageBack } from '@/components/shared/page-back';
import { deleteErrorText } from '@/lib/delete-code';
import { invoiceSaleValue } from '@/lib/analytics/sale-value';
import { useShallow } from 'zustand/react/shallow';
import { formatDate } from '@/lib/safe-date';

/** An order's stage in its one tone (a.2); owed is amber, never red. */
const STATUS_TONE: Record<Order['status'], Tone> = ORDER.tones;

const DetailItem: React.FC<{ label: string; value: string | undefined; icon?: React.ReactNode }> = ({ label, value, icon }) => (
  <div className="flex items-start gap-3 py-3">
    {icon && <span className="mt-0.5 text-muted-foreground">{icon}</span>}
    <div className="min-w-0">
      <p className="text-ios-foot text-muted-foreground">{label}</p>
      <p className="break-words text-ios-sub font-medium text-foreground">{value || '-'}</p>
    </div>
  </div>
);

export default function CustomerDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { toast } = useToast();
  const customerId = params.id as string;

  const isHydrated = useIsStoreHydrated();
  // Staff see the customer and their documents, never what they spent or owe (docs/decisions.md#staff-see-no-money).
  const seesMoney = useSeesMoney();
  const { customer, allInvoices, allOrders, hisaabEntries, deleteCustomerAction, loadCustomers, loadGeneratedInvoices, loadOrders, loadHisaab } = useAppStore(useShallow(state => ({
    customer: state.customers.find(c => c.id === customerId),
    allInvoices: state.generatedInvoices,
    allOrders: state.orders,
    hisaabEntries: state.hisaabEntries,
    loadHisaab: state.loadHisaab,
    deleteCustomerAction: state.deleteCustomer,
    loadCustomers: state.loadCustomers,
    loadGeneratedInvoices: state.loadGeneratedInvoices,
    loadOrders: state.loadOrders,
  })));

  const [customerInvoices, setCustomerInvoices] = useState<Invoice[]>([]);
  const [customerOrders, setCustomerOrders] = useState<Order[]>([]);

  useEffect(() => {
    if (isHydrated) {
      loadCustomers();
      loadGeneratedInvoices();
      loadOrders();
      loadHisaab();
    }
  }, [isHydrated, loadCustomers, loadGeneratedInvoices, loadOrders, loadHisaab]);


  useEffect(() => {
    if (isHydrated && customerId) {
      if (allInvoices.length > 0) {
        const filteredInvoices = allInvoices.filter(invoice => invoice.customerId === customerId);
        setCustomerInvoices(filteredInvoices);
      }
      if (allOrders.length > 0) {
        const filteredOrders = allOrders.filter(order => order.customerId === customerId);
        setCustomerOrders(filteredOrders.sort((a,b) => parseISO(b.createdAt).getTime() - parseISO(a.createdAt).getTime()));
      }
    }
  }, [isHydrated, customerId, allInvoices, allOrders]);



  const handleDeleteCustomer = async () => {
    try {
      await deleteCustomerAction(customerId);
      toast({ title: "Customer Deleted", description: `Customer ${customer?.name} has been deleted.` });
      router.push('/customers');
    } catch (err) {
      console.error('Failed to delete customer:', err);
      toast({ title: "Delete Failed", description: deleteErrorText(err, "Could not delete the customer. Please try again."), variant: "destructive" });
    }
  };

  if (!isHydrated) {
    return (
      <div className="container mx-auto px-4 py-5 md:py-6 max-w-7xl">
        <DetailSkeleton sections={2} />
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="container mx-auto py-8 px-4 flex flex-col items-center justify-center min-h-[calc(100vh-10rem)] text-center">
        <h2 className="text-2xl font-semibold">Customer not found</h2>
        <Link href="/customers" passHref>
          <Button variant="link" className="mt-4">Go back to customers</Button>
        </Link>
      </div>
    );
  }

  /* One line rather than four empty rows — most customers have one size on file, not all four. */
  const sizes = [
    customer.ringSize && `Ring ${customer.ringSize}`,
    customer.bangleSize && `Bangle ${customer.bangleSize}`,
    customer.braceletSize && `Bracelet ${customer.braceletSize}`,
    customer.chainLength && `Chain ${customer.chainLength}`,
  ].filter(Boolean) as string[];

  // What they owe is the ERP's one figure (lib/owed.ts, as "Owed to you" and the customer list read it):
  // their invoices plus their hand-written hisaab balance. Else what they have bought.
  const owedNow = owedToYou(allInvoices, id => (id === customerId ? customer.name : undefined), Array.isArray(hisaabEntries) ? hisaabEntries : [])
    .byKey.get(customerId)?.amount ?? 0;
  // Credit they have paid ahead on invoices (lib/invoice-credit.ts): the owner can hand it back.
  const creditInvoices = customerInvoices.map(i => ({ inv: i, credit: creditHeld(i) })).filter(c => c.credit > 0);
  const bought = customerInvoices.reduce((n, i) => n + (isSale(i) ? invoiceSaleValue(i) : 0), 0);

  const invoiceRows = customerInvoices.map(invoice => (
    <Link key={invoice.id} href={`/invoices/${invoice.id}`} className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-ios-sub font-semibold">{invoice.id}</p>
        <p className="text-ios-cap text-muted-foreground">{new Date(invoice.createdAt).toLocaleDateString()}</p>
      </div>
      {seesMoney && <span className="font-serif text-ios-title3 font-semibold tabular-nums">PKR {invoiceSaleValue(invoice).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>}
    </Link>
  ));
  const orderRows = customerOrders.map(order => (
    <Link key={order.id} href={`/orders/${order.id}`} className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-ios-sub font-semibold">{order.id}</p>
        <p className="text-ios-cap text-muted-foreground">{formatDate(order.createdAt, 'PP')}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {seesMoney && <span className="font-serif text-ios-title3 font-semibold tabular-nums">PKR {orderFullAmount(order).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>}
        <Pill tone={STATUS_TONE[order.status] ?? 'quiet'}>{order.status}</Pill>
      </div>
    </Link>
  ));

  return (
    <div className="container mx-auto px-4 py-5 md:py-6 space-y-4">
      <PageBack fallback="/customers" label="Back to customers" />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 lg:gap-6">
        <div className="lg:col-span-1 space-y-4">
          <Card className="glass-card">
            <CardHeader className="space-y-4">
              <div className="flex items-center gap-3">
                <Monogram name={customer.name} size={56} />
                <div className="min-w-0">
                  <h1 className="break-words text-ios-title2 font-semibold">{customer.name}</h1>
                  <p className="truncate font-mono text-ios-cap text-muted-foreground">Customer ID: {customer.id}</p>
                </div>
              </div>
              {seesMoney && (owedNow > 0 || bought > 0) && (
                <div>
                  <p className="text-ios-foot text-muted-foreground">{owedNow > 0 ? 'Owes you' : 'Lifetime sales'}</p>
                  <HeroAmount amount={owedNow > 0 ? owedNow : bought} lac={owedNow <= 0} tone={owedNow > 0 ? 'owed' : undefined} />
                </div>
              )}
              {seesMoney && creditInvoices.length > 0 && (
                <div className="space-y-2">
                  <p className="text-ios-foot text-muted-foreground">Credit to you</p>
                  {creditInvoices.map(({ inv, credit }) => (
                    <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2">
                      <Link href={`/invoices/${inv.id}`} className="text-ios-sub font-semibold hover:underline">{inv.id}</Link>
                      <GiveBackCredit invoiceId={inv.id} customerName={customer.name} credit={credit} size="sm" />
                    </div>
                  ))}
                </div>
              )}
              {/* The one Contact row (components/customer/contact-actions.tsx); "Add phone" when there is none. */}
              <CustomerContact phone={customer.phone || customer.altPhone} customerId={customer.id} customerName={customer.name} className="max-w-sm" />
              {/* Store credit held for them, with the rate they were promised (lib/store-credit.ts). */}
              <StoreCreditNotice customerId={customer.id} className="max-w-xl" />
            </CardHeader>
            <CardContent className="divide-y divide-separator py-0">
              <DetailItem label="Phone" value={customer.phone} icon={<Phone className="w-4 h-4" />} />
              <DetailItem label="Email" value={customer.email} icon={<Mail className="w-4 h-4" />} />
              <DetailItem label="Address" value={[customer.address, customer.city, customer.country].filter(Boolean).join(', ')} icon={<MapPin className="w-4 h-4" />} />
              {customer.altPhone && <DetailItem label="Second number" value={customer.altPhone} icon={<Phone className="w-4 h-4" />} />}
              {sizes.length > 0 && <DetailItem label="Sizes" value={sizes.join(' · ')} icon={<Ruler className="w-4 h-4" />} />}
              {customer.birthday && <DetailItem label="Birthday" value={customer.birthday} icon={<Cake className="w-4 h-4" />} />}
              {customer.anniversary && <DetailItem label="Anniversary" value={customer.anniversary} icon={<CalendarHeart className="w-4 h-4" />} />}
              {customer.preference && <DetailItem label="Prefers" value={customer.preference} icon={<Heart className="w-4 h-4" />} />}
              {customer.notes && <DetailItem label="Notes" value={customer.notes} icon={<StickyNote className="w-4 h-4" />} />}
            </CardContent>
            <CardFooter className="flex-col gap-2 pt-4">
               {seesMoney && <Button asChild className="w-full">
                <Link href={`/hisaab/${customer.id}?type=customer`}>
                  <BookUser className="mr-2 h-4 w-4" /> View Hisaab
                </Link>
              </Button>}
              <div className="flex space-x-2 w-full">
                <Button asChild variant="outline" className="w-full">
                    <Link href={`/customers/${customerId}/edit`}>
                    <Edit3 className="mr-2 h-4 w-4" /> Edit
                    </Link>
                </Button>
                <AlertDialog>
                    <AlertDialogTrigger asChild>
                    <Button variant="outline" className="w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"><Trash2 className="mr-2 h-4 w-4" /> Remove</Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                    <AlertDialogHeader><AlertDialogTitle>Remove {customer.name}?</AlertDialogTitle><AlertDialogDescription>This hides them from the book. Their hisaab, orders and invoices stay exactly where they are, and Settings &rarr; Recently removed puts them back.</AlertDialogDescription></AlertDialogHeader>
                    <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDeleteCustomer}>Delete</AlertDialogAction></AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
              </div>
            </CardFooter>
          </Card>

        </div>

        <div className="lg:col-span-2 space-y-5">
          {/* Below lg the app's rows; at lg the tables the counter works in. */}
          <div className="lg:hidden space-y-5">
            {customerInvoices.length > 0
              ? <LedgerSection title="Ready Sales History" count={customerInvoices.length}>{invoiceRows}</LedgerSection>
              : <EmptyState className="rounded-card bg-card" icon={<FileText />} title="No sales yet" description="No sales history found for this customer." />}
            {customerOrders.length > 0
              ? <LedgerSection title="Custom Order History" count={customerOrders.length}>{orderRows}</LedgerSection>
              : <EmptyState className="rounded-card bg-card" icon={<ClipboardList />} title="No custom orders" description="No custom orders found for this customer." />}
          </div>

          <Card className="hidden lg:block">
            <CardHeader>
              <h2 className="flex items-center font-serif text-ios-title3 font-semibold"><FileText className="mr-2 h-5 w-5 text-primary" /> Ready Sales History</h2>
              <p className="text-ios-sub text-muted-foreground">Past invoices for {customer.name}.</p>
            </CardHeader>
            <CardContent>
              {customerInvoices.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice ID</TableHead>
                      <TableHead>Date</TableHead>
                      {seesMoney && <TableHead className="text-right">Total (PKR)</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customerInvoices.map((invoice) => (
                      <TableRow key={invoice.id} className="cursor-pointer" onClick={() => router.push(`/invoices/${invoice.id}`)}>
                        <TableCell className="font-medium text-foreground hover:underline">
                          <Link href={`/invoices/${invoice.id}`} onClick={e => e.stopPropagation()}>{invoice.id}</Link>
                        </TableCell>
                        <TableCell>{new Date(invoice.createdAt).toLocaleDateString()}</TableCell>
                        {seesMoney && <TableCell className="text-right tabular-nums">{invoiceSaleValue(invoice).toLocaleString()}</TableCell>}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-muted-foreground text-center py-4">No sales history found for this customer.</p>
              )}
            </CardContent>
          </Card>

          <Card className="hidden lg:block">
            <CardHeader>
              <h2 className="flex items-center font-serif text-ios-title3 font-semibold"><ClipboardList className="mr-2 h-5 w-5 text-primary" /> Custom Order History</h2>
              <p className="text-ios-sub text-muted-foreground">Past custom orders placed by {customer.name}.</p>
            </CardHeader>
            <CardContent>
              {customerOrders.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Order ID</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Status</TableHead>
                      {seesMoney && <TableHead className="text-right">Balance Due (PKR)</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customerOrders.map((order) => (
                      <TableRow key={order.id} className="cursor-pointer" onClick={() => router.push(`/orders/${order.id}`)}>
                        <TableCell className="font-medium text-foreground hover:underline">
                          <Link href={`/orders/${order.id}`}>{order.id}</Link>
                        </TableCell>
                        <TableCell>{formatDate(order.createdAt, 'PP')}</TableCell>
                        <TableCell>
                            <Pill tone={STATUS_TONE[order.status] ?? 'quiet'}>{order.status}</Pill>
                        </TableCell>
                        {seesMoney && <TableCell className="text-right tabular-nums">{orderFullAmount(order).toLocaleString()}</TableCell>}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-muted-foreground text-center py-4">No custom orders found for this customer.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
