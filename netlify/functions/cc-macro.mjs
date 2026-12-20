// Contexto macro para el Session Analyst: lo que el grafico de cada simbolo no muestra.
//   intermarket -> dolar (DXY), bonos (10Y y futuro ZN), VIX y su curva (9D/3M), BTC como
//                  termometro de riesgo. Cambio del dia, ruptura del rango de ayer, tendencia 5d.
//   reactions   -> como reacciono el mercado a cada dato USD de alto impacto de las ultimas
//                  24 h (NQ/ES/GC/ZN a +15 y +60 min). ForexFactory no trae el "actual",
//                  y la lectura del mercado es lo que importa para operar.
//   cot         -> posicionamiento semanal de los especuladores (CFTC legacy, no comerciales):
//                  neto, cambio semanal y percentil de 3 anos.
//   flows       -> calendario de flujos: OpEx mensual / triple witching, vencimiento VIX,
//                  fin de mes y de trimestre.
//   crypto      -> contexto de ETH/BTC para la rutina crypto-weekend: funding, OI, long/short
//                  (OKX), DVOL (Deribit), gap del CME, ETH/BTC, Fear & Greed, liquidaciones (OKX),
//                  prima de Coinbase, flujos de los ETF spot (DefiLlama) y vencimientos de
//                  opciones de Deribit (OI, put/call, max pain).
// Fuentes publicas sin clave (Yahoo chart API, CFTC Socrata, OKX, Deribit, alternative.me,
// Coinbase Exchange, DefiLlama).
// Cache en Netlify Blobs.
import { getStore } from '@netlify/blobs';
import newsHandler from './cc-news.mjs';

const IM_TTL = 10 * 60 * 1000;
const COT_TTL = 12 * 3600 * 1000;
const UA = { 'user-agent': 'Mozilla/5.0 (TradeDadLog Command Center)', accept: 'application/json' };

const IM = { DXY: 'DX-Y.NYB', US10Y: '^TNX', ZN: 'ZN=F', VIX: '^VIX', VIX9D: '^VIX9D', VIX3M: '^VIX3M', BTC: 'BTC-USD',
  // 2026-12-12: futuro del bono a 2 años (precio: sube = tipos cortos bajan, lo que mueve la Fed),
  // amplitud (RSP igual peso contra SPY, IWM) y semis (SMH). 2YY=F (rendimiento) viene roto en Yahoo.
  ZT: 'ZT=F', SPY: 'SPY', RSP: 'RSP', IWM: 'IWM', SMH: 'SMH' };
// megacaps que mueven el NQ: quien lidera o frena el dia
const LEADERS = { NVDA: 'NVDA', MSFT: 'MSFT', AAPL: 'AAPL', AMZN: 'AMZN', META: 'META', GOOGL: 'GOOGL', AVGO: 'AVGO', TSLA: 'TSLA' };
const REACT = { NQ: 'NQ=F', ES: 'ES=F', GC: 'GC=F', ZN: 'ZN=F' };
const COT_CODES = { NQ: '209742', ES: '13874A', YM: '124603', GC: '088691', CL: '067651' };

const r2 = (x, d = 2) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

async function chart(sym, interval, range){
  const u = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=' + interval + '&range=' + range;
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(4000) });
  if(!r.ok) throw new Error('yahoo ' + sym + ' ' + r.status);
  const res = (await r.json())?.chart?.result?.[0];
  if(!res || !res.timestamp) throw new Error('yahoo ' + sym + ' empty');
  const q = res.indicators.quote[0];
  const bars = res.timestamp.map((t, i) => ({ t: t * 1000, h: q.high[i], l: q.low[i], c: q.close[i] })).filter((b) => b.c != null);
  return { meta: res.meta, bars };
}

