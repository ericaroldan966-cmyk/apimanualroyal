export const PIXEL_ID = '1767312904299608';
export const PIXEL_ID_2 = '1075060428238436';
export const GRAPH_VERSION = 'v21.0';
export const DEFAULT_LANDING_URL = 'https://ericaroldan966-cmyk.github.io/landingappganamos/';
export const DEFAULT_KOVA_LANDING_URL = 'https://landing-kovaagency.vercel.app';
export const DEFAULT_FANTASTICO_LANDING_URL = 'https://fantastico-theta.vercel.app';
export const DEFAULT_PARAGUAY_LANDING_URL = 'https://bigwinpy.vercel.app';
export const DEFAULT_PARAGUAY_PANEL_URL = 'https://paraguaymanual.vercel.app';
export const DEFAULT_GOLDEN_LANDING_URL = 'https://landinggolden.vercel.app';
export const DEFAULT_GOLDEN_PANEL_URL = 'https://panelgolden-eight.vercel.app';
export const DEFAULT_ROYAL_PANEL_URL = 'https://panelmanualroyal.vercel.app';
export const DEFAULT_KOVA_PANEL_URL = 'https://manualkova.vercel.app';
export const DEFAULT_FANTASTICO_PANEL_URL = 'https://manualfantastico.vercel.app';
/** Extra live hosts that must keep their own tenant when a request omits tenant. */
export const KNOWN_TENANT_HOSTS: Record<TenantId, readonly string[]> = {
  royal: [
    'landingganamosroyal.vercel.app',
    'landing2royal.vercel.app',
    'royallight.vercel.app',
    'panelmanualroyal.vercel.app',
  ],
  kova: [
    'landing-kovaagency.vercel.app',
    'landing2kova.vercel.app',
    'manualkova.vercel.app',
  ],
  fantastico: [
    'fantastico-theta.vercel.app',
    'fantastico-public.vercel.app',
    'manualfantastico.vercel.app',
  ],
  paraguay: [
    'bigwinpy.vercel.app',
    'paraguaymanual.vercel.app',
  ],
  golden: [
    'landinggolden.vercel.app',
    'panelgolden-eight.vercel.app',
  ],
};
export const FANTASTICO_PIXEL_ID = '1612969067103162';
export const GOLDEN_PIXEL_ID = '1187935386971969';
export const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const TENANTS = ['royal', 'kova', 'fantastico', 'paraguay', 'golden'] as const;
export type TenantId = (typeof TENANTS)[number];

/** Cancelled Royal WhatsApp destinations — never serve or re-activate. */
export const BLOCKED_ROYAL_WHATSAPP = new Set<string>();

/**
 * Same browser (_fbp) keeps one unsent REF within a tenant.
 * Do NOT twin by IP/UA: shared Wi‑Fi would hand one REF to two clients.
 * A REF already handed to WhatsApp must not be issued again. The next visit gets a new REF.
 */
export function isStableFbp(value: unknown): boolean {
  const fbp = String(value || '').trim();
  return fbp.length >= 8;
}

export function leadWasHandedOff(lead: {
  lead_enviado?: unknown;
  lead_sent_at?: unknown;
  purchase_enviado?: unknown;
  status?: unknown;
} | null | undefined): boolean {
  if (!lead) return false;
  if (Number(lead.lead_enviado) > 0) return true;
  if (String(lead.lead_sent_at || '').trim()) return true;
  if (Number(lead.purchase_enviado) > 0) return true;
  const status = String(lead.status || '').trim().toUpperCase();
  return status === 'LEAD' || status === 'PURCHASE';
}

/** A visit mints a new REF after the previous one was sent. A lead retry must not hand that sent REF out again. */
export function goldenVisitNeedsNewRef(
  _tenant: TenantId,
  lead: {
    lead_enviado?: unknown;
    lead_sent_at?: unknown;
    purchase_enviado?: unknown;
    status?: unknown;
  } | null | undefined,
  rotateSentGolden: boolean,
): boolean {
  return rotateSentGolden && leadWasHandedOff(lead);
}

/** Unsent Golden leads: still usable as the replacement REF after a prior send. */
export const GOLDEN_UNSENT_SQL = `
  COALESCE(lead_enviado, 0) = 0
  AND (lead_sent_at IS NULL OR lead_sent_at = '')
  AND COALESCE(purchase_enviado, 0) = 0
  AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
`;

export function isUniqueConstraintError(error: unknown): boolean {
  return /UNIQUE constraint failed/i.test(String(error || ''));
}

export function royalWhatsAppBlocked(tenant: TenantId, number: string): string | null {
  const digits = String(number || '').replace(/\D/g, '');
  if (tenant === 'royal' && BLOCKED_ROYAL_WHATSAPP.has(digits)) {
    const tail = digits.slice(-4);
    return 'Esa línea (' + tail + ') está cancelada para Royal y no se puede usar.';
  }
  return null;
}

export type Attribution = {
  fbclid: string;
  fbp: string;
  fbc: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
  utm_term: string;
  campaign_id: string;
  adset_id: string;
  ad_id: string;
  campaign_name: string;
  adset_name: string;
  ad_name: string;
  landing_url: string;
  referrer: string;
  telefono: string;
  ad: number;
};

