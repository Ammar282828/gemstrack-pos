/**
 * Is the house's WhatsApp line up? Asked at every five-minute tick; when it has been down a quarter of an hour the
 * owners' phones are told by push (WhatsApp cannot carry the news of its own failure), again once a day while it stays
 * down, and once more when it is back. Owner, 2026-12-25: both lines had been down four days and nothing had said so.
 *
 * Pure: what to do with a reading. The state and the push are in lib/whatsapp-watch-server.ts.
 */

export interface WatchState {
  /** When the line was first seen down; absent while it is up. */
  downSince?: string;
  /** When the phones were last told of this outage; absent until they are. */
  alertedAt?: string;
}

export interface LineReading { configured: boolean; ok: boolean; state?: string }

export type WatchAction = { kind: 'none' } | { kind: 'down' | 'back'; since: string };

/** A quarter of an hour, less a minute: the ticks are five minutes apart, give or take some seconds. */
export const DOWN_AFTER_MS = 14 * 60_000;
export const REMIND_EVERY_MS = 24 * 3600_000;

export function watchLine(prev: WatchState, line: LineReading, now: number): { next: WatchState; action: WatchAction } {
  const none = { kind: 'none' } as const;
  if (!line.configured) return { next: {}, action: none };
  if (line.ok) {
    // "Back" only to phones that were told it was down: a short drop passes unsaid.
    return { next: {}, action: prev.downSince && prev.alertedAt ? { kind: 'back', since: prev.downSince } : none };
  }
  const at = new Date(now).toISOString();
  if (!prev.downSince) return { next: { downSince: at }, action: none };
  const due = prev.alertedAt ? now - Date.parse(prev.alertedAt) >= REMIND_EVERY_MS : now - Date.parse(prev.downSince) >= DOWN_AFTER_MS;
  if (!due) return { next: prev, action: none };
  return { next: { ...prev, alertedAt: at }, action: { kind: 'down', since: prev.downSince } };
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/** The notification's words; the phone shows the house's name above them. */
export function watchMessage(action: Exclude<WatchAction, { kind: 'none' }>, line: LineReading): { title: string; body: string } {
  const since = when(action.since);
  if (action.kind === 'back') return { title: 'WhatsApp is back', body: `It was down from ${since}. What failed in between was not sent again.` };
  const why = line.state === 'SCAN_QR_CODE' ? 'The shop’s phone needs linking again.'
    : line.state ? 'The line is not connecting.'
    : 'The WhatsApp server is not answering.';
  return { title: 'WhatsApp is down', body: `Nothing can be sent since ${since}. ${why}` };
}
