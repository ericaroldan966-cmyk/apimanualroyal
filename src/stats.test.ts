import { buildStats, type ClickStatRow, type LeadStatRow, type PurchaseStatRow } from './shared.ts';

const failures: string[] = [];
function assert(condition: unknown, message: string): void {
  if (!condition) failures.push(message);
}

const TZ = 'America/Argentina/Buenos_Aires';
const realNow = Date.now;
Date.now = () => new Date('2026-12-03T15:00:00.000Z').getTime();
const OriginalDate = Date;
class FixedDate extends OriginalDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super('2026-12-03T15:00:00.000Z');
    else super(...(args as [string]));
  }
}
globalThis.Date = FixedDate as unknown as DateConstructor;

const leads: LeadStatRow[] = [
  { ref: '1', lead_enviado: 1, purchase_enviado: 1, lead_sent_at: '2026-11-20T15:00:00.000Z', created_at: '2026-11-20T14:55:00.000Z' },
  { ref: '2', lead_enviado: 1, purchase_enviado: 0, lead_sent_at: '2026-12-03T13:00:00.000Z', created_at: '2026-12-03T12:50:00.000Z' },
  { ref: '3', lead_enviado: 0, purchase_enviado: 0, lead_sent_at: null, created_at: '2026-12-03T12:00:00.000Z' },
];
const clicks: ClickStatRow[] = [
  { ref: '1', clicked_at: '2026-11-20T15:00:00.000Z' },
  { ref: '1', clicked_at: '2026-12-03T14:00:00.000Z' },
  { ref: '1', clicked_at: '2026-12-03T16:00:00.000Z' },
  { ref: '2', clicked_at: '2026-12-03T13:00:00.000Z' },
];
const purchases: PurchaseStatRow[] = [
  { ref: '1', lead_ref: '1', monto: 5000, created_at: '2026-12-03T14:30:00.000Z' },
];

const legacy = buildStats('today', leads, purchases, TZ);
assert(legacy.arrived === 1, 'without click rows only the first tap counts: ' + legacy.arrived);

const today = buildStats('today', leads, purchases, TZ, clicks);
assert(today.arrived === 2, 'a returning customer is counted again today: ' + today.arrived);
assert(today.returning === 1, 'one of the two arrivals is a returning customer: ' + today.returning);
assert(today.charges === 1 && today.pending === 1, 'returning customer loaded today, new one is pending: ' + today.pending);

const week = buildStats('7d', leads, purchases, TZ, clicks);
assert(week.arrived === 2, 'week window excludes the November tap: ' + week.arrived);

const all = buildStats('all', leads, purchases, TZ, clicks);
assert(all.arrived === 3, 'all-time counts one arrival per person per day: ' + all.arrived);
assert(all.returning === 1, 'all-time has a single returning arrival: ' + all.returning);

Date.now = realNow;
globalThis.Date = OriginalDate;

if (failures.length) {
  console.error('Stats tests failed:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('Stats tests passed');
