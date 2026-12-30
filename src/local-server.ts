import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS_DIR, runMigrations } from './migrate.ts';
import {
  asText,
  attributionFromBody,
  buildStats,
  corsHeaders,
  parseStatsRange,
  spendWindow,
  summarizeSpend,
  isYmd,
  isLocalOrigin,
  leadTenant,
  mergeAttribution,
  normalizePhone,
  nowIso,
  pageViewEventId,
  checkoutEventId,
  firstForwardedIp,
  storedOrRequest,
  pickSearchRef,
  pickPersonId,
  isLegacyRef,
  publicCode,
  unwrapDisplayCode,
  publicLead,
  leadPurchaseRefs,
  publicPurchases,
  parseTenant,
  PURCHASE_LEAD_JOIN,
  purchaseEventId,
  purchaseCustomData,
  isPersonId,
  resolveTenantId,
  sendMetaEvent,
  statsTimezone,
  tenantConfig,
  metaFailureMessage,
  normalizeWhatsAppLine,
  BLOCKED_ROYAL_WHATSAPP,
  royalWhatsAppBlocked,
  isStableFbp,
  goldenVisitNeedsNewRef,
  leadWasHandedOff,
  carryGoldenAttribution,
  GOLDEN_UNSENT_SQL,
  isUniqueConstraintError,
  type Attribution,
  type LeadRow,
  type MetaSendResult,
  type TenantConfig,
  type TenantId,
} from './shared.ts';
import { fetchArsQuote, type ArsQuote } from './fx-ars.ts';
import {
  PROJECT_NAMES,
  PROJECTS,
  buildProjectProfit,
  foreignRefMessage,
  metricsWindow,
  type ProfitLead,
  type ProfitPurchase,
  type ProfitSpend,
} from './profit.ts';

const PORT = Number(process.env.PORT || process.env.LOCAL_API_PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const API_ROOT = path.resolve(ROOT, '..');

const TEST_ISOLATE = process.env.API_TEST_ISOLATE === '1';
if (!TEST_ISOLATE) {
  loadDotEnv(path.join(API_ROOT, '.dev.vars'));
  loadDotEnv(path.join(API_ROOT, '.env'));
} else if (!String(process.env.DATA_DIR || '').trim()) {
  throw new Error('API_TEST_ISOLATE requires DATA_DIR');
}

const ENV = {
  PURCHASE_SEND_KEY: process.env.PURCHASE_SEND_KEY || '',
};

const dataDir = TEST_ISOLATE
  ? String(process.env.DATA_DIR)
  : (process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR || path.join(API_ROOT, 'data'));
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'local.db');
let db: DatabaseSync;
let dbReady = false;
let dbError = '';

function openDatabase(): void {
  console.log('[API] opening sqlite', dbPath);
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA synchronous=NORMAL;');
  runMigrations(db, MIGRATIONS_DIR);
  dbReady = true;
  dbError = '';
  console.log('[API] db ready');
  setTimeout(() => { void retryStuckPurchases(); }, 4000);
  setInterval(() => { void retryStuckPurchases(); }, 30000);
}

function adminToken(req: http.IncomingMessage): string {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || token.length > 200) return '';
  const row = db.prepare('SELECT expires_at FROM sessions WHERE token = ?').get(token) as { expires_at: string } | undefined;
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) return '';
  return token;
}

const quoteCache = new Map<string, ArsQuote & { at: number }>();

async function cachedArsQuote(kind: 'oficial' | 'blue', day: string): Promise<ArsQuote | null> {
  const key = kind + ':' + day;
  const cached = quoteCache.get(key);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached;
  const quote = await fetchArsQuote(kind, day);
  if (!quote) return null;
  quoteCache.set(key, { ...quote, at: Date.now() });
  return quote;
}

function profitSource(tenant: TenantId): { leads: ProfitLead[]; purchases: ProfitPurchase[]; spend: (from: string, to: string) => ProfitSpend[] } {
  const leads = db.prepare('SELECT ref, created_at, landing_url FROM leads WHERE tenant = ?').all(tenant) as ProfitLead[];
  const purchases = db.prepare(
    'SELECT p.ref AS ref, p.monto AS monto, p.created_at AS created_at, p.meta_status AS meta_status ' +
      PURCHASE_LEAD_JOIN +
      ' WHERE l.tenant = ? GROUP BY p.id',
  ).all(tenant) as ProfitPurchase[];
  return {
    leads,
    purchases,
    spend(from: string, to: string) {
      return db.prepare(
        'SELECT day, usd, fx_ars, fx_kind FROM ad_spend WHERE tenant = ? AND day >= ? AND day <= ? ORDER BY day',
      ).all(tenant, from, to) as ProfitSpend[];
    },
  };
}

function tenantOf(req: http.IncomingMessage, url: URL, body?: Record<string, unknown>): TenantConfig {
  const id = resolveTenantId({
    bodyTenant: body?.tenant,
    headerTenant: req.headers['x-tenant'],
    queryTenant: url.searchParams.get('tenant'),
    origin: String(req.headers.origin || ''),
    landingUrl: String(body?.landing_url || ''),
    env: process.env,
  });
  return tenantConfig(id, process.env);
}

function publicWhatsAppLine(row: { id?: number; number?: string; active?: number | boolean; label?: string | null; created_at?: string } | null) {
  if (!row) return null;
  return {
    id: Number(row.id) || 0,
    number: String(row.number || ''),
    active: Boolean(row.active),
    label: String(row.label || ''),
    created_at: String(row.created_at || ''),
  };
}

function listWhatsAppLines(tenant: TenantId, activeOnly: boolean) {
  const rows = activeOnly
    ? db.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? AND active = 1 ORDER BY id').all(tenant)
    : db.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? ORDER BY id').all(tenant);
  return (rows as Array<{ id: number; number: string; active: number; label: string | null; created_at: string }>)
    .filter((row) => !(tenant === 'royal' && BLOCKED_ROYAL_WHATSAPP.has(normalizeWhatsAppLine(row.number))))
    .map(publicWhatsAppLine);
}

function upsertWhatsAppLine(tenant: TenantId, number: string, label: string) {
  const blocked = royalWhatsAppBlocked(tenant, number);
  if (blocked) throw new Error(blocked);
  const existing = db.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? AND number = ?').get(tenant, number) as
    | { id: number; number: string; active: number; label: string | null; created_at: string }
    | undefined;
  if (existing) {
    if (label) db.prepare('UPDATE whatsapp_lines SET active = 1, label = ? WHERE id = ?').run(label, existing.id);
    else db.prepare('UPDATE whatsapp_lines SET active = 1 WHERE id = ?').run(existing.id);
    return publicWhatsAppLine(db.prepare('SELECT * FROM whatsapp_lines WHERE id = ?').get(existing.id) as typeof existing);
  }
  const created = nowIso();
  const result = db.prepare('INSERT INTO whatsapp_lines (tenant, number, active, label, created_at) VALUES (?, ?, 1, ?, ?)').run(tenant, number, label || null, created);
  return publicWhatsAppLine(db.prepare('SELECT * FROM whatsapp_lines WHERE id = ?').get(Number(result.lastInsertRowid)) as typeof existing);
}

