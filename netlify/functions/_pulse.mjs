// TDL Command · lectura del mercado con las velas de 5 min del propio TDL Feed (TradingView).
// Las filas vienen de Blobs 'tos' (tvbar:<dia UTC>:<SYM>, campos en TVBAR_FIELDS), asi que no
// gasta creditos de Claude ni depende de Yahoo. Funciones puras para poder probarlas.
//
//   biasRows(rows, trend)  -> sesgo de cada vela: votos de VWAP, nube (EMA 20/50), apertura del dia,
//                             PDH/PDL, estructura, 4 horas y diario. Puntaje de -7 a +7.
//   timeline(rows)         -> como va el dia: rangos de Asia, Londres y la primera hora de NY,
//                             barridas y rupturas de niveles, maximo y minimo del dia, cruces del VWAP.
import { TVBAR_FIELDS } from './_tvbars.mjs';

const IX = Object.fromEntries(TVBAR_FIELDS.map((f, i) => [f, i]));
const g = (r, f) => (r && r[IX[f]] != null && Number.isFinite(+r[IX[f]]) ? +r[IX[f]] : null);

// minutos del dia en Chicago y el inicio de la sesion de futuros (17:00 CT del dia anterior)
function chi(ms) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}
export function sessionStart(nowMs) {
  // la sesion empieza a las 17:00 de Chicago; antes de esa hora sigue la que abrio ayer
  const c = chi(nowMs);
  const back = c.min >= 17 * 60 ? c.min - 17 * 60 : c.min + 7 * 60;
  return nowMs - back * 60e3 - (nowMs % 60e3);
}

export function voteOf(rows, i, trend) {
  const r = rows[i], c = g(r, 'c');
  const v = {};
  if (c == null) return null;
  const vw = g(r, 'vwap');
  if (vw != null) v.vwap = c > vw ? 1 : c < vw ? -1 : 0;
  const e20 = g(r, 'ema20'), e50 = g(r, 'ema50');
  if (e20 != null && e50 != null) v.cloud = e20 > e50 && c > e20 ? 1 : e20 < e50 && c < e20 ? -1 : 0;
  const o = g(r, 'do');
  if (o != null) v.open = c > o ? 1 : c < o ? -1 : 0;
  const pdh = g(r, 'pdh'), pdl = g(r, 'pdl');
  if (pdh != null && pdl != null) v.pd = c > pdh ? 1 : c < pdl ? -1 : 0;
  if (i >= 5) {
    const hs = rows.slice(i - 5, i + 1).map((x) => g(x, 'h')), ls = rows.slice(i - 5, i + 1).map((x) => g(x, 'l'));
    if (hs.every((x) => x != null) && ls.every((x) => x != null)) {
      const h1 = Math.max(...hs.slice(3)), h0 = Math.max(...hs.slice(0, 3)), l1 = Math.min(...ls.slice(3)), l0 = Math.min(...ls.slice(0, 3));
      v.struct = h1 > h0 && l1 > l0 ? 1 : h1 < h0 && l1 < l0 ? -1 : 0;
    }
  }
  if (trend) {
    const s = (x) => (x == null || !Number.isFinite(+x) || +x === 0 ? null : +x > 0 ? 1 : -1);
    if (s(trend.h4) != null) v.h4 = s(trend.h4);
    if (s(trend.d) != null) v.d = s(trend.d);
  }
  const score = Object.values(v).reduce((a, x) => a + x, 0);
  return { t: r[0], c, score, dir: score >= 2 ? 'LONG' : score <= -2 ? 'SHORT' : 'NEUTRAL', votes: v };
}

export function biasRows(rows, trend, n = 12) {
  const ok = (rows || []).filter((r) => g(r, 'c') != null);
  const out = [];
  for (let i = Math.max(0, ok.length - n); i < ok.length; i++) { const x = voteOf(ok, i, trend); if (x) out.push(x); }
  const last = out[out.length - 1] || null;
  return last ? { ...last, strip: out.map((x) => ({ t: x.t, dir: x.dir, score: x.score })) } : null;
}

const HIGHS = ['pdh', 'onh', 'asH', 'loH'];
const LOWS = ['pdl', 'onl', 'asL', 'loL'];
export function timeline(rows, nowMs = Date.now()) {
  const from = sessionStart(nowMs);
  const R = (rows || []).filter((r) => r[0] >= from && g(r, 'c') != null);
  if (!R.length) return null;
  const last = R[R.length - 1];
  const ev = [];
  // rangos de sesion: el indicador los fija cuando cada sesion termina
  const rng = (hk, lk, k) => { const h = g(last, hk), l = g(last, lk); if (h != null && l != null && h > l) ev.push({ k, hi: h, lo: l }); };
  rng('asH', 'asL', 'asia'); rng('loH', 'loL', 'london'); rng('ibh', 'ibl', 'ib');
  // barridas y rupturas: la primera vela que pasa el nivel. Si cierra de vuelta, fue barrida; si cierra del otro lado, ruptura
  for (const [lv, up] of [...HIGHS.map((x) => [x, true]), ...LOWS.map((x) => [x, false])]) {
    for (const r of R) {
      const L = g(r, lv), h = g(r, 'h'), l = g(r, 'l'), c = g(r, 'c');
      if (L == null || h == null || l == null) continue;
      if (up ? h > L : l < L) { ev.push({ k: (up ? c < L : c > L) ? 'sweep' : 'break', lvl: lv, v: L, t: r[0] }); break; }
    }
  }
  let hod = null, lod = null, crosses = 0, side = 0;
  const vwx = [];
  for (const r of R) {
    const h = g(r, 'h'), l = g(r, 'l'), c = g(r, 'c'), vw = g(r, 'vwap');
    if (h != null && (!hod || h > hod.v)) hod = { v: h, t: r[0] };
    if (l != null && (!lod || l < lod.v)) lod = { v: l, t: r[0] };
    if (vw != null) { const s = c > vw ? 1 : c < vw ? -1 : 0; if (s && side && s !== side) { crosses++; vwx.push({ k: 'vwap', up: s > 0, t: r[0] }); } if (s) side = s; }
  }
  // las ultimas 3 veces que cruzo el VWAP y la primera vez que volvio a la apertura del dia (TDO)
  ev.push(...vwx.slice(-3));
  for (const r of R.slice(1)) { const d = g(r, 'do'), h = g(r, 'h'), l = g(r, 'l'); if (d != null && h != null && l != null && l <= d && h >= d) { ev.push({ k: 'do', v: d, t: r[0] }); break; } }
  // lo mas cerca del precio ahora
  const c = g(last, 'c');
  const levels = [...HIGHS, ...LOWS, 'vwap', 'do'].map((k) => [k, g(last, k)]).filter(([, v]) => v != null);
  const near = levels.map(([k, v]) => ({ k, v, d: +(c - v).toFixed(2) })).sort((a, b) => Math.abs(a.d) - Math.abs(b.d))[0] || null;
  return {
    from, at: last[0], last: c,
    events: ev.sort((a, b) => (a.t || 0) - (b.t || 0)),
    hod, lod, vwapCrosses: crosses, near,
    rangePct: g(last, 'atrD') && hod && lod ? Math.round(((hod.v - lod.v) / g(last, 'atrD')) * 100) : null
  };
}
