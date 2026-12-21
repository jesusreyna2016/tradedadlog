// TDL Command · API de la version real (solo el dueño, con su sesion de Supabase, igual que /api/live).
//
//   GET  /api/command?action=state                -> ajustes, el dia de hoy (puerta, fichas, pausa) y revisiones
//   GET  /api/command?action=trades&days=31       -> trades cerrados de MFP de los ultimos dias (con cache)
//   POST /api/command?action=settings  { lang, name, riskUsd, dayLossUsd, maxTrades, pauseMin, autoPause, why }
//   POST /api/command?action=gate      { checks:[ids], open:true|false }  no abre en pausa, cerca de noticias ni en un bloque de familia
//   POST /api/command?action=ficha     { fam, side, entry, stop, target, riskUsd, setup, note, zone, against }
//                                      pide R:R de 1.5 o mas y no pasa del maximo de trades del dia
//   POST /api/command?action=ficha-del { id }
//   POST /api/command?action=pause     { start:true, min, reason, lossId } | { end:'done'|'early' }
//   POST /api/command?action=review    { id, setup, emotion, kept, note }
//   POST /api/command?action=week      { week:'YYYY-MM-DD' (lunes), good, change, rule }   reflexion semanal
//   POST /api/command?action=estado    { sleep, mood, stake }          check-in de como llegas hoy (1 a 5)
//   POST /api/command?action=ritual    { done:true }                   ritual de noche hecho
//   POST /api/command?action=scen      { date, sym, a, b }            a que hora se cumplio cada escenario del plan
//   POST /api/command?action=buy       { start:true, why } | { end:'cancel'|'buy' }   pausa antes de comprar otra cuenta
//   GET  /api/command?action=bars&fam=NQ&from=ms&to=ms  -> velas de 5m de futuros (bus del Session Analyst)
//   GET  /api/command?action=pulse&fam=NQ -> sesgo de cada vela de 5 min (ultima hora) y como va el dia (TDL Feed)
//   GET  /api/command?action=entry&fam=NQ&t=ms -> lo que marcaban tus indicadores en la vela de 5 min antes de entrar
//   GET  /api/command?action=shot&id=<trade>  -> captura del trade   POST action=shot { id, data } (data vacio la borra)
//   GET  /api/command?action=market       -> lectura de tus indicadores por mercado (trader-os-bus live/market.json)
//   GET  /api/command?action=signals&fam=NQ -> ultimas senales de Scalp CC y la ventaja medida de cada setup
//   GET  /api/command?action=shock        -> movimientos fuera de lo normal de la ultima hora (cc-shock)
//   GET  /api/command?action=coach        -> estado del Coach y el acuerdo de su ultima review
//   GET  /api/command?action=lab          -> resumen del Lab (reglas con ventaja, candidatas, estadisticas), cache 30 min
//   GET  /api/command?action=health       -> salud de los datos: el contrato de tos-health y la frescura de cada fuente
//
// Todo se guarda en Netlify Blobs (store 'command'):
//   settings      -> ajustes del dueño
//   day:<fecha>   -> { gate, fichas, pause, pauses } del dia de Chicago
//   reviews       -> { <tradeId>: { setup, emotion, kept, note, at } }
//   fichas        -> [ficha] las ultimas 500 de todos los dias (el journal las cruza con los trades)
//   estados       -> { <fecha>: { sleep, mood, stake } } check-in de cada dia (para estado contra resultados)
//   gatelog       -> { <fecha>: openAt } a que hora se abrio la puerta cada dia (para el costo de no seguirte)
//   ritlog        -> { <fecha>: at } noches en que cerraste el dia con el ritual (120 dias)
//   weeks         -> { <lunes>: { good, change, rule, at } } reflexion de la revision semanal
//   scen          -> { <fecha>:<mercado>: { a, b } } como salieron los escenarios del plan
//   bars:<dia>    -> velas de 5m de un dia UTC ya cerrado (copia del bus, no cambia)
//
// Ademas, cada ficha se copia a los planes del vigilante (store 'live', 'plans', id 'tdlc:<id>') para que el
// aviso de 'entraste sin plan' reconozca un trade con ficha. Las de Mi Mesa se conservan.
//   trades        -> cache incremental de posiciones cerradas por cuenta { at, byAcct:{ id:{ lastAt, items } } }
//
// MFP: la key es de solo lectura y comparte 120 GET/h con el vigilante (ver _mfp.mjs). Esta funcion usa el
// presupuesto 'api', refresca como mucho cada 3 min y solo pide lo nuevo desde el ultimo trade de cada cuenta.
// Nunca abre, cierra ni cambia nada en MFP.
import { getStore } from '@netlify/blobs';
import { ownerFromToken } from './_push.mjs';
import { hasKey, closedPositions, familyOf, useBudget } from './_mfp.mjs';
import { busGet } from './_sa-bus.mjs';
import { biasRows, timeline, voteOf } from './_pulse.mjs';
import { TVBAR_FIELDS } from './_tvbars.mjs';

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'content-type': 'application/json',
  'cache-control': 'no-store'
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: cors });

const DAY_MS = 86400e3;
const KEEP_DAYS = 62;            // cuanto historial se guarda en la cache de trades
const REFRESH_MS = 3 * 60e3;     // como mucho un refresco a MFP cada 3 min
const MAX_ACCTS = 12;