function refLog(tenant: TenantId): string {
  return '[' + tenant.toUpperCase() + '][REF]';
}

console.log('[API] boot', HOST + ':' + PORT);

function loadDotEnv(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  fs.readFileSync(filePath, 'utf8').split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const index = trimmed.indexOf('=');
    if (index < 1) return;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
    process.env[key] = value;
  });
}

function allowedOrigin(req: http.IncomingMessage): string {
  const incoming = String(req.headers.origin || '');
  if (isLocalOrigin(incoming)) return incoming;
  return incoming || '*';
}

function send(res: http.ServerResponse, status: number, payload: unknown, origin: string): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...corsHeaders(origin),
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function makeToken(): string {
  return randomBytes(24).toString('hex');
}

function sha256(value: unknown): string | null {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

function asLead(row: unknown): LeadRow | null {
  if (!row || typeof row !== 'object') return null;
  const raw = row as LeadRow & { rowid?: number };
  const id = Number(raw.id || raw.rowid || 0);
  return { ...raw, id: id > 0 ? id : undefined, ad: Number(raw.ad) || 0 };
}

function getLeadById(id: number): LeadRow | null {
  return asLead(db.prepare('SELECT rowid, * FROM leads WHERE rowid = ?').get(id));
}

function purchasesForLead(lead: LeadRow): ReturnType<typeof publicPurchases> {
  const refs = leadPurchaseRefs(lead);
  if (!refs.length) return [];
  const placeholders = refs.map(() => '?').join(', ');
  const rows = db.prepare(
    'SELECT created_at, monto, event_id FROM purchases WHERE ref IN (' + placeholders + ') ORDER BY created_at ASC, id ASC',
  ).all(...refs) as Array<{ created_at: string; monto: number; event_id: string | null }>;
  return publicPurchases(rows);
}

function elsewhereMessage(code: string, current: TenantId): string {
  const raw = unwrapDisplayCode(code);
  if (!isPersonId(raw)) return '';
  const row = getLeadById(Number(raw));
  if (!row || leadTenant(row) === current) return '';
  return foreignRefMessage(leadTenant(row), current);
}

function getLeadByRef(ref: string): LeadRow | null {
  return asLead(db.prepare('SELECT rowid, * FROM leads WHERE ref = ?').get(ref));
}

function getLeadByLegacyRef(ref: string): LeadRow | null {
  return asLead(db.prepare('SELECT rowid, * FROM leads WHERE legacy_ref = ?').get(ref));
}

function findLead(code: string, tenant?: TenantId): LeadRow | null {
  const raw = unwrapDisplayCode(String(code || '').trim());
  if (!raw) return null;
  const letter = pickSearchRef(raw);
  let row: LeadRow | null = null;
  if (tenant) {
    row = asLead(db.prepare(
      'SELECT rowid, * FROM leads WHERE tenant = ? AND (CAST(rowid AS TEXT) = ? OR ref = ? OR legacy_ref = ?) ORDER BY rowid DESC LIMIT 1',
    ).get(tenant, raw, raw, letter || raw));
  }
  if (!row && isPersonId(raw)) row = getLeadById(Number(raw));
  if (!row) row = getLeadByRef(raw);
  if (!row && isPersonId(raw)) row = getLeadByRef(raw);
  if (!row && letter && isLegacyRef(letter)) row = getLeadByLegacyRef(letter) || getLeadByRef(letter);
  if (!row) return null;
  if (tenant && leadTenant(row) !== tenant) return null;
  return row;
}

function findGoldenUnsentReplacement(fbp: string, rotatedFrom: string): LeadRow | null {
  if (rotatedFrom) {
    const byPrior = asLead(db.prepare(
      'SELECT rowid, * FROM leads WHERE tenant = ? AND rotated_from = ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
    ).get('golden', rotatedFrom));
    if (byPrior) return byPrior;
  }
  if (isStableFbp(fbp)) {
    return asLead(db.prepare(
      'SELECT rowid, * FROM leads WHERE tenant = ? AND fbp = ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
    ).get('golden', fbp));
  }
  return null;
}

function latestGoldenByFbp(fbp: string): LeadRow | null {
  if (!isStableFbp(fbp)) return null;
  return asLead(db.prepare(
    'SELECT rowid, * FROM leads WHERE tenant = ? AND fbp = ? ORDER BY rowid DESC LIMIT 1',
  ).get('golden', fbp));
}

function insertLead(attr: Attribution, status: string, tenant: TenantId, _ip = '', _userAgent = '', rotateSentGolden = false, rotatedFrom = ''): LeadRow {
  const created = nowIso();
  const temp = 'TMP-' + randomBytes(8).toString('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (tenant === 'golden' && rotateSentGolden) {
      const replacement = findGoldenUnsentReplacement(attr.fbp, rotatedFrom);
      if (replacement) {
        const updated = updateAttribution(replacement, mergeAttribution(replacement, attr));
        db.exec('COMMIT');
        return updated;
      }
      const result = db.prepare(`
        INSERT INTO leads (
          ref, created_at, updated_at, status, tenant, ad,
          fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
          campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
          landing_url, referrer, telefono, rotated_from
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        temp, created, created, status, tenant, attr.ad > 0 ? attr.ad : null,
        attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
        attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
        attr.landing_url, attr.referrer, attr.telefono, rotatedFrom || null,
      );
      const id = Number(result.lastInsertRowid);
      db.prepare('UPDATE leads SET ref = ? WHERE rowid = ?').run(String(id), id);
      const row = getLeadById(id);
      if (!row) throw new Error('No se pudo crear el lead.');
      db.exec('COMMIT');
      return row;
    }
    // One stable _fbp → one REF per tenant. Never merge by IP/UA (that crossed clients).
    let twin: LeadRow | null = null;
    if (isStableFbp(attr.fbp)) {
      twin = asLead(db.prepare(
        'SELECT rowid, * FROM leads WHERE tenant = ? AND fbp = ? ORDER BY rowid DESC LIMIT 1',
      ).get(tenant, attr.fbp));
    }
    if (twin && goldenVisitNeedsNewRef(tenant, twin, rotateSentGolden)) twin = null;
    if (twin && tenant === 'golden' && !rotateSentGolden && leadWasHandedOff(twin)) {
      const unsent = findGoldenUnsentReplacement(attr.fbp, '');
      if (unsent) twin = unsent;
    }
    if (twin) {
      const updated = updateAttribution(twin, mergeAttribution(twin, attr), rotateSentGolden);
      db.exec('COMMIT');
      return updated;
    }
    const result = db.prepare(`
      INSERT INTO leads (
        ref, created_at, updated_at, status, tenant, ad,
        fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
        campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
        landing_url, referrer, telefono
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      temp, created, created, status, tenant, attr.ad > 0 ? attr.ad : null,
      attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
      attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
      attr.landing_url, attr.referrer, attr.telefono,
    );
    const id = Number(result.lastInsertRowid);
    db.prepare('UPDATE leads SET ref = ? WHERE rowid = ?').run(String(id), id);
    const row = getLeadById(id);
    if (!row) throw new Error('No se pudo crear el lead.');
    db.exec('COMMIT');
    return row;
  } catch (error) {
    db.exec('ROLLBACK');
    if (tenant === 'golden' && isUniqueConstraintError(error)) {
      const winner = findGoldenUnsentReplacement(attr.fbp, rotatedFrom);
      if (winner) return updateAttribution(winner, mergeAttribution(winner, attr), rotateSentGolden);
    }
    throw error;
  }
}

function findGoldenUnsentFbpOwner(fbp: string, exceptId: number): LeadRow | null {
  if (!isStableFbp(fbp)) return null;
  return asLead(db.prepare(
    'SELECT rowid, * FROM leads WHERE tenant = ? AND fbp = ? AND rowid != ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
  ).get('golden', fbp, exceptId));
}

function writeAttribution(lead: LeadRow, attr: Attribution): LeadRow {
  db.prepare(`
    UPDATE leads SET
      updated_at = ?,
      ad = ?,
      fbclid = ?, fbp = ?, fbc = ?,
      utm_source = ?, utm_medium = ?, utm_campaign = ?, utm_content = ?, utm_term = ?,
      campaign_id = ?, adset_id = ?, ad_id = ?,
      campaign_name = ?, adset_name = ?, ad_name = ?,
      landing_url = ?, referrer = ?, telefono = ?
    WHERE rowid = ?
  `).run(
    nowIso(),
    attr.ad > 0 ? attr.ad : (Number(lead.ad) > 0 ? Number(lead.ad) : null),
    attr.fbclid, attr.fbp, attr.fbc,
    attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
    attr.campaign_id, attr.adset_id, attr.ad_id,
    attr.campaign_name, attr.adset_name, attr.ad_name,
    attr.landing_url, attr.referrer, attr.telefono,
    lead.id,
  );
  const row = getLeadById(Number(lead.id));
  if (!row) throw new Error('No se pudo actualizar el lead.');
  return row;
}

function attributionWithoutTakenGoldenFbp(lead: LeadRow, attr: Attribution): Attribution {
  if (leadTenant(lead) !== 'golden' || leadWasHandedOff(lead) || !isStableFbp(attr.fbp) || !(Number(lead.id) > 0)) return attr;
  if (!findGoldenUnsentFbpOwner(attr.fbp, Number(lead.id))) return attr;
  return { ...attr, fbp: String(lead.fbp || '') };
}

function leadWithRequestGoldenFbp(lead: LeadRow, incoming: Attribution): LeadRow {
  if (leadTenant(lead) !== 'golden' || String(lead.fbp || '').trim() || !isStableFbp(incoming.fbp)) return lead;
  return { ...lead, fbp: incoming.fbp };
}

function storeGoldenFbpAfterHandoff(lead: LeadRow, fbp: string): LeadRow {
  if (leadTenant(lead) !== 'golden' || String(lead.fbp || '').trim() || !isStableFbp(fbp) || !(Number(lead.id) > 0)) return lead;
  const current = getLeadById(Number(lead.id));
  if (!current || !leadWasHandedOff(current) || String(current.fbp || '').trim()) return current || lead;
  db.prepare('UPDATE leads SET fbp = ?, updated_at = ? WHERE rowid = ? AND (fbp IS NULL OR fbp = \'\')').run(fbp, nowIso(), current.id);
  return getLeadById(Number(current.id)) || current;
}

function updateAttribution(lead: LeadRow, attr: Attribution, reuseGoldenFbpOwner = true): LeadRow {
  if (reuseGoldenFbpOwner && leadTenant(lead) === 'golden' && !leadWasHandedOff(lead) && isStableFbp(attr.fbp) && Number(lead.id) > 0) {
    const owner = findGoldenUnsentFbpOwner(attr.fbp, Number(lead.id));
    if (owner) return writeAttribution(owner, mergeAttribution(owner, attr));
  }
  const safe = reuseGoldenFbpOwner ? attr : attributionWithoutTakenGoldenFbp(lead, attr);
  try {
    return writeAttribution(lead, safe);
  } catch (error) {
    if (leadTenant(lead) !== 'golden' || !isUniqueConstraintError(error)) throw error;
    if (reuseGoldenFbpOwner) {
      const owner = findGoldenUnsentFbpOwner(attr.fbp, Number(lead.id) || 0);
      if (!owner) throw error;
      return writeAttribution(owner, mergeAttribution(owner, attr));
    }
    return writeAttribution(lead, { ...attr, fbp: String(lead.fbp || '') });
  }
}

function requestVisitorIp(req: http.IncomingMessage): string {
  return firstForwardedIp(
    String(req.headers['x-forwarded-for'] || ''),
    String(req.headers['x-real-ip'] || ''),
    String(req.headers['cf-connecting-ip'] || ''),
    req.socket.remoteAddress || '',
  );
}

function persistVisitorContext(lead: LeadRow, ip: string, userAgent: string): LeadRow {
  db.prepare(`
    UPDATE leads SET
      client_ip = CASE WHEN client_ip IS NULL OR client_ip = '' THEN ? ELSE client_ip END,
      user_agent = CASE WHEN user_agent IS NULL OR user_agent = '' THEN ? ELSE user_agent END,
      updated_at = ?
    WHERE rowid = ?
  `).run(ip, userAgent, nowIso(), lead.id);
  const row = getLeadById(Number(lead.id));
  if (!row) throw new Error('No se pudo guardar el contexto del visitante.');
  return row;
}

function attachLegacyRef(row: LeadRow, letter: string): LeadRow {
  if (!isLegacyRef(letter) || !row.id) return row;
  const taken = getLeadByLegacyRef(letter) || getLeadByRef(letter);
  if (taken && taken.id !== row.id) return row;
  db.prepare('UPDATE leads SET legacy_ref = ? WHERE rowid = ?').run(letter, row.id);
  return getLeadById(row.id) || row;
}

function goldenVisitRotation(requestedRef: unknown, incoming: Attribution, tenant: TenantId, rotateSentGolden: boolean): { attr: Attribution; rotatedFrom: string } {
  if (!(rotateSentGolden && tenant === 'golden')) return { attr: incoming, rotatedFrom: '' };
  let prior: LeadRow | null = null;
  const personId = pickPersonId(String(requestedRef || ''));
  if (personId) {
    const existing = findLead(personId, tenant);
    if (existing && leadWasHandedOff(existing)) prior = existing;
  }
  if (!prior) {
    const requested = pickSearchRef(String(requestedRef || ''));
    if (requested && isLegacyRef(requested)) {
      const existing = findLead(requested, tenant);
      if (existing && leadWasHandedOff(existing)) prior = existing;
    }
  }
  if (!prior) {
    const latest = latestGoldenByFbp(incoming.fbp);
    if (latest && leadWasHandedOff(latest)) prior = latest;
  }
  if (!prior) return { attr: incoming, rotatedFrom: '' };
  return { attr: carryGoldenAttribution(prior, incoming), rotatedFrom: publicCode(prior) };
}

function goldenRefAlreadyHandedOff(tenant: TenantId, lead: LeadRow): boolean {
  return tenant === 'golden' && leadWasHandedOff(lead);
}

function goldenReplacementForSentRef(sent: LeadRow, incoming: Attribution, ip: string, userAgent: string): LeadRow {
  const rotatedFrom = publicCode(sent);
  const carried = carryGoldenAttribution(sent, incoming);
  const attr = isStableFbp(carried.fbp) && findGoldenUnsentFbpOwner(carried.fbp, Number(sent.id) || 0)
    ? { ...carried, fbp: '' }
    : carried;
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = findGoldenUnsentReplacement('', rotatedFrom);
    if (existing) {
      const updated = updateAttribution(existing, mergeAttribution(existing, attr), false);
      db.exec('COMMIT');
      return persistVisitorContext(updated, ip, userAgent);
    }
    const created = nowIso();
    const temp = 'TMP-' + randomBytes(8).toString('hex');
    const result = db.prepare(`
      INSERT INTO leads (
        ref, created_at, updated_at, status, tenant, ad,
        fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
        campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
        landing_url, referrer, telefono, rotated_from
      ) VALUES (?, ?, ?, 'VISIT', 'golden', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      temp, created, created, attr.ad > 0 ? attr.ad : null,
      attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
      attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
      attr.landing_url, attr.referrer, attr.telefono, rotatedFrom,
    );
    const id = Number(result.lastInsertRowid);
    db.prepare('UPDATE leads SET ref = ? WHERE rowid = ?').run(String(id), id);
    const row = getLeadById(id);
    if (!row || publicCode(row) === rotatedFrom || leadWasHandedOff(row)) throw new Error('No se pudo emitir un REF nuevo.');
    db.exec('COMMIT');
    return persistVisitorContext(row, ip, userAgent);
  } catch (error) {
    db.exec('ROLLBACK');
    if (isUniqueConstraintError(error)) {
      const winner = findGoldenUnsentReplacement('', rotatedFrom);
      if (winner && publicCode(winner) !== rotatedFrom && !leadWasHandedOff(winner)) {
        return persistVisitorContext(winner, ip, userAgent);
      }
    }
    throw error;
  }
}

function upsertVisit(requestedRef: unknown, incoming: Attribution, tenant: TenantId, ip = '', userAgent = '', rotateSentGolden = false): LeadRow {
  const personId = pickPersonId(String(requestedRef || ''));
  if (personId) {
    const existing = findLead(personId, tenant);
    if (existing && !goldenVisitNeedsNewRef(tenant, existing, rotateSentGolden)) {
      const updated = updateAttribution(existing, mergeAttribution(existing, incoming), rotateSentGolden);
      console.log(refLog(tenant), 'persisted', publicCode(updated));
      return updated;
    }
  }
  const requested = pickSearchRef(String(requestedRef || ''));
  const rotation = goldenVisitRotation(requestedRef, incoming, tenant, rotateSentGolden);
  if (requested && isLegacyRef(requested)) {
    const existing = findLead(requested, tenant);
    if (existing && !goldenVisitNeedsNewRef(tenant, existing, rotateSentGolden)) {
      const updated = updateAttribution(existing, mergeAttribution(existing, incoming), rotateSentGolden);
      console.log(refLog(tenant), 'persisted', publicCode(updated), requested);
      return updated;
    }
    const created = attachLegacyRef(insertLead(rotation.attr, 'VISIT', tenant, ip, userAgent, rotateSentGolden, rotation.rotatedFrom), requested);
    console.log(refLog(tenant), 'created', publicCode(created), requested);
    return created;
  }
  const row = insertLead(rotation.attr, 'VISIT', tenant, ip, userAgent, rotateSentGolden, rotation.rotatedFrom);
  console.log(refLog(tenant), 'created', publicCode(row));
  return row;
}

function buildUserData(lead: LeadRow, extras: { client_ip_address?: string; client_user_agent?: string }): Record<string, unknown> {
  const userData: Record<string, unknown> = {};
  if (lead.fbp) userData.fbp = lead.fbp;
  if (lead.fbc) userData.fbc = lead.fbc;
  const phoneHash = sha256(lead.telefono);
  if (phoneHash) userData.ph = [phoneHash];
  const externalId = sha256(publicCode(lead));
  if (externalId) userData.external_id = [externalId];
  if (extras.client_ip_address) userData.client_ip_address = extras.client_ip_address;
  if (extras.client_user_agent) userData.client_user_agent = extras.client_user_agent;
  return userData;
}

function purchaseMetaFields(meta: MetaSendResult): { status: string; error: string | null; received: number | null } {
  const saved = meta.pixel1_ok || meta.pixel2_ok;
  return {
    status: meta.ok ? 'ok' : (saved ? 'partial' : 'error'),
    error: meta.ok ? null : metaFailureMessage(meta),
    received: meta.events_received == null ? null : meta.events_received,
  };
}

function writePurchaseMeta(eventId: string, leadRef: string, meta: MetaSendResult): { status: string; error: string | null; received: number | null } {
  const fields = purchaseMetaFields(meta);
  db.prepare('UPDATE purchases SET events_received = ?, meta_status = ?, meta_error = ? WHERE event_id = ?').run(
    fields.received, fields.status, fields.error, eventId,
  );
  db.prepare('UPDATE leads SET purchase_events_received = ?, purchase_meta_error = ? WHERE ref = ?').run(
    fields.received, fields.error, leadRef,
  );
  return fields;
}

async function sendPurchaseMeta(tenant: TenantConfig, lead: LeadRow, monto: number, eventId: string, eventTime?: number): Promise<MetaSendResult> {
  const payload = {
    event_name: 'Purchase' as const,
    event_id: eventId,
    event_time: eventTime,
    event_source_url: lead.landing_url || tenant.landingUrl,
    user_data: buildUserData(lead, {
      client_ip_address: storedOrRequest(lead.client_ip, ''),
      client_user_agent: storedOrRequest(lead.user_agent, ''),
    }),
    custom_data: purchaseCustomData(tenant.currency, monto, eventId),
  };
  try {
    let meta = await sendMetaEvent(tenant.meta, payload);
    if (!meta.pixel1_ok && !meta.pixel2_ok) meta = await sendMetaEvent(tenant.meta, payload);
    return meta;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error de Meta';
    return { ok: false, pixel1_ok: false, pixel2_ok: false, error: message };
  }
}

let retryingPurchases = false;
async function retryStuckPurchases(): Promise<void> {
  if (!dbReady || retryingPurchases) return;
  retryingPurchases = true;
  try {
    const cutoff = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(Date.now() - 25000).toISOString();
    const rows = db.prepare(`
      SELECT p.event_id, p.ref, p.monto, p.created_at, l.tenant, l.ref AS lead_ref
      ${PURCHASE_LEAD_JOIN}
      WHERE p.meta_status IN ('pending', 'error')
        AND p.created_at >= ?
        AND (p.meta_status != 'pending' OR p.created_at <= ?)
      GROUP BY p.id
      LIMIT 10
    `).all(cutoff, stale) as Array<{ event_id: string; ref: string; monto: number; created_at: string; tenant: string; lead_ref: string }>;
    for (const row of rows) {
      const tenantId = parseTenant(row.tenant) || 'royal';
      const tenant = tenantConfig(tenantId, process.env);
      const lead = findLead(row.ref, tenant.id);
      if (!lead) continue;
      const eventTime = Math.floor(new Date(row.created_at).getTime() / 1000);
      const meta = await sendPurchaseMeta(tenant, lead, Number(row.monto), row.event_id, eventTime);
      writePurchaseMeta(row.event_id, lead.ref, meta);
      console.log('[purchase] reintento', row.event_id, meta.ok ? 'ok' : metaFailureMessage(meta));
    }
  } catch (error) {
    console.log('[purchase] reintento falló', error instanceof Error ? error.message : error);
  } finally {
    retryingPurchases = false;
  }
}

const server = http.createServer(async (req, res) => {
  const origin = allowedOrigin(req);
  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    const royal = tenantConfig('royal', process.env);
    const kova = tenantConfig('kova', process.env);
    const fantastico = tenantConfig('fantastico', process.env);
    const paraguay = tenantConfig('paraguay', process.env);
    const golden = tenantConfig('golden', process.env);
    send(res, dbError ? 503 : 200, {
      ok: !dbError,
      db: dbReady,
      error: dbError || undefined,
      tenants: {
        royal: {
          pixel_id: royal.meta.PIXEL_ID,
          pixel_id_2: royal.meta.PIXEL_ID_2,
          token_configured: Boolean(royal.meta.META_ACCESS_TOKEN),
          token2_configured: Boolean(royal.meta.META_ACCESS_TOKEN_2),
        },
        kova: {
          pixel_id: kova.meta.PIXEL_ID,
          pixel_id_2: kova.meta.PIXEL_ID_2,
          token_configured: Boolean(kova.meta.META_ACCESS_TOKEN),
          token2_configured: Boolean(kova.meta.META_ACCESS_TOKEN_2),
        },
        fantastico: {
          pixel_id: fantastico.meta.PIXEL_ID,
          pixel_id_2: fantastico.meta.PIXEL_ID_2,
          token_configured: Boolean(fantastico.meta.META_ACCESS_TOKEN),
          token2_configured: Boolean(fantastico.meta.META_ACCESS_TOKEN_2),
        },
        paraguay: {
          pixel_id: paraguay.meta.PIXEL_ID,
          pixel_id_2: paraguay.meta.PIXEL_ID_2,
          token_configured: Boolean(paraguay.meta.META_ACCESS_TOKEN),
          token2_configured: Boolean(paraguay.meta.META_ACCESS_TOKEN_2),
        },
        golden: {
          pixel_id: golden.meta.PIXEL_ID,
          pixel_id_2: golden.meta.PIXEL_ID_2,
          token_configured: Boolean(golden.meta.META_ACCESS_TOKEN),
          token2_configured: Boolean(golden.meta.META_ACCESS_TOKEN_2),
        },
      },
      send_key_configured: Boolean(ENV.PURCHASE_SEND_KEY),
    }, origin);
    return;
  }

  if (!dbReady) {
    send(res, 503, { error: 'Iniciando.' }, origin);
    return;
  }

  try {

    if (req.method === 'POST' && url.pathname === '/api/visit') {
      const body = await readBody(req);
      if (!Object.keys(body).length) {
        send(res, 400, { error: 'Cuerpo inválido.' }, origin);
        return;
      }
      const tenant = tenantOf(req, url, body);
      const incoming = attributionFromBody({ ...body, a: body.a ?? body.ad ?? url.searchParams.get('a') });
      const ip = requestVisitorIp(req);
      const userAgent = asText(req.headers['user-agent'], 400);
      let lead = persistVisitorContext(
        upsertVisit(body.ref, incoming, tenant.id, ip, userAgent, true),
        ip,
        userAgent,
      );
      if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
        lead = persistVisitorContext(
          upsertVisit(publicCode(lead), incoming, tenant.id, ip, userAgent, true),
          ip,
          userAgent,
        );
      }
      if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
        send(res, 500, { error: 'No se pudo emitir un REF nuevo.' }, origin);
        return;
      }
      const code = publicCode(lead);
      console.log(refLog(tenant.id), 'returned to landing', code);
      void sendMetaEvent(tenant.meta, {
        event_name: 'PageView',
        event_id: pageViewEventId(code),
        event_source_url: lead.landing_url || tenant.landingUrl,
        user_data: buildUserData(lead, {
          client_ip_address: requestVisitorIp(req),
          client_user_agent: asText(req.headers['user-agent'], 400),
        }),
        custom_data: {},
      });
      console.log('[visit] Lead guardado ' + tenant.id);
      send(res, 200, { ok: true, ref: code, id: lead.id, a: Number(lead.ad) || 0, status: lead.status, tenant: tenant.id }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/lead') {
      const body = await readBody(req);
      if (!Object.keys(body).length) {
        send(res, 400, { error: 'Cuerpo inválido.' }, origin);
        return;
      }
      const tenant = tenantOf(req, url, body);
      const ip = requestVisitorIp(req);
      const userAgent = asText(req.headers['user-agent'], 400);
      const incoming = attributionFromBody({ ...body, a: body.a ?? body.ad ?? url.searchParams.get('a') });
      let lead = persistVisitorContext(upsertVisit(body.ref, incoming, tenant.id, ip, userAgent), ip, userAgent);
      if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
        storeGoldenFbpAfterHandoff(lead, incoming.fbp);
        lead = goldenReplacementForSentRef(lead, incoming, ip, userAgent);
      }
      if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
        send(res, 500, { error: 'No se pudo emitir un REF nuevo.' }, origin);
        return;
      }
      const code = publicCode(lead);
      const eventId = asText(body.event_id, 80) || ('lead_' + code);
      const visitorData = buildUserData(leadWithRequestGoldenFbp(lead, incoming), {
        client_ip_address: ip,
        client_user_agent: userAgent,
      });
      void sendMetaEvent(tenant.meta, {
        event_name: 'InitiateCheckout',
        event_id: checkoutEventId(code),
        event_source_url: lead.landing_url || tenant.landingUrl,
        user_data: visitorData,
        custom_data: {},
      });
      // Count in the panel as soon as the CTA fires — do not wait for Meta.
      // Same pattern as /api/purchase: persist first, send CAPI in background.
      if (lead.lead_enviado || lead.lead_sent_at) {
        storeGoldenFbpAfterHandoff(lead, incoming.fbp);
        console.log('[lead] Lead omitido, ya enviado');
        send(res, 200, { ok: true, ref: code, id: lead.id, a: Number(lead.ad) || 0, event_id: lead.lead_event_id || eventId, already_sent: true, tenant: tenant.id }, origin);
        if (!lead.lead_enviado) {
          void sendMetaEvent(tenant.meta, {
            event_name: 'Lead',
            event_id: lead.lead_event_id || eventId,
            event_source_url: lead.landing_url || tenant.landingUrl,
            user_data: visitorData,
            custom_data: {},
          }).then((meta) => {
            db.prepare(`
              UPDATE leads SET
                lead_enviado = ?,
                lead_events_received = ?,
                lead_meta_error = ?,
                updated_at = ?
              WHERE ref = ?
            `).run(
              (meta.pixel1_ok || meta.pixel2_ok) ? 1 : 0,
              meta.events_received == null ? null : meta.events_received,
              meta.ok ? null : metaFailureMessage(meta),
              nowIso(),
              lead.ref,
            );
          });
        }
        return;
      }
      const sentAt = nowIso();
      db.prepare(`
        UPDATE leads SET
          updated_at = ?,
          status = CASE WHEN status = 'PURCHASE' THEN status ELSE 'LEAD' END,
          lead_event_id = ?,
          lead_sent_at = COALESCE(lead_sent_at, ?)
        WHERE ref = ?
      `).run(sentAt, eventId, sentAt, lead.ref);
      storeGoldenFbpAfterHandoff(lead, incoming.fbp);
      send(res, 200, {
        ok: true,
        ref: code,
        id: lead.id,
        a: Number(lead.ad) || 0,
        event_id: eventId,
        saved: true,
        tenant: tenant.id,
      }, origin);
      void sendMetaEvent(tenant.meta, {
        event_name: 'Lead',
        event_id: eventId,
        event_source_url: lead.landing_url || tenant.landingUrl,
        user_data: visitorData,
        custom_data: {},
      }).then((meta) => {
        db.prepare(`
          UPDATE leads SET
            lead_enviado = ?,
            lead_events_received = ?,
            lead_meta_error = ?,
            updated_at = ?
          WHERE ref = ?
        `).run(
          (meta.pixel1_ok || meta.pixel2_ok) ? 1 : 0,
          meta.events_received == null ? null : meta.events_received,
          meta.ok ? null : metaFailureMessage(meta),
          nowIso(),
          lead.ref,
        );
        console.log('[lead] Lead pixel1_ok=' + String(meta.pixel1_ok) + ' pixel2_ok=' + String(meta.pixel2_ok) + (meta.ok ? '' : ' :: ' + metaFailureMessage(meta)));
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const body = await readBody(req);
      if (!ENV.PURCHASE_SEND_KEY) {
        send(res, 503, { error: 'Falta PURCHASE_SEND_KEY en .dev.vars' }, origin);
        return;
      }
      if (asText(body.key, 200) !== ENV.PURCHASE_SEND_KEY) {
        send(res, 401, { error: 'Clave inválida' }, origin);
        return;
      }
      const token = makeToken();
      const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      db.prepare('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)').run(token, nowIso(), expires);
      console.log('[auth] Sesión creada');
      send(res, 200, { ok: true, token, expires_at: expires }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/search') {
      const tenant = tenantOf(req, url);
      const q = asText(url.searchParams.get('q'), 300);
      if (!q) {
        send(res, 400, { error: 'Escribí el número de persona o un teléfono.' }, origin);
        return;
      }
      let row = null;
      const searchRef = pickSearchRef(q);
      console.log(refLog(tenant.id), 'search requested', searchRef || q);
      if (searchRef) row = findLead(searchRef, tenant.id);
      const phone = normalizePhone(q);
      if (!row && phone) {
        row = asLead(db.prepare('SELECT rowid, * FROM leads WHERE telefono = ? AND tenant = ? ORDER BY created_at DESC LIMIT 1').get(phone, tenant.id));
      }
      if (!row) row = findLead(q, tenant.id);
      if (!row) {
        console.log(refLog(tenant.id), 'not found', searchRef || q);
        send(res, 404, { error: elsewhereMessage(searchRef || q, tenant.id) || 'Código no encontrado' }, origin);
        return;
      }
      console.log(refLog(tenant.id), 'found', row.ref);
      send(res, 200, { ok: true, lead: publicLead(row), purchases: purchasesForLead(row) }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/purchase') {
      const body = await readBody(req);
      const tenant = tenantOf(req, url, body);
      const ref = pickSearchRef(asText(body.ref, 300)) || unwrapDisplayCode(asText(body.ref, 40)) || asText(body.ref, 20);
      const monto = Number(body.monto);
      const force = Boolean(body.force);
      if (!ref) {
        send(res, 400, { error: 'Falta el código.' }, origin);
        return;
      }
      if (!Number.isFinite(monto) || monto <= 0) {
        send(res, 400, { error: 'Monto inválido.' }, origin);
        return;
      }
      const lead = findLead(ref, tenant.id);
      if (!lead) {
        console.log('[purchase] Código no encontrado');
        send(res, 404, { error: elsewhereMessage(ref, tenant.id) || 'Código no encontrado.' }, origin);
        return;
      }
      const alreadyHadPurchase = Boolean(lead.purchase_enviado);
      const code = publicCode(lead);
      if (tenant.id === 'paraguay' && alreadyHadPurchase) {
        const same = db.prepare(
          'SELECT event_id, monto, created_at FROM purchases WHERE ref = ? AND ABS(monto - ?) < 0.01 ORDER BY created_at DESC LIMIT 1',
        ).get(code, monto) as { event_id: string; monto: number; created_at: string } | undefined;
        if (same) {
          send(res, 409, { error: 'Compra ya registrada', already: true, ref: code, monto, event_id: same.event_id, fecha_purchase: same.created_at }, origin);
          return;
        }
      }
      const eventId = purchaseEventId(code);
      const created = nowIso();
      db.prepare(`
        INSERT INTO purchases (
          ref, monto, event_id, created_at,
          campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
          events_received, meta_status, meta_error, forced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        code, monto, eventId, created,
        lead.campaign_id, lead.campaign_name, lead.adset_id, lead.adset_name, lead.ad_id, lead.ad_name,
        null,
        'pending',
        null,
        (force || alreadyHadPurchase) ? 1 : 0,
      );
      db.prepare(`
        UPDATE leads SET
          updated_at = ?, status = 'PURCHASE', purchase_enviado = 1,
          purchase_event_id = ?, monto_purchase = ?, fecha_purchase = ?
        WHERE ref = ?
      `).run(created, eventId, monto, created, lead.ref);
      send(res, 200, {
        ok: true,
        saved: true,
        meta_ok: true,
        pixel1_ok: true,
        ref: code,
        id: lead.id,
        a: Number(lead.ad) || 0,
        monto,
        event_id: eventId,
        fecha_purchase: created,
        lead: publicLead(getLeadById(Number(lead.id))),
        purchases: purchasesForLead(lead),
      }, origin);
      void sendPurchaseMeta(tenant, lead, monto, eventId).then((meta) => {
        writePurchaseMeta(eventId, lead.ref, meta);
        console.log('[purchase] Purchase guardado pixel1_ok=' + String(meta.pixel1_ok) + ' pixel2_ok=' + String(meta.pixel2_ok) + (meta.ok ? '' : ' :: ' + metaFailureMessage(meta)));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/spend') {
      const tenant = tenantOf(req, url);
      const range = parseStatsRange(url.searchParams.get('range'));
      const window = spendWindow(range, statsTimezone(tenant.id));
      const rows = window.from && window.to
        ? db.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? AND day >= ? AND day <= ? ORDER BY day').all(tenant.id, window.from, window.to)
        : db.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? ORDER BY day').all(tenant.id);
      const summary = summarizeSpend(rows as Array<{ day: string; usd: number; fx: number; updated_at: string }>);
      const current = summary.items.find((row) => row.day === window.editDay);
      send(res, 200, {
        ok: true,
        range,
        day: window.editDay,
        usd: summary.usd,
        ars: summary.ars,
        current_usd: current ? current.usd : 0,
        current_fx: current ? current.fx : 0,
        items: summary.items,
      }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/spend') {
      const body = await readBody(req);
      const tenant = tenantOf(req, url, body);
      const window = spendWindow(parseStatsRange(body.range), statsTimezone(tenant.id));
      const day = isYmd(body.day) ? String(body.day) : window.editDay;
      const usd = Number(body.usd);
      const fx = Number(body.fx);
      if (!(usd >= 0) || !Number.isFinite(usd)) {
        send(res, 400, { error: 'Ingresá el gasto en dólares.' }, origin);
        return;
      }
      if (!(fx >= 0) || !Number.isFinite(fx)) {
        send(res, 400, { error: 'Ingresá la cotización.' }, origin);
        return;
      }
      db.prepare(`
        INSERT INTO ad_spend (tenant, day, usd, fx, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(tenant, day) DO UPDATE SET usd = excluded.usd, fx = excluded.fx, updated_at = excluded.updated_at
      `).run(tenant.id, day, Math.round(usd * 100) / 100, Math.round(fx * 100) / 100, nowIso());
      const row = db.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? AND day = ?').get(tenant.id, day) as { day: string; usd: number; fx: number; updated_at: string };
      send(res, 200, { ok: true, ...summarizeSpend([row]), day: row.day, current_usd: row.usd, current_fx: row.fx }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/stats') {
      const tenant = tenantOf(req, url);
      const leads = db.prepare(
        'SELECT ref, lead_enviado, purchase_enviado, lead_sent_at, created_at FROM leads WHERE tenant = ?',
      ).all(tenant.id) as Array<{
        ref: string;
        lead_enviado: number;
        purchase_enviado: number;
        lead_sent_at: string | null;
        created_at: string;
      }>;
      const purchases = db.prepare(
        'SELECT p.ref, p.monto, p.created_at ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? GROUP BY p.id',
      ).all(tenant.id) as Array<{
        ref: string;
        monto: number;
        created_at: string;
      }>;
      send(res, 200, buildStats(parseStatsRange(url.searchParams.get('range')), leads, purchases, statsTimezone(tenant.id)), origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/purchases') {
      const tenant = tenantOf(req, url);
      const q = asText(url.searchParams.get('q'), 80);
      const code = pickSearchRef(q) || q.trim();
      const rows = q
        ? db.prepare('SELECT p.* ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? AND (p.ref LIKE ? OR CAST(l.rowid AS TEXT) = ?) GROUP BY p.id ORDER BY p.created_at DESC LIMIT 5000').all(tenant.id, '%' + code.toUpperCase() + '%', code)
        : db.prepare('SELECT p.* ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? GROUP BY p.id ORDER BY p.created_at DESC LIMIT 5000').all(tenant.id);
      send(res, 200, { ok: true, purchases: rows }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/leads') {
      const tenant = tenantOf(req, url);
      const q = asText(url.searchParams.get('q'), 80);
      const code = pickSearchRef(q) || q;
      let rows: LeadRow[];
      if (q) {
        const phone = normalizePhone(q);
        if (phone) {
          rows = db.prepare('SELECT rowid, * FROM leads WHERE tenant = ? AND (telefono = ? OR ref LIKE ? OR legacy_ref LIKE ? OR CAST(rowid AS TEXT) = ?) ORDER BY created_at DESC LIMIT 200').all(tenant.id, phone, '%' + code.toUpperCase() + '%', '%' + code.toUpperCase() + '%', code) as LeadRow[];
        } else {
          rows = db.prepare('SELECT rowid, * FROM leads WHERE tenant = ? AND (ref LIKE ? OR legacy_ref LIKE ? OR CAST(rowid AS TEXT) = ?) ORDER BY created_at DESC LIMIT 200').all(tenant.id, '%' + code.toUpperCase() + '%', '%' + code.toUpperCase() + '%', code) as LeadRow[];
        }
      } else {
        rows = db.prepare('SELECT rowid, * FROM leads WHERE tenant = ? ORDER BY created_at DESC LIMIT 200').all(tenant.id) as LeadRow[];
      }
      send(res, 200, { ok: true, leads: rows.map((row) => publicLead(asLead(row))) }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/whatsapp-lines') {
      const tenant = tenantOf(req, url);
      const lines = listWhatsAppLines(tenant.id, true)
        .map((line) => line?.number)
        .filter((number): number is string => Boolean(number))
        .filter((number) => !(tenant.id === 'royal' && BLOCKED_ROYAL_WHATSAPP.has(normalizeWhatsAppLine(number))));
      send(res, 200, { ok: true, numbers: lines }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/whatsapp-lines/admin') {
      const tenant = tenantOf(req, url);
      send(res, 200, { ok: true, lines: listWhatsAppLines(tenant.id, false) }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/whatsapp-lines') {
      const body = await readBody(req);
      const tenant = tenantOf(req, url, body);
      const number = normalizeWhatsAppLine(body.number || body.phone);
      if (!number) {
        send(res, 400, { error: 'Número inválido. Usá el formato 549… o 595…' }, origin);
        return;
      }
      const blocked = royalWhatsAppBlocked(tenant.id, number);
      if (blocked) {
        send(res, 400, { error: blocked }, origin);
        return;
      }
      const label = asText(body.label, 40);
      try {
        const line = upsertWhatsAppLine(tenant.id, number, label);
        send(res, 200, { ok: true, line }, origin);
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : 'No se pudo guardar la línea.' }, origin);
      }
      return;
    }

    if (req.method === 'PATCH' && url.pathname === '/api/whatsapp-lines') {
      const body = await readBody(req);
      const tenant = tenantOf(req, url, body);
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        send(res, 400, { error: 'Falta el id de la línea.' }, origin);
        return;
      }
      const row = db.prepare('SELECT * FROM whatsapp_lines WHERE id = ? AND tenant = ?').get(id, tenant.id) as
        | { id: number; number: string; active: number; label: string | null; created_at: string }
        | undefined;
      if (!row) {
        send(res, 404, { error: 'Línea no encontrada.' }, origin);
        return;
      }
      const active = body.active === false || body.active === 0 || body.active === '0' ? 0 : 1;
      if (active) {
        const blocked = royalWhatsAppBlocked(tenant.id, row.number);
        if (blocked) {
          send(res, 400, { error: blocked }, origin);
          return;
        }
      }
      db.prepare('UPDATE whatsapp_lines SET active = ? WHERE id = ?').run(active, id);
      const updated = db.prepare('SELECT * FROM whatsapp_lines WHERE id = ?').get(id) as typeof row;
      send(res, 200, { ok: true, line: publicWhatsAppLine(updated) }, origin);
      return;
    }

    if (req.method === 'DELETE' && url.pathname === '/api/whatsapp-lines') {
      const body = await readBody(req);
      const tenant = tenantOf(req, url, body);
      const id = Number(body.id || url.searchParams.get('id'));
      if (!Number.isInteger(id) || id <= 0) {
        send(res, 400, { error: 'Falta el id de la línea.' }, origin);
        return;
      }
      const row = db.prepare('SELECT * FROM whatsapp_lines WHERE id = ? AND tenant = ?').get(id, tenant.id) as
        | { id: number }
        | undefined;
      if (!row) {
        send(res, 404, { error: 'Línea no encontrada.' }, origin);
        return;
      }
      db.prepare('DELETE FROM whatsapp_lines WHERE id = ? AND tenant = ?').run(id, tenant.id);
      send(res, 200, { ok: true }, origin);
      return;
    }

    if (url.pathname === '/api/metrics' || url.pathname === '/api/metrics/quote' || url.pathname === '/api/metrics/spend') {
      if (!adminToken(req)) {
        send(res, 401, { error: 'Esta sección es solo para administradores.' }, origin);
        return;
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/metrics/quote') {
      const kind = url.searchParams.get('kind') === 'blue' ? 'blue' : url.searchParams.get('kind') === 'oficial' ? 'oficial' : '';
      const day = String(url.searchParams.get('day') || '');
      if (!kind || !isYmd(day)) {
        send(res, 400, { error: 'Elegí oficial o blue, y una fecha.' }, origin);
        return;
      }
      const quote = await cachedArsQuote(kind, day);
      if (!quote) {
        send(res, 502, { error: 'No pude consultar el dólar. Podés cargar la cotización a mano.' }, origin);
        return;
      }
      send(res, 200, { ok: true, kind: quote.kind, venta: quote.venta, fecha: quote.fecha, requested_day: quote.requested_day }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/metrics') {
      const requested = String(url.searchParams.get('project') || 'paraguay');
      const ids = requested === 'all' ? [...PROJECTS] : PROJECTS.filter((id) => id === requested);
      if (!ids.length) {
        send(res, 400, { error: 'Proyecto inválido.' }, origin);
        return;
      }
      const range = String(url.searchParams.get('range') || 'today');
      const reports = [];
      for (const id of ids) {
        const window = metricsWindow({
          range,
          from: String(url.searchParams.get('from') || ''),
          to: String(url.searchParams.get('to') || ''),
          timeZone: statsTimezone(id),
        });
        if ('error' in window) {
          send(res, 400, { error: window.error }, origin);
          return;
        }
        const source = profitSource(id);
        reports.push(buildProjectProfit({
          tenant: id,
          from: window.from,
          to: window.to,
          leads: source.leads,
          purchases: source.purchases,
          spend: source.spend(window.from, window.to),
          env: process.env,
        }));
      }
      send(res, 200, {
        ok: true,
        projects: PROJECTS.map((id) => ({
          id,
          name: PROJECT_NAMES[id],
          landing: tenantConfig(id, process.env).landingUrl,
        })),
        reports,
      }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/metrics/spend') {
      const body = await readBody(req);
      const tenant = parseTenant(body.project || body.tenant);
      const day = String(body.day || '');
      const usd = Number(body.usd);
      const kindRaw = String(body.fx_kind || '');
      const kind = kindRaw === 'oficial' || kindRaw === 'blue' || kindRaw === 'manual' ? kindRaw : '';
      let fxArs = Number(body.fx_ars);
      if (!tenant) {
        send(res, 400, { error: 'Elegí el proyecto.' }, origin);
        return;
      }
      if (!isYmd(day)) {
        send(res, 400, { error: 'Fecha inválida.' }, origin);
        return;
      }
      if (!Number.isFinite(usd) || usd < 0) {
        send(res, 400, { error: 'Ingresá el gasto en dólares.' }, origin);
        return;
      }
      if (!kind) {
        send(res, 400, { error: 'Elegí dólar oficial, blue o una cotización manual.' }, origin);
        return;
      }
      let storedKind = kind;
      let quoteFecha = '';
      if (kind === 'manual') {
        if (!(fxArs > 0)) {
          send(res, 400, { error: 'Ingresá la cotización en pesos.' }, origin);
          return;
        }
      } else if (!(fxArs > 0)) {
        const quote = await cachedArsQuote(kind, day);
        if (!quote) {
          send(res, 502, { error: 'No pude consultar el dólar. Cargá la cotización a mano.' }, origin);
          return;
        }
        fxArs = quote.venta;
        quoteFecha = quote.fecha;
      } else {
        const quote = await cachedArsQuote(kind, day);
        quoteFecha = quote?.fecha || '';
        if (quote && Math.abs(quote.venta - fxArs) >= 0.01) storedKind = 'manual';
      }
      const savedAt = nowIso();
      db.prepare(`
        INSERT INTO ad_spend (tenant, day, usd, fx, fx_ars, fx_kind, updated_at)
        VALUES (?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(tenant, day) DO UPDATE SET
          usd = excluded.usd,
          fx_ars = excluded.fx_ars,
          fx_kind = excluded.fx_kind,
          updated_at = excluded.updated_at
      `).run(tenant, day, Math.round(usd * 100) / 100, Math.round(fxArs * 100) / 100, storedKind, savedAt);
      const row = db.prepare('SELECT day, usd, fx, fx_ars, fx_kind, updated_at FROM ad_spend WHERE tenant = ? AND day = ?').get(tenant, day);
      send(res, 200, { ok: true, project: tenant, quote_fecha: quoteFecha, spend: row }, origin);
      return;
    }

    const leadMatch = url.pathname.match(/^\/api\/lead\/([^/]+)$/);
    if (req.method === 'GET' && leadMatch) {
      const tenant = tenantOf(req, url);
      const row = findLead(decodeURIComponent(leadMatch[1]), tenant.id);
      if (!row) {
        send(res, 404, { error: 'Código no encontrado' }, origin);
        return;
      }
      send(res, 200, { ok: true, lead: publicLead(row) }, origin);
      return;
    }

    send(res, 404, { error: 'Ruta no encontrada.' }, origin);
  } catch (err) {
    console.log('[api] Error interno', err instanceof Error ? err.message : err);
    send(res, 500, { error: 'Error interno.' }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log('[API] http://' + HOST + ':' + PORT);
  console.log('[API] db ' + dbPath, (!TEST_ISOLATE && process.env.RAILWAY_VOLUME_MOUNT_PATH) ? 'persistent-volume' : 'local-data-dir');
  const royal = tenantConfig('royal', process.env);
  const kova = tenantConfig('kova', process.env);
  const fantastico = tenantConfig('fantastico', process.env);
  const paraguay = tenantConfig('paraguay', process.env);
  const golden = tenantConfig('golden', process.env);
  if (!ENV.PURCHASE_SEND_KEY) console.log('[API] Falta PURCHASE_SEND_KEY');
  if (!royal.meta.META_ACCESS_TOKEN) console.log('[API][ROYAL] META_ACCESS_TOKEN pendiente');
  if (!kova.meta.META_ACCESS_TOKEN) console.log('[API][KOVA] KOVA_META_ACCESS_TOKEN pendiente');
  if (!fantastico.meta.META_ACCESS_TOKEN) console.log('[API][FANTASTICO] FANTASTICO_META_ACCESS_TOKEN pendiente');
  if (!fantastico.meta.META_ACCESS_TOKEN_2) console.log('[API][FANTASTICO] FANTASTICO_META_ACCESS_TOKEN_2 pendiente');
  if (!paraguay.meta.META_ACCESS_TOKEN) console.log('[API][PARAGUAY] PARAGUAY_META_ACCESS_TOKEN pendiente');
  if (!golden.meta.META_ACCESS_TOKEN) console.log('[API][GOLDEN] GOLDEN_META_ACCESS_TOKEN pendiente');
  setImmediate(() => {
    try {
      openDatabase();
    } catch (error) {
      dbError = error instanceof Error ? error.message : String(error);
      console.error('[API] db init failed', error);
    }
  });
});
