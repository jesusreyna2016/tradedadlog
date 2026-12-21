// Vigilante en vivo de Mi Mesa sobre la API de MyFundedPerps (solo lectura).
// live-cron lo corre cada minuto, pero solo pide a MFP cuando toca (ver cadencia en runLive), y manda avisos push:
//   · entraste SIN PLAN       (no habia un plan abierto en Mi Mesa para ese mercado y lado)
//   · REVANCHA                (abriste otra antes de que terminara la pausa tras una perdida)
//   · posicion SIN STOP       (60 s despues de abrir, no hay orden stop que la cierre)
//   · cerraste en PERDIDA     (empieza la pausa)
//   · te queda POCO           (el margen al limite diario o al de la cuenta ya no alcanza para un trade)
//   · se acabo tu HORARIO     (fin de cada ventana de trading)
//   · posicion DEMASIADO GRANDE (mueve mas de maxSizeX veces el tamaño de la cuenta)
//   · COMISIONES del dia pasaron tu limite (feeDayCap)
//   · INACTIVIDAD: a la cuenta le quedan 2 dias o menos antes de perderse por no operar
//   · PERDISTE UNA CUENTA: empieza una pausa (lostPauseH); abrir algo antes avisa
//   · FONDEADA: en cuentas fondeadas el tamaño maximo es fundedMaxSizeX
//   · RESUMEN SEMANAL: domingo 16:30 Chicago
// Ademas guarda un snapshot de tus cuentas (con su riesgo en vivo) que Mi Mesa lee.
//
// Store de Blobs 'live':
//   config     -> { windows, cooldownMin, matchWindowMin, riskPerTrade, feeDayCap, maxSizeX, lang }   (lo manda Mi Mesa)
//   plans      -> { plans:[{id,fam,side,ts,status,acct}] }                      (lo manda Mi Mesa)
//   snapshot   -> { updatedAt, accounts:[...], risk:{id:risk}, open:{id:[pos]} }
//   state      -> { positions:{posId:{acct,fam,side,openedAt,hasStop,stopWarned}}, lastLoss:{acct:ms}, lowWarned:{} }
//   stops      -> { posId: true }   (si la posicion tuvo stop, para importarlo)
import { getStore } from '@netlify/blobs';
import { listSubs, sendTo } from './_push.mjs';
import { latestPrices, trackExcursions, excursionOf } from './_excursion.mjs';
import { trailStep } from './_trail.mjs';
import { trackPayouts } from './_payouts.mjs';
import { brakeShadow, brakeConfig } from './_brake.mjs';
import { hasKey, listAccounts, getAccount, openPositions, workingOrders, closedPositions, hasStop, stopPriceOf, familyOf, tradingPolicy, lastClosedAt, fillsSince, useBudget, budgetStatus } from './_mfp.mjs';

const chicago = (ms) => {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, hm: `${p.hour}:${p.minute}` };
};
const $ = (v) => '$' + Math.abs(+v || 0).toFixed(0);