async function intermarket(){
  const out = {};
  await Promise.all(Object.entries({ ...IM, ...LEADERS }).map(async ([k, sym]) => {
    try {
      const { meta, bars } = await chart(sym, '1d', '10d');
      const last = meta.regularMarketPrice ?? bars[bars.length - 1].c;
      // la ultima barra diaria es la de hoy si el mercado ya abrio; ayer es la anterior
      const today = new Date(meta.regularMarketTime * 1000).toISOString().slice(0, 10);
      const done = bars.filter((b) => new Date(b.t).toISOString().slice(0, 10) < today);
      const prev = done[done.length - 1];
      const wk = done[done.length - 5];
      out[k] = {
        last: r2(last, 3),
        chgPct: prev ? r2((last / prev.c - 1) * 100) : null,
        prevHigh: prev ? r2(prev.h, 3) : null,
        prevLow: prev ? r2(prev.l, 3) : null,
        brokePrevHigh: prev ? last > prev.h : null,
        brokePrevLow: prev ? last < prev.l : null,
        chg5dPct: wk ? r2((last / wk.c - 1) * 100) : null,
        asOf: new Date(meta.regularMarketTime * 1000).toISOString()
      };
    } catch(e){ out[k] = { error: String(e.message || e) }; }
  }));
  // curva del VIX: 9D > VIX = miedo de corto plazo; VIX > 3M (backwardation) = estres real
  const v = out.VIX?.last, v9 = out.VIX9D?.last, v3 = out.VIX3M?.last;
  out.vixCurve = (v && v3) ? {
    vix9dOverVix: v9 ? r2(v9 / v, 3) : null,
    vixOverVix3m: r2(v / v3, 3),
    state: v / v3 >= 1 ? 'backwardation' : (v9 && v9 / v > 1.05 ? 'short-term-stress' : 'contango')
  } : null;
  // amplitud: el S&P igual peso contra el ponderado. RSP peor que SPY = suben pocas (megacaps)
  const sp = out.SPY?.chgPct, rs = out.RSP?.chgPct;
  out.breadth = (sp != null && rs != null) ? {
    rspMinusSpy: r2(rs - sp), iwmChgPct: out.IWM?.chgPct ?? null,
    state: rs - sp <= -0.4 ? 'narrow' : rs - sp >= 0.4 ? 'broad' : 'normal'
  } : null;
  const L = Object.keys(LEADERS).map((k) => [k, out[k]?.chgPct]).filter((x) => x[1] != null);
  for(const k of Object.keys(LEADERS)) delete out[k];
  out.leaders = L.length ? {
    up: L.filter((x) => x[1] > 0).length, down: L.filter((x) => x[1] < 0).length,
    best: L.sort((a, b) => b[1] - a[1])[0], worst: L[L.length - 1],
    list: Object.fromEntries(L)
  } : null;
  return out;
}

async function reactions(){
  const news = await (await newsHandler()).json().catch(() => null);
  const now = Date.now();
  const evs = ((news && news.events) || []).filter((e) => e.impact === 'high' && e.currency === 'USD' && e.ts <= now - 15 * 60e3 && e.ts >= now - 24 * 3600e3);
  if(!evs.length) return [];
  const series = {};
  await Promise.all(Object.entries(REACT).map(async ([k, sym]) => {
    try { series[k] = (await chart(sym, '5m', '2d')).bars; } catch(e){ series[k] = null; }
  }));
  // un titular que cite el dato con "mejor/peor de lo esperado" da el signo de la sorpresa
  const heads = (news.headlines || []);
  const SURPRISE = /(better|worse|hotter|cooler|softer|stronger|weaker)[- ]than[- ]expected|\b(beat|beats|miss|misses|tops|surges?|plunges?|jumps?|slows?|accelerates?)\b/i;
  return evs.map((e) => {
    const out = { title: e.title, ts: e.ts, forecast: e.forecast, previous: e.previous, moves: {} };
    for(const [k, bars] of Object.entries(series)){
      if(!bars) continue;
      const before = [...bars].reverse().find((b) => b.t < e.ts);
      const at = (m) => [...bars].reverse().find((b) => b.t <= e.ts + m * 60e3);
      const a15 = at(15), a60 = now >= e.ts + 60 * 60e3 ? at(60) : null;
      if(!before || !a15) continue;
      out.moves[k] = {
        pct15: r2((a15.c / before.c - 1) * 100, 3),
        pct60: a60 ? r2((a60.c / before.c - 1) * 100, 3) : null
      };
    }
    // solo palabras que identifican el dato (gdp, pce, payrolls...), no genericas como "price"
    const GENERIC = /^(price|prices|index|change|rate|core|sales|final|flash|advance|prelim|month|level|data|report|employment|claims|annual|weekly)$/;
    const key = e.title.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !GENERIC.test(w));
    const h = heads.find((x) => x.ts >= e.ts - 30 * 60e3 && x.ts <= e.ts + 6 * 3600e3 && SURPRISE.test(x.title) &&
      key.some((w) => new RegExp('\\b' + w + '\\b', 'i').test(x.title)));
    if(h) out.headline = { title: h.title, source: h.source };
    return out;
  });
}