export type LeadRow = Attribution & {
  id?: number;
  ref: string;
  tenant?: string;
  created_at: string;
  updated_at: string;
  status: string;
  client_ip?: string | null;
  user_agent?: string | null;
  lead_enviado: number;
  lead_event_id: string | null;
  lead_sent_at: string | null;
  lead_events_received: number | null;
  lead_meta_error: string | null;
  purchase_enviado: number;
  purchase_event_id: string | null;
  monto_purchase: number | null;
  fecha_purchase: string | null;
  purchase_events_received: number | null;
  purchase_meta_error: string | null;
  legacy_ref?: string | null;
  rotated_from?: string | null;
};

export type PublicLead = {
  ref: string;
  id: number | null;
  a: number;
  status: string;
  created_at: string;
  lead_sent_at: string | null;
  campaign_id: string;
  campaign_name: string;
  adset_id: string;
  adset_name: string;
  ad_id: string;
  ad_name: string;
  utm_source: string;
  utm_campaign: string;
  utm_content: string;
  utm_term: string;
  lead_enviado: boolean;
  purchase_enviado: boolean;
  monto_purchase: number | null;
  fecha_purchase: string | null;
  purchase_event_id: string | null;
  has_fbp: boolean;
  has_fbc: boolean;
};

export type LeadPurchase = {
  created_at: string;
  monto: number;
  event_id: string | null;
};

export function leadPurchaseRefs(lead: LeadRow): string[] {
  const refs = new Set<string>();
  const code = publicCode(lead);
  if (code) refs.add(code);
  if (lead.ref) refs.add(String(lead.ref));
  if (lead.id && Number(lead.id) > 0) refs.add(String(lead.id));
  return [...refs];
}

export function publicPurchases(rows: Array<{ created_at?: unknown; monto?: unknown; event_id?: unknown }>): LeadPurchase[] {
  return rows.map((row) => ({
    created_at: String(row.created_at || ''),
    monto: Number(row.monto) || 0,
    event_id: row.event_id ? String(row.event_id) : null,
  }));
}

export type MetaEnv = {
  META_ACCESS_TOKEN: string;
  META_ACCESS_TOKEN_2?: string;
  META_TEST_EVENT_CODE?: string;
  PIXEL_ID?: string;
  PIXEL_ID_2?: string;
  META_BRAND?: string;
};

export type TenantEnvSource = Record<string, string | undefined>;

export type TenantConfig = {
  id: TenantId;
  landingUrl: string;
  currency: 'ARS' | 'PYG';
  meta: MetaEnv;
};

export function parseTenant(value: unknown): TenantId | '' {
  const raw = String(value || '').trim().toLowerCase();
  return TENANTS.includes(raw as TenantId) ? (raw as TenantId) : '';
}

function hostOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return String(value || '').replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  }
}

function tenantHost(value: string): string {
  const host = hostOf(value).replace(/:\d+$/, '');
  return host.startsWith('www.') ? host.slice(4) : host;
}

function addTenantHost(hosts: Set<string>, value: string | undefined): void {
  const host = tenantHost(value || '');
  if (host) hosts.add(host);
}

export function absoluteSiteUrl(value: string, fallback: string): string {
  const raw = String(value || fallback || '').trim();
  if (!raw) return '';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw.replace(/^\/+/, '');
  return withScheme.replace(/\/$/, '');
}

export function resolveTenantId(input: {
  bodyTenant?: unknown;
  headerTenant?: unknown;
  queryTenant?: unknown;
  origin?: string;
  landingUrl?: string;
  env?: TenantEnvSource;
}): TenantId {
  const fromBody = parseTenant(input.bodyTenant);
  if (fromBody) return fromBody;
  const fromHeader = parseTenant(input.headerTenant);
  if (fromHeader) return fromHeader;
  const fromQuery = parseTenant(input.queryTenant);
  if (fromQuery) return fromQuery;

  const env = input.env || {};
  const hosts: Record<TenantId, Set<string>> = {
    royal: new Set(),
    kova: new Set(),
    fantastico: new Set(),
    paraguay: new Set(),
    golden: new Set(),
  };
  for (const id of TENANTS) {
    for (const host of KNOWN_TENANT_HOSTS[id]) addTenantHost(hosts[id], host);
  }
  addTenantHost(hosts.royal, env.LANDING_URL || env.ROYAL_LANDING_URL || DEFAULT_LANDING_URL);
  addTenantHost(hosts.royal, env.ROYAL_PANEL_URL || DEFAULT_ROYAL_PANEL_URL);
  addTenantHost(hosts.kova, env.KOVA_LANDING_URL || DEFAULT_KOVA_LANDING_URL);
  addTenantHost(hosts.kova, env.KOVA_PANEL_URL || DEFAULT_KOVA_PANEL_URL);
  addTenantHost(hosts.fantastico, env.FANTASTICO_LANDING_URL || DEFAULT_FANTASTICO_LANDING_URL);
  addTenantHost(hosts.fantastico, env.FANTASTICO_PANEL_URL || DEFAULT_FANTASTICO_PANEL_URL);
  addTenantHost(hosts.paraguay, env.PARAGUAY_LANDING_URL || DEFAULT_PARAGUAY_LANDING_URL);
  addTenantHost(hosts.paraguay, env.PARAGUAY_PANEL_URL || DEFAULT_PARAGUAY_PANEL_URL);
  addTenantHost(hosts.golden, env.GOLDEN_LANDING_URL || DEFAULT_GOLDEN_LANDING_URL);
  addTenantHost(hosts.golden, env.GOLDEN_PANEL_URL || DEFAULT_GOLDEN_PANEL_URL);

  for (const candidate of [input.origin || '', input.landingUrl || '']) {
    const host = tenantHost(candidate);
    if (!host) continue;
    for (const id of TENANTS) {
      if (id === 'royal') continue;
      if (hosts[id].has(host)) return id;
    }
    if (hosts.royal.has(host)) return 'royal';
  }
  return 'royal';
}

