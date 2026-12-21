// Cliente minimo de la API de MyFundedPerps (solo lectura).
// Docs: https://docs.myfundedperpetuals.com/api-reference
// Requiere MFP_API_KEY (key "Read Only", empieza con fp_live_) en el entorno de Netlify.
//
// LIMITE (desde 2026-12-10 05:00 UTC): los GET por key tienen 60/min de rafaga y 120 por HORA (ventana movil).
// Pasarse da 429. Todo GET pasa por get(), que lleva la cuenta compartida entre funciones (store Blobs
// 'mfp-budget', un documento por funcion para que no se pisen) y se niega a llamar si la hora ya va llena:
// lanza un error con e.budget = true, y quien llama lo trata como un fallo normal (sigue con lo que tenga).
// Cada funcion declara con useBudget(nombre, { reserve }) cuanto deja libre para las demas:
// live-cron deja 25 por hora para el Coach, la importacion de Mi Mesa y el journal.
import { getStore } from '@netlify/blobs';

const BASE = 'https://developers.myfundedperpetuals.com';
const HOUR = 3600e3;
export const HOURLY_CAP = +process.env.MFP_HOURLY_CAP || 110;   // margen de 10 bajo el limite real (120)
const BURST_CAP = 50;                                            // por minuto (real: 60)
const NAMES = ['live', 'coach', 'journal', 'api', 'misc'];

export const hasKey = () => !!process.env.MFP_API_KEY;

let B = null;   // { name, reserve, mine:{b,warn,blockedUntil,last429}, others:{}, othersAt }
export function useBudget(name, { reserve = 0 } = {}) {
  B = { name: NAMES.includes(name) ? name : 'misc', reserve, mine: null, others: {}, othersAt: 0 };
}
const bstore = () => getStore('mfp-budget');
const minuteOf = (ms) => Math.floor(ms / 60e3) * 60e3;
const countSince = (doc, from) => Object.entries((doc && doc.b) || {}).reduce((s, [k, n]) => s + (+k > from ? n : 0), 0);

async function loadBudget(now) {
  if (!B) useBudget('misc');
  if (!B.mine) B.mine = (await bstore().get(B.name, { type: 'json' }).catch(() => null)) || { b: {} };
  if (now - B.othersAt > 45e3) {
    const docs = await Promise.all(NAMES.filter((n) => n !== B.name).map(async (n) => [n, await bstore().get(n, { type: 'json' }).catch(() => null)]));
    B.others = Object.fromEntries(docs);
    B.othersAt = now;
  }
}
async function saveBudget(now) {
  const b = B.mine.b || {};
  for (const k of Object.keys(b)) if (+k <= now - 2 * HOUR) delete b[k];
  B.mine.b = b;
  try { await bstore().setJSON(B.name, B.mine); } catch (e) { /* la cuenta es de mejor esfuerzo */ }
}
const allDocs = () => [B.mine, ...Object.values(B.others)];

// Estado del presupuesto (para el snapshot de Mi Mesa y la salud del bus)
export async function budgetStatus(now = Date.now()) {
  if (!hasKey()) return null;
  await loadBudget(now);
  const byName = { [B.name]: countSince(B.mine, now - HOUR) };
  for (const [n, d] of Object.entries(B.others)) byName[n] = countSince(d, now - HOUR);
  const used = Object.values(byName).reduce((s, n) => s + n, 0);
  const warns = allDocs().map((d) => d && d.warn).filter(Boolean).sort((a, b) => b.at - a.at);
  const blockedUntil = Math.max(0, ...allDocs().map((d) => (d && d.blockedUntil) || 0));
  return { used, cap: HOURLY_CAP, left: Math.max(0, HOURLY_CAP - used), byName, lastWarning: warns[0] || null, blockedUntil: blockedUntil > now ? blockedUntil : null };
}

function budgetError(msg, retryAfter) {
  const e = new Error(msg);
  e.budget = true;
  e.retryAfter = retryAfter;
  return e;
}