// Mensajes en lenguaje simple, con el tono de TDL Command: claros y tranquilos, sin regaños.
// Los de riesgo real (sin stop, tamaño, margen) dicen el dato y el paso, sin rodeos.
const pxs = (v) => (+v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 1000 ? 1 : 4 });
const M = {
  noPlan: (l, acc, fam, side, hm) => l === 'en'
    ? { title: `${fam}: a trade without a ticket`, body: `${acc}: ${side} at ${hm}. Check that your stop is in, and jot down in TDL Command why you entered.` }
    : { title: `${fam}: un trade sin ficha`, body: `${acc}: ${side === 'long' ? 'compra' : 'venta'} a las ${hm}. Revisa que tu stop esté puesto y anota en TDL Command por qué entraste.` },
  revenge: (l, acc, fam, mins) => l === 'en'
    ? { title: `${fam}: you entered during your break`, body: `${acc}: ${mins} min after a loss. Breathe, protect the trade with your stop, and take the rest of your break.` }
    : { title: `${fam}: entraste durante tu pausa`, body: `${acc}: ${mins} min después de una pérdida. Respira, protege el trade con tu stop y tómate el resto de la pausa.` },
  trailBe: (l, acc, fam, rec) => l === 'en'
    ? { title: `${fam}: +1R in your favor`, body: `${acc}: move your stop to your entry${rec ? ` (${pxs(rec)})` : ''}. From here this trade can no longer cost you.` }
    : { title: `${fam}: +1R a tu favor`, body: `${acc}: sube tu stop a tu entrada${rec ? ` (${pxs(rec)})` : ''}. Desde aquí este trade ya no te puede costar.` },
  trailMove: (l, acc, fam, r, rec) => l === 'en'
    ? { title: `${fam}: +${r}R, your stop follows`, body: `${acc}: leave your stop 1R behind the best price${rec ? `, at ${pxs(rec)}` : ''}. It only moves in your favor.` }
    : { title: `${fam}: +${r}R, tu stop lo sigue`, body: `${acc}: deja tu stop 1R detrás del mejor precio${rec ? `, en ${pxs(rec)}` : ''}. Solo se mueve a tu favor.` },
  noStop: (l, acc, fam, room) => l === 'en'
    ? { title: `${fam}: your trade has no stop`, body: `${acc}: place your stop now so the account is protected.${room != null ? ` There is ${$(room)} left before the account limit.` : ''}` }
    : { title: `${fam}: tu trade no tiene stop`, body: `${acc}: pon tu stop ahora para proteger la cuenta.${room != null ? ` Quedan ${$(room)} antes del límite de la cuenta.` : ''}` },
  loss: (l, acc, fam, pnl, until) => l === 'en'
    ? { title: `Break until ${until}`, body: `${acc} · ${fam} closed ${$(pnl)} down. Step away from the screen for a bit; the next trade can wait.` }
    : { title: `Pausa hasta las ${until}`, body: `${acc} · ${fam} cerró ${$(pnl)} abajo. Aléjate un rato de la pantalla; el siguiente trade puede esperar.` },
  low: (l, acc, kind, room) => l === 'en'
    ? { title: `${acc}: ${$(room)} of room left`, body: kind === 'daily' ? 'You are close to the daily limit. You have done enough for today.' : 'You are close to the account limit. If you trade, go very small, or call it a day.' }
    : { title: `${acc}: quedan ${$(room)} de margen`, body: kind === 'daily' ? 'Estás cerca del límite del día. Por hoy ya hiciste suficiente.' : 'Estás cerca del límite de la cuenta. Si operas, que sea muy pequeño, o deja el día aquí.' },
  bigSize: (l, acc, fam, x, move) => l === 'en'
    ? { title: `${fam}: position ${x}x your account`, body: `${acc}: ${move != null ? `a ${move}% move against you reaches the account limit. ` : ''}Reduce it to your size.` }
    : { title: `${fam}: posición de ${x} veces tu cuenta`, body: `${acc}: ${move != null ? `un movimiento de ${move}% en contra llega al límite de la cuenta. ` : ''}Bájala a tu tamaño.` },
  fees: (l, total, cap) => l === 'en'
    ? { title: `${$(total)} in fees today`, body: `That is past your ${$(cap)} limit. Each extra trade starts behind, so today is a good day to stop.` }
    : { title: `Hoy van ${$(total)} en comisiones`, body: `Pasaste tu límite de ${$(cap)}. Cada trade extra empieza abajo, así que hoy es buen día para parar.` },
  inactive: (l, acc, days) => l === 'en'
    ? { title: `${acc}: ${days <= 0 ? 'inactivity limit today' : `${days} day(s) before inactivity`}`, body: 'MyFundedPerps closes accounts that go too long without trading. To keep it, one small trade with a plan is enough.' }
    : { title: `${acc}: ${days <= 0 ? 'hoy vence por inactividad' : `${days} día(s) para la regla de inactividad`}`, body: 'MyFundedPerps cierra las cuentas que pasan mucho tiempo sin operar. Para conservarla basta un trade pequeño y con plan.' },
  lost: (l, acc, h) => l === 'en'
    ? { title: `${acc} closed`, body: `Take a ${h} h break before trading again. When you are ready, write in TDL Command what happened.` }
    : { title: `Se cerró ${acc}`, body: `Tómate una pausa de ${h} h antes de volver a operar. Cuando estés listo, anota en TDL Command qué pasó.` },
  afterLost: (l, acc, fam, h) => l === 'en'
    ? { title: `${fam}: your ${h} h break is still on`, body: `${acc}: you lost an account a little while ago. Protect this trade with your stop and give yourself the rest of the break.` }
    : { title: `${fam}: tu pausa de ${h} h sigue en pie`, body: `${acc}: hace poco se cerró una cuenta. Protege este trade con tu stop y date el resto de la pausa.` },
  // huella de riesgo: un solo aviso que junta lo que pesa en este trade
  huella: (l, acc, fam, score, why) => l === 'en'
    ? { title: `${fam}: risk footprint ${score}/100`, body: `${acc}: this trade looks like the ones that have cost you (${why.en.join(', ')}). Check your stop and your plan.` }
    : { title: `${fam}: huella de riesgo ${score}/100`, body: `${acc}: este trade se parece a los que te han costado (${why.es.join(', ')}). Revisa tu stop y tu plan.` },
  week: (l, w) => l === 'en'
    ? { title: `Your week: ${w.net < 0 ? '-' : '+'}${$(w.net)} after fees`, body: `${w.n} trades · fees ${$(w.fees)} · ${w.noPlan} without a ticket · ${w.big} too big · ${w.lost} account(s) closed. One goal for next week: ${w.goal.en}.` }
    : { title: `Tu semana: ${w.net < 0 ? '-' : '+'}${$(w.net)} después de comisiones`, body: `${w.n} trades · comisiones ${$(w.fees)} · ${w.noPlan} sin ficha · ${w.big} muy grandes · ${w.lost} cuenta(s) cerrada(s). Una meta para la próxima semana: ${w.goal.es}.` },
  test: (l) => l === 'en'
    ? { title: 'TDL Command: test alert', body: 'If you can read this, alerts reach your phone.' }
    : { title: 'TDL Command: aviso de prueba', body: 'Si lees esto, los avisos llegan a tu teléfono.' },
  newsSoon: (l, title, hm, mins) => l === 'en'
    ? { title: `High-impact news in ${mins} min`, body: `${title} at ${hm}. The gate closes 10 min before and after; a good moment to protect what is open.` }
    : { title: `Noticia fuerte en ${mins} min`, body: `${title} a las ${hm}. La puerta se cierra 10 min antes y después; buen momento para proteger lo que tengas abierto.` },
  ritual: (l, hm) => l === 'en'
    ? { title: 'Time for your night ritual', body: `It is ${hm}. Close the platform, write one line about your day and leave the phone away from the bed.` }
    : { title: 'Es hora de tu ritual de noche', body: `Son las ${hm}. Cierra la plataforma, escribe una línea de tu día y deja el teléfono lejos de la cama.` },
  windowEnd: (l, open) => l === 'en'
    ? { title: 'Your trading hours are over', body: open ? 'You still have an open trade: manage it with your plan, then close the platform.' : 'Close the platform. Your trades are waiting in the TDL Command journal.' }
    : { title: 'Terminó tu horario de trading', body: open ? 'Todavía tienes un trade abierto: manéjalo con tu plan y luego cierra la plataforma.' : 'Cierra la plataforma. Tus trades te esperan en el journal de TDL Command.' }
};