export function tenantConfig(id: TenantId, env: TenantEnvSource = {}): TenantConfig {
  const testCode = env.META_TEST_EVENT_CODE || '';
  if (id === 'kova') {
    return {
      id,
      landingUrl: (env.KOVA_LANDING_URL || DEFAULT_KOVA_LANDING_URL).replace(/\/$/, ''),
      currency: 'ARS',
      meta: {
        META_BRAND: 'KOVA',
        PIXEL_ID: env.KOVA_PIXEL_ID || '1612969067103162',
        PIXEL_ID_2: env.KOVA_PIXEL_ID_2 || '936629336158894',
        META_ACCESS_TOKEN: env.KOVA_META_ACCESS_TOKEN || '',
        META_ACCESS_TOKEN_2: env.KOVA_META_ACCESS_TOKEN_2 || '',
        META_TEST_EVENT_CODE: testCode,
      },
    };
  }
  if (id === 'fantastico') {
    return {
      id,
      landingUrl: (env.FANTASTICO_LANDING_URL || DEFAULT_FANTASTICO_LANDING_URL).replace(/\/$/, ''),
      currency: 'ARS',
      meta: {
        META_BRAND: 'FANTASTICO',
        PIXEL_ID: env.FANTASTICO_PIXEL_ID || FANTASTICO_PIXEL_ID,
        PIXEL_ID_2: env.FANTASTICO_PIXEL_ID_2 || '',
        META_ACCESS_TOKEN: env.FANTASTICO_META_ACCESS_TOKEN || '',
        META_ACCESS_TOKEN_2: env.FANTASTICO_META_ACCESS_TOKEN_2 || '',
        META_TEST_EVENT_CODE: testCode,
      },
    };
  }
  if (id === 'paraguay') {
    const pyPixel = String(env.PARAGUAY_PIXEL_ID || '').trim();
    return {
      id,
      landingUrl: absoluteSiteUrl(env.PARAGUAY_LANDING_URL || '', DEFAULT_PARAGUAY_LANDING_URL),
      currency: 'PYG',
      meta: {
        META_BRAND: 'PARAGUAY',
        PIXEL_ID: /^\d{5,20}$/.test(pyPixel) ? pyPixel : '1461742502530875',
        PIXEL_ID_2: '',
        META_ACCESS_TOKEN: env.PARAGUAY_META_ACCESS_TOKEN || '',
        META_ACCESS_TOKEN_2: '',
        META_TEST_EVENT_CODE: testCode,
      },
    };
  }
  if (id === 'golden') {
    const goldenPixel = String(env.GOLDEN_PIXEL_ID || GOLDEN_PIXEL_ID).trim();
    return {
      id,
      landingUrl: absoluteSiteUrl(env.GOLDEN_LANDING_URL || '', DEFAULT_GOLDEN_LANDING_URL),
      currency: 'ARS',
      meta: {
        META_BRAND: 'GOLDEN',
        PIXEL_ID: /^\d{5,20}$/.test(goldenPixel) ? goldenPixel : GOLDEN_PIXEL_ID,
        PIXEL_ID_2: '',
        META_ACCESS_TOKEN: env.GOLDEN_META_ACCESS_TOKEN || '',
        META_ACCESS_TOKEN_2: '',
        META_TEST_EVENT_CODE: testCode,
      },
    };
  }
  return {
    id: 'royal',
    landingUrl: (env.LANDING_URL || env.ROYAL_LANDING_URL || DEFAULT_LANDING_URL).replace(/\/$/, ''),
    currency: 'ARS',
    meta: {
      META_BRAND: 'ROYAL',
      PIXEL_ID: env.PIXEL_ID || env.ROYAL_PIXEL_ID || PIXEL_ID,
      PIXEL_ID_2: env.PIXEL_ID_2 || env.ROYAL_PIXEL_ID_2 || PIXEL_ID_2,
      META_ACCESS_TOKEN: env.META_ACCESS_TOKEN || env.ROYAL_META_ACCESS_TOKEN || '',
      META_ACCESS_TOKEN_2: env.META_ACCESS_TOKEN_2 || env.ROYAL_META_ACCESS_TOKEN_2 || '',
      META_TEST_EVENT_CODE: testCode,
    },
  };
}

export function leadTenant(row: { tenant?: string | null } | null | undefined): TenantId {
  return parseTenant(row?.tenant) || 'royal';
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function asText(value: unknown, max: number): string {
  return String(value == null ? '' : value).trim().slice(0, max);
}

export function fill(current: unknown, incoming: unknown): string {
  return String(current || incoming || '');
}

export function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

export function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Purchase-Key, X-Tenant',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  };
}

export function normalizePhone(value: unknown): string {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('595')) return digits;
  if (digits.length === 9 && digits.startsWith('9')) return '595' + digits;
  if (digits.length === 10 && digits.startsWith('11')) digits = '54' + digits;
  if (digits.length === 11 && digits.startsWith('15')) digits = '549' + digits.slice(2);
  if (!digits.startsWith('54') && digits.length >= 8 && digits.length <= 11) {
    digits = '54' + digits.replace(/^0/, '');
  }
  return digits;
}