async function get(path, params = {}) {
  const now = Date.now();
  await loadBudget(now);
  const blockedUntil = Math.max(0, ...allDocs().map((d) => (d && d.blockedUntil) || 0));
  if (blockedUntil > now) throw budgetError('mfp_429_espera', Math.ceil((blockedUntil - now) / 1000));
  const usedHour = allDocs().reduce((s, d) => s + countSince(d, now - HOUR), 0);
  if (usedHour >= HOURLY_CAP - B.reserve) throw budgetError('presupuesto_mfp_hora', 300);
  const usedMin = allDocs().reduce((s, d) => s + countSince(d, now - 60e3), 0);
  if (usedMin >= BURST_CAP) throw budgetError('presupuesto_mfp_minuto', 60);
  const m = minuteOf(now);
  B.mine.b = B.mine.b || {};
  B.mine.b[m] = (B.mine.b[m] || 0) + 1;

  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')).toString();
  let r;
  try {
    r = await fetch(BASE + path + (q ? '?' + q : ''), { headers: { authorization: 'Bearer ' + process.env.MFP_API_KEY, accept: 'application/json' } });
  } catch (e) { await saveBudget(now); throw e; }
  const warning = r.headers.get('x-ratelimit-warning');
  if (warning) B.mine.warn = { at: now, msg: String(warning).slice(0, 200), path };
  if (r.status === 429) {
    const retryAfter = +r.headers.get('retry-after') || 60;
    B.mine.blockedUntil = now + retryAfter * 1000;
    B.mine.last429 = { at: now, path, scope: r.headers.get('x-ratelimit-scope') || null, limit: r.headers.get('x-ratelimit-limit') || null };
    await saveBudget(now);
    const e = new Error('rate_limited'); e.retryAfter = retryAfter; e.budget = true; throw e;
  }
  await saveBudget(now);
  if (!r.ok) {
    let code = 'http_' + r.status;
    try { code = (await r.json())?.error?.code || code; } catch (e) { /* sin cuerpo */ }
    throw new Error(code);
  }
  return r.json();
}

export const listAccounts = async () => (await get('/v1/accounts')).data || [];
export const getAccount = async (id) => { const j = await get('/v1/accounts/' + id); return j.data || j; };
export const openPositions = async (id) => (await get('/v1/positions', { account_id: id })).data || [];
export const workingOrders = async (id) => (await get('/v1/orders', { account_id: id, status: 'working' })).data || [];

// Posiciones cerradas, de la mas nueva a la mas vieja, hasta 'since' (ms) o 'maxPages'
export async function closedPositions(id, { since = 0, maxPages = 20 } = {}) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const j = await get('/v1/positions', { account_id: id, status: 'closed', limit: 100, cursor });
    const page = j.data || [];
    out.push(...page);
    if (!j.has_more || !j.next_cursor) break;
    if (page.length && Math.min(...page.map((p) => p.closed_at || 0)) < since) break;
    cursor = j.next_cursor;
  }
  return out.filter((p) => (p.closed_at || 0) > since);
}

// Reglas efectivas de la cuenta (inactividad, limites, payout pendiente)
export const tradingPolicy = async (id) => { const j = await get('/v1/accounts/' + id + '/trading-policy'); return j.data || j; };

// Ultima posicion cerrada (para la regla de inactividad)
export async function lastClosedAt(id) {
  const j = await get('/v1/positions', { account_id: id, status: 'closed', limit: 1 });
  return j.data?.[0]?.closed_at || null;
}

// Ejecuciones (fills), de la mas nueva a la mas vieja, hasta 'since' (ms) o 'maxPages'
export async function fillsSince(id, { since = 0, maxPages = 10 } = {}) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const j = await get('/v1/fills', { account_id: id, limit: 100, cursor });
    const page = j.data || [];
    out.push(...page);
    if (!j.has_more || !j.next_cursor) break;
    if (page.length && Math.min(...page.map((f) => f.settled_at || 0)) < since) break;
    cursor = j.next_cursor;
  }
  return out.filter((f) => (f.settled_at || 0) > since && f.status === 'filled');
}

// Una posicion tiene stop si hay una orden viva de stop que la cierre
export function hasStop(pos, orders) {
  const closeSide = pos.side === 'long' ? 'sell' : 'buy';
  return orders.some((o) => (o.bracket_role === 'stop_loss' || /^stop/.test(o.type || '')) &&
    (o.target_position_id === pos.id || (o.symbol === pos.symbol && (o.reduce_only || o.bracket_role === 'stop_loss' || String(o.side).toLowerCase() === closeSide))));
}

// precio del stop que protege la posicion (el mas cercano a la entrada si hay varios); null si no hay
export function stopPriceOf(pos, orders) {
  const closeSide = pos.side === 'long' ? 'sell' : 'buy';
  const px = orders.filter((o) => (o.bracket_role === 'stop_loss' || /^stop/.test(o.type || '')) &&
    (o.target_position_id === pos.id || (o.symbol === pos.symbol && (o.reduce_only || o.bracket_role === 'stop_loss' || String(o.side).toLowerCase() === closeSide))))
    .map((o) => +(o.trigger_price ?? o.stop_price ?? o.price)).filter((v) => v > 0);
  if (!px.length) return null;
  return pos.side === 'long' ? Math.max(...px) : Math.min(...px);
}

// 'XYZ100' -> 'NQ' (familia de Mi Mesa)
export function familyOf(symbol) {
  const s = String(symbol || '').toUpperCase().replace(/^[A-Z0-9]+:/, '');
  if (s === 'XYZ100' || s === 'NAS100' || s === 'NDX') return 'NQ';
  if (s === 'XYZ500' || s === 'SPX' || s === 'US500') return 'ES';
  if (s === 'GOLD' || s === 'XAU' || s === 'PAXG') return 'GC';
  return s.replace(/USDT?$/, '');
}
