// API del vigilante en vivo para Mi Mesa (solo el dueño, con su sesion de Supabase).
//   GET  /api/live?action=snapshot                 -> cuentas de MFP + riesgo en vivo + posiciones abiertas
//   GET  /api/live?action=closed&accounts=a,b&since=ms -> posiciones cerradas para importar como trades
//   GET  /api/live?action=fills&accounts=a,b&since=ms  -> ejecuciones (tipo de orden, comision, deslizamiento)
//   POST /api/live?action=config   { windows, cooldownMin, matchWindowMin, riskPerTrade, lang }
//   POST /api/live?action=plans    { plans:[{id,fam,side,ts,status,acct}] }
//   POST /api/live?action=journal  { byDay:[...] }  -> digest de disciplina (sin dinero) al bus del Session Analyst
import { getStore } from '@netlify/blobs';
import { ownerFromToken } from './_push.mjs';
import { closedForImport, fillsForImport, notify } from './_live.mjs';
import { hasKey, useBudget } from './_mfp.mjs';
import { writeJournalDigest } from './journal-ingest.mjs';

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'content-type': 'application/json',
  'cache-control': 'no-store'
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: cors });

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!(await ownerFromToken(token))) return json({ error: 'unauthorized' }, 401);
  const url = new URL(req.url);
  const action = url.searchParams.get('action');
  const store = getStore('live');
  useBudget('api', { reserve: 5 });   // importacion desde Mi Mesa: comparte los 120 GET/h de MFP

  try {
    if (req.method === 'GET' && action === 'snapshot') {
      if (!hasKey()) return json({ error: 'no-key' });
      const snap = await store.get('snapshot', { type: 'json' }).catch(() => null);
      return json(snap || { error: 'pending' });
    }
    if (req.method === 'GET' && action === 'closed') {
      if (!hasKey()) return json({ error: 'no-key' });
      const ids = (url.searchParams.get('accounts') || '').split(',').filter(Boolean).slice(0, 25);
      const since = +url.searchParams.get('since') || 0;
      return json({ positions: await closedForImport(ids, since) });
    }
    if (req.method === 'GET' && action === 'fills') {
      if (!hasKey()) return json({ error: 'no-key' });
      const ids = (url.searchParams.get('accounts') || '').split(',').filter(Boolean).slice(0, 10);
      const since = +url.searchParams.get('since') || 0;
      return json({ fills: await fillsForImport(ids, since) });
    }
    if (req.method === 'POST' && action === 'test') {
      const cfg = (await store.get('config', { type: 'json' }).catch(() => null)) || {};
      const l = cfg.lang === 'en' ? 'en' : 'es';
      await notify(l === 'en' ? { title: 'Mi Mesa: test alert', body: 'If you can read this, alerts reach your phone.' } : { title: 'Mi Mesa: aviso de prueba', body: 'Si lees esto, los avisos llegan a tu teléfono.' }, 'test');
      return json({ ok: true });
    }
    if (req.method === 'POST' && action === 'journal') {
      const body = await req.json().catch(() => null);
      if (!body || !Array.isArray(body.byDay)) return json({ error: 'bad body (need {byDay:[...]})' }, 400);
      const r = await writeJournalDigest(body.byDay, 'mi-mesa');
      const { status, ...out } = r;
      return json(out, status);
    }
    if (req.method === 'POST' && (action === 'config' || action === 'plans')) {
      const body = await req.json();
      if (action === 'config') {
        const cfg = {
          windows: Array.isArray(body.windows) ? body.windows.slice(0, 6).map(String) : [],
          cooldownMin: +body.cooldownMin || 15, matchWindowMin: +body.matchWindowMin || 20,
          riskPerTrade: +body.riskPerTrade || 200, feeDayCap: Math.max(0, +body.feeDayCap || 0), maxSizeX: Math.max(0, +body.maxSizeX || 0),
          lostPauseH: Math.max(0, +body.lostPauseH || 0), fundedMaxSizeX: Math.max(0, +body.fundedMaxSizeX || 0),
          lang: body.lang === 'en' ? 'en' : 'es'
        };
        await store.setJSON('config', cfg);
        return json({ ok: true });
      }
      const plans = (Array.isArray(body.plans) ? body.plans : []).slice(-50).map((p) => ({
        id: String(p.id), fam: String(p.fam || ''), side: p.side === 'short' ? 'short' : 'long', ts: +p.ts || 0, status: String(p.status || ''), acct: p.acct || null
      }));
      await store.setJSON('plans', { plans, at: Date.now() });
      return json({ ok: true, n: plans.length });
    }
    return json({ error: 'action' }, 400);
  } catch (e) {
    return json({ error: String(e && e.message || e) }, 502);
  }
};