async function cot(){
  const codes = Object.values(COT_CODES).map((c) => "'" + c + "'").join(',');
  const u = 'https://publicreporting.cftc.gov/resource/6dca-aqww.json?$where=' + encodeURIComponent('cftc_contract_market_code in(' + codes + ')') +
    '&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=1000&$select=report_date_as_yyyy_mm_dd,cftc_contract_market_code,noncomm_positions_long_all,noncomm_positions_short_all,open_interest_all';
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(4000) });
  if(!r.ok) throw new Error('cftc ' + r.status);
  const rows = await r.json();
  const out = {};
  for(const [sym, code] of Object.entries(COT_CODES)){
    const s = rows.filter((x) => x.cftc_contract_market_code === code).slice(0, 156)
      .map((x) => ({ date: x.report_date_as_yyyy_mm_dd.slice(0, 10), net: +x.noncomm_positions_long_all - +x.noncomm_positions_short_all, oi: +x.open_interest_all }));
    if(!s.length) continue;
    const cur = s[0], prev = s[1];
    const pct = Math.round(s.filter((x) => x.net <= cur.net).length / s.length * 100);
    out[sym] = {
      date: cur.date,
      net: cur.net,
      netPctOi: r2(cur.net / cur.oi * 100, 1),
      chgWeek: prev ? cur.net - prev.net : null,
      pct3y: pct,
      // extremos de posicionamiento: el especulador lleno de un lado es combustible de giro
      extreme: pct >= 90 ? 'crowded-long' : pct <= 10 ? 'crowded-short' : null
    };
  }
  return out;
}

// --- cripto (ETH es lo que Jesus opera el fin de semana) ---
//   derivatives -> OKX perps: funding actual, open interest y su cambio 24 h, ratio de cuentas long/short
//   dvol        -> Deribit DVOL (volatilidad implicita de ETH a 30 d) y su cambio 24 h
//   cmeGap      -> cierre del futuro CME de ETH del viernes vs spot: el gap del fin de semana es iman
//   ethBtc      -> fuerza relativa ETH contra BTC
//   fearGreed   -> sentimiento (alternative.me), hoy vs ayer
async function getJson(u){
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(4000) });
  if(!r.ok) throw new Error(new URL(u).hostname + ' ' + r.status);
  return r.json();
}

