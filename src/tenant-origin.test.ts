import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const failures: string[] = [];
function assert(condition: unknown, message: string): void {
  if (!condition) failures.push(message);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-origin-'));
const port = 19000 + Math.floor(Math.random() * 1000);
const base = 'http://127.0.0.1:' + port;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitReady(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(base + '/api/health');
      const data = await response.json() as { ok?: boolean; db?: boolean };
      if (data.ok && data.db) return;
    } catch {
      /* still starting */
    }
    await sleep(100);
  }
  throw new Error('local API did not become ready');
}

async function post(pathname: string, body: Record<string, unknown>, origin = ''): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (body.tenant) headers['X-Tenant'] = String(body.tenant);
  if (origin) headers.Origin = origin;
  const response = await fetch(base + pathname, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return await response.json() as Record<string, unknown>;
}

async function get(pathname: string, origin = ''): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (origin) headers.Origin = origin;
  const response = await fetch(base + pathname, { headers });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const child: ChildProcess = spawn(process.execPath, ['--experimental-strip-types', 'src/local-server.ts'], {
  cwd: root,
  env: {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || '',
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    API_TEST_ISOLATE: '1',
    PORT: String(port),
    LOCAL_API_PORT: String(port),
    DATA_DIR: dataDir,
    HOST: '127.0.0.1',
    META_ACCESS_TOKEN: '',
    META_ACCESS_TOKEN_2: '',
    KOVA_META_ACCESS_TOKEN: '',
    KOVA_META_ACCESS_TOKEN_2: '',
    FANTASTICO_META_ACCESS_TOKEN: '',
    FANTASTICO_META_ACCESS_TOKEN_2: '',
    PARAGUAY_META_ACCESS_TOKEN: '',
    GOLDEN_META_ACCESS_TOKEN: '',
    GOLDEN_META_ACCESS_TOKEN_2: '',
    PURCHASE_SEND_KEY: '',
    PARAGUAY_LANDING_URL: 'https://paraguaymanual.vercel.app',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr?.on('data', (chunk) => {
  stderr += String(chunk);
});

try {
  await waitReady();

  const royal = await post('/api/visit', { tenant: 'royal', fbp: 'fb.1.royal.origin.1', landing_url: 'https://landingganamosroyal.vercel.app/' });
  const kova = await post('/api/visit', { tenant: 'kova', fbp: 'fb.1.kova.origin.1', landing_url: 'https://landing2kova.vercel.app/' });
  const golden = await post('/api/visit', { tenant: 'golden', fbp: 'fb.1.golden.origin.1', landing_url: 'https://landinggolden.vercel.app/' });
  const paraguay = await post('/api/visit', {
    fbp: 'fb.1.paraguay.origin.1',
    landing_url: 'https://bigwinpy.vercel.app/',
  }, 'https://bigwinpy.vercel.app');
  const kovaFromOrigin = await post('/api/visit', {
    fbp: 'fb.1.kova.origin.2',
    landing_url: 'https://landing2kova.vercel.app/',
  }, 'https://landing2kova.vercel.app');
  const fantasticoFromOrigin = await post('/api/visit', {
    fbp: 'fb.1.fantastico.origin.1',
    landing_url: 'https://fantastico-public.vercel.app/',
  }, 'https://www.fantastico-public.vercel.app');
  const goldenFromOrigin = await post('/api/visit', {
    fbp: 'fb.1.golden.origin.3',
    landing_url: 'https://landinggolden.vercel.app/',
  }, 'https://www.landinggolden.vercel.app');

  assert(royal.tenant === 'royal' && royal.ref, 'royal visit stays royal');
  assert(kova.tenant === 'kova' && kova.ref, 'kova visit stays kova');
  assert(golden.tenant === 'golden' && golden.ref, 'golden visit stays golden');
  assert(paraguay.tenant === 'paraguay' && paraguay.ref, 'paraguay landing without tenant stays paraguay');
  assert(kovaFromOrigin.tenant === 'kova' && kovaFromOrigin.ref, 'second kova landing without tenant stays kova');
  assert(fantasticoFromOrigin.tenant === 'fantastico' && fantasticoFromOrigin.ref, 'fantastico landing without tenant stays fantastico');
  assert(goldenFromOrigin.tenant === 'golden' && goldenFromOrigin.ref, 'golden landing without tenant stays golden');
  assert(String(paraguay.ref) !== String(royal.ref), 'paraguay visit does not reuse the royal REF');
  assert(String(kovaFromOrigin.ref) !== String(royal.ref), 'kova visit does not reuse the royal REF');
  assert(String(fantasticoFromOrigin.ref) !== String(royal.ref), 'fantastico visit does not reuse the royal REF');
  assert(String(goldenFromOrigin.ref) !== String(royal.ref) && String(goldenFromOrigin.ref) !== String(kova.ref), 'golden visit does not reuse a royal or kova REF');

  const royalLeads = await get('/api/leads?tenant=royal');
  const kovaLeads = await get('/api/leads', 'https://manualkova.vercel.app');
  const goldenLeads = await get('/api/leads', 'https://panelgolden-eight.vercel.app');
  const paraguayLeads = await get('/api/leads', 'https://bigwinpy.vercel.app');
  const royalRefs = ((royalLeads.body.leads as Array<{ ref?: string }> | undefined) || []).map((row) => String(row.ref || ''));
  const kovaRefs = ((kovaLeads.body.leads as Array<{ ref?: string }> | undefined) || []).map((row) => String(row.ref || ''));
  const goldenRefs = ((goldenLeads.body.leads as Array<{ ref?: string }> | undefined) || []).map((row) => String(row.ref || ''));
  const paraguayRefs = ((paraguayLeads.body.leads as Array<{ ref?: string }> | undefined) || []).map((row) => String(row.ref || ''));

  assert(royalRefs.includes(String(royal.ref)), 'royal list keeps the royal REF');
  assert(!royalRefs.includes(String(kova.ref)) && !royalRefs.includes(String(golden.ref)) && !royalRefs.includes(String(paraguay.ref)), 'royal list does not show other brands');
  assert(kovaRefs.includes(String(kova.ref)) && kovaRefs.includes(String(kovaFromOrigin.ref)), 'kova panel origin lists kova REFs');
  assert(!kovaRefs.includes(String(royal.ref)), 'kova panel origin does not list royal REFs');
  assert(goldenRefs.includes(String(golden.ref)) && !goldenRefs.includes(String(royal.ref)) && !goldenRefs.includes(String(kova.ref)), 'golden panel origin lists only golden REFs');
  assert(paraguayRefs.includes(String(paraguay.ref)) && !paraguayRefs.includes(String(royal.ref)), 'paraguay landing origin lists only paraguay REFs');

  const goldenSearchRoyal = await get('/api/search?tenant=golden&q=' + encodeURIComponent(String(royal.ref)));
  assert(goldenSearchRoyal.status === 404, 'golden search does not return a royal REF');
  const royalSearchGolden = await get('/api/search?tenant=royal&q=' + encodeURIComponent(String(golden.ref)));
  assert(royalSearchGolden.status === 404, 'royal search does not return a golden REF');
  const paddedGolden = '0' + String(golden.ref);
  const goldenPadded = await get('/api/search?tenant=golden&q=' + encodeURIComponent(paddedGolden));
  assert(goldenPadded.status === 200 && String((goldenPadded.body.lead as { ref?: string } | undefined)?.ref || '') === String(golden.ref), 'golden search recovers a same-tenant person id with leading zeros');
  const royalPaddedGolden = await get('/api/search?tenant=royal&q=' + encodeURIComponent(paddedGolden));
  assert(royalPaddedGolden.status === 404, 'royal search does not recover a golden person id with leading zeros');
  const goldenPaddedRoyal = await get('/api/search?tenant=golden&q=' + encodeURIComponent('0' + String(royal.ref)));
  assert(goldenPaddedRoyal.status === 404, 'golden search does not recover a royal person id with leading zeros');

  const goldenLead = await post('/api/lead', { tenant: 'golden', ref: golden.ref, fbp: 'fb.1.golden.origin.1', event_id: 'lead_' + String(golden.ref) });
  assert(String(goldenLead.ref || '') === String(golden.ref), 'golden first lead returns its own REF');
  const goldenRetry = await post('/api/lead', { tenant: 'golden', ref: golden.ref, fbp: 'fb.1.golden.origin.1', event_id: 'lead_' + String(golden.ref) });
  assert(goldenRetry.already_sent === true && !goldenRetry.ref, 'golden lead retry does not hand the same REF again');
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  if (stderr.trim()) failures.push(stderr.trim().slice(0, 500));
} finally {
  child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
}

if (failures.length) {
  console.error(failures.map((item) => 'FAIL ' + item).join('\n'));
  process.exit(1);
}
console.log('tenant origin tests ok');
