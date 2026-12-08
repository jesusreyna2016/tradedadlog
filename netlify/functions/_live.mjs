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
import { trackPayouts } from './_payouts.mjs';
import { brakeShadow, brakeConfig } from './_brake.mjs';
import { hasKey, listAccounts, getAccount, openPositions, workingOrders, closedPositions, hasStop, familyOf, tradingPolicy, lastClosedAt, fillsSince, useBudget, budgetStatus } from './_mfp.mjs';

const chicago = (ms) => {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, hm: `${p.hour}:${p.minute}` };
};
const $ = (v) => '$' + Math.abs(+v || 0).toFixed(0);

// Mensajes en lenguaje simple
const M = {
  noPlan: (l, acc, fam, side, hm) => l === 'en'
    ? { title: `${fam}: you entered without a plan`, body: `${acc}: ${side} at ${hm}. Write in Mi Mesa why you entered. Did you place the stop?` }
    : { title: `${fam}: entraste sin plan`, body: `${acc}: ${side === 'long' ? 'compra' : 'venta'} a las ${hm}. Escribe en Mi Mesa por qué entraste. ¿Pusiste el stop?` },
  revenge: (l, acc, fam, mins) => l === 'en'
    ? { title: `${fam}: this looks like revenge`, body: `${acc}: you entered ${mins} min after a loss, before your break ended. Protect it or close it, and step away.` }
    : { title: `${fam}: esto parece revancha`, body: `${acc}: entraste ${mins} min después de perder, antes de que terminara tu pausa. Protégelo o ciérralo, y aléjate.` },
  noStop: (l, acc, fam, room) => l === 'en'
    ? { title: `${fam}: open trade WITHOUT a stop`, body: `${acc}: place your stop now.${room != null ? ` You have ${$(room)} left before losing the account.` : ''}` }
    : { title: `${fam}: trade abierto SIN stop`, body: `${acc}: pon tu stop ya.${room != null ? ` Te quedan ${$(room)} antes de perder la cuenta.` : ''}` },
  loss: (l, acc, fam, pnl, until) => l === 'en'
    ? { title: `Loss of ${$(pnl)}: break until ${until}`, body: `${acc} · ${fam}. Get up from the chair and use the break to review the trade in Mi Mesa.` }
    : { title: `Pérdida de ${$(pnl)}: pausa hasta las ${until}`, body: `${acc} · ${fam}. Levántate de la silla y usa la pausa para revisar el trade en Mi Mesa.` },
  low: (l, acc, kind, room) => l === 'en'
    ? { title: `${acc}: only ${$(room)} left`, body: kind === 'daily' ? 'Your daily loss limit is close. One more loss could end the day for this account.' : 'You are close to losing this account. Trade small or stop.' }
    : { title: `${acc}: solo te quedan ${$(room)}`, body: kind === 'daily' ? 'Estás cerca del límite de pérdida del día. Una pérdida más puede cerrar el día en esta cuenta.' : 'Estás cerca de perder esta cuenta. Opera muy pequeño o detente.' },
  bigSize: (l, acc, fam, x, move) => l === 'en'
    ? { title: `${fam}: position too big (${x}x your account)`, body: `${acc}: ${move != null ? `a ${move}% move against you loses the account. ` : ''}Reduce it now.` }
    : { title: `${fam}: posición demasiado grande (${x} veces tu cuenta)`, body: `${acc}: ${move != null ? `un movimiento de ${move}% en contra y pierdes la cuenta. ` : ''}Redúcela ya.` },
  fees: (l, total, cap) => l === 'en'
    ? { title: `You paid ${$(total)} in fees today`, body: `That is past your ${$(cap)} limit. Every extra trade starts in the red: stop for today.` }
    : { title: `Hoy llevas ${$(total)} en comisiones`, body: `Pasaste tu límite de ${$(cap)}. Cada trade extra empieza perdiendo: para por hoy.` },
  inactive: (l, acc, days) => l === 'en'
    ? { title: `${acc}: ${days <= 0 ? 'inactivity limit today' : `${days} day(s) before inactivity`}`, body: 'MyFundedPerps closes accounts that do not trade for too long. If you want to keep it, place one small trade with a plan.' }
    : { title: `${acc}: ${days <= 0 ? 'hoy vence por inactividad' : `${days} día(s) para perderla por inactividad`}`, body: 'MyFundedPerps cierra las cuentas que pasan mucho tiempo sin operar. Si quieres conservarla, haz un trade pequeño y con plan.' },
  lost: (l, acc, h) => l === 'en'
    ? { title: `You lost ${acc}`, body: `Take a ${h} h break before trading again. Go to Mi Mesa and write what killed it.` }
    : { title: `Perdiste ${acc}`, body: `Toma una pausa de ${h} h antes de volver a operar. Entra a Mi Mesa y escribe qué la mató.` },
  afterLost: (l, acc, fam, h) => l === 'en'
    ? { title: `${fam}: you are trading right after losing an account`, body: `${acc}: your ${h} h break is not over. This is how accounts die one after another. Close it or protect it.` }
    : { title: `${fam}: estás operando justo después de perder una cuenta`, body: `${acc}: tu pausa de ${h} h no ha terminado. Así se pierden las cuentas una tras otra. Ciérralo o protégelo.` },
  week: (l, w) => l === 'en'
    ? { title: `Your week: ${w.net < 0 ? '-' : '+'}${$(w.net)} after fees`, body: `${w.n} trades · fees ${$(w.fees)} · ${w.noPlan} without a plan · ${w.big} too big · ${w.lost} account(s) lost. Next week, only one goal: ${w.goal.en}.` }
    : { title: `Tu semana: ${w.net < 0 ? '-' : '+'}${$(w.net)} después de comisiones`, body: `${w.n} trades · comisiones ${$(w.fees)} · ${w.noPlan} sin plan · ${w.big} muy grandes · ${w.lost} cuenta(s) perdida(s). La próxima semana, una sola meta: ${w.goal.es}.` },
  test: (l) => l === 'en'
    ? { title: 'Mi Mesa: test alert', body: 'If you can read this, alerts reach your phone.' }
    : { title: 'Mi Mesa: aviso de prueba', body: 'Si lees esto, los avisos llegan a tu teléfono.' },
  windowEnd: (l, open) => l === 'en'
    ? { title: 'Your trading hours are over', body: open ? 'You still have an open trade: manage it with your plan and close the platform.' : 'Close the platform and go to the Mi Mesa journal.' }
    : { title: 'Se acabó tu horario de trading', body: open ? 'Todavía tienes un trade abierto: manéjalo con tu plan y cierra la plataforma.' : 'Cierra la plataforma y ve al journal de Mi Mesa.' }
};