async function okxDeriv(ccy){
  const inst = ccy + '-USDT-SWAP';
  const [fr, oi, oiHist, lsr] = await Promise.all([
    getJson('https://www.okx.com/api/v5/public/funding-rate?instId=' + inst),
    getJson('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=' + inst),
    getJson('https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy=' + ccy + '&period=1H').catch(() => null),
    getJson('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=' + ccy + '&period=1H').catch(() => null)
  ]);
  const f = fr?.data?.[0], o = oi?.data?.[0];
  // open-interest-volume: [ts, oiUsd, volUsd], el mas reciente primero
  const h = oiHist?.data || [];
  const oi24 = h[24] ? +h[24][1] : null, oiNow = h[0] ? +h[0][1] : (o ? +o.oiUsd : null);
  const l = lsr?.data || [];
  const fundPct = f ? +f.fundingRate * 100 : null;
  return {
    fundingPct: r2(fundPct, 4),
    // OKX topa el funding en +0.01 % por 8 h, asi que "alto" es lo normal en mercado alcista y
    // no predice nada (backtest 30 oct: 54 % al alza en 24 h). Negativo (los cortos pagan) si:
    // ETH subio 24 h despues el 66 % de las veces (5/5 en fin de semana, n chico).
    // longs-crowded solo cuando ademas el OI sube fuerte (largos apalancados NUEVOS).
    fundingState: fundPct == null ? null : fundPct < 0 ? 'shorts-crowded'
      : (fundPct >= 0.01 && oiNow && oi24 && (oiNow / oi24 - 1) >= 0.05) ? 'longs-crowded' : 'neutral',
    oiUsd: oiNow ? Math.round(oiNow) : null,
    oiChg24hPct: oiNow && oi24 ? r2((oiNow / oi24 - 1) * 100) : null,
    longShortAccounts: l[0] ? +l[0][1] : null,
    longShortChg24h: l[0] && l[24] ? r2(+l[0][1] - +l[24][1]) : null
  };
}

// fecha CT (YYYY-MM-DD) de un instante
const ctDate = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(t));

// dia de trading del ultimo cierre diario CME (16:00 CT) ya ocurrido; sab/dom = el viernes
function lastCmeClose(now){
  const hourCT = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date(now));
  let d = new Date(ctDate(now) + 'T12:00:00Z');
  if(hourCT < 16) d = new Date(d - 864e5);
  while(d.getUTCDay() === 0 || d.getUTCDay() === 6) d = new Date(d - 864e5);
  return d.toISOString().slice(0, 10);
}

// liquidaciones de los perps de OKX (la API publica solo da las ultimas; se pagina hacia atras
// hasta cubrir 24 h o 12 paginas). side "sell" = se liquido un largo.
const CT_VAL = { ETH: 0.1, BTC: 0.01 };
async function okxLiqs(ccy){
  const now = Date.now(), base = 'https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&state=filled&limit=100&uly=' + ccy + '-USDT';
  const rows = [];
  let after = null;
  for(let page = 0; page < 12; page++){
    const j = await getJson(base + (after ? '&after=' + after : ''));
    const d = j?.data?.[0]?.details || [];
    if(!d.length) break;
    rows.push(...d);
    after = d[d.length - 1].ts;
    if(+after < now - 24 * 3600e3) break;
  }
  const sum = (h) => {
    let longs = 0, shorts = 0;
    for(const x of rows){
      if(+x.ts < now - h * 3600e3) continue;
      const usd = +x.sz * CT_VAL[ccy] * +x.bkPx;
      if(x.side === 'sell') longs += usd; else shorts += usd;
    }
    return { longsUsd: Math.round(longs), shortsUsd: Math.round(shorts) };
  };
  const oldest = rows.length ? +rows[rows.length - 1].ts : now;
  const h24 = sum(24), h4 = sum(4), h1 = sum(1);
  const tot = h24.longsUsd + h24.shortsUsd;
  return {
    windowH: r2((now - oldest) / 3600e3, 1),   // < 24 = la API no dio mas: las cifras de 24 h cubren solo esto
    h1, h4, h24,
    // quien pago: > 0.65 largos liquidados = barrida de largos (suele marcar mínimos locales), < 0.35 = de cortos
    longShare24h: tot ? r2(h24.longsUsd / tot) : null
  };
}

