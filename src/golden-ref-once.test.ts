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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-ref-once-'));
const port = 18000 + Math.floor(Math.random() * 1000);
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

async function post(pathname: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tenant': String(body.tenant || '') },
    body: JSON.stringify(body),
  });
  return await response.json() as Record<string, unknown>;
}

const child: ChildProcess = spawn(process.execPath, ['--experimental-strip-types', 'src/local-server.ts'], {
  cwd: root,
  env: {
    ...process.env,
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
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr?.on('data', (chunk) => {
  stderr += String(chunk);
});

try {
  await waitReady();

  const goldenFbp = 'fb.1.golden.once.111';
  const firstVisit = await post('/api/visit', { tenant: 'golden', fbp: goldenFbp, landing_url: 'http://localhost/' });
  const firstRef = String(firstVisit.ref || '');
  assert(/^\d+$/.test(firstRef), 'golden first visit issues a REF');

  const sameVisit = await post('/api/visit', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, landing_url: 'http://localhost/' });
  assert(String(sameVisit.ref || '') === firstRef, 'golden reuses a REF that was never sent');

  const firstLead = await post('/api/lead', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, event_id: 'lead_' + firstRef });
  assert(String(firstLead.ref || '') === firstRef, 'golden first lead keeps the visit REF');
  assert(!firstLead.already_sent, 'golden first lead is not already_sent');

  const leadRetry = await post('/api/lead', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, event_id: 'lead_' + firstRef });
  assert(String(leadRetry.ref || '') === firstRef, 'golden lead retry keeps the same REF');
  assert(leadRetry.already_sent === true, 'golden lead retry stays already_sent');

  const nextVisit = await post('/api/visit', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, landing_url: 'http://localhost/' });
  const secondRef = String(nextVisit.ref || '');
  assert(/^\d+$/.test(secondRef), 'golden return visit issues a REF');
  assert(secondRef !== firstRef, 'golden visit after send issues a new REF');

  const nextLead = await post('/api/lead', { tenant: 'golden', ref: secondRef, fbp: goldenFbp, event_id: 'lead_' + secondRef });
  assert(String(nextLead.ref || '') === secondRef, 'golden second send uses the new REF');

  const royalFbp = 'fb.1.royal.keep.222';
  const royalVisit = await post('/api/visit', { tenant: 'royal', fbp: royalFbp, landing_url: 'http://localhost/' });
  const royalRef = String(royalVisit.ref || '');
  await post('/api/lead', { tenant: 'royal', ref: royalRef, fbp: royalFbp, event_id: 'lead_' + royalRef });
  const royalAgain = await post('/api/visit', { tenant: 'royal', ref: royalRef, fbp: royalFbp, landing_url: 'http://localhost/' });
  assert(String(royalAgain.ref || '') === royalRef, 'royal still reuses the same REF after send');

  const leadsResponse = await fetch(base + '/api/leads?tenant=golden');
  const leadsBody = await leadsResponse.json() as { leads?: Array<{ ref?: string }> };
  const goldenRefs = (leadsBody.leads || []).map((row) => String(row.ref || ''));
  assert(goldenRefs.includes(firstRef) && goldenRefs.includes(secondRef), 'golden stores both REFs');
  assert(new Set(goldenRefs).size === goldenRefs.length, 'golden REF rows stay unique');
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
console.log('golden ref-once tests ok');