// Trader OS (Fase 3): los nudges de conducta tambien entran al stream del cerebro
// (store Blobs 'tos', events:<dia>), para que el Coach los vea en vivo y la review
// los lea. Dedup por tag/dia para no spamear (el aviso ya se dedup por estado).
const TOS_COACH_EV = { rev: 'REVENGE', nostop: 'NO_STOP', noplan: 'NO_PLAN', size: 'OVERSIZE', loss: 'LOSS', afterlost: 'AFTER_LOST', lost: 'LOST_ACCOUNT' };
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

export async function notify(msg, tag) {
  const subs = await listSubs();
  for (const s of subs) await sendTo(s, { ...msg, tag, url: '/#hoy' });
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
      open[a.id] = pos.map((p) => ({ id: p.id, symbol: p.symbol, side: p.side, size: p.size, entry: p.entry_price, openedAt: p.opened_at, stop: hasStop(p, orders) }));

      openAll.push(...pos);
      for (const p of pos) {
        seenPos.add(p.id);
        const fam = familyOf(p.symbol);
        const stopNow = hasStop(p, orders);
        if (stopNow) stops[p.id] = true;
        let k = st.positions[p.id];
        if (!k) {
          k = st.positions[p.id] = { acct: a.id, name, fam, side: p.side, openedAt: p.opened_at, stopWarned: false };
          // posicion nueva: ¿habia plan? ¿es revancha? (con la cadencia nueva se puede ver hasta un barrido tarde)
          if (!st.firstRun && nowMs - p.opened_at < 30 * 60e3) {
            const sinceLoss = st.lastLoss[a.id] ? p.opened_at - st.lastLoss[a.id] : Infinity;
            if (sinceLoss >= 0 && sinceLoss < cooldown) { st.week.revenge++; await notify(M.revenge(lang, name, fam, Math.round(sinceLoss / 60e3)), 'rev-' + p.id); log.push(name + ' revancha'); }
            if (sinceLoss >= 0 && sinceLoss < bcfg.pauseMin * 60e3) await brakeLog({ rule: 'R1', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `${Math.round(sinceLoss / 1000)} s tras la perdida (pausa ${bcfg.pauseMin} min)` });
            const dn = st.dayNet && st.dayNet[a.id];
            if (dn && dn.date === today && dn.net <= -bcfg.dayStopUsd) await brakeLog({ rule: 'DAY_STOP', acct: a.id, name, posId: p.id, fam, side: p.side, size: p.size, detail: `neto del dia ${dn.net.toFixed(0)} <= -${bcfg.dayStopUsd}` });
            if (lostPause && st.lostAt && p.opened_at - st.lostAt < lostPause && p.opened_at > st.lostAt) { await notify(M.afterLost(lang, name, fam, +cfg.lostPauseH), 'afterlost-' + p.id); log.push(name + ' tras perder cuenta'); }
            const plan = plans.find((x) => x.fam === fam && x.side === p.side && x.status !== 'cancelada' && (!x.acct || x.acct === a.id || x.acct === a.account_number) &&
              p.opened_at >= x.ts - 3 * 60e3 && p.opened_at <= x.ts + matchWin);
            if (!plan) { st.week.noPlan++; await notify(M.noPlan(lang, name, fam, p.side, chicago(p.opened_at).hm), 'noplan-' + p.id); log.push(name + ' sin plan ' + fam); }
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
      trackExcursions(exc, openAll, await latestPrices(openAll), nowMs);
      await store.setJSON('excursion', exc);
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
    risk, open, inactivity, payouts: st.payouts || [], week: st.week, lastWeek: st.lastWeek || null, lostAt: st.lostAt || null,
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
