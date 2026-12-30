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
  type MetaSendResult,
  type LeadRow,
  type TenantConfig,
  type TenantId,
  type TenantEnvSource,
} from './shared.ts';

type Env = {
  DB: D1Database;
  META_ACCESS_TOKEN?: string;
  META_ACCESS_TOKEN_2?: string;
  PURCHASE_SEND_KEY?: string;
  META_TEST_EVENT_CODE?: string;
  PIXEL_ID?: string;
  PIXEL_ID_2?: string;
  LANDING_URL?: string;
  ALLOWED_ORIGIN?: string;
  KOVA_PIXEL_ID?: string;
  KOVA_PIXEL_ID_2?: string;
  KOVA_META_ACCESS_TOKEN?: string;
  KOVA_META_ACCESS_TOKEN_2?: string;
  KOVA_LANDING_URL?: string;
  FANTASTICO_PIXEL_ID?: string;
  FANTASTICO_PIXEL_ID_2?: string;
  FANTASTICO_META_ACCESS_TOKEN?: string;
  FANTASTICO_META_ACCESS_TOKEN_2?: string;
  FANTASTICO_LANDING_URL?: string;
  PARAGUAY_PIXEL_ID?: string;
  PARAGUAY_PIXEL_ID_2?: string;
  PARAGUAY_META_ACCESS_TOKEN?: string;
  PARAGUAY_META_ACCESS_TOKEN_2?: string;
  PARAGUAY_LANDING_URL?: string;
  PARAGUAY_PANEL_URL?: string;
};

const hits = new Map<string, number[]>();

/** Cloudflare Workers runtime; kept local so Node typecheck still works. */
type WorkerExecutionContext = { waitUntil(promise: Promise<unknown>): void };

function allowedOrigin(request: Request, env: Env): string {
  const incoming = request.headers.get('Origin') || '';
  if (isLocalOrigin(incoming)) return incoming;
  if (env.ALLOWED_ORIGIN && env.ALLOWED_ORIGIN !== '*') {
    return incoming === env.ALLOWED_ORIGIN ? incoming : env.ALLOWED_ORIGIN;
  }
  return incoming || '*';
}

function json(status: number, payload: unknown, origin: string): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(origin),
    },
  });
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

function makeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(value: unknown): Promise<string | null> {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  const data = new TextEncoder().encode(normalized);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function rateLimited(ip: string): boolean {
  if (!ip) return false;
  const now = Date.now();
  const current = (hits.get(ip) || []).filter((time) => now - time < 15 * 60 * 1000);
  current.push(now);
  hits.set(ip, current);
  return current.length > 200;
}

function clientIp(request: Request): string {
  return firstForwardedIp(
    request.headers.get('x-forwarded-for'),
    request.headers.get('x-real-ip'),
    request.headers.get('CF-Connecting-IP'),
    request.headers.get('cf-connecting-ip'),
  );
}

async function persistVisitorContext(db: D1Database, lead: LeadRow, ip: string, userAgent: string): Promise<LeadRow> {
  await db.prepare(`
    UPDATE leads SET
      client_ip = CASE WHEN client_ip IS NULL OR client_ip = '' THEN ? ELSE client_ip END,
      user_agent = CASE WHEN user_agent IS NULL OR user_agent = '' THEN ? ELSE user_agent END,
      updated_at = ?
    WHERE id = ?
  `).bind(ip, userAgent, nowIso(), lead.id).run();
  const row = await getLeadById(db, Number(lead.id));
  if (!row) throw new Error('No se pudo guardar el contexto del visitante.');
  return row;
}

function tenantOf(request: Request, env: Env, body?: Record<string, unknown>): TenantConfig {
  const url = new URL(request.url);
  return tenantConfig(resolveTenantId({
    bodyTenant: body?.tenant,
    headerTenant: request.headers.get('x-tenant'),
    queryTenant: url.searchParams.get('tenant'),
    origin: request.headers.get('Origin') || '',
    landingUrl: String(body?.landing_url || ''),
    env: env as TenantEnvSource,
  }), env as TenantEnvSource);
}

function refLog(tenant: TenantId): string {
  return '[' + tenant.toUpperCase() + '][REF]';
}

async function getLeadById(db: D1Database, id: number): Promise<LeadRow | null> {
  return (await db.prepare('SELECT * FROM leads WHERE id = ?').bind(id).first()) as LeadRow | null;
}

async function purchasesForLead(db: D1Database, lead: LeadRow): Promise<ReturnType<typeof publicPurchases>> {
  const refs = leadPurchaseRefs(lead);
  if (!refs.length) return [];
  const placeholders = refs.map(() => '?').join(', ');
  const result = await db.prepare(
    'SELECT created_at, monto, event_id FROM purchases WHERE ref IN (' + placeholders + ') ORDER BY created_at ASC, id ASC',
  ).bind(...refs).all();
  return publicPurchases((result.results || []) as Array<{ created_at: string; monto: number; event_id: string | null }>);
}

async function getLeadByRef(db: D1Database, ref: string): Promise<LeadRow | null> {
  return (await db.prepare('SELECT * FROM leads WHERE ref = ?').bind(ref).first()) as LeadRow | null;
}

async function getLeadByLegacyRef(db: D1Database, ref: string): Promise<LeadRow | null> {
  return (await db.prepare('SELECT * FROM leads WHERE legacy_ref = ?').bind(ref).first()) as LeadRow | null;
}

async function findLead(db: D1Database, code: string, tenant?: TenantId): Promise<LeadRow | null> {
  const raw = unwrapDisplayCode(String(code || '').trim());
  if (!raw) return null;
  const letter = pickSearchRef(raw);
  let row: LeadRow | null = null;
  if (tenant) {
    row = await db.prepare(
      'SELECT * FROM leads WHERE tenant = ? AND (CAST(rowid AS TEXT) = ? OR ref = ? OR legacy_ref = ?) ORDER BY rowid DESC LIMIT 1',
    ).bind(tenant, raw, raw, letter || raw).first() as LeadRow | null;
  }
  if (!row && isPersonId(raw)) row = await getLeadById(db, Number(raw));
  if (!row) row = await getLeadByRef(db, raw);
  if (!row && letter && isLegacyRef(letter)) row = await getLeadByLegacyRef(db, letter) || await getLeadByRef(db, letter);
  if (!row) return null;
  if (tenant && leadTenant(row) !== tenant) return null;
  return row;
}

async function findGoldenUnsentReplacement(db: D1Database, fbp: string, rotatedFrom: string): Promise<LeadRow | null> {
  if (rotatedFrom) {
    const byPrior = await db.prepare(
      'SELECT * FROM leads WHERE tenant = ? AND rotated_from = ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
    ).bind('golden', rotatedFrom).first() as LeadRow | null;
    if (byPrior) return byPrior;
  }
  if (isStableFbp(fbp)) {
    return await db.prepare(
      'SELECT * FROM leads WHERE tenant = ? AND fbp = ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
    ).bind('golden', fbp).first() as LeadRow | null;
  }
  return null;
}

async function latestGoldenByFbp(db: D1Database, fbp: string): Promise<LeadRow | null> {
  if (!isStableFbp(fbp)) return null;
  return await db.prepare(
    'SELECT * FROM leads WHERE tenant = ? AND fbp = ? ORDER BY rowid DESC LIMIT 1',
  ).bind('golden', fbp).first() as LeadRow | null;
}

const goldenRotateChains = new Map<string, Promise<unknown>>();

async function withGoldenRotateLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (!key) return work();
  const previous = goldenRotateChains.get(key) || Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  goldenRotateChains.set(key, chained);
  await previous.catch(() => {});
  try {
    return await work();
  } finally {
    release();
    if (goldenRotateChains.get(key) === chained) goldenRotateChains.delete(key);
  }
}

