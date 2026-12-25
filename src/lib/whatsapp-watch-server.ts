/**
 * The WhatsApp line's watch (lib/whatsapp-watch.ts), run by the five-minute tick: reads the line, keeps when it went down
 * in `app_private/whatsapp_watch`, and tells the owners' phones. Server-only.
 */

import { adminDb } from '@/lib/firebase-admin';
import { pushToShop } from '@/lib/push/send';
import { whatsAppStatus } from '@/lib/whatsapp';
import { watchLine, watchMessage, type WatchState } from '@/lib/whatsapp-watch';

export async function watchWhatsApp(now = Date.now()): Promise<{ told: 'down' | 'back'; push: string } | null> {
  const line = await whatsAppStatus();
  const ref = adminDb.collection('app_private').doc('whatsapp_watch');
  // Decided in a transaction, so two ticks at once tell the phones once.
  const { prev, action } = await adminDb.runTransaction(async t => {
    const before = ((await t.get(ref)).data() ?? {}) as WatchState;
    const r = watchLine(before, line, now);
    if (r.next !== before && (before.downSince || r.next.downSince)) t.set(ref, r.next);
    return { prev: before, action: r.action };
  });
  if (action.kind === 'none') return null;
  const push = await pushToShop({ kind: 'orders', ...watchMessage(action, line), url: '/settings/alerts' });
  // Nobody was reached: put it back, so the next tick tries again.
  if (push.status === 'failed' || push.status === 'no-key') await ref.set(prev);
  return { told: action.kind, push: push.status };
}