// Trader OS (Fase 3): los nudges de conducta tambien entran al stream del cerebro
// (store Blobs 'tos', events:<dia>), para que el Coach los vea en vivo y la review
// los lea. Dedup por tag/dia para no spamear (el aviso ya se dedup por estado).
const TOS_COACH_EV = { huella: 'RISK_FOOTPRINT', rev: 'REVENGE', nostop: 'NO_STOP', noplan: 'NO_PLAN', size: 'OVERSIZE', loss: 'LOSS', afterlost: 'AFTER_LOST', lost: 'LOST_ACCOUNT' };
async function tosNudge(tag, msg) {
  const ev = TOS_COACH_EV[String(tag || '').split('-')[0]];
  if (!ev) return;
  const day = new Date().toISOString().slice(0, 10);
  const key = `events:${day}`;
  const store = getStore('tos');
  let logArr = [];
  try { logArr = (await store.get(key, { type: 'json' })) || []; } catch { logArr = []; }
  if (logArr.some((e) => e.tag === tag)) return;   // un nudge por tag y dia
  logArr.push({ t: Date.now(), src: 'coach', sym: null, event: ev, kind: 'NUDGE', tag,
    text: (msg && (msg.title || msg.body)) || ev, receivedAt: new Date().toISOString() });
  if (logArr.length > 2000) logArr = logArr.slice(-2000);
  await store.setJSON(key, logArr);
}

// Solo lo que sirve de cada regla de MFP: id, nombre, parametros y lo que traiga de avance.
// Sin texto largo, para no inflar el snapshot.
export function slimRules(list) {
  if (!Array.isArray(list)) return [];
  const scal = (v) => (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 60));
  const pick = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => scal(v)).slice(0, 12)) : undefined);
  return list.slice(0, 20).map((r) => ({
    id: String(r && r.id || '').slice(0, 60),
    name: typeof (r && (r.name || r.title)) === 'string' ? String(r.name || r.title).slice(0, 80) : null,
    parameters: pick(r && r.parameters) || null,
    status: pick(r && (r.status && typeof r.status === 'object' ? r.status : r.progress)) || (typeof (r && r.status) === 'string' ? { state: r.status } : null),
    ...Object.fromEntries(Object.entries(r || {}).filter(([k, v]) => !['id', 'name', 'title', 'parameters', 'status', 'progress', 'description'].includes(k) && scal(v)).slice(0, 8))
  })).filter((r) => r.id);
}

export async function notify(msg, tag) {
  const subs = await listSubs();
  // tocar el aviso abre TDL Command
  for (const s of subs) await sendTo(s, { ...msg, tag, url: '/command/' });
  try { await tosNudge(tag, msg); } catch { /* el evento al bus nunca rompe el aviso */ }
}

const shortName = (a) => (a.name || '').replace(/ Challenge$/, '') + ' · ' + (a.account_number || a.id);

// Cadencia contra el limite de MFP (120 GET por hora por key, desde 2026-12-10). Antes: todo, cada minuto
// (~1000 GET/h con 5 cuentas). Ahora el cron sigue cada minuto, pero solo pide a MFP cuando toca:
//   · BARRIDO (lista de cuentas + abiertas de cada cuenta activa): cada SWEEP_IN_WINDOW min dentro de tu
//     horario, cada SWEEP_IDLE fuera; si ya hay algo abierto, cada SWEEP_HOT (las cuentas con posicion
//     se vigilan aparte).
//   · CUENTA CALIENTE (la que tiene posicion abierta): cuenta + abiertas + ordenes cada HOT_MIN min.
//   · politica / inactividad: cada POLICY_MIN por cuenta. Riesgo de cuentas sin posicion: cada RISK_IDLE_MIN.
// Si la hora ya va por encima del 70 % del presupuesto, todos los intervalos se doblan. El resto del
// presupuesto (25/h) queda para el Coach, la importacion de Mi Mesa y el journal.
const SWEEP_IN_WINDOW = 6, SWEEP_IDLE = 15, SWEEP_HOT = 12, HOT_MIN = 4, POLICY_MIN = 180, RISK_IDLE_MIN = 60;
const LIVE_RESERVE = 25;

const inWindow = (cfg, nowMs) => {
  const c = chicago(nowMs);
  return (cfg.windows || []).some((w) => {
    const m = String(w).match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (!m) return false;
    const a = +m[1] * 60 + +m[2] - 15, b = +m[3] * 60 + +m[4];   // 15 min antes de abrir ya cuenta
    return a <= b ? c.min >= a && c.min <= b : c.min >= a || c.min <= b;
  });
};