async function insertGoldenRotatedLead(db: D1Database, attr: Attribution, status: string, rotatedFrom: string): Promise<LeadRow> {
  const replacement = await findGoldenUnsentReplacement(db, attr.fbp, rotatedFrom);
  if (replacement) return updateAttribution(db, replacement, mergeAttribution(replacement, attr));
  const created = nowIso();
  const temp = 'TMP-' + makeToken().slice(0, 16);
  try {
    const result = await db.prepare(`
      INSERT INTO leads (
        ref, created_at, updated_at, status, tenant, ad,
        fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
        campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
        landing_url, referrer, telefono, rotated_from
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      temp, created, created, status, 'golden', attr.ad > 0 ? attr.ad : null,
      attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
      attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
      attr.landing_url, attr.referrer, attr.telefono, rotatedFrom || null,
    ).run();
    const id = Number(result.meta.last_row_id);
    await db.prepare('UPDATE leads SET ref = ? WHERE id = ?').bind(String(id), id).run();
    const row = await getLeadById(db, id);
    if (!row) throw new Error('No se pudo crear el lead.');
    return row;
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const winner = await findGoldenUnsentReplacement(db, attr.fbp, rotatedFrom);
    if (!winner) throw error;
    return updateAttribution(db, winner, mergeAttribution(winner, attr));
  }
}

async function insertLead(db: D1Database, attr: Attribution, status: string, tenant: TenantId, _ip = '', _userAgent = '', rotateSentGolden = false, rotatedFrom = ''): Promise<LeadRow> {
  if (tenant === 'golden' && rotateSentGolden) {
    const lockKey = rotatedFrom || (isStableFbp(attr.fbp) ? ('fbp:' + attr.fbp) : '');
    return withGoldenRotateLock(lockKey, () => insertGoldenRotatedLead(db, attr, status, rotatedFrom));
  }
  const created = nowIso();
  // One stable _fbp → one REF per tenant. Never merge by IP/UA (that crossed clients).
  let twin: LeadRow | null = null;
  if (isStableFbp(attr.fbp)) {
    twin = await db.prepare(
      'SELECT * FROM leads WHERE tenant = ? AND fbp = ? ORDER BY rowid DESC LIMIT 1',
    ).bind(tenant, attr.fbp).first() as LeadRow | null;
  }
  if (twin && goldenVisitNeedsNewRef(tenant, twin, rotateSentGolden)) twin = null;
  if (twin && tenant === 'golden' && !rotateSentGolden && leadWasHandedOff(twin)) {
    const unsent = await findGoldenUnsentReplacement(db, attr.fbp, '');
    if (unsent) twin = unsent;
  }
  if (twin) return updateAttribution(db, twin, mergeAttribution(twin, attr), rotateSentGolden);
  const temp = 'TMP-' + makeToken().slice(0, 16);
  try {
    const result = await db.prepare(`
      INSERT INTO leads (
        ref, created_at, updated_at, status, tenant, ad,
        fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
        campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
        landing_url, referrer, telefono
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      temp, created, created, status, tenant, attr.ad > 0 ? attr.ad : null,
      attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
      attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
      attr.landing_url, attr.referrer, attr.telefono,
    ).run();
    const id = Number(result.meta.last_row_id);
    await db.prepare('UPDATE leads SET ref = ? WHERE id = ?').bind(String(id), id).run();
    const row = await getLeadById(db, id);
    if (!row) throw new Error('No se pudo crear el lead.');
    return row;
  } catch (error) {
    if (tenant !== 'golden' || !isUniqueConstraintError(error)) throw error;
    const winner = isStableFbp(attr.fbp)
      ? await db.prepare(
        'SELECT * FROM leads WHERE tenant = ? AND fbp = ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
      ).bind('golden', attr.fbp).first() as LeadRow | null
      : null;
    if (!winner) throw error;
    return updateAttribution(db, winner, mergeAttribution(winner, attr));
  }
}

async function findGoldenUnsentFbpOwner(db: D1Database, fbp: string, exceptId: number): Promise<LeadRow | null> {
  if (!isStableFbp(fbp)) return null;
  return await db.prepare(
    'SELECT * FROM leads WHERE tenant = ? AND fbp = ? AND id != ? AND ' + GOLDEN_UNSENT_SQL + ' ORDER BY rowid DESC LIMIT 1',
  ).bind('golden', fbp, exceptId).first() as LeadRow | null;
}

async function writeAttribution(db: D1Database, lead: LeadRow, attr: Attribution): Promise<LeadRow> {
  await db.prepare(`
    UPDATE leads SET
      updated_at = ?,
      ad = ?,
      fbclid = ?, fbp = ?, fbc = ?,
      utm_source = ?, utm_medium = ?, utm_campaign = ?, utm_content = ?, utm_term = ?,
      campaign_id = ?, adset_id = ?, ad_id = ?,
      campaign_name = ?, adset_name = ?, ad_name = ?,
      landing_url = ?, referrer = ?, telefono = ?
    WHERE id = ?
  `).bind(
    nowIso(),
    attr.ad > 0 ? attr.ad : (Number(lead.ad) > 0 ? Number(lead.ad) : null),
    attr.fbclid, attr.fbp, attr.fbc,
    attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
    attr.campaign_id, attr.adset_id, attr.ad_id,
    attr.campaign_name, attr.adset_name, attr.ad_name,
    attr.landing_url, attr.referrer, attr.telefono,
    lead.id,
  ).run();
  const row = await getLeadById(db, Number(lead.id));
  if (!row) throw new Error('No se pudo actualizar el lead.');
  return row;
}

async function attributionWithoutTakenGoldenFbp(db: D1Database, lead: LeadRow, attr: Attribution): Promise<Attribution> {
  if (leadTenant(lead) !== 'golden' || leadWasHandedOff(lead) || !isStableFbp(attr.fbp) || !(Number(lead.id) > 0)) return attr;
  if (!(await findGoldenUnsentFbpOwner(db, attr.fbp, Number(lead.id)))) return attr;
  return { ...attr, fbp: String(lead.fbp || '') };
}

function leadWithRequestGoldenFbp(lead: LeadRow, incoming: Attribution): LeadRow {
  if (leadTenant(lead) !== 'golden' || String(lead.fbp || '').trim() || !isStableFbp(incoming.fbp)) return lead;
  return { ...lead, fbp: incoming.fbp };
}

async function storeGoldenFbpAfterHandoff(db: D1Database, lead: LeadRow, fbp: string): Promise<LeadRow> {
  if (leadTenant(lead) !== 'golden' || String(lead.fbp || '').trim() || !isStableFbp(fbp) || !(Number(lead.id) > 0)) return lead;
  const current = await getLeadById(db, Number(lead.id));
  if (!current || !leadWasHandedOff(current) || String(current.fbp || '').trim()) return current || lead;
  await db.prepare('UPDATE leads SET fbp = ?, updated_at = ? WHERE id = ? AND (fbp IS NULL OR fbp = \'\')').bind(fbp, nowIso(), current.id).run();
  return await getLeadById(db, Number(current.id)) || current;
}

async function updateAttribution(db: D1Database, lead: LeadRow, attr: Attribution, reuseGoldenFbpOwner = true): Promise<LeadRow> {
  if (reuseGoldenFbpOwner && leadTenant(lead) === 'golden' && !leadWasHandedOff(lead) && isStableFbp(attr.fbp) && Number(lead.id) > 0) {
    const owner = await findGoldenUnsentFbpOwner(db, attr.fbp, Number(lead.id));
    if (owner) return writeAttribution(db, owner, mergeAttribution(owner, attr));
  }
  const safe = reuseGoldenFbpOwner ? attr : await attributionWithoutTakenGoldenFbp(db, lead, attr);
  try {
    return await writeAttribution(db, lead, safe);
  } catch (error) {
    if (leadTenant(lead) !== 'golden' || !isUniqueConstraintError(error)) throw error;
    if (reuseGoldenFbpOwner) {
      const owner = await findGoldenUnsentFbpOwner(db, attr.fbp, Number(lead.id) || 0);
      if (!owner) throw error;
      return writeAttribution(db, owner, mergeAttribution(owner, attr));
    }
    return writeAttribution(db, lead, { ...attr, fbp: String(lead.fbp || '') });
  }
}

async function attachLegacyRef(db: D1Database, row: LeadRow, letter: string): Promise<LeadRow> {
  if (!isLegacyRef(letter) || !row.id) return row;
  const taken = await getLeadByLegacyRef(db, letter) || await getLeadByRef(db, letter);
  if (taken && taken.id !== row.id) return row;
  await db.prepare('UPDATE leads SET legacy_ref = ? WHERE id = ?').bind(letter, row.id).run();
  return await getLeadById(db, Number(row.id)) || row;
}

async function goldenVisitRotation(db: D1Database, requestedRef: unknown, incoming: Attribution, tenant: TenantId, rotateSentGolden: boolean): Promise<{ attr: Attribution; rotatedFrom: string }> {
  if (!(rotateSentGolden && tenant === 'golden')) return { attr: incoming, rotatedFrom: '' };
  let prior: LeadRow | null = null;
  const personId = pickPersonId(String(requestedRef || ''));
  if (personId) {
    const existing = await findLead(db, personId, tenant);
    if (existing && leadWasHandedOff(existing)) prior = existing;
  }
  if (!prior) {
    const requested = pickSearchRef(String(requestedRef || ''));
    if (requested && isLegacyRef(requested)) {
      const existing = await findLead(db, requested, tenant);
      if (existing && leadWasHandedOff(existing)) prior = existing;
    }
  }
  if (!prior) {
    const latest = await latestGoldenByFbp(db, incoming.fbp);
    if (latest && leadWasHandedOff(latest)) prior = latest;
  }
  if (!prior) return { attr: incoming, rotatedFrom: '' };
  return { attr: carryGoldenAttribution(prior, incoming), rotatedFrom: publicCode(prior) };
}

function goldenRefAlreadyHandedOff(tenant: TenantId, lead: LeadRow): boolean {
  return tenant === 'golden' && leadWasHandedOff(lead);
}

async function goldenReplacementForSentRef(db: D1Database, sent: LeadRow, incoming: Attribution, ip: string, userAgent: string): Promise<LeadRow> {
  const rotatedFrom = publicCode(sent);
  const carried = carryGoldenAttribution(sent, incoming);
  const owner = isStableFbp(carried.fbp) ? await findGoldenUnsentFbpOwner(db, carried.fbp, Number(sent.id) || 0) : null;
  const attr = owner ? { ...carried, fbp: '' } : carried;
  return withGoldenRotateLock('handoff:' + rotatedFrom, async () => {
    const existing = await findGoldenUnsentReplacement(db, '', rotatedFrom);
    if (existing) {
      return persistVisitorContext(db, await updateAttribution(db, existing, mergeAttribution(existing, attr), false), ip, userAgent);
    }
    const created = nowIso();
    const temp = 'TMP-' + makeToken().slice(0, 16);
    try {
      const result = await db.prepare(`
        INSERT INTO leads (
          ref, created_at, updated_at, status, tenant, ad,
          fbclid, fbp, fbc, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
          campaign_id, adset_id, ad_id, campaign_name, adset_name, ad_name,
          landing_url, referrer, telefono, rotated_from
        ) VALUES (?, ?, ?, 'VISIT', 'golden', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        temp, created, created, attr.ad > 0 ? attr.ad : null,
        attr.fbclid, attr.fbp, attr.fbc, attr.utm_source, attr.utm_medium, attr.utm_campaign, attr.utm_content, attr.utm_term,
        attr.campaign_id, attr.adset_id, attr.ad_id, attr.campaign_name, attr.adset_name, attr.ad_name,
        attr.landing_url, attr.referrer, attr.telefono, rotatedFrom,
      ).run();
      const id = Number(result.meta.last_row_id);
      await db.prepare('UPDATE leads SET ref = ? WHERE id = ?').bind(String(id), id).run();
      const row = await getLeadById(db, id);
      if (!row || publicCode(row) === rotatedFrom || leadWasHandedOff(row)) throw new Error('No se pudo emitir un REF nuevo.');
      return persistVisitorContext(db, row, ip, userAgent);
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const winner = await findGoldenUnsentReplacement(db, '', rotatedFrom);
      if (!winner || publicCode(winner) === rotatedFrom || leadWasHandedOff(winner)) throw error;
      return persistVisitorContext(db, winner, ip, userAgent);
    }
  });
}

async function upsertVisit(db: D1Database, requestedRef: unknown, incoming: Attribution, tenant: TenantId, ip = '', userAgent = '', rotateSentGolden = false): Promise<LeadRow> {
  const personId = pickPersonId(String(requestedRef || ''));
  if (personId) {
    const existing = await findLead(db, personId, tenant);
    if (existing && !goldenVisitNeedsNewRef(tenant, existing, rotateSentGolden)) {
      const updated = await updateAttribution(db, existing, mergeAttribution(existing, incoming), rotateSentGolden);
      console.log(refLog(tenant), 'persisted', publicCode(updated));
      return updated;
    }
  }
  const requested = pickSearchRef(String(requestedRef || ''));
  const rotation = await goldenVisitRotation(db, requestedRef, incoming, tenant, rotateSentGolden);
  if (requested && isLegacyRef(requested)) {
    const existing = await findLead(db, requested, tenant);
    if (existing && !goldenVisitNeedsNewRef(tenant, existing, rotateSentGolden)) {
      const updated = await updateAttribution(db, existing, mergeAttribution(existing, incoming), rotateSentGolden);
      console.log(refLog(tenant), 'persisted', publicCode(updated), requested);
      return updated;
    }
    const created = await attachLegacyRef(db, await insertLead(db, rotation.attr, 'VISIT', tenant, ip, userAgent, rotateSentGolden, rotation.rotatedFrom), requested);
    console.log(refLog(tenant), 'created', publicCode(created), requested);
    return created;
  }
  const row = await insertLead(db, rotation.attr, 'VISIT', tenant, ip, userAgent, rotateSentGolden, rotation.rotatedFrom);
  console.log(refLog(tenant), 'created', publicCode(row));
  return row;
}

async function buildUserData(lead: LeadRow, extras: { client_ip_address?: string; client_user_agent?: string }): Promise<Record<string, unknown>> {
  const userData: Record<string, unknown> = {};
  if (lead.fbp) userData.fbp = lead.fbp;
  if (lead.fbc) userData.fbc = lead.fbc;
  const phoneHash = await sha256(lead.telefono);
  if (phoneHash) userData.ph = [phoneHash];
  const externalId = await sha256(publicCode(lead));
  if (externalId) userData.external_id = [externalId];
  if (extras.client_ip_address) userData.client_ip_address = extras.client_ip_address;
  if (extras.client_user_agent) userData.client_user_agent = extras.client_user_agent;
  return userData;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: WorkerExecutionContext): Promise<Response> {
    const origin = allowedOrigin(request, env);
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    try {
      if (request.method === 'GET' && url.pathname === '/api/health') {
        const royal = tenantConfig('royal', env as TenantEnvSource);
        const kova = tenantConfig('kova', env as TenantEnvSource);
        const fantastico = tenantConfig('fantastico', env as TenantEnvSource);
        const paraguay = tenantConfig('paraguay', env as TenantEnvSource);
        const golden = tenantConfig('golden', env as TenantEnvSource);
        return json(200, {
          ok: true,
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
          send_key_configured: Boolean(env.PURCHASE_SEND_KEY),
          db: Boolean(env.DB),
        }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/visit') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        if (rateLimited(clientIp(request))) return json(429, { error: 'Demasiados intentos.' }, origin);
        const body = await readJson(request);
        if (!Object.keys(body).length) return json(400, { error: 'Cuerpo invÃ¡lido.' }, origin);
        const tenant = tenantOf(request, env, body);
        const ip = clientIp(request);
        const userAgent = asText(request.headers.get('User-Agent'), 400);
        const incoming = attributionFromBody({ ...body, a: body.a ?? body.ad ?? url.searchParams.get('a') });
        let lead = await persistVisitorContext(env.DB, await upsertVisit(env.DB, body.ref, incoming, tenant.id, ip, userAgent, true), ip, userAgent);
        if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
          lead = await persistVisitorContext(env.DB, await upsertVisit(env.DB, publicCode(lead), incoming, tenant.id, ip, userAgent, true), ip, userAgent);
        }
        if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
          return json(500, { error: 'No se pudo emitir un REF nuevo.' }, origin);
        }
        const code = publicCode(lead);
        console.log(refLog(tenant.id), 'returned to landing', code);
        void sendMetaEvent(tenant.meta, {
          event_name: 'PageView',
          event_id: pageViewEventId(code),
          event_source_url: lead.landing_url || tenant.landingUrl,
          user_data: await buildUserData(lead, {
            client_ip_address: ip,
            client_user_agent: userAgent,
          }),
          custom_data: {},
        });
        console.log('[visit] Lead guardado ' + tenant.id);
        return json(200, { ok: true, ref: code, id: lead.id, a: Number(lead.ad) || 0, status: lead.status, tenant: tenant.id }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/lead') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        if (rateLimited(clientIp(request))) return json(429, { error: 'Demasiados intentos.' }, origin);
        const body = await readJson(request);
        if (!Object.keys(body).length) return json(400, { error: 'Cuerpo invÃ¡lido.' }, origin);
        const tenant = tenantOf(request, env, body);
        const ip = clientIp(request);
        const userAgent = asText(request.headers.get('User-Agent'), 400);
        const incoming = attributionFromBody({ ...body, a: body.a ?? body.ad ?? url.searchParams.get('a') });
        let lead = await persistVisitorContext(env.DB, await upsertVisit(env.DB, body.ref, incoming, tenant.id, ip, userAgent), ip, userAgent);
        if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
          await storeGoldenFbpAfterHandoff(env.DB, lead, incoming.fbp);
          lead = await goldenReplacementForSentRef(env.DB, lead, incoming, ip, userAgent);
        }
        if (goldenRefAlreadyHandedOff(tenant.id, lead)) {
          return json(500, { error: 'No se pudo emitir un REF nuevo.' }, origin);
        }
        const code = publicCode(lead);
        const eventId = asText(body.event_id, 80) || ('lead_' + code);
        const visitorData = await buildUserData(leadWithRequestGoldenFbp(lead, incoming), {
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
          await storeGoldenFbpAfterHandoff(env.DB, lead, incoming.fbp);
          console.log('[lead] Lead omitido, ya enviado');
          if (!lead.lead_enviado) {
            ctx.waitUntil(sendMetaEvent(tenant.meta, {
              event_name: 'Lead',
              event_id: lead.lead_event_id || eventId,
              event_source_url: lead.landing_url || tenant.landingUrl,
              user_data: visitorData,
              custom_data: {},
            }).then(async (meta) => {
              await env.DB.prepare(`
                UPDATE leads SET
                  lead_enviado = ?,
                  lead_events_received = ?,
                  lead_meta_error = ?,
                  updated_at = ?
                WHERE ref = ?
              `).bind(
                (meta.pixel1_ok || meta.pixel2_ok) ? 1 : 0,
                meta.events_received == null ? null : meta.events_received,
                meta.ok ? null : metaFailureMessage(meta),
                nowIso(),
                lead.ref,
              ).run();
            }));
          }
          return json(200, { ok: true, ref: code, id: lead.id, a: Number(lead.ad) || 0, event_id: lead.lead_event_id || eventId, already_sent: true, tenant: tenant.id }, origin);
        }
        const sentAt = nowIso();
        await env.DB.prepare(`
          UPDATE leads SET
            updated_at = ?,
            status = CASE WHEN status = 'PURCHASE' THEN status ELSE 'LEAD' END,
            lead_event_id = ?,
            lead_sent_at = COALESCE(lead_sent_at, ?)
          WHERE ref = ?
        `).bind(sentAt, eventId, sentAt, lead.ref).run();
        await storeGoldenFbpAfterHandoff(env.DB, lead, incoming.fbp);
        ctx.waitUntil(sendMetaEvent(tenant.meta, {
          event_name: 'Lead',
          event_id: eventId,
          event_source_url: lead.landing_url || tenant.landingUrl,
          user_data: visitorData,
          custom_data: {},
        }).then(async (meta) => {
          await env.DB.prepare(`
            UPDATE leads SET
              lead_enviado = ?,
              lead_events_received = ?,
              lead_meta_error = ?,
              updated_at = ?
            WHERE ref = ?
          `).bind(
            (meta.pixel1_ok || meta.pixel2_ok) ? 1 : 0,
            meta.events_received == null ? null : meta.events_received,
            meta.ok ? null : metaFailureMessage(meta),
            nowIso(),
            lead.ref,
          ).run();
          console.log('[lead] Lead pixel1_ok=' + String(meta.pixel1_ok) + ' pixel2_ok=' + String(meta.pixel2_ok) + (meta.ok ? '' : ' :: ' + metaFailureMessage(meta)));
        }));
        return json(200, {
          ok: true,
          ref: code,
          id: lead.id,
          a: Number(lead.ad) || 0,
          event_id: eventId,
          saved: true,
          tenant: tenant.id,
        }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/login') {
        if (!env.PURCHASE_SEND_KEY) return json(503, { error: 'PURCHASE_SEND_KEY no estÃ¡ configurado en el servidor.' }, origin);
        const body = await readJson(request);
        if (asText(body.key, 200) !== env.PURCHASE_SEND_KEY) return json(401, { error: 'Clave invÃ¡lida.' }, origin);
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const token = makeToken();
        const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        await env.DB.prepare('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)').bind(token, nowIso(), expires).run();
        console.log('[auth] SesiÃ³n creada');
        return json(200, { ok: true, token, expires_at: expires }, origin);
      }

      if (request.method === 'GET' && url.pathname === '/api/search') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const q = asText(url.searchParams.get('q'), 300);
        if (!q) return json(400, { error: 'Escribí el número de persona o un teléfono.' }, origin);
        let row = null;
        const searchRef = pickSearchRef(q);
        console.log(refLog(tenant.id), 'search requested', searchRef || q);
        if (searchRef) row = await findLead(env.DB, searchRef, tenant.id);
        const phone = normalizePhone(q);
        if (!row && phone) {
          row = await env.DB.prepare('SELECT * FROM leads WHERE telefono = ? AND tenant = ? ORDER BY created_at DESC LIMIT 1').bind(phone, tenant.id).first() as LeadRow | null;
        }
        if (!row) row = await findLead(env.DB, q, tenant.id);
        if (!row) {
          console.log(refLog(tenant.id), 'not found', searchRef || q);
          return json(404, { error: 'No encontramos ese cliente.' }, origin);
        }
        console.log(refLog(tenant.id), 'found', row.ref);
        return json(200, { ok: true, lead: publicLead(row), purchases: await purchasesForLead(env.DB, row) }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/purchase') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const body = await readJson(request);
        const tenant = tenantOf(request, env, body);
        const ref = pickSearchRef(asText(body.ref, 300)) || unwrapDisplayCode(asText(body.ref, 40)) || asText(body.ref, 20);
        const monto = Number(body.monto);
        const force = Boolean(body.force);
        if (!ref) return json(400, { error: 'Falta el código.' }, origin);
        if (!Number.isFinite(monto) || monto <= 0) return json(400, { error: 'Monto inválido.' }, origin);
        const lead = await findLead(env.DB, ref, tenant.id);
        if (!lead) {
          console.log('[purchase] Código no encontrado');
          return json(404, { error: 'Código no encontrado.' }, origin);
        }
        const alreadyHadPurchase = Boolean(lead.purchase_enviado);
        const code = publicCode(lead);
        if (tenant.id === 'paraguay' && alreadyHadPurchase) {
          const same = await env.DB.prepare(
            'SELECT event_id, monto, created_at FROM purchases WHERE ref = ? AND ABS(monto - ?) < 0.01 ORDER BY created_at DESC LIMIT 1',
          ).bind(code, monto).first() as { event_id: string; monto: number; created_at: string } | null;
          if (same) {
            return json(409, { error: 'Compra ya registrada', already: true, ref: code, monto, event_id: same.event_id, fecha_purchase: same.created_at }, origin);
          }
        }
        const eventId = purchaseEventId(code);
        const created = nowIso();
        await env.DB.prepare(`
          INSERT INTO purchases (
            ref, monto, event_id, created_at,
            campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
            events_received, meta_status, meta_error, forced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          code, monto, eventId, created,
          lead.campaign_id, lead.campaign_name, lead.adset_id, lead.adset_name, lead.ad_id, lead.ad_name,
          null,
          'pending',
          null,
          (force || alreadyHadPurchase) ? 1 : 0,
        ).run();
        await env.DB.prepare(`
          UPDATE leads SET
            updated_at = ?, status = 'PURCHASE', purchase_enviado = 1,
            purchase_event_id = ?, monto_purchase = ?, fecha_purchase = ?
          WHERE ref = ?
        `).bind(created, eventId, monto, created, lead.ref).run();
        const updated = await getLeadById(env.DB, Number(lead.id));
        const response = json(200, {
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
          lead: publicLead(updated),
          purchases: updated ? await purchasesForLead(env.DB, updated) : [],
        }, origin);
        const purchaseUserData = await buildUserData(lead, {
          client_ip_address: storedOrRequest(lead.client_ip, clientIp(request)),
          client_user_agent: storedOrRequest(lead.user_agent, asText(request.headers.get('User-Agent'), 400)),
        });
        const metaPayload = {
          event_name: 'Purchase' as const,
          event_id: eventId,
          event_source_url: lead.landing_url || tenant.landingUrl,
          user_data: purchaseUserData,
          custom_data: purchaseCustomData(tenant.currency, monto, eventId),
        };
        void (async () => {
          let meta: MetaSendResult;
          try {
            meta = await sendMetaEvent(tenant.meta, metaPayload);
            if (!meta.pixel1_ok && !meta.pixel2_ok) meta = await sendMetaEvent(tenant.meta, metaPayload);
          } catch (err) {
            const message = err instanceof Error ? err.message : 'Error de Meta';
            meta = { ok: false, pixel1_ok: false, pixel2_ok: false, error: message };
          }
          const saleSaved = meta.pixel1_ok || meta.pixel2_ok;
          const metaStatus = meta.ok ? 'ok' : (saleSaved ? 'partial' : 'error');
          const metaError = meta.ok ? null : metaFailureMessage(meta);
          await env.DB.prepare('UPDATE purchases SET events_received = ?, meta_status = ?, meta_error = ? WHERE event_id = ?').bind(
            meta.events_received == null ? null : meta.events_received, metaStatus, metaError, eventId,
          ).run();
          await env.DB.prepare('UPDATE leads SET purchase_events_received = ?, purchase_meta_error = ? WHERE ref = ?').bind(
            meta.events_received == null ? null : meta.events_received, metaError, lead.ref,
          ).run();
          console.log('[purchase] Purchase guardado pixel1_ok=' + String(meta.pixel1_ok) + ' pixel2_ok=' + String(meta.pixel2_ok) + (meta.ok ? '' : ' :: ' + metaError));
        })();
        return response;
      }

      if (request.method === 'GET' && url.pathname === '/api/spend') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const range = parseStatsRange(url.searchParams.get('range'));
        const window = spendWindow(range, statsTimezone(tenant.id));
        const spendResult = window.from && window.to
          ? await env.DB.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? AND day >= ? AND day <= ? ORDER BY day').bind(tenant.id, window.from, window.to).all()
          : await env.DB.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? ORDER BY day').bind(tenant.id).all();
        const summary = summarizeSpend((spendResult.results || []) as Array<{ day: string; usd: number; fx: number; updated_at: string }>);
        const current = summary.items.find((row) => row.day === window.editDay);
        return json(200, {
          ok: true,
          range,
          day: window.editDay,
          usd: summary.usd,
          ars: summary.ars,
          current_usd: current ? current.usd : 0,
          current_fx: current ? current.fx : 0,
          items: summary.items,
        }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/spend') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const body = await request.json().catch(() => ({})) as Record<string, unknown>;
        const tenant = tenantOf(request, env, body);
        const window = spendWindow(parseStatsRange(body.range), statsTimezone(tenant.id));
        const day = isYmd(body.day) ? String(body.day) : window.editDay;
        const usd = Number(body.usd);
        const fx = Number(body.fx);
        if (!(usd >= 0) || !Number.isFinite(usd)) return json(400, { error: 'IngresÃ¡ el gasto en dÃ³lares.' }, origin);
        if (!(fx >= 0) || !Number.isFinite(fx)) return json(400, { error: 'IngresÃ¡ la cotizaciÃ³n.' }, origin);
        await env.DB.prepare(`
          INSERT INTO ad_spend (tenant, day, usd, fx, updated_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(tenant, day) DO UPDATE SET usd = excluded.usd, fx = excluded.fx, updated_at = excluded.updated_at
        `).bind(tenant.id, day, Math.round(usd * 100) / 100, Math.round(fx * 100) / 100, nowIso()).run();
        const row = await env.DB.prepare('SELECT day, usd, fx, updated_at FROM ad_spend WHERE tenant = ? AND day = ?').bind(tenant.id, day).first() as { day: string; usd: number; fx: number; updated_at: string };
        return json(200, { ok: true, ...summarizeSpend([row]), day: row.day, current_usd: row.usd, current_fx: row.fx }, origin);
      }

      if (request.method === 'GET' && url.pathname === '/api/stats') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const leadResult = await env.DB.prepare(
          'SELECT ref, lead_enviado, purchase_enviado, lead_sent_at, created_at FROM leads WHERE tenant = ?',
        ).bind(tenant.id).all();
        const purchaseResult = await env.DB.prepare(
          'SELECT p.ref, p.monto, p.created_at ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? GROUP BY p.id',
        ).bind(tenant.id).all();
        return json(
          200,
          buildStats(
            parseStatsRange(url.searchParams.get('range')),
            (leadResult.results || []) as LeadRow[],
            (purchaseResult.results || []) as Array<{ ref: string; monto: number; created_at: string }>,
            statsTimezone(tenant.id),
          ),
          origin,
        );
      }

      if (request.method === 'GET' && url.pathname === '/api/purchases') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const q = asText(url.searchParams.get('q'), 80);
        const code = pickSearchRef(q) || q.trim();
        const sql = q
          ? 'SELECT p.* ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? AND (p.ref LIKE ? OR CAST(l.rowid AS TEXT) = ?) GROUP BY p.id ORDER BY p.created_at DESC LIMIT 5000'
          : 'SELECT p.* ' + PURCHASE_LEAD_JOIN + ' WHERE l.tenant = ? GROUP BY p.id ORDER BY p.created_at DESC LIMIT 5000';
        const values = q ? [tenant.id, '%' + code.toUpperCase() + '%', code] : [tenant.id];
        const result = await env.DB.prepare(sql).bind(...values).all();
        return json(200, { ok: true, purchases: result.results || [] }, origin);
      }

      if (request.method === 'GET' && url.pathname === '/api/leads') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const q = asText(url.searchParams.get('q'), 80);
        const code = pickSearchRef(q) || q;
        let sql = 'SELECT * FROM leads WHERE tenant = ?';
        const values: string[] = [tenant.id];
        if (q) {
          const phone = normalizePhone(q);
          const ref = code.toUpperCase();
          if (phone) {
            sql += ' AND (telefono = ? OR ref LIKE ? OR legacy_ref LIKE ? OR CAST(rowid AS TEXT) = ?)';
            values.push(phone, '%' + ref + '%', '%' + ref + '%', code);
          } else {
            sql += ' AND (ref LIKE ? OR legacy_ref LIKE ? OR CAST(rowid AS TEXT) = ?)';
            values.push('%' + ref + '%', '%' + ref + '%', code);
          }
        }
        sql += ' ORDER BY created_at DESC LIMIT 200';
        const result = await env.DB.prepare(sql).bind(...values).all();
        const leads = ((result.results || []) as LeadRow[]).map(publicLead);
        return json(200, { ok: true, leads }, origin);
      }

      const leadMatch = url.pathname.match(/^\/api\/lead\/([^/]+)$/);
      if (request.method === 'GET' && leadMatch) {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const row = await findLead(env.DB, decodeURIComponent(leadMatch[1]), tenant.id);
        if (!row) return json(404, { error: 'Código no encontrado.' }, origin);
        return json(200, { ok: true, lead: publicLead(row) }, origin);
      }

      if (request.method === 'GET' && url.pathname === '/api/whatsapp-lines') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const result = await env.DB.prepare('SELECT number FROM whatsapp_lines WHERE tenant = ? AND active = 1 ORDER BY id').bind(tenant.id).all();
        const numbers = ((result.results || []) as Array<{ number: string }>)
          .map((row) => String(row.number || ''))
          .filter(Boolean)
          .filter((number) => !(tenant.id === 'royal' && BLOCKED_ROYAL_WHATSAPP.has(normalizeWhatsAppLine(number))));
        return json(200, { ok: true, numbers }, origin);
      }

      if (request.method === 'GET' && url.pathname === '/api/whatsapp-lines/admin') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const tenant = tenantOf(request, env);
        const result = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? ORDER BY id').bind(tenant.id).all();
        const lines = ((result.results || []) as Array<{ id: number; number: string; active: number; label: string | null; created_at: string }>)
          .filter((row) => !(tenant.id === 'royal' && BLOCKED_ROYAL_WHATSAPP.has(normalizeWhatsAppLine(row.number))))
          .map(publicWhatsAppLine);
        return json(200, { ok: true, lines }, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/whatsapp-lines') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const body = await readJson(request);
        const tenant = tenantOf(request, env, body);
        const number = normalizeWhatsAppLine(body.number || body.phone);
        if (!number) return json(400, { error: 'Número inválido. Usá el formato 549… o 595…' }, origin);
        const blocked = royalWhatsAppBlocked(tenant.id, number);
        if (blocked) return json(400, { error: blocked }, origin);
        const label = asText(body.label, 40);
        const existing = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? AND number = ?').bind(tenant.id, number).first() as { id: number } | null;
        if (existing?.id) {
          if (label) await env.DB.prepare('UPDATE whatsapp_lines SET active = 1, label = ? WHERE id = ?').bind(label, existing.id).run();
          else await env.DB.prepare('UPDATE whatsapp_lines SET active = 1 WHERE id = ?').bind(existing.id).run();
        } else {
          await env.DB.prepare('INSERT INTO whatsapp_lines (tenant, number, active, label, created_at) VALUES (?, ?, 1, ?, ?)').bind(tenant.id, number, label || null, nowIso()).run();
        }
        const row = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE tenant = ? AND number = ?').bind(tenant.id, number).first() as { id: number; number: string; active: number; label: string | null; created_at: string };
        return json(200, { ok: true, line: publicWhatsAppLine(row) }, origin);
      }

      if (request.method === 'PATCH' && url.pathname === '/api/whatsapp-lines') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const body = await readJson(request);
        const tenant = tenantOf(request, env, body);
        const id = Number(body.id);
        if (!Number.isInteger(id) || id <= 0) return json(400, { error: 'Falta el id de la línea.' }, origin);
        const row = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE id = ? AND tenant = ?').bind(id, tenant.id).first() as { id: number; number?: string } | null;
        if (!row) return json(404, { error: 'Línea no encontrada.' }, origin);
        const active = body.active === false || body.active === 0 || body.active === '0' ? 0 : 1;
        if (active) {
          const blocked = royalWhatsAppBlocked(tenant.id, String(row.number || ''));
          if (blocked) return json(400, { error: blocked }, origin);
        }
        await env.DB.prepare('UPDATE whatsapp_lines SET active = ? WHERE id = ?').bind(active, id).run();
        const updated = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE id = ?').bind(id).first() as { id: number; number: string; active: number; label: string | null; created_at: string };
        return json(200, { ok: true, line: publicWhatsAppLine(updated) }, origin);
      }

      if (request.method === 'DELETE' && url.pathname === '/api/whatsapp-lines') {
        if (!env.DB) return json(503, { error: 'Base D1 no conectada.' }, origin);
        const body = await readJson(request);
        const tenant = tenantOf(request, env, body);
        const id = Number(body.id || url.searchParams.get('id'));
        if (!Number.isInteger(id) || id <= 0) return json(400, { error: 'Falta el id de la línea.' }, origin);
        const row = await env.DB.prepare('SELECT * FROM whatsapp_lines WHERE id = ? AND tenant = ?').bind(id, tenant.id).first() as { id: number } | null;
        if (!row) return json(404, { error: 'Línea no encontrada.' }, origin);
        await env.DB.prepare('DELETE FROM whatsapp_lines WHERE id = ? AND tenant = ?').bind(id, tenant.id).run();
        return json(200, { ok: true }, origin);
      }

      return json(404, { error: 'Ruta no encontrada.' }, origin);
    } catch (err) {
      console.log('[api] Error interno', err instanceof Error ? err.message : err);
      return json(500, { error: 'Error interno.' }, origin);
    }
  },
};