export function normalizeWhatsAppLine(value: unknown): string {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('549') && digits.length >= 12 && digits.length <= 15) return digits;
  if (digits.startsWith('595') && digits.length >= 11 && digits.length <= 15) return digits;
  if (digits.length === 11 && digits.startsWith('9')) return '54' + digits;
  if (digits.length === 10 && digits.startsWith('11')) return '549' + digits;
  if (digits.length === 9 && digits.startsWith('9')) return '595' + digits;
  return '';
}

export function publicCode(row: { id?: number | null; ref?: string } | null | undefined): string {
  if (!row) return '';
  if (row.id && Number(row.id) > 0) return String(row.id);
  return String(row.ref || '');
}

function glueRefText(value: string): string {
  return String(value || '')
    .toUpperCase()
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\u2011/g, '-')
    .replace(/[\s\u00A0]+/g, '');
}

export function unwrapDisplayCode(value: string): string {
  const raw = String(value || '').trim();
  const visual = glueRefText(raw).match(/^REF-?(\d{1,10})$/);
  if (visual) return visual[1];
  return raw;
}

export function displayCode(value: string): string {
  const raw = unwrapDisplayCode(value);
  if (isPersonId(raw)) return 'REF-' + raw;
  return raw;
}

export function whatsappCode(value: string): string {
  const raw = unwrapDisplayCode(value);
  if (isPersonId(raw)) return 'REF-\u2060' + raw;
  return '';
}

export function parseAd(value: unknown): number {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= 999999) return n;
  return 0;
}

export function isPersonId(value: string): boolean {
  return /^\d{1,10}$/.test(String(value || '').trim());
}

export function isLegacyRef(value: string): boolean {
  return /^REF-[A-Z0-9]{6,12}$/.test(String(value || '').trim().toUpperCase());
}

export function publicLead(row: LeadRow | null): PublicLead | null {
  if (!row) return null;
  const code = publicCode(row);
  return {
    ref: code,
    id: row.id && row.id > 0 ? Number(row.id) : (isPersonId(row.ref) ? Number(row.ref) : null),
    a: Number(row.ad) > 0 ? Number(row.ad) : 0,
    status: row.status,
    created_at: row.created_at,
    lead_sent_at: row.lead_sent_at,
    campaign_id: row.campaign_id,
    campaign_name: row.campaign_name,
    adset_id: row.adset_id,
    adset_name: row.adset_name,
    ad_id: row.ad_id,
    ad_name: row.ad_name,
    utm_source: row.utm_source,
    utm_campaign: row.utm_campaign,
    utm_content: row.utm_content,
    utm_term: row.utm_term,
    lead_enviado: Boolean(row.lead_enviado),
    purchase_enviado: Boolean(row.purchase_enviado),
    monto_purchase: row.monto_purchase,
    fecha_purchase: row.fecha_purchase,
    purchase_event_id: row.purchase_event_id,
    has_fbp: Boolean(row.fbp),
    has_fbc: Boolean(row.fbc),
  };
}

export function attributionFromBody(body: Record<string, unknown>): Attribution {
  return {
    fbclid: asText(body.fbclid, 200),
    fbp: asText(body.fbp, 200),
    fbc: asText(body.fbc, 300),
    utm_source: asText(body.utm_source, 120),
    utm_medium: asText(body.utm_medium, 120),
    utm_campaign: asText(body.utm_campaign, 180),
    utm_content: asText(body.utm_content, 180),
    utm_term: asText(body.utm_term, 180),
    campaign_id: asText(body.campaign_id, 80),
    adset_id: asText(body.adset_id, 80),
    ad_id: asText(body.ad_id, 80),
    campaign_name: asText(body.campaign_name, 180),
    adset_name: asText(body.adset_name, 180),
    ad_name: asText(body.ad_name, 180),
    landing_url: asText(body.landing_url, 2000),
    referrer: asText(body.referrer, 1000),
    telefono: normalizePhone(body.telefono || body.phone),
    ad: parseAd(body.a ?? body.ad),
  };
}

/** Keep prior Golden attribution, then apply any non-empty fields from the current visit. */
export function carryGoldenAttribution(prior: LeadRow, incoming: Attribution): Attribution {
  const kept = mergeAttribution(prior, incoming);
  return {
    fbclid: incoming.fbclid || kept.fbclid,
    fbp: incoming.fbp || kept.fbp,
    fbc: incoming.fbc || kept.fbc,
    utm_source: incoming.utm_source || kept.utm_source,
    utm_medium: incoming.utm_medium || kept.utm_medium,
    utm_campaign: incoming.utm_campaign || kept.utm_campaign,
    utm_content: incoming.utm_content || kept.utm_content,
    utm_term: incoming.utm_term || kept.utm_term,
    campaign_id: incoming.campaign_id || kept.campaign_id,
    adset_id: incoming.adset_id || kept.adset_id,
    ad_id: incoming.ad_id || kept.ad_id,
    campaign_name: incoming.campaign_name || kept.campaign_name,
    adset_name: incoming.adset_name || kept.adset_name,
    ad_name: incoming.ad_name || kept.ad_name,
    landing_url: incoming.landing_url || kept.landing_url,
    referrer: incoming.referrer || kept.referrer,
    telefono: incoming.telefono || kept.telefono,
    ad: incoming.ad > 0 ? incoming.ad : kept.ad,
  };
}

