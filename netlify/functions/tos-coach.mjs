// Trader OS · lente Coach (Fase 2). La capa de conducta: no mira el mercado, te
// mira a TI operando. Lee los trades reales de MyFundedPerps (via _mfp.mjs, solo
// lectura) + las capturas manuales (razon/emocion, que la API no ve) y escribe la
// seccion trader del cerebro: live/trader.json en el bus trader-os-bus.
//
// Reglas duras que se miden de forma FIABLE desde posiciones/ordenes (sin falsos
// positivos): R1 pausa post-SL (revancha), posicion SIN STOP, tope de trades del
// dia, stop del dia. Las blandas (R2 "se me escapa", R3 promediar, R4 nivel
// invalidado, G1 parcial+BE, G2 R:R) se evaluan con la captura manual y la review
// reflexiva, no se marcan a ciegas aqui.
//
// _live.mjs ya hace los AVISOS en vivo (push) sobre los mismos datos; esto no los
// duplica: compone el estado estructurado del cerebro y es el sustrato de la review.
import { getStore } from '@netlify/blobs';
import { ghGet, ghPut } from './_gh-bus.mjs';
import { hasKey, listAccounts, openPositions, workingOrders, closedPositions, hasStop, familyOf, useBudget } from './_mfp.mjs';

const OWNER = 'jesusreyna2016';
const REPO = 'trader-os-bus';
const BRANCH = 'main';

// Reglas del Coach. Los valores VIVOS los pone Jesus en el bus (state/coach-config.json)
// y el Coach los lee cada corrida (editar alli cambia los umbrales SIN redeploy). Estos
// son solo el respaldo si el archivo falta (y env como ultimo recurso). dayStop es un
// freno BLANDO: debe pegar antes del limite duro de la firma.
const DEFAULT_CFG = {
  maxTrades: +process.env.COACH_MAX_TRADES || 5,
  dayStop: +process.env.COACH_DAY_STOP || 500,      // USD, freno blando
  riskPerTrade: +process.env.COACH_RISK || 50,      // USD, unidad de riesgo para la R proxy
  pauseMin: +process.env.COACH_PAUSE_MIN || 10,     // R1: pausa tras un SL
  lossStreakLock: +process.env.COACH_LOCK_STREAK || 3
};
let CFG = { ...DEFAULT_CFG };

// Carga la config viva del bus. Si no existe, la siembra con los defaults para que
// Jesus la edite en GitHub sin tocar codigo. Campos del archivo: maxTrades, dayStopUsd,
// riskPerTradeUsd, pauseMin, lossStreakLock.
async function loadConfig(token) {
  const fin = (v, d) => (Number.isFinite(+v) ? +v : d);
  try {
    const cur = await ghGet(OWNER, REPO, BRANCH, 'state/coach-config.json', { token });
    if (cur?.content) {
      const c = JSON.parse(cur.content);
      return {
        maxTrades: fin(c.maxTrades, DEFAULT_CFG.maxTrades),
        dayStop: fin(c.dayStopUsd, DEFAULT_CFG.dayStop),
        riskPerTrade: fin(c.riskPerTradeUsd, DEFAULT_CFG.riskPerTrade),
        pauseMin: fin(c.pauseMin, DEFAULT_CFG.pauseMin),
        lossStreakLock: fin(c.lossStreakLock, DEFAULT_CFG.lossStreakLock)
      };
    }
    const seed = {
      schema: 'coach-config-1',
      note: 'Reglas del Coach que controla Jesus. El Coach la lee cada corrida; editar aqui cambia los umbrales sin redeploy. dayStopUsd es un freno BLANDO (debe pegar antes del limite duro de la firma).',
      updatedAt: new Date().toISOString(),
      maxTrades: DEFAULT_CFG.maxTrades,
      dayStopUsd: DEFAULT_CFG.dayStop,
      riskPerTradeUsd: DEFAULT_CFG.riskPerTrade,
      pauseMin: DEFAULT_CFG.pauseMin,
      lossStreakLock: DEFAULT_CFG.lossStreakLock
    };
    try { await ghPut(OWNER, REPO, BRANCH, 'state/coach-config.json', JSON.stringify(seed, null, 2) + '\n', 'tos: seed coach-config', { token }); } catch { /* best-effort */ }
  } catch { /* usa defaults */ }
  return { ...DEFAULT_CFG };
}

