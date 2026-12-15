"use client";

/**
 * A customer's store credit, wherever the customer is in front of someone (lib/store-credit.ts): New sale and New
 * order as soon as they are picked (with "Use it": the held rate into the rate boxes and the credit onto the bill as
 * its exchange line), their customer page, and the invoice the credit came from.
 */

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { collection, onSnapshot } from 'firebase/firestore';
import { Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { db } from '@/lib/firebase';
import { useAppStore } from '@/lib/store';
import { pkr } from '@/lib/money';
import { toneClasses } from '@/lib/tones';
import { cn } from '@/lib/utils';
import { STORE_CREDITS, creditState, heldRatesLine, openCreditsFor, type CreditState, type StoreCredit } from '@/lib/store-credit';

let cache: StoreCredit[] = [];
const listeners = new Set<(c: StoreCredit[]) => void>();
let unsubscribe: (() => void) | null = null;

/** Every store credit, live (a handful of documents; one listener shared by every screen). */
export function useStoreCredits(): StoreCredit[] {
  const [credits, setCredits] = useState<StoreCredit[]>(cache);
  useEffect(() => {
    listeners.add(setCredits);
    if (!unsubscribe && db) {
      unsubscribe = onSnapshot(collection(db, STORE_CREDITS), snap => {
        cache = snap.docs.map(d => ({ ...(d.data() as StoreCredit), id: d.id }));
        listeners.forEach(l => l(cache));
      }, err => console.error('[store credit] could not read', err));
    }
    return () => { listeners.delete(setCredits); };
  }, []);
  return credits;
}

/** Every credit with what is used and left, read off the bills on file. */
export function useCreditStates(): CreditState[] {
  const credits = useStoreCredits();
  const invoices = useAppStore(s => s.generatedInvoices);
  const orders = useAppStore(s => s.orders);
  return useMemo(() => credits.map(c => creditState(c, invoices, orders)), [credits, invoices, orders]);
}

/** One customer's open credits. */
export function useOpenCredits(customerId: string | null | undefined): CreditState[] {
  const credits = useStoreCredits();
  const invoices = useAppStore(s => s.generatedInvoices);
  const orders = useAppStore(s => s.orders);
  return useMemo(() => openCreditsFor(customerId, credits, invoices, orders), [customerId, credits, invoices, orders]);
}

const day = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

export function StoreCreditCard({ state, onUse, used = false, className }: {
  state: CreditState;
  /** New sale / New order: hold the rate and put the credit on this bill. */
  onUse?: (s: CreditState) => void;
  /** This bill already carries the credit. */
  used?: boolean;
  className?: string;
}) {
  const { credit: c, left, uses } = state;
  const tone = toneClasses('credit');
  const rates = heldRatesLine(c.rates);
  return (
    <div className={cn('rounded-xl border px-3 py-2.5 text-sm', tone.tint, className)}>
      <div className="flex items-start gap-2.5">
        <Wallet className={cn('mt-0.5 h-4 w-4 shrink-0', tone.ink)} aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-semibold">
            Store credit {pkr(left)}{rates && <> · {rates} held</>}
          </p>
          <p className="text-xs text-muted-foreground">
            {c.reason}. From <Link href={`/invoices/${c.fromInvoiceId}`} className="underline underline-offset-2">{c.fromInvoiceId}</Link>, {day(c.givenOn)}
            {c.comeAfter && <> · coming after {day(c.comeAfter)}</>}
            {uses.length > 0 && <> · {pkr(state.used)} used on {uses.map(u => u.bill).join(', ')}</>}
          </p>
          {rates && <p className="text-xs text-muted-foreground">Price their next piece at {rates}, whatever the day’s rate.</p>}
        </div>
        {onUse && (
          <Button type="button" size="sm" variant={used ? 'outline' : 'default'} disabled={used} onClick={() => onUse(state)} className="shrink-0">
            {used ? 'On this bill' : 'Use it'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Every open credit of one customer, as cards. */
export function StoreCreditNotice({ customerId, onUse, usedIds, className }: {
  customerId: string | null | undefined;
  onUse?: (s: CreditState) => void;
  usedIds?: ReadonlySet<string>;
  className?: string;
}) {
  const open = useOpenCredits(customerId);
  if (!open.length) return null;
  return (
    <div className={cn('space-y-2', className)}>
      {open.map(s => <StoreCreditCard key={s.credit.id} state={s} onUse={onUse} used={usedIds?.has(s.credit.id)} />)}
    </div>
  );
}

/** On the invoice a credit came from: the bill stands as it was, the pieces are back, the money is held. */
export function CreditFromInvoiceNotice({ invoiceId, className }: { invoiceId: string; className?: string }) {
  const states = useCreditStates().filter(s => s.credit.fromInvoiceId === invoiceId);
  if (!states.length) return null;
  return (
    <div className={cn('space-y-2', className)}>
      {states.map(s => (
        <StoreCreditCard key={s.credit.id} state={s} />
      ))}
    </div>
  );
}
