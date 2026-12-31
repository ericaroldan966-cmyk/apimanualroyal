import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS_DIR, runMigrations, tableColumns } from './migrate.ts';
import { absoluteSiteUrl, goldenVisitNeedsNewRef, isStableFbp, LEAD_META_RESULT_SQL, leadWasHandedOff, normalizeWhatsAppLine, pickSearchRef, resolveTenantId, retryLeadEventId, royalWhatsAppBlocked, statsTimezone, tenantConfig, unwrapDisplayCode } from './shared.ts';

const failures: string[] = [];
function assert(condition: unknown, message: string): void {
  if (!condition) failures.push(message);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ganamos-migrate-'));
const dbPath = path.join(dir, 'local.db');

const old = new DatabaseSync(dbPath);
old.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_init.sql'), 'utf8'));
old.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_ad_spend.sql'), 'utf8'));
assert(!tableColumns(old, 'leads').includes('tenant'), 'fixture should start without tenant');
let schemaCrashed = false;
try {
  old.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'));
} catch (error) {
  schemaCrashed = /no such column: tenant/i.test(String(error));
}
assert(schemaCrashed, 'schema.sql on an old leads table should fail the same way Railway did');
old.close();

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout=5000;');
const first = runMigrations(db);
assert(tableColumns(db, 'leads').includes('tenant'), 'pending 0004 should add leads.tenant');
assert(tableColumns(db, 'leads').includes('ad'), 'pending 0005 should add leads.ad');
assert(tableColumns(db, 'ad_spend').includes('tenant'), 'pending 0006 should add ad_spend.tenant');
assert(first.includes('0004_tenant.sql'), '0004 should be recorded');
assert(first.includes('0006_ad_spend_tenant.sql'), '0006 should be recorded');
assert(tableColumns(db, 'whatsapp_lines').includes('number'), 'pending 0008 should create whatsapp_lines');
assert(first.includes('0008_whatsapp_lines.sql'), '0008 should be recorded');
assert(first.includes('0009_fantastico_whatsapp_lines.sql'), '0009 should seed Fantastico live lines');
assert(first.includes('0010_drop_old_fantastico_line.sql'), '0010 should drop the old Fantastico 9549 line');
assert(first.includes('0011_paraguay_bigwin_line.sql'), '0011 should keep Paraguay on the BigWin R1 line');
assert(first.includes('0012_route_4064.sql'), '0012 should route Royal, Kova and Paraguay to 4064');
assert(first.includes('0013_paraguay_lines.sql'), '0013 should leave Paraguay on the five lines');
assert(first.includes('0014_ad_spend_fx_ars.sql'), '0014 should add the ARS quote columns');
assert(tableColumns(db, 'ad_spend').includes('fx_ars') && tableColumns(db, 'ad_spend').includes('fx_kind'), 'ad spend keeps an ARS quote beside the existing fx');
db.prepare('INSERT INTO ad_spend (tenant, day, usd, fx, updated_at) VALUES (?, ?, ?, ?, ?)').run('paraguay', '2026-10-31', 25, 7300, '2026-10-31T00:00:00.000Z');
const kept = db.prepare('SELECT usd, fx, fx_ars, fx_kind FROM ad_spend WHERE tenant = ? AND day = ?').get('paraguay', '2026-10-31') as { usd: number; fx: number; fx_ars: number; fx_kind: string };
assert(kept.usd === 25 && kept.fx === 7300 && kept.fx_ars === 0 && kept.fx_kind === '', 'old spend rows keep their fx and start without an ARS quote');
const fantLines = db.prepare("SELECT number, active, label FROM whatsapp_lines WHERE tenant = 'fantastico' ORDER BY id").all() as Array<{ number: string; active: number; label: string }>;
const oldFant = db.prepare("SELECT COUNT(*) AS n FROM whatsapp_lines WHERE tenant = 'fantastico' AND number = '5491133449549'").get() as { n: number };
assert(fantLines.length === 5, 'fantastico should only keep the 5 principal lines');
assert(fantLines.map((row) => row.number).join(',') === '5491178916874,5492235482370,5491178879763,5491176755150,5491176755153', 'fantastico numbers match live principals');
assert(oldFant.n === 0, 'old 9549 should be removed from Fantastico');
assert(first.includes('0015_royal_lines.sql'), '0015 should leave Royal on the three new lines');
const royalLines = db.prepare("SELECT number FROM whatsapp_lines WHERE tenant = 'royal' ORDER BY id").all() as Array<{ number: string }>;
assert(royalLines.map((row) => row.number).join(',') === '5491125189009,5491168716471,5491125189268,5491134264064,5491165525339', 'royal keeps the three lines plus restored 4064 and 5339');
assert(first.includes('0016_drop_stale_royal_lines.sql'), '0016 should drop stale Royal lines including 4064');
assert(first.includes('0017_block_royal_4064.sql'), '0017 should re-purge Royal 4064');
assert(first.includes('0018_block_royal_5339.sql'), '0018 should purge Royal 5339');
assert(first.includes('0019_restore_royal_4064.sql'), '0019 should restore Royal 4064');
assert(first.includes('0020_restore_royal_5339.sql'), '0020 should restore Royal 5339');
assert(first.includes('0021_golden_rotated_from.sql'), '0021 should add Golden rotated_from');
assert(first.includes('0022_golden_unsent_indexes.sql'), '0022 should keep Golden unsent indexes');
assert(first.includes('0023_unsent_ref_indexes.sql'), '0023 should keep unsent REF indexes for every brand');
assert(tableColumns(db, 'leads').includes('rotated_from'), 'pending 0021 should add leads.rotated_from');
const goldenIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_golden_unsent_fbp','idx_golden_unsent_rotated_from','idx_leads_rotated_from','idx_golden_leads_fbp') ORDER BY name").all() as Array<{ name: string }>;
assert(goldenIndexes.map((row) => row.name).join(',') === 'idx_golden_leads_fbp,idx_golden_unsent_fbp,idx_golden_unsent_rotated_from,idx_leads_rotated_from', 'Golden rotation indexes should exist after migrate');
const goldenTriggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_golden_unsent_fbp_insert','trg_golden_unsent_fbp_update') ORDER BY name").all() as Array<{ name: string }>;
assert(goldenTriggers.map((row) => row.name).join(',') === 'trg_golden_unsent_fbp_insert,trg_golden_unsent_fbp_update', 'Golden unsent fbp triggers should exist after migrate');
const royal4064 = db.prepare("SELECT COUNT(*) AS n FROM whatsapp_lines WHERE tenant = 'royal' AND number = '5491134264064' AND active = 1").get() as { n: number };
assert(royal4064.n === 1, 'royal should restore active line 4064');
const royal5339 = db.prepare("SELECT COUNT(*) AS n FROM whatsapp_lines WHERE tenant = 'royal' AND number = '5491165525339' AND active = 1").get() as { n: number };
assert(royal5339.n === 1, 'royal should restore active line 5339');
const kovaActive = db.prepare("SELECT number FROM whatsapp_lines WHERE tenant = 'kova' AND active = 1").all() as Array<{ number: string }>;
assert(kovaActive.length === 1 && kovaActive[0]?.number === '5491134264064', 'kova should route only to 4064');
const pyLines = db.prepare("SELECT number FROM whatsapp_lines WHERE tenant = 'paraguay' AND active = 1 ORDER BY id").all() as Array<{ number: string }>;
const pyOld = db.prepare("SELECT COUNT(*) AS n FROM whatsapp_lines WHERE tenant = 'paraguay' AND number NOT IN ('5491168571780','5491125193334','5491168572036','5491168716683','5491125584915')").get() as { n: number };
assert(pyLines.map((row) => row.number).join(',') === '5491168571780,5491125193334,5491168572036,5491168716683,5491125584915', 'paraguay should only keep the five lines');
assert(pyOld.n === 0, 'paraguay should drop 4064 and older lines');

const py = tenantConfig('paraguay', {
  META_ACCESS_TOKEN: 'royal-token',
  META_ACCESS_TOKEN_2: 'royal-token-2',
  PIXEL_ID_2: '1075060428238436',
  PARAGUAY_META_ACCESS_TOKEN: 'py-token',
  PARAGUAY_PIXEL_ID: '1461742502530875',
  PARAGUAY_PIXEL_ID_2: '1075060428238436',
  PARAGUAY_LANDING_URL: 'bigwinpy.vercel.app',
});
assert(py.meta.PIXEL_ID === '1461742502530875', 'paraguay uses the BigWin pixel');
assert(py.meta.PIXEL_ID_2 === '', 'paraguay does not send a second pixel');
assert(py.meta.META_ACCESS_TOKEN === 'py-token', 'paraguay uses its own Meta token');
assert(py.meta.META_ACCESS_TOKEN_2 === '', 'paraguay does not reuse the Royal token');
assert(py.landingUrl === 'https://bigwinpy.vercel.app', 'paraguay landing url gets https');
assert(absoluteSiteUrl('', 'https://bigwinpy.vercel.app/') === 'https://bigwinpy.vercel.app', 'absolute url drops the trailing slash');
const pyDefault = tenantConfig('paraguay', {});
assert(pyDefault.meta.PIXEL_ID === '1461742502530875', 'paraguay pixel defaults to the BigWin pixel');
assert(pyDefault.meta.PIXEL_ID_2 === '', 'empty paraguay config still has one pixel');

const golden = tenantConfig('golden', {
  META_ACCESS_TOKEN: 'royal-token',
  PIXEL_ID: '1767312904299608',
  GOLDEN_META_ACCESS_TOKEN: 'golden-token',
  GOLDEN_PIXEL_ID: '1187935386971969',
  GOLDEN_LANDING_URL: 'landinggolden.vercel.app',
});
assert(golden.meta.PIXEL_ID === '1187935386971969', 'golden uses its own pixel');
assert(golden.meta.PIXEL_ID_2 === '', 'golden does not send a second pixel');
assert(golden.meta.META_ACCESS_TOKEN === 'golden-token', 'golden uses its own Meta token');
assert(golden.meta.META_ACCESS_TOKEN !== 'royal-token', 'golden does not reuse the Royal token');
assert(golden.landingUrl === 'https://landinggolden.vercel.app', 'golden landing url gets https');
assert(golden.currency === 'ARS', 'golden charges in ARS');
const goldenDefault = tenantConfig('golden', { META_ACCESS_TOKEN: 'royal-token', PIXEL_ID: '1767312904299608' });
assert(goldenDefault.meta.PIXEL_ID === '1187935386971969', 'golden pixel defaults to the Golden pixel');
assert(goldenDefault.meta.META_ACCESS_TOKEN === '', 'empty golden config does not reuse the Royal token');
assert(resolveTenantId({ bodyTenant: 'golden' }) === 'golden', 'tenant golden is accepted');
assert(resolveTenantId({ origin: 'https://landinggolden.vercel.app' }) === 'golden', 'golden landing host stays golden');
assert(resolveTenantId({ origin: 'https://www.landinggolden.vercel.app' }) === 'golden', 'www golden landing stays golden');
assert(resolveTenantId({ origin: 'https://panelgolden-eight.vercel.app' }) === 'golden', 'golden panel host stays golden');
assert(resolveTenantId({ origin: 'https://landing2kova.vercel.app' }) === 'kova', 'second kova landing stays kova');
assert(resolveTenantId({ origin: 'https://manualkova.vercel.app' }) === 'kova', 'kova panel host stays kova');
assert(resolveTenantId({ origin: 'https://fantastico-public.vercel.app' }) === 'fantastico', 'second fantastico landing stays fantastico');
assert(resolveTenantId({ origin: 'https://manualfantastico.vercel.app' }) === 'fantastico', 'fantastico panel host stays fantastico');
assert(resolveTenantId({ origin: 'https://bigwinpy.vercel.app' }) === 'paraguay', 'paraguay landing stays paraguay even if env points elsewhere');
assert(resolveTenantId({ origin: 'https://bigwinpy.vercel.app', env: { PARAGUAY_LANDING_URL: 'https://paraguaymanual.vercel.app' } }) === 'paraguay', 'known paraguay landing is not reassigned when env names the panel');
assert(resolveTenantId({ landingUrl: 'https://landing2kova.vercel.app/?a=1' }) === 'kova', 'kova landing url stays kova');
assert(resolveTenantId({ origin: 'https://landingganamosroyal.vercel.app' }) === 'royal', 'royal landing host stays royal');
assert(resolveTenantId({ bodyTenant: 'golden', origin: 'https://manualkova.vercel.app' }) === 'golden', 'explicit tenant still wins over origin');
assert(resolveTenantId({ bodyTenant: 'royal' }) === 'royal', 'royal tenant is unchanged');
assert(statsTimezone('golden') === 'America/Argentina/Buenos_Aires', 'golden stats use Buenos Aires');
assert(statsTimezone('royal') === 'America/Argentina/Buenos_Aires', 'royal stats stay on Buenos Aires');
assert(statsTimezone('paraguay') === 'America/Asuncion', 'paraguay stats stay on Asuncion');

assert(normalizeWhatsAppLine('5491125689335') === '5491125689335', 'AR line stays digits');
assert(normalizeWhatsAppLine('91178916874') === '5491178916874', 'AR mobile without 54 gets country code');
assert(normalizeWhatsAppLine('+595 992 132731') === '595992132731', 'PY line keeps 595');
assert(!normalizeWhatsAppLine('12345'), 'short junk is not a WhatsApp line');
assert(pickSearchRef('REF-47') === '47', 'REF-47 is the person id');
assert(pickSearchRef('Hola, quiero más información. REF-\u206047 quiero mi beneficio') === '47', 'WhatsApp word-joiner REF still searches');
assert(unwrapDisplayCode('REF-\u206047') === '47', 'unwrap drops the WhatsApp word joiner');
assert(!royalWhatsAppBlocked('royal', '5491134264064'), 'royal may use restored 4064');
assert(!royalWhatsAppBlocked('royal', '5491165525339'), 'royal may use restored 5339');
assert(!royalWhatsAppBlocked('kova', '5491134264064'), 'kova may still use 4064');
assert(!royalWhatsAppBlocked('royal', '5491166226807'), 'royal keeps other lines');
assert(isStableFbp('fb.1.1234567890.abcdef'), 'real _fbp cookies are stable twins');
assert(!isStableFbp(''), 'empty fbp must not twin across clients');
assert(!isStableFbp('short'), 'tiny fbp values must not twin');
assert(!leadWasHandedOff({ status: 'VISIT', lead_enviado: 0, lead_sent_at: null }), 'a visit that never opened WhatsApp is not handed off');
assert(leadWasHandedOff({ status: 'LEAD', lead_enviado: 0, lead_sent_at: '2026-12-30T00:00:00.000Z' }), 'lead_sent_at marks a handed-off REF');
assert(leadWasHandedOff({ status: 'VISIT', lead_enviado: 1 }), 'lead_enviado marks a handed-off REF');
assert(goldenVisitNeedsNewRef('golden', { status: 'LEAD', lead_sent_at: '2026-12-30T00:00:00.000Z' }, true), 'golden visit rotates a sent REF');
assert(!goldenVisitNeedsNewRef('golden', { status: 'LEAD', lead_sent_at: '2026-12-30T00:00:00.000Z' }, false), 'golden lead lookup can still find the sent REF before refusing the handoff');
assert(goldenVisitNeedsNewRef('royal', { status: 'LEAD', lead_sent_at: '2026-12-30T00:00:00.000Z' }, true), 'royal visit rotates a sent REF');
assert(goldenVisitNeedsNewRef('kova', { status: 'LEAD', lead_sent_at: '2026-12-30T00:00:00.000Z' }, true), 'kova visit rotates a sent REF');
assert(goldenVisitNeedsNewRef('fantastico', { status: 'PURCHASE', lead_sent_at: '2026-12-30T00:00:00.000Z' }, true), 'fantastico visit rotates a sent REF');
assert(goldenVisitNeedsNewRef('paraguay', { status: 'LEAD', lead_sent_at: '2026-12-30T00:00:00.000Z' }, true), 'paraguay visit rotates a sent REF');
assert(!goldenVisitNeedsNewRef('golden', { status: 'VISIT', lead_enviado: 0, lead_sent_at: null }, true), 'golden reuses a REF that was never sent');
assert(retryLeadEventId('lead_47', 'lead_retry_other', 'lead_47') === 'lead_47', 'lead retry prefers the stored event id');
assert(retryLeadEventId('', 'lead_retry_other', 'lead_47') === 'lead_retry_other', 'lead retry uses the request event id only when none is stored');
assert(retryLeadEventId('', '', 'lead_47') === 'lead_47', 'lead retry falls back to the REF event id');

const second = runMigrations(db);
assert(second.join(',') === first.join(','), 'a second boot should not re-run migrations');
db.exec('DROP INDEX IF EXISTS idx_golden_unsent_fbp');
db.exec('DROP INDEX IF EXISTS idx_golden_unsent_rotated_from');
db.exec('DROP INDEX IF EXISTS idx_leads_rotated_from');
db.prepare("DELETE FROM schema_migrations WHERE id = '0022_golden_unsent_indexes.sql'").run();
const healed = runMigrations(db);
assert(healed.includes('0022_golden_unsent_indexes.sql'), '0022 should reapply Golden indexes when the column already exists');
const healedIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_golden_unsent_fbp','idx_golden_unsent_rotated_from','idx_leads_rotated_from') ORDER BY name").all() as Array<{ name: string }>;
assert(healedIndexes.map((row) => row.name).join(',') === 'idx_golden_unsent_fbp,idx_golden_unsent_rotated_from,idx_leads_rotated_from', '0022 should restore Golden indexes even if rotated_from already exists');
db.prepare(`
  INSERT INTO leads (ref, created_at, updated_at, status, tenant, lead_enviado, lead_event_id, lead_events_received, lead_meta_error)
  VALUES ('META-KEEP', '2026-12-31T00:00:00.000Z', '2026-12-31T00:00:00.000Z', 'LEAD', 'golden', 1, 'lead_47', 1, NULL)
`).run();
db.prepare(`
  UPDATE leads SET
    ${LEAD_META_RESULT_SQL}
  WHERE ref = ? AND tenant = ?
`).run(0, 0, null, 'retry failed', '2026-12-31T00:02:00.000Z', 'META-KEEP', 'golden');
const keptMeta = db.prepare("SELECT lead_enviado, lead_events_received, lead_meta_error FROM leads WHERE ref = 'META-KEEP'").get() as { lead_enviado: number; lead_events_received: number; lead_meta_error: string | null };
assert(Number(keptMeta.lead_enviado) === 1, 'a failed lead retry must not clear a successful Meta send');
assert(Number(keptMeta.lead_events_received) === 1, 'a failed lead retry must keep the successful Meta event count');
assert(keptMeta.lead_meta_error == null, 'a failed lead retry must not replace a successful Meta result');
db.close();

const dupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ganamos-migrate-dup-'));
const dupDbPath = path.join(dupDir, 'local.db');
const priorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ganamos-migrate-prior-'));
for (const file of fs.readdirSync(MIGRATIONS_DIR).filter((name) => /^\d+.+\.sql$/i.test(name) && name < '0021')) {
  fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(priorDir, file));
}
const dupDb = new DatabaseSync(dupDbPath);
dupDb.exec('PRAGMA busy_timeout=5000;');
runMigrations(dupDb, priorDir);
const insertDup = dupDb.prepare(`
  INSERT INTO leads (ref, created_at, updated_at, status, tenant, fbp)
  VALUES (?, ?, ?, 'VISIT', ?, ?)
`);
insertDup.run('G-DUP-1', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'golden', 'fb.1.golden.dup.777');
insertDup.run('G-DUP-2', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'golden', 'fb.1.golden.dup.777');
  insertDup.run('R-KEEP-1', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'royal', 'fb.1.royal.keep.888');
  insertDup.run('R-DUP-1', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'royal', 'fb.1.royal.dup.999');
  insertDup.run('R-DUP-2', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'royal', 'fb.1.royal.dup.999');