export function mergeAttribution(row: LeadRow, incoming: Attribution): Attribution {
  return {
    fbclid: fill(row.fbclid, incoming.fbclid),
    fbp: fill(row.fbp, incoming.fbp),
    fbc: fill(row.fbc, incoming.fbc),
    utm_source: fill(row.utm_source, incoming.utm_source),
    utm_medium: fill(row.utm_medium, incoming.utm_medium),
    utm_campaign: fill(row.utm_campaign, incoming.utm_campaign),
    utm_content: fill(row.utm_content, incoming.utm_content),
    utm_term: fill(row.utm_term, incoming.utm_term),
    campaign_id: fill(row.campaign_id, incoming.campaign_id),
    adset_id: fill(row.adset_id, incoming.adset_id),
    ad_id: fill(row.ad_id, incoming.ad_id),
    campaign_name: fill(row.campaign_name, incoming.campaign_name),
    adset_name: fill(row.adset_name, incoming.adset_name),
    ad_name: fill(row.ad_name, incoming.ad_name),
    landing_url: fill(row.landing_url, incoming.landing_url),
    referrer: fill(row.referrer, incoming.referrer),
    telefono: fill(row.telefono, incoming.telefono),
    ad: incoming.ad > 0 ? incoming.ad : (Number(row.ad) > 0 ? Number(row.ad) : 0),
  };
}

export function normalizeRefQuery(q: string): string {
  return asText(q, 20).toUpperCase();
}

export function isValidRef(ref: string): boolean {
  const raw = unwrapDisplayCode(ref);
  return isPersonId(raw) || isLegacyRef(raw);
}

export function pickSearchRef(q: string): string {
  const raw = String(q || '').trim();
  const glued = glueRefText(raw);
  const gluedVisual = glued.match(/^REF-?(\d{1,10})$/);
  if (gluedVisual && isPersonId(gluedVisual[1])) return gluedVisual[1];
  const upper = raw.toUpperCase();
  const visualMatches = [...upper.matchAll(/REF[\s\-\u2011\u2060]*(\d{1,10})(?![A-Z0-9])/g)];
  if (visualMatches.length) {
    const last = visualMatches[visualMatches.length - 1][1];
    if (isPersonId(last)) return last;
  }
  const matches = upper.match(/REF[\s\-]*[A-Z0-9]{6,12}/g);
  if (matches && matches.length) {
    const last = matches[matches.length - 1].replace(/[^A-Z0-9]/g, '');
    const next = 'REF-' + last.slice(3);
    if (isLegacyRef(next)) return next;
  }
  const unwrapped = unwrapDisplayCode(raw);
  if (isPersonId(unwrapped)) return unwrapped;
  const fromMessage = raw.match(/(?:informaci[oó]n\.\s*)(\d{1,10})(?:\s+quiero)/i) || raw.match(/\s(\d{1,10})\s+quiero mi/i);
  if (fromMessage && isPersonId(fromMessage[1])) return fromMessage[1];
  const compact = upper.replace(/[^A-Z0-9]/g, '');
  if (compact.startsWith('REF')) {
    const rest = compact.slice(3);
    if (isPersonId(rest)) return rest;
    if (compact.length >= 9 && compact.length <= 15) {
      const next = 'REF-' + rest;
      return isLegacyRef(next) ? next : '';
    }
  }
  if (/^[A-Z0-9]{6,12}$/.test(compact) && /[A-Z]/.test(compact)) return 'REF-' + compact;
  return '';
}

export function pickPersonId(q: string): string {
  const raw = unwrapDisplayCode(pickSearchRef(q));
  return isPersonId(raw) ? raw : '';
}

/** A Meta Lead retry keeps the event id already stored for that REF. */
export function retryLeadEventId(stored: unknown, requestEventId: unknown, fallback: string): string {
  const kept = String(stored || '').trim();
  if (kept) return kept;
  const requested = String(requestEventId || '').trim();
  if (requested) return requested;
  return fallback;
}

/** A failed Meta retry must not clear a Lead that already succeeded. */
export const LEAD_META_RESULT_SQL = `
  lead_enviado = CASE WHEN COALESCE(lead_enviado, 0) > 0 THEN 1 ELSE ? END,
  lead_events_received = CASE WHEN COALESCE(lead_enviado, 0) > 0 AND ? = 0 THEN lead_events_received ELSE ? END,
  lead_meta_error = CASE WHEN COALESCE(lead_enviado, 0) > 0 THEN lead_meta_error ELSE ? END,
  updated_at = ?
`;

export function normalizeRef(q: string): string {
  return pickSearchRef(q);
}

export const AR_TZ = 'America/Argentina/Buenos_Aires';
export const PY_TZ = 'America/Asuncion';

export function statsTimezone(tenantId: TenantId): string {
  return tenantId === 'paraguay' ? PY_TZ : AR_TZ;
}

export type StatsRange = 'today' | 'yesterday' | '7d' | 'all';

export type LeadStatRow = {
  ref: string;
  lead_enviado: number | boolean;
  purchase_enviado: number | boolean;
  lead_sent_at: string | null;
  created_at: string;
};