const RULES_ACTIVE = [
  'R1 pausa post-SL', 'R2 se-me-escapa = STOP', 'R3 cortar sin promediar/reentrar',
  'R4 nivel invalidado no se reopera', 'G1 parcial + BE en TP1', 'G2 R:R >= 1'
];

// inicio del dia de trading de futuros: reapertura 17:00 CT (tras la pausa de mantenimiento 16:00-17:00). ms epoch
function tradingDayStartMs() {
  const now = new Date();
  const chi = new Date(now.toLocaleString('en-US', { timeZone: 'America/Chicago' }));
  const diff = now.getTime() - chi.getTime(); // offset server -> Chicago
  const open = new Date(chi); open.setHours(17, 0, 0, 0);
  if (chi.getHours() < 17) open.setDate(open.getDate() - 1); // antes de las 17:00 -> reapertura de ayer
  return open.getTime() + diff;
}
// fecha (YYYY-MM-DD, hora de Chicago) de un instante
function ctDate(ms) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(ms)); }
// clave del dia de trading: la sesion abre 17:00 CT y cierra al dia siguiente; se nombra por su fecha de cierre (RTH), igual que la review
function tradingDayKey(startMs) { return ctDate(startMs + 10 * 3600e3); }

export async function runCoach() {
  const token = process.env.TOS_BUS_TOKEN;
  if (!token) return { ok: false, error: 'falta TOS_BUS_TOKEN' };
  CFG = await loadConfig(token);   // umbrales vivos del bus (Jesus los controla)
  if (!hasKey()) {
    // sin API MFP: no sobreescribimos trader.json, solo reportamos
    return { ok: true, note: 'sin MFP_API_KEY: el Coach queda a la espera de fills (o de captura manual)' };
  }

  const since = tradingDayStartMs();
  const now = Date.now();
  useBudget('coach', { reserve: 5 });   // limite MFP: 120 GET/h por key, compartido con el vigilante

  // prev: se lee aqui arriba para arrastrar la racha Y para auto-sanar una cuenta
  // que falle esta corrida (ver mas abajo).
  const today = tradingDayKey(since);
  const prevCur = await ghGet(OWNER, REPO, BRANCH, 'live/trader.json', { token });
  let prev = {};
  try { prev = prevCur?.content ? JSON.parse(prevCur.content) : {}; } catch { prev = {}; }

  // 1. recoger trades reales de todas las cuentas
  const trades = [];
  const openRows = [];
  const failedAccts = [];
  let accounts = [];
  // El vigilante (live-cron) ya guarda la lista de cuentas en el snapshot del store 'live': si es reciente
  // se usa esa y no se gasta un GET (limite de MFP: 120/h por key).
  let liveSnap = null;
  try { liveSnap = await getStore('live').get('snapshot', { type: 'json' }); } catch { liveSnap = null; }
  const snapFresh = !!(liveSnap && liveSnap.updatedAt && (now - liveSnap.updatedAt) < 20 * 60e3);
  if (snapFresh && Array.isArray(liveSnap.accounts) && liveSnap.accounts.length) {
    accounts = liveSnap.accounts.map((a) => ({ id: a.id, name: a.name, status: a.status, account_number: a.number, balance: a.balance }));
  } else {
    try { accounts = await listAccounts(); } catch (e) { return { ok: false, error: 'mfp: ' + e.message }; }
  }
  const totalAccounts = accounts.length;
  // Solo escanear lo que importa hoy. listAccounts devuelve TODAS las cuentas no
  // archivadas (status active|passed|failed|closed) y pueden ser cientos de retos
  // viejos: escanearlas todas son cientos de llamadas por corrida, 429 y conteo que
  // baila. Deja las ACTIVAS + cualquiera que ya opero hoy (por si una se rompio a
  // media sesion y paso a failed/closed; sus trades del dia siguen contando).
  const tradedToday = new Set();
  if (prev._day === today) {
    for (const t of (prev.todayTrades || [])) if (t.acct) tradedToday.add(t.acct);
    for (const o of (prev.openPositions || [])) if (o.acct) tradedToday.add(o.acct);
  }
  accounts = accounts.filter((a) => a.status === 'active' || tradedToday.has(a.id));

  // Una cuenta flaky (429 / timeout) NO debe caer en silencio y encoger el conteo:
  // reintenta (respetando retry-after del 429) y, si aun falla, se rellena con lo
  // previo mas abajo. Esto mata la oscilacion de 'used' entre corridas.
  // El vigilante (live-cron, cada minuto) ya publica las posiciones abiertas CON la marca de stop en el
  // snapshot del store 'live'. Lo reusamos para no re-pedir openPositions/workingOrders a MFP (mismo dato),
  // y asi el barrido del Coach no suma GET sobre el limite por key en el minuto que se solapa con live-cron.
  // Solo los trades CERRADOS van a MFP. Si el snapshot falta o esta rancio (>5 min), se cae a MFP como antes.
  let snapOpen = null;
  if (snapFresh) snapOpen = liveSnap.open || {};
  // cerradas de hoy por cuenta, en cache: solo se vuelven a pedir si el saldo de la cuenta cambio
  // (cerrar un trade mueve el saldo) o si la cache es de otro dia / tiene mas de 2 h.
  const ccache = (await getStore('live').get('coach-closed', { type: 'json' }).catch(() => null)) || {};
  const sigOf = (a) => (a.balance != null ? String(a.balance) : null);
  const fetchAcct = async (a) => {
    let lastErr;
    const c = ccache[a.id];
    const sig = sigOf(a);
    const cacheOk = c && c.since === since && sig != null && c.sig === sig && (now - c.at) < 2 * 3600e3;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const closed = cacheOk ? c.closed : await closedPositions(a.id, { since, maxPages: 5 });
        if (!cacheOk) ccache[a.id] = { since, sig, at: now, closed };
        if (snapOpen) return [closed, snapOpen[a.id] || [], null];   // abiertas del snapshot (ya con stop)
        const [open, orders] = await Promise.all([openPositions(a.id), workingOrders(a.id)]);
        return [closed, open, orders];
      } catch (e) {
        lastErr = e;
        if (e && e.budget) break;   // sin presupuesto MFP: reintentar no sirve, se usa lo previo
        if (attempt < 2) { const w = e.retryAfter ? Math.min(e.retryAfter * 1000, 5000) : 400 * (attempt + 1); await new Promise((r) => setTimeout(r, w)); }
      }
    }
    throw lastErr;
  };

  for (const a of accounts) {
    let closed, open, orders;
    try { [closed, open, orders] = await fetchAcct(a); }
    catch (e) { failedAccts.push({ id: a.id, name: a.name || a.id, err: String((e && e.message) || e) }); continue; }

    for (const p of closed) {
      const pnl = (+p.realized_pnl || 0) - (+p.fees || 0) + (+p.funding || 0);
      trades.push({
        acct: a.id, name: a.name || a.id, sym: familyOf(p.symbol), side: p.side,
        size: +p.size || null, entry: +p.entry_price || null, exit: +p.exit_price || null,
        pnl: Math.round(pnl * 100) / 100, r: CFG.riskPerTrade ? Math.round(pnl / CFG.riskPerTrade * 100) / 100 : null,
        openedAt: p.opened_at || null, closedAt: p.closed_at || null, flags: []
      });
    }
    for (const p of open) {
      // el item del snapshot ya trae `stop` y usa entry/openedAt; el de MFP usa entry_price/opened_at + orders
      const had = (orders == null) ? !!p.stop : hasStop(p, orders);
      const entry = +(p.entry_price != null ? p.entry_price : p.entry) || null;
      const openedAt = (p.opened_at != null ? p.opened_at : p.openedAt) || null;
      openRows.push({
        acct: a.id, name: a.name || a.id, sym: familyOf(p.symbol), side: p.side,
        size: +p.size || null, entry, openedAt,
        hadStop: had, flags: had ? [] : ['NO_STOP']
      });
    }
  }

  for (const id of Object.keys(ccache)) if (ccache[id].since !== since) delete ccache[id];
  try { await getStore('live').setJSON('coach-closed', ccache); } catch { /* cache de mejor esfuerzo */ }

  // auto-sanado: por cada cuenta que fallo esta corrida, conserva sus trades/posiciones
  // del trader.json previo (del MISMO dia). Los cerrados son inmutables; se les limpian
  // los flags y distZone para que las reglas (seccion 2 y 2b) se recomputen sin duplicar.
  // Cuando la cuenta vuelve a responder, el dato fresco la reemplaza sola.
  if (failedAccts.length && prev._day === today) {
    const failedIds = new Set(failedAccts.map((f) => f.id));
    for (const t of (prev.todayTrades || [])) {
      if (!failedIds.has(t.acct)) continue;
      const { flags, distZone, ...rest } = t; trades.push({ ...rest, flags: [], _stale: true });
    }
    for (const o of (prev.openPositions || [])) {
      if (!failedIds.has(o.acct)) continue;
      const { flags, distZone, ...rest } = o; openRows.push({ ...rest, flags: o.hadStop ? [] : ['NO_STOP'], _stale: true });
    }
  }

  // NO_STOP pegajoso: una posicion que el Coach vio abierta SIN stop sigue marcada al cerrarse.
  // Antes el flag solo vivia mientras estaba abierta y el trade cerrado salia limpio (BTC 4-dic:
  // 2.5 h sin stop, -4.21R, y trader.json sin flag duro).
  const posKey = (acct, at) => { const n = Number(at); if (!acct || !n) return null; return acct + '|' + Math.round((n < 1e12 ? n * 1000 : n) / 1000); };
  const seenNoStop = new Set();
  for (const o of (prev.openPositions || [])) if (!o.hadStop) { const k = posKey(o.acct, o.openedAt); if (k) seenNoStop.add(k); }
  for (const t of (prev.todayTrades || [])) if ((t.flags || []).includes('NO_STOP')) { const k = posKey(t.acct, t.openedAt); if (k) seenNoStop.add(k); }

  trades.sort((x, y) => (x.openedAt || 0) - (y.openedAt || 0));

  // 2. reglas fiables + racha de perdidas
  let dayPnl = 0, lossStreak = 0, maxLossStreak = 0, lastLossAt = null, violations = 0;
  trades.forEach((t, i) => {
    dayPnl += t.pnl;
    // R1: entrada dentro de la pausa tras una perdida (revancha)
    if (lastLossAt && t.openedAt && (t.openedAt - lastLossAt) < CFG.pauseMin * 60e3) {
      t.flags.push('R1_REVENGE'); violations++;
    }
    if (i + 1 > CFG.maxTrades) { t.flags.push('OVER_MAX_TRADES'); violations++; }
    if (seenNoStop.has(posKey(t.acct, t.openedAt))) { t.flags.push('NO_STOP'); violations++; }
    if (dayPnl <= -CFG.dayStop) t.flags.push('DAY_STOP_HIT');
    const loss = (t.r != null ? t.r < 0 : t.pnl < 0);
    if (loss) { lossStreak++; maxLossStreak = Math.max(maxLossStreak, lossStreak); lastLossAt = t.closedAt || t.openedAt; }
    else lossStreak = 0;
  });
  const noStopNow = openRows.filter((o) => !o.hadStop).length;
  if (noStopNow) violations += noStopNow;

  // 2b. entradas en TIERRA DE NADIE (fuera de zona / sin punto de interes):
  //     cruza el precio de entrada con el mapa de niveles del feed por simbolo.
  //     Es MEDICION (marca y cuenta), no toca el estado de bloqueo.
  const token2 = token;
  let levelsBySym = {};
  try {
    const feedsCur = await ghGet(OWNER, REPO, BRANCH, 'live/feeds.json', { token: token2 });
    const feeds = feedsCur?.content ? JSON.parse(feedsCur.content) : {};
    const num = (v) => { const f = parseFloat(v); return isNaN(f) ? null : f; };
    const PTS = ['pdh','pdl','pdc','pdMid','vah','poc','val','dvah','dpoc','dval','onh','onl','ibh','ibl','asH','asL','loH','loL','hod','lod','eq','ema20','ema50'];
    for (const k of Object.keys(feeds)) {
      const m = k.match(/^feed:(.+)$/); if (!m) continue;
      const r = (feeds[k] && feeds[k].raw) || feeds[k] || {};
      const levels = [];
      for (const f of PTS) { const v = num(r[f]); if (v != null) levels.push({ name: f, lo: v, hi: v }); }
      for (const gz of ['gzLong','gzShort']) { const s = r[gz]; if (typeof s === 'string' && s.includes(':')) { const [a,b] = s.split(':').map(num); if (a != null && b != null) levels.push({ name: gz, lo: Math.min(a,b), hi: Math.max(a,b) }); } }
      const atrD = num(r.atrD); const tol = Math.max(atrD != null ? atrD * 0.02 : 0, 15);
      if (levels.length) levelsBySym[m[1]] = { levels, tol };
    }
  } catch { levelsBySym = {}; }
  const nearestDist = (entry, levels) => { let best = Infinity; for (const L of levels) { const d = (entry >= L.lo && entry <= L.hi) ? 0 : Math.min(Math.abs(entry - L.lo), Math.abs(entry - L.hi)); if (d < best) best = d; } return best; };
  let offZoneCount = 0, offZonePnl = 0;
  for (const t of trades) { const lv = levelsBySym[t.sym]; if (lv && t.entry != null) { const d = nearestDist(t.entry, lv.levels); t.distZone = Math.round(d); if (d > lv.tol) { t.flags.push('NO_ZONE'); offZoneCount++; offZonePnl += t.pnl; } } }
  for (const o of openRows) { const lv = levelsBySym[o.sym]; if (lv && o.entry != null) { const d = nearestDist(o.entry, lv.levels); o.distZone = Math.round(d); if (d > lv.tol) o.flags.push('NO_ZONE'); } }

  // 2b. Cortex en tus trades: el estado de Cortex (fase, ubicacion, SMT) al abrir cada trade.
  // Mide tu disciplina contra el mapa, no si el mercado tiene ventaja.
  const cortexCtx = { n: 0, atLevel: 0, noMansLand: 0, byPhase: {}, smtAgainst: 0 };
  try {
    const tos = getStore('tos');
    const hist = {};
    const ms = (v) => { if (v == null) return null; const n = Number(v); if (!isNaN(n)) return n < 1e12 ? n * 1000 : n; const p = Date.parse(v); return isNaN(p) ? null : p; };
    for (const t of [...trades, ...openRows]) {
      const at = ms(t.openedAt); if (!t.sym || at == null) continue;
      if (!(t.sym in hist)) hist[t.sym] = (await tos.get(`hist:tdl_cx:${t.sym}`, { type: 'json' })) || [];
      let s = null; for (const x of hist[t.sym]) { if (x.t <= at) s = x; else break; }
      if (!s || at - s.t > 4 * 36e5) continue;
      const dir = /^(buy|long)/i.test(String(t.side || '')) ? 1 : /^(sell|short)/i.test(String(t.side || '')) ? -1 : 0;
      t.cortex = { phase: s.ph, regime: s.rg, loc: s.loc, smt: s.smt, read: s.rd };
      cortexCtx.n++;
      if (s.loc) cortexCtx.atLevel++; else if (s.loc === '') cortexCtx.noMansLand++;
      if (s.ph) cortexCtx.byPhase[s.ph] = (cortexCtx.byPhase[s.ph] || 0) + 1;
      if (dir && s.smt && dir !== s.smt) cortexCtx.smtAgainst++;
    }
  } catch { /* sin historia de Cortex: el Coach sigue igual */ }

  // 3. estado del dia
  let state = 'OK';
  if (dayPnl <= -CFG.dayStop || lossStreak >= CFG.lossStreakLock) state = 'LOCKOUT';
  else if (trades.some((t) => t.flags.includes('R1_REVENGE')) || lossStreak >= 2 || noStopNow) state = 'TILT';

  // 4. racha de disciplina (se arrastra; la review diaria la ajusta en el rollover)
  // prev/prevCur/today ya se leyeron arriba (para el auto-sanado por cuenta).
  let streak = prev.disciplineStreak || 0;
  if (prev._day && prev._day !== today) streak = (prev.todayViolations === 0) ? streak + 1 : 0;

  // 5. capturas manuales del dia (razon/emocion); las poblo yo desde el chat
  let captures = [];
  const capCur = await ghGet(OWNER, REPO, BRANCH, `trader/manual/${today}.jsonl`, { token });
  if (capCur?.content) {
    for (const line of capCur.content.split('\n')) { const s = line.trim(); if (s) { try { captures.push(JSON.parse(s)); } catch { /* */ } } }
  }

  const openFlags = [];
  for (const t of trades) for (const f of t.flags) if (f.startsWith('R1')) openFlags.push({ rule: 'R1', at: t.openedAt, sym: t.sym, note: 'entrada dentro de la pausa tras un SL' });
  for (const o of openRows) if (!o.hadStop) openFlags.push({ rule: 'stop', at: o.openedAt, sym: o.sym, note: 'posicion abierta sin stop' });
  for (const t of trades) if (t.flags.includes('NO_ZONE')) openFlags.push({ rule: 'zona', at: t.openedAt, sym: t.sym, note: `entrada en tierra de nadie (${t.distZone} pts al nivel mas cercano)` });

  // 5b. enlaza la autopsia diaria mas reciente (reviews/<fecha>.md en la raiz, la escribe
  //     la rutina Coach a las 16:35 CT) para que el HUD pueda mostrarla sin adivinar el nombre.
  async function readReview(dateStr) {
    try {
      const r = await ghGet(OWNER, REPO, BRANCH, `reviews/${dateStr}.md`, { token });
      if (!r?.content) return null;
      let headline = '';
      for (const raw of r.content.split('\n')) {
        const l = raw.trim();
        if (l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('>')) {
          headline = l.replace(/^[*_`\s-]+/, '').replace(/[*_`\s]+$/, '').slice(0, 240);
          break;
        }
      }
      return { date: dateStr, path: `reviews/${dateStr}.md`, headline };
    } catch { return null; }
  }
  const yday = ctDate(since + 10 * 3600e3 - 864e5);
  const lastReview = (await readReview(today)) || (await readReview(yday)) || prev.lastReview || null;

  const trader = {
    _writer: 'coach', _schema: 1, _day: today, asOf: new Date(now).toISOString(),
    state, disciplineStreak: streak, todayViolations: violations,
    rulesActive: RULES_ACTIVE,
    sessionBudget: {
      maxTrades: CFG.maxTrades, used: trades.length, riskPerTrade: CFG.riskPerTrade,
      dayStop: CFG.dayStop, pnl: Math.round(dayPnl * 100) / 100,
      pnlR: CFG.riskPerTrade ? Math.round(dayPnl / CFG.riskPerTrade * 100) / 100 : null,
      maxLossStreak
    },
    offZone: { count: offZoneCount, pnl: Math.round(offZonePnl * 100) / 100, ofTrades: trades.length },
    cortexCtx,
    dataHealth: { scanned: accounts.length, total: totalAccounts, ok: accounts.length - failedAccts.length, failed: failedAccts, partial: failedAccts.length > 0 },
    openFlags,
    todayTrades: trades,
    openPositions: openRows,
    captures,
    lastReview
  };

  const res = await ghPut(OWNER, REPO, BRANCH, 'live/trader.json',
    JSON.stringify(trader, null, 2) + '\n', `tos: trader ${trader.asOf} (${trades.length} trades, ${state})`, { token, known: prevCur });
  return { ok: true, state, trades: trades.length, violations, wrote: res };
}

// invocable por HTTP para pruebas: GET /api/tos-coach
export default async () => {
  const r = await runCoach();
  return new Response(JSON.stringify(r), {
    status: r.ok === false ? 500 : 200,
    headers: { 'content-type': 'application/json' }
  });
};