// prima de Coinbase: spot de Coinbase (USD, flujo de EE.UU.) contra OKX (USDT, flujo offshore).
// Positiva y creciente = compra de EE.UU.; negativa = venta de EE.UU. Incluye el desvio del USDT.
async function cbPremium(ccy){
  const [cb, ok] = await Promise.all([
    getJson('https://api.exchange.coinbase.com/products/' + ccy + '-USD/candles?granularity=3600'),
    getJson('https://www.okx.com/api/v5/market/candles?instId=' + ccy + '-USDT&bar=1H&limit=48')
  ]);
  const okMap = new Map((ok?.data || []).map((x) => [Math.floor(+x[0] / 1000), +x[4]]));
  const pts = (cb || []).map((x) => { const o = okMap.get(x[0]); return o ? (x[4] / o - 1) * 100 : null; }).filter((x) => x != null);
  // Coinbase y OKX: el mas reciente primero
  if(!pts.length) return null;
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  return { nowPct: r2(pts[0], 3), avg24hPct: r2(avg(pts.slice(0, 24)), 3), avgPrev24hPct: pts.length > 30 ? r2(avg(pts.slice(24, 48)), 3) : null };
}

// flujos de los ETF spot de EE.UU. (DefiLlama, dia de trading de EE.UU.; llega con un dia de retraso)
async function etfFlows(){
  const rows = await getJson('https://etfs.llama.fi/flows');
  const out = {};
  for(const [key, id] of [['btc', 'bitcoin'], ['eth', 'ethereum']]){
    const s = rows.filter((x) => x.gecko_id === id).sort((a, b) => a.day < b.day ? 1 : -1);
    if(!s.length) continue;
    const m = (x) => Math.round(x.total_flow_usd / 1e6);
    let streak = 0;
    const sg = Math.sign(s[0].total_flow_usd);
    for(const x of s){ if(sg && Math.sign(x.total_flow_usd) === sg) streak++; else break; }
    out[key] = {
      lastDay: s[0].day.slice(0, 10), lastM: m(s[0]),
      sum5dM: s.slice(0, 5).reduce((a, x) => a + m(x), 0),
      streak: sg ? streak * sg : 0           // +3 = tres dias seguidos de entradas, -2 = dos de salidas
    };
  }
  return out;
}

// vencimientos de opciones de Deribit (08:00 UTC): los 2 proximos y el mayor de los 35 dias
const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
async function deribitExpiries(ccy){
  const j = await getJson('https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=' + ccy + '&kind=option');
  const now = Date.now(), by = new Map();
  let und = null;
  for(const x of j?.result || []){
    const m = /^[A-Z]+-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-([CP])$/.exec(x.instrument_name);
    if(!m || !(x.open_interest > 0)) continue;
    const t = Date.UTC(2000 + +m[3], MON[m[2]], +m[1], 8);
    if(t < now) continue;
    und = und || x.underlying_price || x.estimated_delivery_price;
    if(!by.has(t)) by.set(t, []);
    by.get(t).push({ k: +m[4], cp: m[5], oi: x.open_interest });
  }
  const sum = (t) => {
    const L = by.get(t);
    const calls = L.filter((x) => x.cp === 'C').reduce((a, x) => a + x.oi, 0);
    const puts = L.filter((x) => x.cp === 'P').reduce((a, x) => a + x.oi, 0);
    // max pain: precio de vencimiento que deja el menor valor intrinseco total a los compradores
    const ks = [...new Set(L.map((x) => x.k))].sort((a, b) => a - b);
    let best = null, bestV = Infinity;
    for(const S of ks){
      const v = L.reduce((a, x) => a + x.oi * (x.cp === 'C' ? Math.max(S - x.k, 0) : Math.max(x.k - S, 0)), 0);
      if(v < bestV){ bestV = v; best = S; }
    }
    return {
      date: new Date(t).toISOString().slice(0, 10), hoursTo: r2((t - now) / 3600e3, 1),
      oiUsdM: und ? Math.round((calls + puts) * und / 1e6) : null,
      putCall: calls ? r2(puts / calls) : null,
      maxPain: best, maxPainDistPct: und && best ? r2((best / und - 1) * 100) : null
    };
  };
  const ts = [...by.keys()].sort((a, b) => a - b);
  const next = ts.slice(0, 2).map(sum);
  const in35 = ts.filter((t) => t - now <= 35 * 864e5).map(sum).sort((a, b) => (b.oiUsdM || 0) - (a.oiUsdM || 0));
  return { underlying: r2(und), next, biggest35d: in35[0] || null };
}

