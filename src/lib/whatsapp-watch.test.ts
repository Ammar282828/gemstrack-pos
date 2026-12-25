import { beforeEach, describe, expect, it, vi } from 'vitest';
import { watchLine, watchMessage, type WatchState } from './whatsapp-watch';

const h = vi.hoisted(() => ({ doc: undefined as Record<string, unknown> | undefined, line: {} as Record<string, unknown>, push: vi.fn() }));
vi.mock('@/lib/firebase-admin', () => {
  const ref = { set: async (v: Record<string, unknown>) => { h.doc = v; } };
  return { adminDb: {
    collection: () => ({ doc: () => ref }),
    runTransaction: async (f: (t: unknown) => unknown) => f({ get: async () => ({ data: () => h.doc }), set: (_: unknown, v: Record<string, unknown>) => { h.doc = v; } }),
  } };
});
vi.mock('@/lib/whatsapp', () => ({ whatsAppStatus: async () => h.line }));
vi.mock('@/lib/push/send', () => ({ pushToShop: h.push }));
import { watchWhatsApp } from './whatsapp-watch-server';

const T0 = Date.parse('2026-12-21T14:20:00Z');
const MIN = 60_000;
const down = { configured: true, ok: false, state: 'STARTING' };
const up = { configured: true, ok: true, state: 'WORKING' };

/** Ticks every five minutes, `readings` in order; the minutes at which something was said. */
function run(readings: { configured: boolean; ok: boolean; state?: string }[]) {
  let s: WatchState = {};
  const said: string[] = [];
  readings.forEach((r, i) => {
    const { next, action } = watchLine(s, r, T0 + i * 5 * MIN);
    s = next;
    if (action.kind !== 'none') said.push(`${action.kind}@${i * 5}`);
  });
  return said;
}

describe('the WhatsApp line’s watch', () => {
  it('says nothing of a short drop, down or back', () => {
    expect(run([up, down, down, down, up, up])).toEqual([]);
  });
  it('tells once at a quarter of an hour, and once when it is back', () => {
    expect(run([down, down, down, down, down, down, up, up])).toEqual(['down@15', 'back@30']);
  });
  it('reminds once a day while it stays down', () => {
    expect(run(Array(12 * 49).fill(down))).toEqual(['down@15', `down@${15 + 1440}`, `down@${15 + 2880}`]);
  });
  it('a house with no gateway is never down', () => {
    expect(run(Array(10).fill({ configured: false, ok: false }))).toEqual([]);
  });
  it('says since when, in Karachi, and why', () => {
    const since = new Date(T0).toISOString();
    expect(watchMessage({ kind: 'down', since }, down).body).toMatch(/21 Dec.*7:20 pm.*not connecting/);
    expect(watchMessage({ kind: 'down', since }, { ...down, state: 'SCAN_QR_CODE' }).body).toMatch(/needs linking again/);
    expect(watchMessage({ kind: 'down', since }, { ...down, state: undefined }).body).toMatch(/server is not answering/);
  });
});

describe('watchWhatsApp', () => {
  beforeEach(() => { h.doc = undefined; h.line = down; h.push.mockReset().mockResolvedValue({ status: 'sent' }); });
  it('pushes once per outage and once when back', async () => {
    for (let i = 0; i < 6; i++) await watchWhatsApp(T0 + i * 5 * MIN);
    expect(h.push).toHaveBeenCalledTimes(1);
    h.line = up;
    expect(await watchWhatsApp(T0 + 30 * MIN)).toEqual({ told: 'back', push: 'sent' });
    expect(await watchWhatsApp(T0 + 35 * MIN)).toBeNull();
    expect(h.push.mock.calls.map(c => c[0].title)).toEqual(['WhatsApp is down', 'WhatsApp is back']);
  });
  it('tries again at the next tick when no phone was reached', async () => {
    h.push.mockResolvedValueOnce({ status: 'failed' });
    for (let i = 0; i < 6; i++) await watchWhatsApp(T0 + i * 5 * MIN);
    expect(h.push).toHaveBeenCalledTimes(2);
  });
});