export const DEFAULT_SETTINGS = {
  lang: 'es', name: '', riskUsd: 200, dayLossUsd: 500, maxTrades: 5, pauseMin: 15, autoPause: true, why: '',
  cardsOff: [], cardsOn: [], cardOrder: {}, cardSize: {}, monthCap: 0, rulesOff: [], focusR: false, accountPrice: 0, sessions: [], blocks: [], ritualHour: '', avatar: '', rulesOn: [], onboarded: false
};
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const cleanSpans = (v, max) => (Array.isArray(v) ? v : []).slice(0, max)
  .map((x) => ({ from: str(x && x.from, 5), to: str(x && x.to, 5), name: str(x && x.name, 40) }))
  .filter((x) => HM.test(x.from) && HM.test(x.to));
export const GATE_IDS = ['plan', 'zones', 'confirm', 'risk', 'state'];

// Fecha de Chicago (la hora del dueño) para agrupar el dia
export const chicagoDate = (ms = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

const num = (v, lo, hi, d) => {
  const n = +v;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const str = (v, max) => String(v == null ? '' : v).slice(0, max);
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function cleanSettings(body, prev = DEFAULT_SETTINGS) {
  const b = body || {};
  return {
    lang: b.lang === 'en' ? 'en' : b.lang === 'es' ? 'es' : prev.lang,
    name: b.name === undefined ? prev.name : str(b.name, 40),
    riskUsd: num(b.riskUsd, 1, 100000, prev.riskUsd),
    dayLossUsd: num(b.dayLossUsd, 1, 1000000, prev.dayLossUsd),
    maxTrades: Math.round(num(b.maxTrades, 1, 50, prev.maxTrades)),
    pauseMin: Math.round(num(b.pauseMin, 1, 240, prev.pauseMin)),
    autoPause: b.autoPause === undefined ? prev.autoPause : !!b.autoPause,
    why: b.why === undefined ? prev.why : str(b.why, 400),
    cardsOff: b.cardsOff === undefined ? prev.cardsOff : (Array.isArray(b.cardsOff) ? b.cardsOff : []).slice(0, 60).map((x) => str(x, 20)),
    // tarjetas extra que prendiste, el orden de cada modo y su ancho ('w' ancha, 'n' angosta)
    cardsOn: b.cardsOn === undefined ? (prev.cardsOn || []) : (Array.isArray(b.cardsOn) ? b.cardsOn : []).slice(0, 60).map((x) => str(x, 24)),
    cardOrder: b.cardOrder === undefined ? (prev.cardOrder || {}) : Object.fromEntries(['antes', 'durante', 'despues'].map((m) => [m, (Array.isArray(b.cardOrder && b.cardOrder[m]) ? b.cardOrder[m] : []).slice(0, 30).map((x) => str(x, 16)).filter(Boolean)])),
    cardSize: b.cardSize === undefined ? (prev.cardSize || {}) : Object.fromEntries(Object.entries(b.cardSize && typeof b.cardSize === 'object' ? b.cardSize : {}).slice(0, 60).filter(([k, v]) => /^(antes|durante|despues):[a-z]{2,16}$/.test(k) && (v === 'w' || v === 'n'))),
    focusR: b.focusR === undefined ? prev.focusR : !!b.focusR,
    // tope de dinero para cuentas al mes y reglas propuestas que dejaste para despues
    monthCap: b.monthCap === undefined ? (prev.monthCap || 0) : num(b.monthCap, 0, 1000000, prev.monthCap || 0),
    rulesOff: b.rulesOff === undefined ? (prev.rulesOff || []) : (Array.isArray(b.rulesOff) ? b.rulesOff : []).filter((x) => typeof x === 'string' && /^[a-z0-9]{1,16}$/.test(x)).slice(0, 20),
    accountPrice: b.accountPrice === undefined ? prev.accountPrice : num(b.accountPrice, 0, 100000, prev.accountPrice),
    sessions: b.sessions === undefined ? prev.sessions : cleanSpans(b.sessions, 6),
    blocks: b.blocks === undefined ? prev.blocks : cleanSpans(b.blocks, 12),
    ritualHour: b.ritualHour === undefined ? prev.ritualHour : (HM.test(String(b.ritualHour)) ? String(b.ritualHour) : ''),
    // foto de perfil: jpeg pequeño en data URL (el navegador la recorta a 160 px)
    avatar: b.avatar === undefined ? prev.avatar : (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(String(b.avatar)) && String(b.avatar).length <= 60000 ? String(b.avatar) : ''),
    rulesOn: b.rulesOn === undefined ? prev.rulesOn : (Array.isArray(b.rulesOn) ? b.rulesOn : []).slice(0, 20).map((x) => str(x, 20)),
    onboarded: b.onboarded === undefined ? prev.onboarded : !!b.onboarded,
    // desde cuando cuentan las reglas de ficha y puerta (la primera vez que se guardan los ajustes)
    since: prev.since || Date.now()
  };
}

export function cleanFicha(b) {
  const p = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
  const f = {
    id: rid(), at: Date.now(),
    fam: str(b.fam, 12).toUpperCase().replace(/[^A-Z0-9]/g, ''),
    side: b.side === 'short' ? 'short' : 'long',
    entry: p(b.entry), stop: p(b.stop), target: p(b.target),
    riskUsd: p(b.riskUsd),
    setup: str(b.setup, 80), note: str(b.note, 300),
    // zona del plan que usa el trade; sin zona el trade queda como improvisado
    zone: str(b.zone, 60) || null,
    against: b.against === true
  };
  f.improv = !f.zone;
  if (!f.fam || f.entry == null || f.stop == null) return null;
  // el stop tiene que estar del lado que protege
  if (f.side === 'long' ? f.stop >= f.entry : f.stop <= f.entry) return null;
  const risk = Math.abs(f.entry - f.stop);
  f.rr = f.target != null ? +((f.side === 'long' ? f.target - f.entry : f.entry - f.target) / risk).toFixed(2) : null;
  // en los perps de MFP el P&L es tamaño x puntos, asi que el tamaño que respeta el riesgo es riesgo / distancia al stop
  f.size = f.riskUsd ? +(f.riskUsd / risk).toFixed(4) : null;
  return f;
}
// La ficha pide un objetivo de al menos 1.5 R
export const MIN_RR = 1.5;

// Bloques de familia: la puerta no se abre encima de ellos. Un bloque es de familia si su nombre lo dice.
export const FAMILY_RE = /famil|niñ|nin(o|a)s|hij|kids|child|escuela|school|colegio|esposa|wife|husband|esposo/i;
const chiMinOf = (ms) => {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
  return +p.hour * 60 + +p.minute;
};
const hm2 = (hm) => { const [h, m] = String(hm || '').split(':').map(Number); return h * 60 + (m || 0); };
export function familyBlock(blocks, now = Date.now()) {
  const m = chiMinOf(now);
  return (blocks || []).find((b) => b && FAMILY_RE.test(b.name || '') && (hm2(b.from) <= hm2(b.to) ? m >= hm2(b.from) && m < hm2(b.to) : m >= hm2(b.from) || m < hm2(b.to))) || null;
}

// reglas de tu hoja que aceptaste en TDL Command y que cierran la puerta y la ficha:
//   nasia     -> no operar Asia (17:00 a 02:00 CT)
//   n810      -> no operar de 8:00 a 10:00 CT
//   lostclose -> con una cuenta perdida hoy, la plataforma queda cerrada el resto del dia
export function ruleBlock(rulesOn, now = Date.now(), lostAt = null) {
  const on = new Set(rulesOn || []), m = chiMinOf(now);
  if (on.has('nasia') && (m >= 17 * 60 || m < 2 * 60)) return { rule: 'nasia', until: '02:00' };
  if (on.has('n810') && m >= 8 * 60 && m < 10 * 60) return { rule: 'n810', until: '10:00' };
  if (on.has('lostclose') && lostAt && chicagoDate(lostAt) === chicagoDate(now)) return { rule: 'lostclose', until: null };
  return null;
}

export function cleanReview(b) {
  const emotions = ['calm', 'focused', 'neutral', 'anxious', 'frustrated'];
  return {
    setup: str(b.setup, 80),
    emotion: emotions.includes(b.emotion) ? b.emotion : '',
    kept: b.kept === true ? true : b.kept === false ? false : null,
    note: str(b.note, 500),
    at: Date.now()
  };
}

// Posicion de MFP -> trade del journal (campos minimos, sin nada de la cuenta mas que su nombre)
export function toTrade(p, acctName) {
  const net = (+p.realized_pnl || 0) - (+p.fees || 0) + (+p.funding || 0);
  return {
    id: String(p.id), acct: p.account_id, acctName: acctName || null,
    symbol: String(p.symbol || ''), fam: familyOf(p.symbol), side: p.side === 'short' ? 'short' : 'long',
    size: +p.size || 0, entry: +p.entry_price || null, exit: +p.exit_price || null,
    openedAt: +p.opened_at || null, closedAt: +p.closed_at || null,
    net: +net.toFixed(2), fees: +(+p.fees || 0).toFixed(2), reason: p.close_reason || null
  };
}

// Noticia fuerte de USD a 10 min o menos (antes o despues): la puerta no se abre
export const NEWS_LOCK_MIN = 10;
export function newsLock(events, now = Date.now()) {
  const hit = (events || []).filter((e) => e && e.impact === 'high' && e.currency === 'USD' && Math.abs(e.ts - now) <= NEWS_LOCK_MIN * 60e3)
    .sort((a, b) => a.ts - b.ts)[0];
  return hit ? { title: hit.title, ts: hit.ts, until: hit.ts + NEWS_LOCK_MIN * 60e3 } : null;
}

// fam de MFP -> simbolo del bus de velas
const BAR_SYM = { BTC: 'BTCUSDT', ETH: 'ETHUSDT' };
async function loadBars(store, fam, from, to, now) {
  const sym = BAR_SYM[fam] || fam;
  const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  const days = [];
  for (let d = Date.UTC(...utcDay(from).split('-').map((x, i) => (i === 1 ? +x - 1 : +x))); d <= to; d += DAY_MS) days.push(utcDay(d));
  const out = [];
  for (const day of days.slice(0, 3)) {
    // el bus reescribe hoy y ayer cada hora; lo anterior ya no cambia y se guarda aqui
    const settled = day < utcDay(now - DAY_MS);
    let file = settled ? await readJSON(store, 'bars:' + day, null) : null;
    if (!file) {
      try {
        const f = await busGet('bars/' + day + '.json');
        file = f && f.content ? JSON.parse(f.content) : null;
      } catch (e) { file = null; }
      if (file && settled) await store.setJSON('bars:' + day, file).catch(() => {});
    }
    const rows = (file && file.symbols && file.symbols[sym]) || [];
    for (const r of rows) if (r[0] * 1000 >= from && r[0] * 1000 <= to && r[0] % 300 === 0) out.push(r);
  }
  out.sort((a, b) => a[0] - b[0]);
  return { sym, bars: out.filter((r, i) => i === 0 || r[0] !== out[i - 1][0]) };
}

const emptyDay = () => ({ gate: { checks: [], openAt: null }, fichas: [], pause: null, pauses: [], estado: null, ritualAt: null, buy: null });

async function readJSON(store, key, d) {
  try { return (await store.get(key, { type: 'json' })) ?? d; } catch (e) { return d; }
}

// Copia la ficha a los planes del vigilante (o la quita). De mejor esfuerzo: un fallo aqui no rompe la ficha.
async function syncPlans(add, delId) {
  try {
    const live = getStore('live');
    const doc = (await readJSON(live, 'plans', null)) || { plans: [] };
    const cut = Date.now() - DAY_MS;
    let plans = (doc.plans || []).filter((p) => !(String(p.id).startsWith('tdlc:') && (p.ts < cut || p.id === 'tdlc:' + delId)));
    if (add) plans = plans.concat({ id: 'tdlc:' + add.id, fam: add.fam, side: add.side, ts: add.at, status: 'abierta', acct: null });
    await live.setJSON('plans', { plans: plans.slice(-50), at: Date.now() });
  } catch (e) { /* nada */ }
}

async function loadTrades(store, days, now) {
  const cache = await readJSON(store, 'trades', { at: 0, byAcct: {}, names: {} });
  const snap = await readJSON(getStore('live'), 'snapshot', null);
  const accounts = (snap && snap.accounts) || [];
  const cut = now - KEEP_DAYS * DAY_MS;
  let note = null;
  if (hasKey() && accounts.length && now - (cache.at || 0) >= REFRESH_MS) {
    // activas primero; despues las perdidas mas nuevas (sus trades del mes tambien cuentan)
    const pick = accounts.filter((a) => a.status === 'active')
      .concat(accounts.filter((a) => a.status !== 'active').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)))
      .slice(0, MAX_ACCTS);
    useBudget('api', { reserve: 5 });
    for (const a of pick) {
      cache.names[a.id] = String(a.name || '').replace(/ Challenge$/, '') + ' · ' + (a.number || a.id);
      const prev = cache.byAcct[a.id] || { lastAt: 0, items: [] };
      // una cuenta perdida que ya se leyo despues de perderse no cambia
      if (a.status !== 'active' && prev.status && prev.status !== 'active') continue;
      try {
        const since = Math.max(prev.lastAt || 0, cut);
        const list = await closedPositions(a.id, { since, maxPages: prev.lastAt ? 2 : 6 });
        const known = new Set(prev.items.map((t) => t.id));
        const fresh = list.map((p) => toTrade(p, cache.names[a.id])).filter((t) => !known.has(t.id));
        const items = prev.items.concat(fresh).filter((t) => (t.closedAt || 0) > cut);
        cache.byAcct[a.id] = { lastAt: Math.max(prev.lastAt || 0, ...items.map((t) => t.closedAt || 0)), status: a.status, items };
      } catch (e) {
        note = e.budget ? 'mfp-budget' : 'mfp-error';
        if (e.budget) break;   // la hora de MFP va llena: se sigue con lo guardado
      }
    }
    cache.at = now;
    await store.setJSON('trades', cache);
  } else if (!hasKey()) note = 'no-key';
  else if (!accounts.length) note = 'no-accounts';

  const from = now - days * DAY_MS;
  const trades = Object.values(cache.byAcct).flatMap((x) => x.items)
    .filter((t) => (t.closedAt || 0) > from)
    .sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0));
  return { trades, at: cache.at || null, note };
}