async function cryptoBlock(){
  const out = {};
  const now = Date.now();
  await Promise.all([
    okxDeriv('ETH').then((d) => { out.ethDeriv = d; }, (e) => { out.ethDeriv = { error: String(e.message || e) }; }),
    okxDeriv('BTC').then((d) => { out.btcDeriv = d; }, (e) => { out.btcDeriv = { error: String(e.message || e) }; }),
    okxLiqs('ETH').then((d) => { out.ethLiq = d; }, (e) => { out.ethLiq = { error: String(e.message || e) }; }),
    okxLiqs('BTC').then((d) => { out.btcLiq = d; }, (e) => { out.btcLiq = { error: String(e.message || e) }; }),
    cbPremium('ETH').then((d) => { out.ethCbPremium = d; }, (e) => { out.ethCbPremium = { error: String(e.message || e) }; }),
    cbPremium('BTC').then((d) => { out.btcCbPremium = d; }, (e) => { out.btcCbPremium = { error: String(e.message || e) }; }),
    etfFlows().then((d) => { out.etfFlows = d; }, (e) => { out.etfFlows = { error: String(e.message || e) }; }),
    deribitExpiries('ETH').then((d) => { out.ethOptions = d; }, (e) => { out.ethOptions = { error: String(e.message || e) }; }),
    deribitExpiries('BTC').then((d) => { out.btcOptions = d; }, (e) => { out.btcOptions = { error: String(e.message || e) }; }),
    getJson('https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=ETH&resolution=3600&start_timestamp=' + (now - 26 * 3600e3) + '&end_timestamp=' + now)
      .then((j) => {
        const d = j?.result?.data || [];
        const last = d[d.length - 1]?.[4], ago = d.find((x) => x[0] >= now - 24 * 3600e3)?.[4];
        out.dvol = { last: r2(last), chg24h: last && ago ? r2(last - ago) : null };
      }, (e) => { out.dvol = { error: String(e.message || e) }; }),
    chart('ETH=F', '1d', '10d').then(({ bars }) => {
      // ultimo cierre diario CME completo por el reloj de Chicago (16:00 CT), no por la fecha UTC:
      // con la fecha UTC, de vie 16:00 a 19:00 CT salia el cierre del jueves
      const closed = lastCmeClose(now);
      // Yahoo fecha la barra diaria a la medianoche del dia de trading (04:00-05:00 UTC)
      const day = (b) => new Date(b.t).toISOString().slice(0, 10);
      const done = bars.filter((b) => day(b) <= closed);
      const b = done[done.length - 1];
      out.cmeGap = b ? { cmeClose: r2(b.c), cmeCloseDate: day(b) } : null;
    }, (e) => { out.cmeGap = { error: String(e.message || e) }; }),
    Promise.all([chart('ETH-USD', '1d', '10d'), chart('ETH-BTC', '1d', '10d')]).then(([eth, eb]) => {
      const spot = eth.meta.regularMarketPrice;
      out.ethSpot = r2(spot);
      const ebNow = eb.meta.regularMarketPrice, eb1 = eb.bars[eb.bars.length - 2]?.c, eb7 = eb.bars[eb.bars.length - 8]?.c;
      out.ethBtc = { last: r2(ebNow, 5), chg24hPct: eb1 ? r2((ebNow / eb1 - 1) * 100) : null, chg7dPct: eb7 ? r2((ebNow / eb7 - 1) * 100) : null };
    }, (e) => { out.ethBtc = { error: String(e.message || e) }; }),
    getJson('https://api.alternative.me/fng/?limit=2').then((j) => {
      const d = j?.data || [];
      out.fearGreed = d[0] ? { value: +d[0].value, label: d[0].value_classification, prev: d[1] ? +d[1].value : null } : null;
    }, (e) => { out.fearGreed = { error: String(e.message || e) }; })
  ]);
  if(out.cmeGap && out.cmeGap.cmeClose && out.ethSpot){
    out.cmeGap.gapPct = r2((out.ethSpot / out.cmeGap.cmeClose - 1) * 100);
  }
  return out;
}