export async function runLive(nowMs = Date.now()) {
  if (!hasKey()) return { skipped: 'sin MFP_API_KEY' };
  useBudget('live', { reserve: LIVE_RESERVE });
  const store = getStore('live');
  const cfg = (await store.get('config', { type: 'json' }).catch(() => null)) || {};
  const lang = cfg.lang === 'en' ? 'en' : 'es';
  const plans = ((await store.get('plans', { type: 'json' }).catch(() => null)) || {}).plans || [];
  const cooldown = (+cfg.cooldownMin || 15) * 60e3;
  const matchWin = (+cfg.matchWindowMin || 20) * 60e3;
  const riskPerTrade = +cfg.riskPerTrade || 200;
  const maxSizeX = +cfg.maxSizeX || 0;
  const feeDayCap = +cfg.feeDayCap || 0;
  const lostPause = (+cfg.lostPauseH || 0) * 3600e3;
  const fundedMaxX = +cfg.fundedMaxSizeX || 0;
  const st = (await store.get('state', { type: 'json' }).catch(() => null)) || { positions: {}, lastLoss: {}, lowWarned: {}, firstRun: true };
  const stops = (await store.get('stops', { type: 'json' }).catch(() => null)) || {};
  const prevSnap = (await store.get('snapshot', { type: 'json' }).catch(() => null)) || null;
  const log = [];
  const bcfg = await brakeConfig(st, nowMs);   // freno anti-tilt en sombra (_brake.mjs)
  const brakeLog = async (ev) => { try { if (await brakeShadow(ev, nowMs)) log.push('freno sombra ' + ev.rule + ' ' + (ev.name || '')); } catch (e) { log.push('freno: ' + e.message); } };
  // el dia de MFP (limite diario y comisiones del dia) cambia a medianoche de Nueva York
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  if (!st.week) st.week = { n: 0, net: 0, fees: 0, noPlan: 0, big: 0, revenge: 0, noStop: 0, lost: 0 };
  if (!st.acctStatus) st.acctStatus = {};
  if (!st.riskAt) st.riskAt = {};

  // ---- ¿que toca pedir a MFP en esta corrida? ----
  let bud = null;
  try { bud = await budgetStatus(nowMs); } catch (e) { bud = null; }
  const stretch = bud && bud.used >= bud.cap * 0.7 ? 2 : 1;
  const hotIds = [...new Set(Object.values(st.positions || {}).map((k) => k.acct))];
  const sweepEvery = (hotIds.length ? SWEEP_HOT : inWindow(cfg, nowMs) ? SWEEP_IN_WINDOW : SWEEP_IDLE) * 60e3 * stretch;
  const sweepDue = !prevSnap || st.firstRun || nowMs - (st.lastSweepAt || 0) >= sweepEvery - 20e3;
  // cada cuenta caliente cuesta 3 GET; con varias abiertas a la vez se espacia para no pasar de ~45 GET/h en esto
  const hotEvery = Math.max(HOT_MIN, Math.ceil(hotIds.length * 3 * 60 / 45)) * 60e3 * stretch;
  const hotDue = !sweepDue && hotIds.length > 0 && nowMs - (st.lastHotAt || 0) >= hotEvery - 20e3;

  const risk = { ...((prevSnap && prevSnap.risk) || {}) };
  const open = { ...((prevSnap && prevSnap.open) || {}) };
  const inactivity = { ...((prevSnap && prevSnap.inactivity) || {}) };
  // reglas de cada cuenta tal como las da MFP (consistencia, limites...), para el guardian
  const rulesBy = { ...((prevSnap && prevSnap.rules) || {}) };
  const seenPos = new Set();
  const polled = new Set();   // cuentas cuyas posiciones se pidieron en esta corrida
  const openAll = [];
  const policyById = {};
  // cuentas para el snapshot: las del barrido, o las previas con lo nuevo de las cuentas calientes
  let accounts = null;
  let mode = 'espera';

  if (sweepDue || hotDue) {
    let targets = [];   // [{ a, needDetail }]
    if (sweepDue) {
      mode = 'barrido';
      try { accounts = await listAccounts(); }
      catch (e) { log.push('lista de cuentas: ' + e.message); accounts = null; }
      if (accounts) {
        st.lastSweepAt = nowMs;
        for (const a of accounts) {
          const prev = st.acctStatus[a.id];
          if (prev === 'active' && a.status === 'failed') {
            st.lostAt = nowMs; st.week.lost++;
            if (!st.firstRun) { await notify(M.lost(lang, shortName(a), +cfg.lostPauseH || 0), 'lost-' + a.id); log.push(shortName(a) + ' perdida de cuenta'); }
          }
          st.acctStatus[a.id] = a.status;
          if (a.status !== 'active') { delete open[a.id]; delete risk[a.id]; }
        }
        targets = accounts.filter((a) => a.status === 'active').map((a) => ({ a }));
      }
    } else {
      mode = 'caliente';
      st.lastHotAt = nowMs;
      for (const id of hotIds) {
        try {
          const d = await getAccount(id);
          const prev = st.acctStatus[id];
          if (prev === 'active' && d.status === 'failed') {
            st.lostAt = nowMs; st.week.lost++;
            if (!st.firstRun) { await notify(M.lost(lang, shortName(d), +cfg.lostPauseH || 0), 'lost-' + id); log.push(shortName(d) + ' perdida de cuenta'); }
          }
          st.acctStatus[id] = d.status;
          (st.hotAcct ||= {})[id] = d;
          if (d.status === 'active') targets.push({ a: d, detail: d });
          else { polled.add(id); delete open[id]; }
        } catch (e) { log.push(id + ': ' + e.message); }
      }
    }

    for (const t of targets) {
      const a = t.a;
      const name = shortName(a);
      let pos;
      try { pos = await openPositions(a.id); } catch (e) { log.push(a.account_number + ': ' + e.message); continue; }
      polled.add(a.id);
      let orders = [];
      let detail = t.detail || null;
      const wasHot = hotIds.includes(a.id);
      try {
        if (pos.length) orders = await workingOrders(a.id);
        // riesgo: el de la lista si lo trae; si no, se pide cuando hay posicion o cada RISK_IDLE_MIN
        if (!detail && a.risk) detail = a;
        if (!detail && (pos.length || wasHot || nowMs - (st.riskAt[a.id] || 0) >= RISK_IDLE_MIN * 60e3)) detail = await getAccount(a.id);
      } catch (e) { log.push(a.account_number + ' detalle: ' + e.message); }
      if (detail) { risk[a.id] = detail.risk || null; st.riskAt[a.id] = nowMs; }

      // inactividad: dias de la regla de la firma desde tu ultima operacion (cambia lento: cada POLICY_MIN)
      try {
        st.polCache ||= {};
        let cp = st.polCache[a.id];
        if (!cp || (nowMs - cp.at) > POLICY_MIN * 60e3) {
          const [pol0, lastAt0] = await Promise.all([tradingPolicy(a.id), lastClosedAt(a.id)]);
          cp = st.polCache[a.id] = { pol: pol0, lastAt: lastAt0, at: nowMs };
        }
        const pol = cp.pol, lastAt = cp.lastAt;
        policyById[a.id] = pol;
        rulesBy[a.id] = slimRules(pol.account_rules);
        const rule = (pol.account_rules || []).find((x) => x.id === (a.stage === 'funded' ? 'funded-inactivity' : 'evaluation-inactivity'));
        const limitDays = rule?.parameters?.days || null;
        const last = Math.max(lastAt || 0, ...pos.map((p) => p.opened_at || 0), a.created_at || 0);
        if (limitDays) {
          const left = Math.floor((last + limitDays * 86400e3 - nowMs) / 86400e3);
          inactivity[a.id] = { limitDays, lastAt: last, daysLeft: left, payoutPending: !!pol.payout_pending };
          const key = `${a.id}:inact:${today}`;
          if (!pos.length && left <= 2 && !st.lowWarned[key]) {
            st.lowWarned[key] = true;
            if (!st.firstRun) { await notify(M.inactive(lang, name, left), 'inact-' + a.id); log.push(name + ' inactividad ' + left); }
          }
        }
      } catch (e) { log.push(a.account_number + ' politica: ' + e.message); }
      open[a.id] = pos.map((p) => ({ id: p.id, symbol: p.symbol, side: p.side, size: p.size, entry: p.entry_price, openedAt: p.opened_at, stop: hasStop(p, orders), stopPx: stopPriceOf(p, orders), acctName: name }));

      openAll.push(...pos);
      for (const p of pos) {
        seenPos.add(p.id);
        const fam = familyOf(p.symbol);
        const stopNow = hasStop(p, orders);
        if (stopNow) stops[p.id] = true;
        let k = st.positions[p.id];
        if (!k) {
          k = st.positions[p.id] = { acct: a.id, name, fam, side: p.side, openedAt: p.opened_at, stopWarned: false };
          const prevOpenAt = st.lastOpenAt || 0;
          st.lastOpenAt = Math.max(prevOpenAt, +p.opened_at || 0);
          // posicion nueva: ¿habia plan? ¿es revancha? (con la cadencia nueva se puede ver hasta un barrido tarde)
          if (!st.firstRun && nowMs - p.opened_at < 30 * 60e3) {
            const sinceLoss = st.lastLoss[a.id] ? p.opened_at - st.lastLoss[a.id] : Infinity;
            // huella de riesgo, con los mismos factores y pesos que la tarjeta de la web
            const hf = [];
            const hfTxt = { lost: ['perdiste una cuenta hoy', 'you lost an account today'], loss: ['perdiste hace menos de 30 min', 'you lost less than 30 min ago'], asia: ['sesión de Asia o de noche', 'Asia or night session'], fast: ['otro trade hace menos de 10 min', 'another trade less than 10 min ago'], noplan: ['sin ficha', 'no ticket'] };
            if (st.lostAt && chicago(st.lostAt).date === chicago(p.opened_at).date) hf.push(['lost', 30]);
            if (sinceLoss >= 0 && sinceLoss < 30 * 60e3) hf.push(['loss', 20]);
            const cm = chicago(p.opened_at).min;
            if (cm >= 17 * 60 || cm < 2 * 60) hf.push(['asia', 15]);
            if (prevOpenAt && p.opened_at - prevOpenAt >= 0 && p.opened_at - prevOpenAt < 10 * 60e3) hf.push(['fast', 10]);
            const plan = plans.find((x) => x.fam === fam && x.side === p.side && x.status !== 'cancelada' && (!x.acct || x.acct === a.id || x.acct === a.account_number) &&
              p.opened_at >= x.ts - 3 * 60e3 && p.opened_at <= x.ts + matchWin);
            if (!plan) hf.push(['noplan', 10]);
            const hScore = Math.min(100, hf.reduce((t, x) => t + x[1], 0));
            // con huella alta llega un solo aviso que junta los motivos, en lugar de uno por motivo
            const together = hScore >= 50;
            if (together) { await notify(M.huella(lang, name, fam, hScore, { es: hf.map((x) => hfTxt[x[0]][0]), en: hf.map((x) => hfTxt[x[0]][1]) }), 'huella-' + p.id); log.push(name + ' huella ' + hScore); }
            if (sinceLoss >= 0 && sinceLoss < cooldown) { st.week.revenge++; if (!together) await notify(M.revenge(lang, name, fam, Math.round(sinceLoss / 60e3)), 'rev-' + p.id); log.push(name + ' revancha'); }
            if (sinceLoss >= 0 && sinceLoss < bcfg.pauseMin * 60e3) await brakeLog({ rule: 'R1', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `${Math.round(sinceLoss / 1000)} s tras la perdida (pausa ${bcfg.pauseMin} min)` });
            const dn = st.dayNet && st.dayNet[a.id];
            if (dn && dn.date === today && dn.net <= -bcfg.dayStopUsd) await brakeLog({ rule: 'DAY_STOP', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `neto del dia ${dn.net.toFixed(0)} <= -${bcfg.dayStopUsd}` });
            if (lostPause && st.lostAt && p.opened_at - st.lostAt < lostPause && p.opened_at > st.lostAt) { if (!together) await notify(M.afterLost(lang, name, fam, +cfg.lostPauseH), 'afterlost-' + p.id); log.push(name + ' tras perder cuenta'); }
            if (!plan) { st.week.noPlan++; if (!together) await notify(M.noPlan(lang, name, fam, p.side, chicago(p.opened_at).hm), 'noplan-' + p.id); log.push(name + ' sin plan ' + fam); }
            // tamaño: cuanto mueve la posicion contra el tamaño de la cuenta
            const notional = Math.abs((+p.size || 0) * (+p.entry_price || 0));
            const x = a.starting_balance ? notional / a.starting_balance : 0;
            const capX = a.stage === 'funded' && fundedMaxX > 0 ? fundedMaxX : maxSizeX;
            if (capX > 0 && x > capX) {
              st.week.big++;
              const room = (detail && detail.risk)?.max_drawdown_room;
              const move = room != null && notional ? +(room / notional * 100).toFixed(2) : null;
              await notify(M.bigSize(lang, name, fam, x.toFixed(1), move), 'size-' + p.id); log.push(name + ' muy grande ' + x.toFixed(1) + 'x');
              await brakeLog({ rule: 'SIZE', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `${x.toFixed(1)}x la cuenta (tope ${capX}x)` });
            }
          }
        }
        if (!stopNow && !k.brakeNoStop && !st.firstRun && nowMs - p.opened_at > bcfg.noStopSec * 1e3) {
          k.brakeNoStop = true;
          await brakeLog({ rule: 'NO_STOP', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `${Math.round((nowMs - p.opened_at) / 1000)} s sin stop` });
        }
        if (!stopNow && !k.stopWarned && nowMs - p.opened_at > 60e3) {
          k.stopWarned = true;
          st.week.noStop++;
          if (!st.firstRun) { await notify(M.noStop(lang, name, fam, (detail && detail.risk)?.max_drawdown_room ?? risk[a.id]?.max_drawdown_room), 'nostop-' + p.id); log.push(name + ' sin stop ' + fam); }
        }
      }

      // poco margen: avisa una vez por dia y por tipo (solo con riesgo fresco)
      const r = (detail && detail.risk) || {};
      for (const [kind, room] of [['daily', r.daily_loss_room], ['max', r.max_drawdown_room]]) {
        const key = `${a.id}:${kind}:${today}`;
        if (room != null && room < riskPerTrade && !st.lowWarned[key]) {
          st.lowWarned[key] = true;
          if (!st.firstRun) { await notify(M.low(lang, name, kind, room), `low-${kind}-${a.id}`); log.push(name + ' poco margen ' + kind); }
        }
      }
    }

    // posiciones que se cerraron desde la ultima vez (solo de cuentas pedidas en esta corrida): ¿fue perdida?
    const closedIds = Object.keys(st.positions).filter((id) => polled.has(st.positions[id].acct) && !seenPos.has(id));
    const byAcct = {};
    closedIds.forEach((id) => { (byAcct[st.positions[id].acct] = byAcct[st.positions[id].acct] || []).push(id); });
    for (const [acct, ids] of Object.entries(byAcct)) {
      let closed = [];
      try { closed = await closedPositions(acct, { since: nowMs - 6 * 3600e3, maxPages: 1 }); } catch (e) { log.push('cerradas: ' + e.message); continue; }
      for (const id of ids) {
        const k = st.positions[id];
        const c = closed.find((x) => x.id === id);
        if (c) {
          const net = (+c.realized_pnl || 0) - (+c.fees || 0) + (+c.funding || 0);
          if (!st.fees || st.fees.date !== today) st.fees = { date: today, total: 0, warned: false };
          st.fees.total += +c.fees || 0;
          st.week.n++; st.week.net += net; st.week.fees += +c.fees || 0;
          st.dayNet ||= {};
          if (!st.dayNet[acct] || st.dayNet[acct].date !== today) st.dayNet[acct] = { date: today, net: 0 };
          st.dayNet[acct].net += net;
          if (net < 0) {
            st.lastLoss[acct] = c.closed_at;
            if (nowMs - c.closed_at < 30 * 60e3) { await notify(M.loss(lang, k.name, k.fam, net, chicago(c.closed_at + cooldown).hm), 'loss-' + acct); log.push(k.name + ' perdida'); }
          }
        }
        delete st.positions[id];
      }
    }

    if (feeDayCap > 0 && st.fees?.date === today && st.fees.total >= feeDayCap && !st.fees.warned) {
      st.fees.warned = true;
      await notify(M.fees(lang, st.fees.total, feeDayCap), 'fees-' + today); log.push('comisiones ' + st.fees.total.toFixed(0));
    }
  }

  // fin del horario: una vez en el minuto en que termina cada ventana (no pide nada a MFP)
  const c = chicago(nowMs);
  const anyOpen = Object.values(open).some((l) => l.length);
  for (const w of cfg.windows || []) {
    const m = String(w).match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (!m) continue;
    const end = +m[3] * 60 + +m[4];
    const key = `winend:${c.date}:${w}`;
    if (c.min >= end && c.min < end + 2 && !st.lowWarned[key]) {
      st.lowWarned[key] = true;
      await notify(M.windowEnd(lang, anyOpen), 'window-end');
      log.push('fin de horario ' + w);
    }
  }

  // resumen semanal: domingo 16:30-16:31 Chicago
  const dow = new Date(c.date + 'T12:00:00Z').getUTCDay();
  const wkKey = 'week:' + c.date;
  if (dow === 0 && c.min >= 16 * 60 + 30 && c.min < 16 * 60 + 32 && !st.lowWarned[wkKey]) {
    st.lowWarned[wkKey] = true;
    const w = st.week;
    const goals = [
      [w.lost * 3, { es: 'no perder ninguna cuenta (respeta tu pausa)', en: 'lose no account (respect your break)' }],
      [w.big * 2, { es: `ninguna posición de más de ${maxSizeX || 3} veces la cuenta`, en: `no position over ${maxSizeX || 3}x the account` }],
      [w.noPlan, { es: 'cero trades sin plan', en: 'zero trades without a plan' }],
      [w.revenge * 2, { es: 'respetar la pausa después de cada pérdida', en: 'respect the break after each loss' }],
      [feeDayCap && w.fees > feeDayCap * 5 ? 3 : 0, { es: 'menos trades: las comisiones se comen todo', en: 'fewer trades: fees eat everything' }]
    ].sort((a, b) => b[0] - a[0]);
    const goal = goals[0][0] > 0 ? goals[0][1] : { es: 'repetir esta disciplina', en: 'repeat this discipline' };
    if (w.n || w.lost) { await notify(M.week(lang, { ...w, goal }), 'week'); log.push('resumen semanal'); }
    st.lastWeek = { ...w, at: nowMs };
    st.week = { n: 0, net: 0, fees: 0, noPlan: 0, big: 0, revenge: 0, noStop: 0, lost: 0 };
  }

  // avisos del command center que no dependen de MFP: noticia fuerte de USD en 15 min y el ritual de noche
  try {
    const cmd = getStore('command');
    const tdl = await cmd.get('settings', { type: 'json' }).catch(() => null);
    const tl = tdl ? (tdl.lang === 'en' ? 'en' : 'es') : lang;
    const news = await getStore('cc').get('news', { type: 'json' }).catch(() => null);
    st.newsWarned = st.newsWarned || {};
    const evs = [...((news && news.events) || []), ...((news && news.eventsAhead) || [])]
      .filter((e) => e && e.impact === 'high' && e.currency === 'USD' && e.ts - nowMs > 0 && e.ts - nowMs <= 16 * 60e3);
    for (const e of evs) {
      const k = String(e.title).slice(0, 40) + '@' + e.ts;
      if (st.newsWarned[k] || Object.keys(st.newsWarned).some((x) => x.endsWith('@' + e.ts))) continue;
      st.newsWarned[k] = nowMs;
      if (!st.firstRun) { await notify(M.newsSoon(tl, e.title, chicago(e.ts).hm, Math.max(1, Math.round((e.ts - nowMs) / 60e3))), 'news-' + e.ts); log.push('aviso noticia ' + e.title); }
    }
    for (const k of Object.keys(st.newsWarned)) if (nowMs - st.newsWarned[k] > 2 * 86400e3) delete st.newsWarned[k];
    const rh = tdl && /^([01]\d|2[0-3]):[0-5]\d$/.test(tdl.ritualHour || '') ? tdl.ritualHour : null;
    if (rh) {
      const c = chicago(nowMs), due = +rh.slice(0, 2) * 60 + +rh.slice(3);
      if (c.min >= due && c.min - due < 10 && st.ritualDay !== c.date) {
        st.ritualDay = c.date;
        const day = await cmd.get('day:' + c.date, { type: 'json' }).catch(() => null);
        if (!(day && day.ritualAt)) { await notify(M.ritual(tl, rh), 'ritual-' + c.date); log.push('aviso ritual'); }
      }
    }
  } catch (e) { log.push('avisos tdl: ' + e.message); }

  if (mode === 'espera') {
    // sin pedir nada a MFP: solo se guardan las marcas de horario/resumen si cambiaron
    if (log.length) await store.setJSON('state', st);
    return { ok: true, mode, log };
  }

  // limpieza de marcas viejas
  for (const k of Object.keys(st.lowWarned)) if (!k.includes(today)) delete st.lowWarned[k];
  st.firstRun = false;
  // retiros de las fondeadas (la API no los lista: se deducen del saldo); solo en barridos
  if (accounts) {
    try {
      const paid = await trackPayouts(st, accounts, policyById, nowMs);
      for (const p of paid) log.push(`retiro ${p.number} ${p.amount}`);
    } catch (e) { log.push('retiros: ' + e.message); }
  }
  await store.setJSON('state', st);
  await store.setJSON('stops', stops);
  // recorrido del precio de lo que esta abierto (mejor y peor precio, una muestra por corrida)
  if (openAll.length) {
    try {
      const exc = (await store.get('excursion', { type: 'json' }).catch(() => null)) || {};
      const prices = await latestPrices(openAll);
      trackExcursions(exc, openAll, prices, nowMs);
      await store.setJSON('excursion', exc);
      // salida con stop que sigue al precio: donde va el stop ahora y un aviso a +1R y en cada R nuevo
      const trail = (await store.get('trail', { type: 'json' }).catch(() => null)) || {};
      const raw = Object.fromEntries(openAll.map((p) => [p.id, p]));
      for (const list of Object.values(open)) for (const o of list || []) {
        const rp = raw[o.id];
        const px = rp ? prices[rp.provider + '|' + rp.coin] : null;
        // la primera vez que se ve una posicion solo se anota donde va; los avisos empiezan en la vuelta siguiente
        const fresh = !trail[o.id];
        const t = (trail[o.id] ||= { at: nowMs });
        t.at = nowMs;
        const r = trailStep(t, { side: o.side, entry: +o.entry, stopPx: o.stopPx }, px, exc[o.id]);
        if (r.r0 && r.rNow != null) o.trail = { r0: r.r0, rNow: r.rNow, bestR: r.bestR, rec: r.rec, behind: r.behind, px: r.px };
        if (!fresh) for (const ev of r.events) {
          const fam = familyOf(o.symbol);
          await notify(ev.k === 'be' ? M.trailBe(lang, o.acctName, fam, ev.rec) : M.trailMove(lang, o.acctName, fam, ev.bestR, ev.rec), 'trail-' + o.id + '-' + ev.k + (ev.bestR | 0));
          log.push(o.acctName + ' ' + fam + ' salida ' + ev.k + ' ' + (ev.bestR | 0) + 'R');
        }
      }
      for (const id of Object.keys(trail)) if (nowMs - (trail[id].at || 0) > 3 * 86400e3) delete trail[id];
      await store.setJSON('trail', trail);
    } catch (e) { log.push('recorrido: ' + e.message); }
  }
  const snapAcct = (a) => ({ id: a.id, number: a.account_number, name: a.name, stage: a.stage, status: a.status, startingBalance: a.starting_balance, balance: a.balance, createdAt: Math.round(a.created_at) });
  let snapAccounts;
  if (accounts) snapAccounts = accounts.map(snapAcct);
  else {
    const fresh = Object.fromEntries(hotIds.filter((id) => st.hotAcct && st.hotAcct[id]).map((id) => [id, snapAcct(st.hotAcct[id])]));
    snapAccounts = ((prevSnap && prevSnap.accounts) || []).map((a) => fresh[a.id] || a);
  }
  if (st.hotAcct) for (const id of Object.keys(st.hotAcct)) if (!hotIds.includes(id)) delete st.hotAcct[id];
  let budNow = null;
  try { budNow = await budgetStatus(); } catch (e) { budNow = null; }
  await store.setJSON('snapshot', {
    updatedAt: nowMs,
    mode, sweptAt: st.lastSweepAt || null,
    accounts: snapAccounts,
    risk, open, inactivity, rules: rulesBy, payouts: st.payouts || [], week: st.week, lastWeek: st.lastWeek || null, lostAt: st.lostAt || null,
    mfpBudget: budNow
  });
  return { ok: true, mode, active: snapAccounts.filter((a) => a.status === 'active').length, budget: budNow && { used: budNow.used, cap: budNow.cap }, log };
}

