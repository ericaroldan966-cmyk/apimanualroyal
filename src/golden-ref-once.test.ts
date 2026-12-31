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
      const data = await response.json() as {
        ok?: boolean;
        db?: boolean;
        tenants?: Record<string, { token_configured?: boolean; token2_configured?: boolean }>;
      };
      if (data.ok && data.db) {
        const tenants = data.tenants || {};
        for (const [name, tenant] of Object.entries(tenants)) {
          assert(!tenant.token_configured && !tenant.token2_configured, name + ' test server must not load Meta tokens');
        }
        return;
      }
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
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr?.on('data', (chunk) => {
  stderr += String(chunk);
});
let stdout = '';
child.stdout?.on('data', (chunk) => {
  stdout += String(chunk);
});

try {
  await waitReady();
  assert(stdout.includes(dataDir) || stderr.includes(dataDir) || fs.existsSync(path.join(dataDir, 'local.db')), 'golden test must open the temp database');
  assert(!stdout.includes('persistent-volume'), 'golden test must ignore Railway volume mounts');

  const goldenFbp = 'fb.1.golden.once.111';
  const firstVisit = await post('/api/visit', {
    tenant: 'golden',
    fbp: goldenFbp,
    a: 7,
    fbclid: 'click-golden-1',
    campaign_id: 'camp-golden-1',
    campaign_name: 'Golden Camp',
    landing_url: 'http://localhost/',
  });
  const firstRef = String(firstVisit.ref || '');
  assert(/^\d+$/.test(firstRef), 'golden first visit issues a REF');
  assert(Number(firstVisit.a) === 7, 'golden first visit keeps the ad number');

  const sameVisit = await post('/api/visit', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, landing_url: 'http://localhost/' });
  assert(String(sameVisit.ref || '') === firstRef, 'golden reuses a REF that was never sent');

  const firstLead = await post('/api/lead', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, event_id: 'lead_' + firstRef });
  assert(String(firstLead.ref || '') === firstRef, 'golden first lead keeps the visit REF');
  assert(!firstLead.already_sent, 'golden first lead is not already_sent');

  const leadRetry = await post('/api/lead', { tenant: 'golden', ref: firstRef, fbp: goldenFbp, event_id: 'lead_' + firstRef });
  assert(leadRetry.already_sent === true, 'golden lead retry stays already_sent');
  assert(!leadRetry.ref, 'golden lead retry does not return the sent REF for a new handoff');
  const leadsAfterRetry = await fetch(base + '/api/leads?tenant=golden');
  const leadsAfterRetryBody = await leadsAfterRetry.json() as { leads?: Array<{ ref?: string; status?: string }> };
  const sentAfterRetry = (leadsAfterRetryBody.leads || []).filter((row) => String(row.status || '').toUpperCase() === 'LEAD' || String(row.status || '').toUpperCase() === 'PURCHASE');
  assert(sentAfterRetry.length === 1 && String(sentAfterRetry[0]?.ref || '') === firstRef, 'golden lead retry does not mark a second REF sent');

  const nextVisit = await post('/api/visit', { tenant: 'golden', ref: firstRef, landing_url: 'http://localhost/' });
  const secondRef = String(nextVisit.ref || '');
  assert(/^\d+$/.test(secondRef), 'golden return visit issues a REF');
  assert(secondRef !== firstRef, 'golden visit after send issues a new REF');
  assert(Number(nextVisit.a) === 7, 'golden rotated REF keeps the previous ad number');

  const repeatWithoutFbp = await post('/api/visit', { tenant: 'golden', ref: firstRef, landing_url: 'http://localhost/' });
  assert(String(repeatWithoutFbp.ref || '') === secondRef, 'golden reuses the unsent replacement when fbp is missing');

  const leadsAfterRotate = await fetch(base + '/api/leads?tenant=golden');
  const leadsAfterRotateBody = await leadsAfterRotate.json() as { leads?: Array<{ ref?: string; a?: number; campaign_id?: string }> };
  const rotatedLead = (leadsAfterRotateBody.leads || []).find((row) => String(row.ref || '') === secondRef);
  assert(rotatedLead && Number(rotatedLead.a) === 7, 'golden rotated lead keeps the previous ad number');
  assert(rotatedLead && String(rotatedLead.campaign_id || '') === 'camp-golden-1', 'golden rotated lead keeps the previous campaign');

  const nextLead = await post('/api/lead', { tenant: 'golden', ref: secondRef, fbp: goldenFbp, event_id: 'lead_' + secondRef });
  assert(String(nextLead.ref || '') === secondRef, 'golden second send uses the new REF');

  const clearedVisit = await post('/api/visit', { tenant: 'golden', fbp: goldenFbp, landing_url: 'http://localhost/' });
  const thirdRef = String(clearedVisit.ref || '');
  assert(/^\d+$/.test(thirdRef), 'golden storage-cleared visit issues a REF');
  assert(thirdRef !== firstRef && thirdRef !== secondRef, 'golden storage-cleared visit does not return a sent REF');
  assert(Number(clearedVisit.a) === 7, 'golden storage-cleared visit keeps prior attribution');

  const clearedAgain = await post('/api/visit', { tenant: 'golden', fbp: goldenFbp, landing_url: 'http://localhost/' });
  assert(String(clearedAgain.ref || '') === thirdRef, 'golden storage-cleared return reuses the unsent REF');

  const raceFbp = 'fb.1.golden.race.333';
  const raceFirst = await post('/api/visit', { tenant: 'golden', fbp: raceFbp, a: 3, landing_url: 'http://localhost/' });
  const raceFirstRef = String(raceFirst.ref || '');
  await post('/api/lead', { tenant: 'golden', ref: raceFirstRef, fbp: raceFbp, event_id: 'lead_' + raceFirstRef });
  const [raceA, raceB] = await Promise.all([
    post('/api/visit', { tenant: 'golden', ref: raceFirstRef, fbp: raceFbp, landing_url: 'http://localhost/' }),
    post('/api/visit', { tenant: 'golden', ref: raceFirstRef, fbp: raceFbp, landing_url: 'http://localhost/' }),
  ]);
  const raceRefA = String(raceA.ref || '');
  const raceRefB = String(raceB.ref || '');
  assert(raceRefA && raceRefA === raceRefB, 'overlapping golden return visits share one replacement REF');
  assert(raceRefA !== raceFirstRef, 'overlapping golden return visits do not reuse the sent REF');

  const orphanVisit = await post('/api/visit', { tenant: 'golden', landing_url: 'http://localhost/' });
  const orphanRef = String(orphanVisit.ref || '');
  const ownerFbp = 'fb.1.golden.owner.444';
  const ownerVisit = await post('/api/visit', { tenant: 'golden', fbp: ownerFbp, landing_url: 'http://localhost/' });
  const ownerRef = String(ownerVisit.ref || '');
  const collideVisit = await post('/api/visit', { tenant: 'golden', ref: orphanRef, fbp: ownerFbp, landing_url: 'http://localhost/' });
  assert(String(collideVisit.ref || '') === ownerRef, 'golden visit keeps the unsent REF that already owns the fbp');
  assert(collideVisit.ok !== false, 'golden fbp fill must not 500 when another unsent REF owns that fbp');

  const leadOrphan = await post('/api/visit', { tenant: 'golden', landing_url: 'http://localhost/' });
  const leadOrphanRef = String(leadOrphan.ref || '');
  const leadOwnerFbp = 'fb.1.golden.leadowner.666';
  const leadOwnerVisit = await post('/api/visit', { tenant: 'golden', fbp: leadOwnerFbp, landing_url: 'http://localhost/' });
  const leadOwnerRef = String(leadOwnerVisit.ref || '');
  const firstLeadOnOrphan = await post('/api/lead', { tenant: 'golden', ref: leadOrphanRef, fbp: leadOwnerFbp, event_id: 'lead_' + leadOrphanRef });
  assert(firstLeadOnOrphan.ok !== false, 'golden lead must not 500 when another unsent REF owns the fbp');
  assert(String(firstLeadOnOrphan.ref || '') === leadOrphanRef, 'golden lead keeps the submitted REF when another unsent REF owns the fbp');
  assert(!firstLeadOnOrphan.already_sent, 'golden first lead on the submitted REF is not already_sent');
  const leadsAfterFirstCollisionLead = await fetch(base + '/api/leads?tenant=golden');
  const leadsAfterFirstCollisionLeadBody = await leadsAfterFirstCollisionLead.json() as { leads?: Array<{ ref?: string; status?: string; has_fbp?: boolean }> };
  const submittedAfterFirstLead = (leadsAfterFirstCollisionLeadBody.leads || []).find((row) => String(row.ref || '') === leadOrphanRef);
  const ownerAfterFirstLead = (leadsAfterFirstCollisionLeadBody.leads || []).find((row) => String(row.ref || '') === leadOwnerRef);
  assert(submittedAfterFirstLead && String(submittedAfterFirstLead.status || '').toUpperCase() === 'LEAD', 'golden first colliding lead marks the submitted REF sent');
  assert(submittedAfterFirstLead && submittedAfterFirstLead.has_fbp === true, 'golden sent REF keeps the request fbp for later Meta events');
  assert(ownerAfterFirstLead && String(ownerAfterFirstLead.status || '').toUpperCase() === 'VISIT', 'golden first colliding lead leaves the fbp owner unsent');
  assert(ownerAfterFirstLead && ownerAfterFirstLead.has_fbp === true, 'golden unsent fbp owner keeps that fbp');
  const retryLeadOnOrphan = await post('/api/lead', { tenant: 'golden', ref: leadOrphanRef, fbp: leadOwnerFbp, event_id: 'lead_' + leadOrphanRef });
  assert(retryLeadOnOrphan.ok !== false, 'golden lead retry must not 500 when another unsent REF owns the fbp');
  assert(retryLeadOnOrphan.already_sent === true, 'golden lead retry stays already_sent');
  assert(!retryLeadOnOrphan.ref, 'golden lead retry does not return the sent REF for a new handoff');
  const ownerAfterLead = await post('/api/visit', { tenant: 'golden', ref: leadOwnerRef, fbp: leadOwnerFbp, landing_url: 'http://localhost/' });
  assert(String(ownerAfterLead.ref || '') === leadOwnerRef, 'golden lead does not send the other unsent REF that owns the fbp');
  const leadsAfterCollision = await fetch(base + '/api/leads?tenant=golden');
  const leadsAfterCollisionBody = await leadsAfterCollision.json() as { leads?: Array<{ ref?: string; status?: string; lead_sent_at?: string | null }> };
  const submittedAfterLead = (leadsAfterCollisionBody.leads || []).find((row) => String(row.ref || '') === leadOrphanRef);
  const ownerAfterCollision = (leadsAfterCollisionBody.leads || []).find((row) => String(row.ref || '') === leadOwnerRef);
  assert(submittedAfterLead && String(submittedAfterLead.status || '').toUpperCase() === 'LEAD', 'golden lead marks the submitted REF sent');
  assert(ownerAfterCollision && String(ownerAfterCollision.status || '').toUpperCase() === 'VISIT', 'golden lead leaves the fbp owner unsent');
  const laterLeadWithoutRef = await post('/api/lead', { tenant: 'golden', fbp: leadOwnerFbp, event_id: 'lead_later_' + leadOwnerFbp });
  assert(String(laterLeadWithoutRef.ref || '') === leadOwnerRef, 'golden later lead with the same fbp returns the current unsent REF');
  assert(!laterLeadWithoutRef.already_sent, 'golden later lead does not treat the sent REF as a new handoff');
  const laterLeadRetry = await post('/api/lead', { tenant: 'golden', ref: leadOwnerRef, fbp: leadOwnerFbp, event_id: 'lead_' + leadOwnerRef });
  assert(laterLeadRetry.already_sent === true, 'golden later lead retry stays already_sent');
  assert(!laterLeadRetry.ref, 'golden later lead retry does not return the sent owner REF for a new handoff');

  const leadRaceFbp = 'fb.1.golden.lead.555';
  const [leadA, leadB] = await Promise.all([
    post('/api/lead', { tenant: 'golden', fbp: leadRaceFbp, event_id: 'lead_race_a' }),
    post('/api/lead', { tenant: 'golden', fbp: leadRaceFbp, event_id: 'lead_race_b' }),
  ]);
  const leadRaceRefA = String(leadA.ref || '');
  const leadRaceRefB = String(leadB.ref || '');
  const raceHandoffs = [leadA, leadB].filter((row) => row.ref && !row.already_sent);
  assert(raceHandoffs.length >= 1, 'overlapping golden leads confirm one handoff REF');
  assert([leadA, leadB].every((row) => row.already_sent ? !row.ref : /^\d+$/.test(String(row.ref || ''))), 'a golden lead retry does not return a REF for a new handoff');
  const leadsAfterLeadRace = await fetch(base + '/api/leads?tenant=golden');
  const leadsAfterLeadRaceBody = await leadsAfterLeadRace.json() as { leads?: Array<{ ref?: string; status?: string }> };
  const raceSent = (leadsAfterLeadRaceBody.leads || []).filter((row) => {
    const ref = String(row.ref || '');
    return (ref === leadRaceRefA || ref === leadRaceRefB) && String(row.status || '').toUpperCase() === 'LEAD';
  });
  assert(raceSent.length === 1, 'overlapping golden leads leave only one sent REF');

  for (const brand of ['royal', 'kova', 'fantastico', 'paraguay'] as const) {
    const brandFbp = 'fb.1.' + brand + '.once.222';
    const brandVisit = await post('/api/visit', { tenant: brand, fbp: brandFbp, a: 4, landing_url: 'http://localhost/' });
    const brandRef = String(brandVisit.ref || '');
    assert(/^\d+$/.test(brandRef), brand + ' first visit issues a REF');
    const brandLead = await post('/api/lead', { tenant: brand, ref: brandRef, fbp: brandFbp, event_id: 'lead_' + brandRef });
    assert(String(brandLead.ref || '') === brandRef, brand + ' first lead keeps the visit REF');
    const brandRetry = await post('/api/lead', { tenant: brand, ref: brandRef, fbp: brandFbp, event_id: 'lead_' + brandRef });
    assert(brandRetry.already_sent === true, brand + ' lead retry stays already_sent');
    assert(!brandRetry.ref, brand + ' lead retry does not return the sent REF for a new handoff');
    const brandLeads = await fetch(base + '/api/leads?tenant=' + brand);
    const brandLeadsBody = await brandLeads.json() as { leads?: Array<{ ref?: string; status?: string }> };
    const brandSent = (brandLeadsBody.leads || []).filter((row) => String(row.status || '').toUpperCase() === 'LEAD' || String(row.status || '').toUpperCase() === 'PURCHASE');
    assert(brandSent.length === 1 && String(brandSent[0]?.ref || '') === brandRef, brand + ' lead retry does not mark a second REF sent');
    const brandAgain = await post('/api/visit', { tenant: brand, ref: brandRef, fbp: brandFbp, landing_url: 'http://localhost/' });
    const brandNext = String(brandAgain.ref || '');
    assert(/^\d+$/.test(brandNext), brand + ' return visit issues a REF');
    assert(brandNext !== brandRef, brand + ' visit after send issues a new REF');
    assert(Number(brandAgain.a) === 4, brand + ' rotated REF keeps the previous ad number');
    const brandRepeat = await post('/api/visit', { tenant: brand, ref: brandRef, landing_url: 'http://localhost/' });
    assert(String(brandRepeat.ref || '') === brandNext, brand + ' reuses the unsent replacement when fbp is missing');
  }

  const royalForeign = await post('/api/visit', { tenant: 'royal', fbp: 'fb.1.royal.foreign.901', landing_url: 'http://localhost/' });
  const royalForeignRef = String(royalForeign.ref || '');
  await post('/api/lead', { tenant: 'royal', ref: royalForeignRef, fbp: 'fb.1.royal.foreign.901', event_id: 'lead_' + royalForeignRef });
  const goldenWithRoyalRef = await post('/api/visit', { tenant: 'golden', ref: royalForeignRef, fbp: 'fb.1.golden.foreign.902', landing_url: 'http://localhost/' });
  assert(String(goldenWithRoyalRef.ref || '') !== royalForeignRef, 'golden visit does not accept a royal REF');
  assert(goldenWithRoyalRef.tenant === 'golden', 'golden visit with a royal REF stays golden');
  const goldenLeadRoyal = await post('/api/lead', { tenant: 'golden', ref: royalForeignRef, fbp: 'fb.1.golden.foreign.902', event_id: 'lead_foreign' });
  assert(String(goldenLeadRoyal.ref || '') !== royalForeignRef, 'golden lead does not hand off a royal REF');
  const royalAfterForeign = await fetch(base + '/api/leads?tenant=royal');
  const royalAfterForeignBody = await royalAfterForeign.json() as { leads?: Array<{ ref?: string; status?: string }> };
  const royalForeignRow = (royalAfterForeignBody.leads || []).find((row) => String(row.ref || '') === royalForeignRef);
  assert(royalForeignRow && String(royalForeignRow.status || '').toUpperCase() === 'LEAD', 'golden request does not change the royal REF');

  const leadsResponse = await fetch(base + '/api/leads?tenant=golden');
  const leadsBody = await leadsResponse.json() as { leads?: Array<{ ref?: string }> };
  const goldenRefs = (leadsBody.leads || []).map((row) => String(row.ref || ''));
  assert(goldenRefs.includes(firstRef) && goldenRefs.includes(secondRef) && goldenRefs.includes(thirdRef), 'golden stores rotated REFs');
  assert(!goldenRefs.includes(royalForeignRef), 'golden list does not show the royal REF');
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