// --- calendario de flujos (calculado, sin fuente externa) ---
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'
]);
const ymd = (d) => d.toISOString().slice(0, 10);
const isBiz = (d) => d.getUTCDay() % 6 !== 0 && !HOLIDAYS.has(ymd(d));
function thirdFriday(y, m){
  const d = new Date(Date.UTC(y, m, 1));
  const first = (5 - d.getUTCDay() + 7) % 7 + 1;
  let f = new Date(Date.UTC(y, m, first + 14));
  while(!isBiz(f)) f = new Date(f.getTime() - 86400e3);   // feriado -> jueves
  return f;
}
function lastBizDay(y, m){
  let d = new Date(Date.UTC(y, m + 1, 0));
  while(!isBiz(d)) d = new Date(d.getTime() - 86400e3);
  return d;
}
function flows(){
  const today = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()) + 'T00:00:00Z');
  const days = (d) => Math.round((d - today) / 86400e3);
  const ev = [];
  for(let k = 0; k < 3; k++){
    const y = today.getUTCFullYear() + Math.floor((today.getUTCMonth() + k) / 12), m = (today.getUTCMonth() + k) % 12;
    const opex = thirdFriday(y, m);
    ev.push({ type: m % 3 === 2 ? 'triple-witching' : 'opex', date: ymd(opex) });
    // VIX vence el miercoles 30 dias antes del 3er viernes del mes siguiente
    const nf = thirdFriday(y + (m === 11 ? 1 : 0), (m + 1) % 12);
    ev.push({ type: 'vix-expiry', date: ymd(new Date(nf.getTime() - 30 * 86400e3)) });
    const me = lastBizDay(y, m);
    ev.push({ type: m % 3 === 2 ? 'quarter-end' : 'month-end', date: ymd(me) });
  }
  return ev.map((e) => ({ ...e, inDays: days(new Date(e.date + 'T00:00:00Z')) }))
    .filter((e) => e.inDays >= 0 && e.inDays <= 35)
    .sort((a, b) => a.inDays - b.inDays);
}

async function cached(store, key, ttl, fn){
  let prev = null;
  if(store){
    try { prev = await store.get(key, { type: 'json' }); } catch(e){ prev = null; }
    if(prev && prev.at && Date.now() - prev.at < ttl) return prev.data;
  }
  try {
    const data = await fn();
    if(store){ try { await store.setJSON(key, { at: Date.now(), data }); } catch(e){} }
    return data;
  } catch(e){
    return prev ? { ...prev.data, stale: true } : { error: String(e.message || e) };
  }
}

export default async () => {
  let store = null;
  try { store = getStore('cc'); } catch(e){ store = null; }
  const [im, react, cotData, cryptoData] = await Promise.all([
    cached(store, 'macro:im', IM_TTL, intermarket),
    cached(store, 'macro:react', IM_TTL, async () => ({ list: await reactions() })),
    cached(store, 'macro:cot', COT_TTL, cot),
    cached(store, 'macro:crypto', IM_TTL, cryptoBlock)
  ]);
  const payload = {
    generatedAt: new Date().toISOString(),
    intermarket: im,
    reactions: (react && react.list) || [],
    cot: cotData,
    crypto: cryptoData,
    flows: flows()
  };
  return new Response(JSON.stringify(payload), {
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
  });
};