// ---------- mercado: sesgo de 5 min, como va el dia, Lab y salud de los datos ----------
const TOS_RAW = 'https://raw.githubusercontent.com/jesusreyna2016/trader-os-bus/main';
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
async function pulseOf(fam, now) {
  const tos = getStore('tos');
  const days = [utcDay(now - DAY_MS), utcDay(now)];
  const rows = (await Promise.all(days.map((d) => readJSON(tos, `tvbar:${d}:${fam}`, [])))).flat().filter(Array.isArray).sort((a, b) => a[0] - b[0]);
  const tk = fam === 'ETH' || fam === 'BTC' ? fam + 'USDT' : fam;
  const tr = await readJSON(getStore('cc'), `ind:trendcl:${tk}`, null);
  return { fam, bias: biasRows(rows, tr && tr.raw), day: timeline(rows, now), rows: rows.length };
}
async function cachedRaw(store, key, url, ttl, now, slim) {
  const c = await readJSON(store, key, null);
  if (c && now - c.at < ttl) return c.data;
  try {
    const r = await fetch(url + '?t=' + now, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('http ' + r.status);
    const data = slim(await r.json());
    await store.setJSON(key, { at: now, data });
    return data;
  } catch (e) { return c ? c.data : null; }
}
const slimEdge = (x) => ({ id: x.id, fam: x.fam, var: x.var, status: x.status, when: x.when || {}, n: x.forward && x.forward.n, days: x.forward && x.forward.days, winPct: x.forward && x.forward.winPct, expR: x.forward && x.forward.expR, lb: x.forward && x.forward.lb });
export function slimLab(j) {
  const r = (j && j.registry) || {};
  const cand = (r.candidatos || []).filter((x) => x.forward && x.forward.n >= 15 && x.forward.days >= 5).sort((a, b) => (b.forward.lb || 0) - (a.forward.lb || 0));
  return {
    asOf: j && j.asOf, counts: r.counts || {}, rules: r.rules ? { minN: r.rules.minN, minDays: r.rules.minDays, deadDays: r.rules.deadDays } : null,
    edge: (r.edge || []).slice(0, 6).map(slimEdge), candidates: cand.slice(0, 5).map(slimEdge),
    stats: (((j && j.marketStats) || {}).stats || []).slice(0, 8).map((s) => ({ id: s.id, name: s.name, status: s.status, diff: s.despues && s.despues.diff, z: s.despues && s.despues.z, n: s.despues && s.despues.real && s.despues.real.n }))
  };
}
const slimHealth = (j) => ({ checkedAt: j && j.checkedAt, status: j && j.status, marketOpen: j && j.marketOpen, items: ((j && j.items) || []).slice(0, 20).map((x) => ({ key: x.key, label: x.label, status: x.status, ageMin: x.ageMin, note: x.note })) });

// ---------- journal: lo que marcaban tus indicadores al entrar, captura y acuerdo del Coach ----------
const TVI = Object.fromEntries(TVBAR_FIELDS.map((f, i) => [f, i]));
const CTX_FIELDS = ['c', 'vwap', 'ema20', 'ema50', 'ema200', 'pdh', 'pdl', 'do', 'onh', 'onl', 'asH', 'asL', 'ibh', 'ibl', 'atr5', 'atrD', 'chopIdx', 'stretchAtr', 'vix', 'emRegime', 'dPos'];
export async function entryCtx(fam, t) {
  const tos = getStore('tos');
  const days = [...new Set([utcDay(t - DAY_MS), utcDay(t)])];
  const rows = (await Promise.all(days.map((d) => readJSON(tos, `tvbar:${d}:${fam}`, [])))).flat().filter(Array.isArray).sort((a, b) => a[0] - b[0]);
  // la vela de 5 min que estaba abierta al entrar se ve hasta su cierre: se usa la ultima cerrada antes de la entrada
  let i = -1;
  for (let k = 0; k < rows.length; k++) if (rows[k][0] + 5 * 60e3 <= t) i = k;
  if (i < 0 || t - rows[i][0] > 40 * 60e3) return null;
  const r = rows[i];
  const at = Object.fromEntries(CTX_FIELDS.map((f) => [f, r[TVI[f]] ?? null]));
  const vote = voteOf(rows, i, null);
  // zona intradia que contenia el precio de entrada ese dia (registro del plan intradia)
  let zone = null;
  try {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
    const log = await readJSON(getStore('intraday'), `log:${p.year}-${p.month}-${p.day}`, {});
    const key = fam === 'ETH' || fam === 'BTC' ? fam + 'USDT' : fam;
    const pad = (+at.atr5 || 0) * 0.5;
    const z = Object.values(log).filter((x) => x.sym === key && x.lo != null && x.hi != null && (!x.createdAt || x.createdAt <= t) && at.c >= x.lo - pad && at.c <= x.hi + pad);
    zone = z.sort((a, b) => Math.abs((a.lo + a.hi) / 2 - at.c) - Math.abs((b.lo + b.hi) / 2 - at.c))[0] || null;
    if (zone) zone = { side: zone.side, lo: zone.lo, hi: zone.hi, grade: zone.grade, status: zone.status };
  } catch (e) { zone = null; }
  return { barAt: r[0], at, vote: vote ? { score: vote.score, dir: vote.dir, votes: vote.votes } : null, zone };
}
export function agreementOf(md) {
  const m = String(md || '').match(/^##\s*Acuerdo[^\n]*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/mi);
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 700) : null;
}
async function coachOf(store, now) {
  const tr = await cachedRaw(store, 'coachcache', TOS_RAW + '/live/trader.json', 5 * 60e3, now, (j) => ({ asOf: j.asOf, state: j.state, streak: j.disciplineStreak, violations: j.todayViolations, budget: j.sessionBudget || null, lastReview: j.lastReview || null }));
  let agreement = null;
  const path = tr && tr.lastReview && tr.lastReview.path;
  if (path && /^reviews\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/.test(path)) {
    const c = await readJSON(store, 'agreecache', null);
    if (c && c.path === path) agreement = c.text;
    else {
      try {
        const r = await fetch(`${TOS_RAW}/${path}?t=${now}`, { signal: AbortSignal.timeout(6000) });
        if (r.ok) { agreement = agreementOf(await r.text()); await store.setJSON('agreecache', { path, text: agreement, at: now }); }
      } catch (e) { agreement = c ? c.text : null; }
    }
  }
  return { coach: tr, agreement, reviewUrl: path ? `https://github.com/jesusreyna2016/trader-os-bus/blob/main/${path}` : null };
}

// ---------- lo que mandan tus indicadores: lectura del mercado (Cortex, zonas, perfil), senales de Scalp CC y shocks ----------
const SCALP_RAW = 'https://raw.githubusercontent.com/jesusreyna2016/scalp-cc-bus/main';
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined && o[k] !== null && o[k] !== '').map((k) => [k, o[k]]));
export function slimMarket(j) {
  const out = { asOf: j && j.asOf, symbols: {} };
  for (const [k, v] of Object.entries((j && j.symbols) || {})) {
    const g = v.geo || {}, c = v.cortex || {}, z = v.zones || {}, st = v.struct || {};
    out.symbols[k] = {
      struct: pick(st, ['regime', 'align', 'cisd', 'po3', 'po3Dir']),
      cortex: pick(c, ['asOf', 'phase', 'phaseDir', 'regime', 'read', 'adrPct', 'htf', 'days', 'story']),
      zones: { ...pick(z, ['asOf', 'plan', 'planTxt', 'value', 'loc', 'pvah', 'ppoc', 'pval', 'adrPct', 'adrDone']), main: z.main ? pick(z.main, ['name', 'top', 'bot']) : null },
      geo: pick(g, ['close', 'vwap', 'vah', 'poc', 'val', 'dvah', 'dpoc', 'dval', 'pdh', 'pdl', 'pwh', 'pwl', 'onh', 'onl', 'exU', 'exD', 'gzLong', 'gzShort', 'remPts', 'rangePct', 'dPos', 'smt', 'sweep', 'sweepAgo', 'emRegime', 'ibBrk', 'vix', 'vixRank', 'dvol', 'dvolRank']),
      fvg: String(g.fvg || '').split(';').map((x) => x.trim()).filter(Boolean).slice(0, 12)
    };
  }
  return out;
}
export function slimEdgeFile(j) {
  return j ? { asOf: j.asOf, headline: j.headline, overall: j.overall || null, top: (j.topSetups || []).slice(0, 4), bySetup: j.bySetup || {}, gate: j.gate ? pick(j.gate, ['phase', 'rung', 'readyForLive', 'provisionalSegment']) : null, slNote: j.slInsight && j.slInsight.coachNote ? j.slInsight.coachNote : null } : null;
}
const SCALP_SYM = (fam) => (fam === 'ETH' || fam === 'BTC' ? fam + 'USDT' : fam);
export function slimSignals(lines, fam, now, hours = 8) {
  const sym = SCALP_SYM(fam);
  const seen = new Set();
  return lines.filter((x) => x && x.evt === 'signal' && x.sym === sym && now - +x.ts <= hours * 3600e3 && !seen.has(x.sigId || x.ts) && seen.add(x.sigId || x.ts))
    .sort((a, b) => +b.ts - +a.ts).slice(0, 8)
    .map((x) => { const r = x.raw || {}, n = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
      return { id: x.sigId, ts: +x.ts, tf: r.tf, kind: r.kind, side: r.side, entry: n(r.entry), sl: n(r.sl), tp1: n(r.tp1), tp2: n(r.tp2), rr1: n(r.rr1), tier: r.tier || null, strength: r.strength || null, aligned: r.aligned === '1' }; });
}
async function scalpDay(store, day, now) {
  const key = 'scalpsig:' + day;
  const c = await readJSON(store, key, null);
  if (c && now - c.at < 2 * 60e3) return c.lines;
  try {
    const r = await fetch(`${SCALP_RAW}/signals/${day}.jsonl?t=${now}`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('http ' + r.status);
    // se guardan solo los campos que usa la tarjeta, de las ultimas 12 h
    const lines = (await r.text()).split('\n').map((x) => { try { return JSON.parse(x); } catch { return null; } })
      .filter((x) => x && x.evt === 'signal' && now - +x.ts <= 12 * 3600e3)
      .map((x) => ({ evt: x.evt, sym: x.sym, ts: x.ts, sigId: x.sigId, raw: pick(x.raw || {}, ['tf', 'kind', 'side', 'entry', 'sl', 'tp1', 'tp2', 'rr1', 'tier', 'strength', 'aligned']) }));
    await store.setJSON(key, { at: now, lines });
    return lines;
  } catch (e) { return c ? c.lines : []; }
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!(await ownerFromToken(token))) return json({ error: 'unauthorized' }, 401);
  const url = new URL(req.url);
  const action = url.searchParams.get('action');
  const store = getStore('command');
  const now = Date.now();
  const today = chicagoDate(now);
  const dayKey = 'day:' + today;

  try {
    if (req.method === 'GET' && action === 'state') {
      const [settings, day, reviews, live, weeks, scen] = await Promise.all([
        readJSON(store, 'settings', null), readJSON(store, dayKey, null), readJSON(store, 'reviews', {}),
        readJSON(getStore('live'), 'snapshot', null), readJSON(store, 'weeks', {}), readJSON(store, 'scen', {})
      ]);
      const snap = live || {};
      return json({
        today, now,
        settings: { ...DEFAULT_SETTINGS, ...(settings || {}) },
        firstRun: !settings,
        day: day || emptyDay(),
        reviews,
        weeks,
        scen,
        payouts: snap.payouts || [], lostAt: snap.lostAt || null,
        accounts: (snap.accounts || []).map((a) => ({
          id: a.id, name: a.name, number: a.number, stage: a.stage, status: a.status, balance: a.balance, startingBalance: a.startingBalance,
          // guardian: margen al limite diario y al drawdown que da MFP, dias antes de inactividad y lo abierto
          risk: (snap.risk && snap.risk[a.id]) || null,
          inactivity: (snap.inactivity && snap.inactivity[a.id]) || null,
          rules: (snap.rules && snap.rules[a.id]) || [], createdAt: a.createdAt || null,
          open: ((snap.open && snap.open[a.id]) || []).map((p) => ({ symbol: p.symbol, fam: familyOf(p.symbol), side: p.side, size: p.size, entry: p.entry, stop: !!p.stop, stopPx: p.stopPx || null, openedAt: p.openedAt, trail: p.trail || null }))
        })),
        accountsAt: snap.updatedAt || null
      });
    }
    if (req.method === 'GET' && action === 'trades') {
      const days = Math.round(num(url.searchParams.get('days'), 1, KEEP_DAYS, 31));
      const out = await loadTrades(store, days, now);
      const from = now - days * DAY_MS;
      out.fichas = (await readJSON(store, 'fichas', [])).filter((f) => f.at > from);
      out.gates = await readJSON(store, 'gatelog', {});
      out.estados = await readJSON(store, 'estados', {});
      out.rituals = await readJSON(store, 'ritlog', {});
      return json(out);
    }
    if (req.method === 'GET' && action === 'bars') {
      const fam = str(url.searchParams.get('fam'), 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const from = +url.searchParams.get('from') || 0, to = +url.searchParams.get('to') || 0;
      if (!fam || !from || !to || to <= from || to - from > 2 * DAY_MS) return json({ error: 'range' }, 400);
      return json(await loadBars(store, fam, from, to, now));
    }
    if (req.method === 'GET' && action === 'pulse') {
      const fam = str(url.searchParams.get('fam'), 8).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!fam) return json({ error: 'fam' }, 400);
      return json(await pulseOf(fam, now));
    }
    if (req.method === 'GET' && action === 'entry') {
      const fam = str(url.searchParams.get('fam'), 8).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const t = +url.searchParams.get('t') || 0;
      if (!fam || !t) return json({ error: 'range' }, 400);
      return json({ ctx: await entryCtx(fam, t) });
    }
    if (req.method === 'GET' && action === 'shot') {
      const id = str(url.searchParams.get('id'), 80);
      return json({ shot: id ? await readJSON(store, 'shot:' + id, null) : null });
    }
    if (req.method === 'GET' && action === 'market') {
      return json({ market: await cachedRaw(store, 'marketcache', TOS_RAW + '/live/market.json', 3 * 60e3, now, slimMarket) });
    }
    if (req.method === 'GET' && action === 'signals') {
      const fam = str(url.searchParams.get('fam'), 8).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!fam) return json({ error: 'fam' }, 400);
      const [a, b, edge] = await Promise.all([scalpDay(store, utcDay(now - DAY_MS), now), scalpDay(store, utcDay(now), now), cachedRaw(store, 'edgecache', TOS_RAW + '/live/edge.json', 15 * 60e3, now, slimEdgeFile)]);
      return json({ signals: slimSignals([...a, ...b], fam, now), edge });
    }
    if (req.method === 'GET' && action === 'shock') {
      const sh = await readJSON(getStore('cc'), 'shock', null);
      const list = ((sh && sh.active) || []).map((x) => ({ kind: x.kind, sym: x.sym, msg: x.msg, pct: x.pct, at: +(x.at || x.seenAt) || 0 }));
      return json({ shock: list.filter((x) => now - x.at < 60 * 60e3).slice(0, 6) });
    }
    if (req.method === 'GET' && action === 'coach') {
      return json(await coachOf(store, now));
    }
    if (req.method === 'GET' && action === 'lab') {
      return json({ lab: await cachedRaw(store, 'labcache', TOS_RAW + '/live/lab.json', 30 * 60e3, now, slimLab) });
    }
    if (req.method === 'GET' && action === 'health') {
      const [h, intra, news, snap] = await Promise.all([
        cachedRaw(store, 'healthcache', TOS_RAW + '/live/health.json', 3 * 60e3, now, slimHealth),
        readJSON(getStore('intraday'), 'latest', null), readJSON(getStore('cc'), 'news', null), readJSON(getStore('live'), 'snapshot', null)
      ]);
      return json({ bus: h, intradayAt: intra && intra.builtAt, newsAt: news && (news.fetchedAt || news.at), mfpAt: snap && snap.updatedAt, mfpBudget: snap && snap.mfpBudget ? { used: snap.mfpBudget.used, cap: snap.mfpBudget.cap } : null });
    }
    if (req.method !== 'POST') return json({ error: 'action' }, 400);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad body' }, 400);

    if (action === 'settings') {
      const prev = { ...DEFAULT_SETTINGS, ...(await readJSON(store, 'settings', {})) };
      const s = cleanSettings(body, prev);
      await store.setJSON('settings', s);
      return json({ ok: true, settings: s });
    }
    if (action === 'review') {
      const id = str(body.id, 80);
      if (!id) return json({ error: 'id' }, 400);
      const all = await readJSON(store, 'reviews', {});
      all[id] = { ...cleanReview(body), shot: !!(all[id] && all[id].shot) };
      // se guardan los ultimos ~400
      const keys = Object.keys(all).sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete all[k];
      await store.setJSON('reviews', all);
      return json({ ok: true, review: all[id] });
    }

    if (action === 'week') {
      const wk = str(body.week, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) return json({ error: 'week' }, 400);
      const all = await readJSON(store, 'weeks', {});
      all[wk] = { good: str(body.good, 500), change: str(body.change, 500), rule: str(body.rule, 200), at: now };
      const keys = Object.keys(all).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete all[k];
      await store.setJSON('weeks', all);
      return json({ ok: true, week: all[wk] });
    }

    // lo demas vive en el dia de hoy (Chicago)
    const day = { ...emptyDay(), ...(await readJSON(store, dayKey, {})) };
    if (action === 'gate') {
      // los 5 puntos fijos mas las reglas aceptadas ('r:<id>'), que la pagina tambien exige
      const checks = (Array.isArray(body.checks) ? body.checks : []).filter((c) => GATE_IDS.includes(c) || /^r:[a-z0-9]{1,16}$/.test(c)).slice(0, 20);
      day.gate = { checks: [...new Set(checks)], openAt: day.gate.openAt };
      if (body.open === true) {
        if (GATE_IDS.some((g) => !day.gate.checks.includes(g))) return json({ error: 'gate-incomplete' }, 400);
        if (day.pause && day.pause.until > now) return json({ error: 'paused' }, 409);
        const news = await readJSON(getStore('cc'), 'news', null);
        // ForexFactory solo trae la semana en curso; Nasdaq (eventsAhead) cubre los dias que siguen
        const lock = newsLock([...((news && news.events) || []), ...((news && news.eventsAhead) || [])], now);
        if (lock) return json({ error: 'news', lock }, 409);
        const settingsG = { ...DEFAULT_SETTINGS, ...(await readJSON(store, 'settings', {})) };
        const fb = familyBlock(settingsG.blocks, now);
        if (fb) return json({ error: 'family', block: fb }, 409);
        const snapG = await readJSON(getStore('live'), 'snapshot', null);
        const rb = ruleBlock(settingsG.rulesOn, now, snapG && snapG.lostAt);
        if (rb) return json({ error: 'rule', block: rb }, 409);
        day.gate.openAt = now;
        const log = await readJSON(store, 'gatelog', {});
        if (!log[today]) { log[today] = now; await store.setJSON('gatelog', log); }
      }
      if (body.open === false) day.gate.openAt = null;
    } else if (action === 'estado') {
      const k = (v) => Math.round(num(v, 1, 5, 3));
      day.estado = { sleep: k(body.sleep), mood: k(body.mood), stake: k(body.stake), at: now };
      const all = await readJSON(store, 'estados', {});
      all[today] = day.estado;
      const keys = Object.keys(all).sort();
      for (const x of keys.slice(0, Math.max(0, keys.length - 120))) delete all[x];
      await store.setJSON('estados', all);
    } else if (action === 'ritual') {
      day.ritualAt = body.done === false ? null : now;
      const rl = await readJSON(store, 'ritlog', {});
      if (body.done === false) delete rl[today]; else rl[today] = now;
      for (const k of Object.keys(rl)) if (k < chicagoDate(now - 120 * DAY_MS)) delete rl[k];
      await store.setJSON('ritlog', rl);
    } else if (action === 'buy') {
      if (body.start) day.buy = { startAt: now, until: now + 10 * 60e3, why: str(body.why, 300) };
      else if (day.buy) { day.buy = { ...day.buy, endAt: now, end: body.end === 'buy' ? 'buy' : 'cancel' }; }
    } else if (action === 'ficha') {
      const f = cleanFicha(body);
      if (!f) return json({ error: 'ficha-invalid' }, 400);
      if (f.rr == null || f.rr < MIN_RR) return json({ error: 'ficha-rr', rr: f.rr }, 400);
      const settingsF = { ...DEFAULT_SETTINGS, ...(await readJSON(store, 'settings', {})) };
      if (day.fichas.length >= settingsF.maxTrades) return json({ error: 'ficha-max' }, 409);
      const snapF = await readJSON(getStore('live'), 'snapshot', null);
      const rbF = ruleBlock(settingsF.rulesOn, now, snapF && snapF.lostAt);
      if (rbF) return json({ error: 'rule', block: rbF }, 409);
      day.fichas = day.fichas.concat(f).slice(-40);
      await store.setJSON('fichas', (await readJSON(store, 'fichas', [])).concat(f).slice(-500));
      await syncPlans(f, null);
    } else if (action === 'shot') {
      // captura opcional del trade: una imagen JPEG o PNG ya reducida en la pagina, de 600 KB como maximo
      const id = str(body.id, 80);
      const data = typeof body.data === 'string' ? body.data : '';
      if (!id) return json({ error: 'id' }, 400);
      const all = await readJSON(store, 'reviews', {});
      if (!data) {
        await store.delete('shot:' + id);
        if (all[id]) { all[id].shot = false; await store.setJSON('reviews', all); }
        return json({ ok: true, review: all[id] || null });
      }
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 800000) return json({ error: 'shot-invalid' }, 400);
      await store.setJSON('shot:' + id, { data, at: now });
      all[id] = { ...(all[id] || { setup: '', emotion: '', kept: null, note: '', at: now }), shot: true };
      await store.setJSON('reviews', all);
      return json({ ok: true, review: all[id] });
    } else if (action === 'scen') {
      // como salieron los escenarios A y B del plan, uno por dia y mercado
      const k = str(body.date, 10) + ':' + str(body.sym, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const t = (v) => (v == null ? null : num(v, 0, 9e15, null));
      const all = await readJSON(store, 'scen', {});
      all[k] = { date: str(body.date, 10), sym: str(body.sym, 12).toUpperCase(), a: t(body.a), b: t(body.b), at: now };
      const keys = Object.keys(all).sort();
      for (const x of keys.slice(0, Math.max(0, keys.length - 200))) delete all[x];
      await store.setJSON('scen', all);
      return json({ ok: true, scen: all });
    } else if (action === 'ficha-del') {
      day.fichas = day.fichas.filter((f) => f.id !== String(body.id));
      await store.setJSON('fichas', (await readJSON(store, 'fichas', [])).filter((f) => f.id !== String(body.id)));
      await syncPlans(null, String(body.id));
    } else if (action === 'pause') {
      if (body.start) {
        const settings = { ...DEFAULT_SETTINGS, ...(await readJSON(store, 'settings', {})) };
        const min = Math.round(num(body.min, 1, 240, settings.pauseMin));
        // una perdida ya pausada no vuelve a pausar
        if (body.lossId && [day.pause, ...day.pauses].some((p) => p && p.lossId === String(body.lossId))) return json({ ok: true, day, skipped: 'already' });
        day.pause = { startAt: now, until: now + min * 60e3, min, reason: ['loss', 'lost'].includes(body.reason) ? body.reason : 'manual', lossId: body.lossId ? str(body.lossId, 80) : null };
      } else if (body.end && day.pause) {
        day.pauses = day.pauses.concat({ ...day.pause, endAt: now, end: body.end === 'early' ? 'early' : 'done' }).slice(-30);
        day.pause = null;
      }
    } else {
      return json({ error: 'action' }, 400);
    }
    await store.setJSON(dayKey, day);
    return json({ ok: true, day });
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 502);
  }
};