// Cache de la importacion de Mi Mesa (limite MFP: 120 GET/h por key). La app pide cerradas y ejecuciones
// cada minuto mientras esta abierta; sin cache eran 10+ GET por minuto. Ahora, por cuenta, se guarda lo pedido
// y solo se vuelve a pedir a MFP si cambio el saldo de la cuenta en el snapshot del vigilante (cerrar un trade
// lo mueve), si la cache tiene mas de 3 h, o si piden mas atras de lo que la cache cubre.
const IMPORT_TTL = 3 * 3600e3;
async function importCache() {
  const store = getStore('live');
  const cache = (await store.get('import-cache', { type: 'json' }).catch(() => null)) || {};
  const snap = (await store.get('snapshot', { type: 'json' }).catch(() => null)) || {};
  const bal = Object.fromEntries((snap.accounts || []).map((a) => [a.id, a.balance]));
  const sig = (id) => (bal[id] != null ? String(bal[id]) : null);
  const now = Date.now();
  const hit = (kind, id, since) => {
    const c = cache[kind + ':' + id];
    return c && c.since <= since && c.sig != null && c.sig === sig(id) && now - c.at < IMPORT_TTL ? c : null;
  };
  const put = (kind, id, since, items) => { cache[kind + ':' + id] = { since, sig: sig(id), at: now, items }; };
  const save = async () => {
    for (const k of Object.keys(cache)) if (now - cache[k].at > 2 * IMPORT_TTL) delete cache[k];
    try { await store.setJSON('import-cache', cache); } catch (e) { /* de mejor esfuerzo */ }
  };
  return { hit, put, save };
}
const after = (list, since, field) => list.filter((x) => (x[field] || 0) > since);
async function cachedFills(ic, id, since, maxPages) {
  const c = ic.hit('fills', id, since);
  if (c) return after(c.items, since, 'settled_at');
  const list = await fillsSince(id, { since, maxPages });
  ic.put('fills', id, since, list);
  return list;
}
async function cachedClosed(ic, id, since, maxPages) {
  const c = ic.hit('closed', id, since);
  if (c) return after(c.items, since, 'closed_at');
  const list = await closedPositions(id, { since, maxPages });
  ic.put('closed', id, since, list);
  return list;
}