let dupBootFailed = false;
try {
  runMigrations(dupDb);
} catch (error) {
  dupBootFailed = true;
  failures.push('duplicate unsent Golden fbp must not fail migrate: ' + String(error));
}
assert(!dupBootFailed, 'duplicate unsent Golden fbp must not fail migrate');
const dupRows = dupDb.prepare("SELECT ref, tenant, fbp, status FROM leads WHERE ref IN ('G-DUP-1','G-DUP-2','R-KEEP-1','R-DUP-1','R-DUP-2') ORDER BY ref").all() as Array<{ ref: string; tenant: string; fbp: string; status: string }>;
assert(dupRows.length === 5, 'duplicate boot must keep the existing lead rows');
assert(dupRows.filter((row) => row.tenant === 'golden' && row.fbp === 'fb.1.golden.dup.777').length === 2, 'duplicate boot must not rewrite Golden leads');
assert(dupRows.filter((row) => row.tenant === 'royal' && row.fbp === 'fb.1.royal.dup.999').length === 2, 'duplicate boot must not rewrite Royal leads');
assert(dupRows.some((row) => row.ref === 'R-KEEP-1' && row.tenant === 'royal' && row.fbp === 'fb.1.royal.keep.888'), 'duplicate boot must leave Royal leads unchanged');
const uniqueAfterDup = dupDb.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_golden_unsent_fbp'").get() as { name: string } | undefined;
assert(!uniqueAfterDup, 'duplicate unsent Golden fbp must not create the unique index');
const uniqueAllAfterDup = dupDb.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_unsent_fbp'").get() as { name: string } | undefined;
assert(!uniqueAllAfterDup, 'duplicate unsent fbp on any brand must not create the shared unique index');
let thirdInsertFailed = false;
try {
  insertDup.run('G-DUP-3', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'golden', 'fb.1.golden.dup.777');
} catch (error) {
  thirdInsertFailed = /UNIQUE constraint failed/i.test(String(error));
}
assert(thirdInsertFailed, 'new Golden write must not create a second unsent REF for the same browser');
let royalThirdFailed = false;
try {
  insertDup.run('R-DUP-3', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'royal', 'fb.1.royal.dup.999');
} catch (error) {
  royalThirdFailed = /UNIQUE constraint failed/i.test(String(error));
}
assert(royalThirdFailed, 'new Royal write must not create a second unsent REF for the same browser');
dupDb.prepare("UPDATE leads SET updated_at = ? WHERE ref = 'G-DUP-1'").run('2026-12-30T00:01:00.000Z');
const keptDup = dupDb.prepare("SELECT updated_at FROM leads WHERE ref = 'G-DUP-1'").get() as { updated_at: string };
assert(keptDup.updated_at === '2026-12-30T00:01:00.000Z', 'existing duplicate Golden rows can still be updated');
dupDb.close();

if (failures.length) {
  console.error(failures.map((item) => 'FAIL ' + item).join('\n'));
  process.exit(1);
}
console.log('migrate tests ok');