export type PurchaseStatRow = {
  ref: string;
  monto: number;
  created_at: string;
};

export type StatsBucket = {
  key: string;
  label: string;
  arrived: number;
  loaded: number;
  charges: number;
  conversion: number;
};

function datePartsInTz(date: Date, timeZone: string): { y: number; m: number; d: number; h: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { y: read('year'), m: read('month'), d: read('day'), h: read('hour') };
}

function arDateParts(date: Date): { y: number; m: number; d: number; h: number } {
  return datePartsInTz(date, AR_TZ);
}

function midnightInTz(y: number, m: number, d: number, timeZone: string): Date {
  let utc = Date.UTC(y, m - 1, d, 12, 0, 0);
  for (let i = 0; i < 8; i++) {
    const local = datePartsInTz(new Date(utc), timeZone);
    const deltaDays = Date.UTC(y, m - 1, d) - Date.UTC(local.y, local.m - 1, local.d);
    const next = utc + deltaDays + (0 - local.h) * 3600000;
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

function arMidnight(y: number, m: number, d: number): Date {
  return midnightInTz(y, m, d, AR_TZ);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400000);
}

function ymd(y: number, m: number, d: number): string {
  return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

export function parseStatsRange(value: unknown): StatsRange {
  const text = String(value || 'today');
  if (text === 'yesterday' || text === '7d' || text === 'all') return text;
  return 'today';
}

export type SpendRow = {
  day: string;
  usd: number;
  fx: number;
  updated_at?: string;
};

export function spendWindow(range: StatsRange, timeZone: string = AR_TZ): { from: string | null; to: string | null; editDay: string } {
  const today = datePartsInTz(new Date(), timeZone);
  const todayStart = midnightInTz(today.y, today.m, today.d, timeZone);
  const todayYmd = ymd(today.y, today.m, today.d);
  const yest = datePartsInTz(addDays(todayStart, -1), timeZone);
  const yestYmd = ymd(yest.y, yest.m, yest.d);

  if (range === 'today') return { from: todayYmd, to: todayYmd, editDay: todayYmd };
  if (range === 'yesterday') return { from: yestYmd, to: yestYmd, editDay: yestYmd };
  if (range === '7d') {
    const from = datePartsInTz(addDays(todayStart, -6), timeZone);
    return { from: ymd(from.y, from.m, from.d), to: todayYmd, editDay: todayYmd };
  }
  return { from: null, to: null, editDay: todayYmd };
}

export function isYmd(value: unknown): value is string {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

export function summarizeSpend(rows: SpendRow[]) {
  const items = rows.map((row) => {
    const usd = Math.round(Number(row.usd || 0) * 100) / 100;
    const fx = Math.round(Number(row.fx || 0) * 100) / 100;
    return {
      day: row.day,
      usd,
      fx,
      ars: Math.round(usd * fx * 100) / 100,
      updated_at: row.updated_at || '',
    };
  });
  return {
    usd: Math.round(items.reduce((sum, row) => sum + row.usd, 0) * 100) / 100,
    ars: Math.round(items.reduce((sum, row) => sum + row.ars, 0) * 100) / 100,
    items,
  };
}

function inWindow(iso: string, from: Date | null, to: Date | null): boolean {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return false;
  if (from && time < from.getTime()) return false;
  if (to && time >= to.getTime()) return false;
  return true;
}

export function buildStats(
  range: StatsRange,
  leads: LeadStatRow[],
  purchases: PurchaseStatRow[],
  timeZone: string = AR_TZ,
) {
  const now = new Date();
  const today = datePartsInTz(now, timeZone);
  const todayStart = midnightInTz(today.y, today.m, today.d, timeZone);
  let from: Date | null = todayStart;
  let to: Date | null = addDays(todayStart, 1);
  let bucketMode: 'hour' | 'day' = 'hour';

  if (range === 'yesterday') {
    from = addDays(todayStart, -1);
    to = todayStart;
  } else if (range === '7d') {
    from = addDays(todayStart, -6);
    to = addDays(todayStart, 1);
    bucketMode = 'day';
  } else if (range === 'all') {
    from = null;
    to = null;
    bucketMode = 'day';
  }

  const arrived = leads.filter((row) => {
    if (!row.lead_enviado && !row.lead_sent_at) return false;
    return inWindow(row.lead_sent_at || row.created_at, from, to);
  });
  const periodPurchases = purchases.filter((row) => inWindow(row.created_at, from, to));
  const uniqueChargeRefs = new Set(periodPurchases.map((row) => String(row.ref || '')));
  const loadedCount = uniqueChargeRefs.size;
  const pending = arrived.filter((row) => !row.purchase_enviado).length;
  const totalMonto = periodPurchases.reduce((sum, row) => sum + Number(row.monto || 0), 0);
  const average = periodPurchases.length ? totalMonto / periodPurchases.length : 0;
  const conversionCount = periodPurchases.length;
  const conversion = arrived.length ? Math.round((conversionCount / arrived.length) * 1000) / 10 : 0;

  const counts = new Map<string, { arrived: number; loaded: number; charges: number }>();
  const touch = (key: string, field: 'arrived' | 'loaded' | 'charges') => {
    const current = counts.get(key) || { arrived: 0, loaded: 0, charges: 0 };
    current[field] += 1;
    counts.set(key, current);
  };

  for (const row of arrived) {
    const when = new Date(row.lead_sent_at || row.created_at);
    const parts = datePartsInTz(when, timeZone);
    const key = bucketMode === 'hour' ? String(parts.h).padStart(2, '0') : ymd(parts.y, parts.m, parts.d);
    touch(key, 'arrived');
    if (row.purchase_enviado) touch(key, 'loaded');
  }

  for (const row of periodPurchases) {
    const when = new Date(row.created_at);
    const parts = datePartsInTz(when, timeZone);
    const key = bucketMode === 'hour' ? String(parts.h).padStart(2, '0') : ymd(parts.y, parts.m, parts.d);
    touch(key, 'charges');
  }

  const buckets: StatsBucket[] = [];
  if (bucketMode === 'hour' && from && to) {
    for (let hour = 0; hour < 24; hour++) {
      const key = String(hour).padStart(2, '0');
      const current = counts.get(key) || { arrived: 0, loaded: 0, charges: 0 };
      buckets.push({
        key,
        label: key + ':00',
        arrived: current.arrived,
        loaded: current.loaded,
        charges: current.charges,
        conversion: current.arrived
          ? Math.round((current.charges / current.arrived) * 1000) / 10
          : 0,
      });
    }
  } else {
    const keys = [...counts.keys()].sort();
    for (const key of keys) {
      const current = counts.get(key) || { arrived: 0, loaded: 0, charges: 0 };
      buckets.push({
        key,
        label: key,
        arrived: current.arrived,
        loaded: current.loaded,
        charges: current.charges,
        conversion: current.arrived
          ? Math.round((current.charges / current.arrived) * 1000) / 10
          : 0,
      });
    }
  }

  return {
    ok: true,
    range,
    timezone: timeZone,
    arrived: arrived.length,
    loaded: loadedCount,
    pending,
    conversion,
    average: Math.round(average * 100) / 100,
    charges: periodPurchases.length,
    total: Math.round(totalMonto * 100) / 100,
    buckets,
  };
}

function metaBrand(env: MetaEnv): string {
  return String(env.META_BRAND || 'ROYAL').toUpperCase();
}

export const PURCHASE_LEAD_JOIN =
  'FROM purchases p INNER JOIN leads l ON (l.ref = p.ref OR CAST(l.rowid AS TEXT) = p.ref)';

export function purchaseEventId(code: string): string {
  return 'purchase_' + code + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function purchaseCustomData(currency: string, monto: number, eventId: string): { currency: string; value: number; order_id: string } {
  return {
    currency,
    value: Number(Number(monto).toFixed(2)),
    order_id: eventId,
  };
}

export function pageViewEventId(ref: string): string {
  return 'pv_' + ref;
}

export function checkoutEventId(ref: string): string {
  return 'ic_' + ref;
}

export function firstForwardedIp(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    const ip = String(value || '').split(',')[0].trim().replace(/^::ffff:/i, '');
    if (ip) return ip;
  }
  return '';
}

export function storedOrRequest(stored: unknown, fallback: string): string {
  const value = String(stored || '').trim();
  return value || fallback;
}

export type MetaSendResult = {
  ok: boolean;
  pixel1_ok: boolean;
  pixel2_ok: boolean;
  pixel1_error?: string;
  pixel2_error?: string;
  events_received?: number;
  fbtrace_id?: string;
  error?: string;
};

export async function sendMetaEvent(
  env: MetaEnv,
  input: {
    event_name: string;
    event_id: string;
    event_source_url: string;
    user_data: Record<string, unknown>;
    custom_data: Record<string, unknown>;
    event_time?: number;
  },
): Promise<MetaSendResult> {
  const brand = metaBrand(env);
  const token1 = String(env.META_ACCESS_TOKEN || '').trim();
  const token2 = String(env.META_ACCESS_TOKEN_2 || '').trim();
  const pixel1 = String(env.PIXEL_ID || '').trim();
  const pixel2 = String(env.PIXEL_ID_2 || '').trim();
  const pixel2Enabled = /^\d{5,20}$/.test(pixel2) && pixel2 !== pixel1;

  const payload: Record<string, unknown> = {
    data: [
      {
        event_name: input.event_name,
        event_time: Number.isFinite(input.event_time) ? Number(input.event_time) : Math.floor(Date.now() / 1000),
        event_id: input.event_id,
        action_source: 'website',
        event_source_url: input.event_source_url,
        user_data: input.user_data || {},
        custom_data: input.custom_data || {},
      },
    ],
  };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const extra = input.event_name === 'Purchase' || input.event_name === 'InitiateCheckout'
    ? ' value=' + String((input.custom_data || {}).value ?? '') + ' currency=' + String((input.custom_data || {}).currency ?? '')
    : '';

  type PixelAttempt = { ok: boolean; error?: string; events_received?: number; fbtrace_id?: string; retryable?: boolean };

  const sendToPixelOnce = async (pixelId: string, token: string, label: string): Promise<PixelAttempt> => {
    const graphUrl =
      'https://graph.facebook.com/' +
      GRAPH_VERSION +
      '/' +
      pixelId +
      '/events?access_token=' +
      encodeURIComponent(token);
    try {
      const response = await fetch(graphUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const text = await response.text();
      let data: {
        error?: { message?: string };
        events_received?: number;
        fbtrace_id?: string;
        messages?: Array<{ message?: string; type?: string }>;
      } = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { error: { message: 'Respuesta inválida de Meta.' } };
      }
      const hint = (data.messages || []).map((item) => item.message || item.type || '').filter(Boolean).join(' | ');
      if (!response.ok || (data.error && data.error.message) || Number(data.events_received || 0) < 1) {
        const message = (data.error && data.error.message)
          || hint
          || ('Error de Meta HTTP ' + response.status + ' events_received=' + String(data.events_received ?? 0));
        console.log('[META][' + brand + '] ' + input.event_name + ' error → ' + label + ' ' + pixelId + extra + ' :: ' + message);
        return { ok: false, error: message, retryable: response.status >= 500 || response.status === 429 };
      }
      console.log('[META][' + brand + '] ' + input.event_name + ' enviado → ' + label + ' ' + pixelId + extra + ' events_received=' + String(data.events_received) + (hint ? ' :: ' + hint : ''));
      return { ok: true, events_received: data.events_received, fbtrace_id: data.fbtrace_id };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error de Meta';
      console.log('[META][' + brand + '] ' + input.event_name + ' error → ' + label + ' ' + pixelId + extra + ' :: ' + message);
      return { ok: false, error: message, retryable: true };
    }
  };

  const sendToPixel = async (pixelId: string, token: string, label: string): Promise<PixelAttempt> => {
    let result = await sendToPixelOnce(pixelId, token, label);
    if (!result.ok && result.retryable) result = await sendToPixelOnce(pixelId, token, label);
    return result;
  };

  const sendWithTokens = async (
    pixelId: string,
    tokens: Array<{ token: string; label: string }>,
    omitLabel: string,
  ): Promise<PixelAttempt> => {
    if (!tokens.length) {
      console.log('[META][' + brand + '] ' + input.event_name + ' omitido → ' + omitLabel);
      return { ok: false, error: 'Falta token para ' + omitLabel };
    }
    let last: PixelAttempt = { ok: false, error: 'Falta token para ' + omitLabel };
    for (const item of tokens) {
      last = await sendToPixel(pixelId, item.token, item.label);
      if (last.ok) return last;
    }
    return last;
  };

  let pixel1Result: PixelAttempt = { ok: false, error: 'PIXEL_ID omitido' };
  let pixel2Result: PixelAttempt = { ok: false, error: 'PIXEL_ID_2 omitido' };

  if (/^\d{5,20}$/.test(pixel1)) {
    const pixel1Tokens: Array<{ token: string; label: string }> = [];
    if (token1) pixel1Tokens.push({ token: token1, label: 'PIXEL_ID' });
    if (token2 && token2 !== token1) pixel1Tokens.push({ token: token2, label: 'PIXEL_ID' });
    pixel1Result = await sendWithTokens(pixel1, pixel1Tokens, 'PIXEL_ID');
  } else {
    console.log('[META][' + brand + '] ' + input.event_name + ' omitido → PIXEL_ID');
    pixel1Result = { ok: false, error: 'Falta PIXEL_ID o META_ACCESS_TOKEN' };
  }

  if (pixel2Enabled) {
    const pixel2Tokens: Array<{ token: string; label: string }> = [];
    if (token2) pixel2Tokens.push({ token: token2, label: 'PIXEL_ID_2' });
    if (token1 && token1 !== token2) pixel2Tokens.push({ token: token1, label: 'PIXEL_ID_2' });
    pixel2Result = await sendWithTokens(pixel2, pixel2Tokens, 'PIXEL_ID_2');
  } else {
    pixel2Result = { ok: true };
  }

  const bothOk = pixel1Result.ok && pixel2Result.ok;
  const pixel1Ok = pixel1Result.ok;
  const pixel2Ok = pixel2Enabled ? pixel2Result.ok : true;
  const pixel1Error = pixel1Ok ? undefined : pixel1Result.error;
  const pixel2Error = pixel2Ok ? undefined : pixel2Result.error;
  return {
    ok: bothOk,
    pixel1_ok: pixel1Ok,
    pixel2_ok: pixel2Ok,
    pixel1_error: pixel1Error,
    pixel2_error: pixel2Error,
    events_received: (pixel1Result.events_received || 0) + (pixel2Enabled ? (pixel2Result.events_received || 0) : 0) || undefined,
    fbtrace_id: pixel1Result.fbtrace_id || pixel2Result.fbtrace_id,
    error: bothOk ? undefined : metaFailureMessage({
      pixel1_ok: pixel1Ok,
      pixel2_ok: pixel2Ok,
      pixel1_error: pixel1Error,
      pixel2_error: pixel2Error,
    }),
  };
}

export function metaFailureMessage(meta: Pick<MetaSendResult, 'pixel1_ok' | 'pixel2_ok' | 'pixel1_error' | 'pixel2_error' | 'error'>): string {
  const parts: string[] = [];
  if (!meta.pixel1_ok) parts.push('PIXEL_ID: ' + (meta.pixel1_error || 'error'));
  if (!meta.pixel2_ok) parts.push('PIXEL_ID_2: ' + (meta.pixel2_error || 'error'));
  return parts.join(' | ') || meta.error || 'Error de Meta';
}

export function metaPixelPayload(meta: MetaSendResult) {
  return {
    pixel1_ok: meta.pixel1_ok,
    pixel2_ok: meta.pixel2_ok,
    pixel1_error: meta.pixel1_error || null,
    pixel2_error: meta.pixel2_error || null,
    meta_ok: meta.ok,
  };
}