// Ejecuciones para el analisis de Mi Mesa (campos minimos)
export async function fillsForImport(acctIds, since) {
  const ic = await importCache();
  const out = [];
  try {
    for (const id of acctIds) {
      const list = await cachedFills(ic, id, since, since ? 3 : 15);
      for (const f of list) out.push({ account_id: f.account_id, symbol: f.symbol, side: f.side, type: f.type, role: f.liquidity_role || null, reduce_only: !!f.reduce_only,
        fee: +f.fee || 0, notional: +f.notional || 0, size: +f.size || 0, fill_price: +f.fill_price || 0, expected_price: f.expected_price != null ? +f.expected_price : null, at: f.settled_at });
    }
  } finally { await ic.save(); }
  return out;
}

// Posiciones cerradas para importar en Mi Mesa (con la marca de stop si el vigilante la vio)
export async function closedForImport(acctIds, since) {
  const store = getStore('live');
  const stops = (await store.get('stops', { type: 'json' }).catch(() => null)) || {};
  const exc = (await store.get('excursion', { type: 'json' }).catch(() => null)) || {};
  const ic = await importCache();
  const out = [];
  try {
    for (const id of acctIds) {
      const list = await cachedClosed(ic, id, since, since ? 3 : 20);
      // stop y objetivo de cada posicion, sacados de sus ejecuciones:
      //   entrada con stop/objetivo pegado (attached_*), o el stop/objetivo que la cerro (trigger_price)
      let fills = [];
      if (list.length) {
        try { fills = await cachedFills(ic, id, since ? since - 86400e3 : 0, since ? 4 : 25); } catch (e) { fills = []; }
      }
      const bySym = {};
      fills.forEach((f) => (bySym[f.symbol] = bySym[f.symbol] || []).push(f));
      for (const p of list) {
        const F = (bySym[p.symbol] || []).filter((f) => f.settled_at >= p.opened_at - 1000 && f.settled_at <= (p.closed_at || p.opened_at) + 1000);
        const entryF = F.filter((f) => !f.reduce_only);
        const exitF = F.filter((f) => f.reduce_only);
        const sl = entryF.map((f) => +f.attached_stop_loss_price).find((v) => v > 0) || exitF.filter((f) => /^stop/.test(f.type || '') || f.bracket_role === 'stop_loss').map((f) => +f.trigger_price).find((v) => v > 0) || null;
        const tp = entryF.map((f) => +f.attached_take_profit_price).find((v) => v > 0) || exitF.filter((f) => /^take/.test(f.type || '') || f.bracket_role === 'take_profit').map((f) => +f.trigger_price).find((v) => v > 0) || null;
        const market = entryF.some((f) => f.type === 'market') ? 'market' : entryF.some((f) => f.type === 'limit') ? 'limit' : null;
        out.push({ ...p, had_stop: stops[p.id] || sl || p.close_reason === 'stop_loss' ? true : undefined, stop_price: sl, tp_price: tp, entry_type: market, ...(excursionOf(p, exc[p.id]) || {}) });
      }
    }
  } finally { await ic.save(); }
  return out;
}
