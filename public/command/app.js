// TDL Command · version real (primera parte): landing, inicio con plan, puerta, ficha, journal con MFP y pausa.
// Entrada solo para el dueño: enlace por correo de Supabase (el mismo proyecto del Trading Journal) y
// /api/command comprueba en el servidor que la sesion es del dueño. Nada aqui toca MFP: la key es de solo lectura.
import { T } from './i18n.js';

const SUPA_URL = 'https://zglcmffcvgohdroiqyux.supabase.co';
// anon key publica del proyecto (la misma que usa el Trading Journal en el navegador y _push.mjs)
const SUPA_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpnbGNtZmZjdmdvaGRyb2lxeXV4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY2MzY5NzQsImV4cCI6MjEwMjIxMjk3NH0.py7TSR9BHbZ7oV1gdZiL9zFCMkwP3M-HNcSEWcWtQMs';
const API = '/api/command';
const SKEY = 'tdlc.session';
const TZ = 'America/Chicago';
const GATE_IDS = ['plan', 'zones', 'confirm', 'risk', 'state'];
const FAMS = ['NQ', 'ES', 'GC', 'CL', 'BTC', 'ETH'];
const EMO_ICON = { calm: 'smile', focused: 'laugh', neutral: 'meh', anxious: 'frown', frustrated: 'angry' };

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, c) => `<svg class="ic${c ? ' ' + c : ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const RM = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- estado ----------
const S = {
  lang: (() => { try { const l = localStorage.getItem('tdl_lang'); return l === 'en' ? 'en' : 'es'; } catch { return 'es'; } })(),
  session: null,
  phase: 'landing',      // landing | loading | app | denied
  view: 'inicio',
  data: null,            // { today, settings, firstRun, day, reviews, accounts }
  trades: null,          // { trades, fichas, at, note }
  plan: undefined, planCrypto: undefined, intraday: undefined, news: undefined, buyOpen: false, revTab: 'week',
  week: null,            // lunes 'YYYY-MM-DD' de la revision
  month: null,           // 'YYYY-MM' del journal
  selDay: null, selTrade: null,
  ficha: { fam: 'NQ', side: 'long', entry: '', stop: '', target: '', riskUsd: '', setup: '' },
  offline: false
};
// textos del idioma; los que tienen variantes (vary) cambian de frase cada dia
let tCache = { k: '', v: null };
const t = () => {
  const d = (S.data && S.data.today) || new Date().toISOString().slice(0, 10);
  const k = S.lang + ':' + d;
  if (tCache.k !== k) {
    const base = T[S.lang], n = Math.floor(Date.parse(d + 'T12:00:00Z') / 86400e3), pick = {};
    Object.entries(base.vary || {}).forEach(([kk, arr], i) => { pick[kk] = arr[(n + i) % arr.length]; });
    tCache = { k, v: { ...base, ...pick } };
  }
  return tCache.v;
};
const L = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? (x[S.lang] ?? x.es ?? x.en ?? '') : (x ?? ''));

// ---------- fechas (hora de Chicago) ----------
const chiParts = (ms) => {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
    .formatToParts(new Date(ms)).forEach((x) => { if (x.type !== 'literal') p[x.type] = x.value; });
  return p;
};
const chiDate = (ms) => { const p = chiParts(ms); return `${p.year}-${p.month}-${p.day}`; };
const chiHM = (ms) => { const p = chiParts(ms); return `${p.hour}:${p.minute}`; };
const chiHour = (ms) => +chiParts(ms).hour;
const minsAgo = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60000));
const dayLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString(S.lang === 'en' ? 'en-US' : 'es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// ---------- numeros ----------
const money = (n, sign = true) => {
  const v = +n || 0;
  const s = '$' + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 });
  return (v < 0 ? '−' : sign && v > 0 ? '+' : '') + s;
};
const px = (n) => (n == null || !Number.isFinite(+n) ? '—' : (+n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

// ---------- sesion de Supabase (sin libreria: REST de GoTrue) ----------
function loadSession() {
  try { S.session = JSON.parse(localStorage.getItem(SKEY) || 'null'); } catch { S.session = null; }
}
function saveSession(s) {
  S.session = s;
  try { s ? localStorage.setItem(SKEY, JSON.stringify(s)) : localStorage.removeItem(SKEY); } catch { /* modo privado */ }
}
// El enlace del correo vuelve con #access_token=...&refresh_token=...&expires_in=...
function readLinkFromHash() {
  const h = location.hash.slice(1);
  if (!/access_token=|error_description=/.test(h)) return null;
  const q = new URLSearchParams(h);
  history.replaceState(null, '', location.pathname + '#inicio');
  if (q.get('error_description')) return { error: q.get('error_description') };
  const exp = +q.get('expires_in') || 3600;
  saveSession({ access_token: q.get('access_token'), refresh_token: q.get('refresh_token'), expires_at: Date.now() + exp * 1000 });
  return { ok: true };
}
async function sendLink(email) {
  const redirect = location.origin + '/command/';
  const r = await fetch(`${SUPA_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(redirect)}`, {
    method: 'POST',
    headers: { apikey: SUPA_ANON, 'content-type': 'application/json' },
    // create_user false: nadie nuevo se puede registrar desde aqui
    body: JSON.stringify({ email, create_user: false })
  });
  return r.ok;
}
let refreshing = null;
async function token() {
  const s = S.session;
  if (!s) return null;
  if (s.expires_at - Date.now() > 60e3) return s.access_token;
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const r = await fetch(`${SUPA_URL}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST', headers: { apikey: SUPA_ANON, 'content-type': 'application/json' },
          body: JSON.stringify({ refresh_token: s.refresh_token })
        });
        if (!r.ok) { if (r.status >= 400 && r.status < 500) saveSession(null); return null; }
        const j = await r.json();
        saveSession({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (+j.expires_in || 3600) * 1000 });
        return j.access_token;
      } catch { return null; } finally { setTimeout(() => { refreshing = null; }, 0); }
    })();
  }
  return refreshing;
}
async function signOut() {
  const tk = S.session && S.session.access_token;
  saveSession(null);
  if (tk) fetch(`${SUPA_URL}/auth/v1/logout`, { method: 'POST', headers: { apikey: SUPA_ANON, authorization: 'Bearer ' + tk } }).catch(() => {});
  S.data = null; S.trades = null; S.phase = 'landing';
  closeAll();
  render();
}

// ---------- API ----------
async function api(action, { body, query = '' } = {}) {
  const tk = await token();
  if (!tk) { S.phase = 'landing'; render(); throw new Error('no-session'); }
  let r;
  try {
    r = await fetch(`${API}?action=${action}${query}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + tk, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) { S.offline = true; throw e; }
  S.offline = false;
  if (r.status === 401) { S.phase = 'denied'; render(); throw new Error('denied'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'http_' + r.status); e.code = j.error; throw e; }
  return j;
}

async function loadState() {
  const j = await api('state');
  S.data = j;
  if (j.settings && j.settings.lang && j.settings.lang !== S.lang) setLang(j.settings.lang, false);
  return j;
}
async function loadTrades() {
  try { S.trades = await api('trades', { query: '&days=62' }); } catch (e) { if (!S.trades) S.trades = { trades: [], fichas: [], note: 'mfp-error' }; }
  await maybeAutoPause();
}
async function loadPlan() {
  const get = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error('http'); return r.json(); };
  const [p, c, z] = await Promise.allSettled([get('/api/session-plan'), get('/api/session-plan?kind=crypto'), get('/api/intraday-plan')]);
  S.plan = p.status === 'fulfilled' ? p.value : null;
  // el plan cripto trae builtAt en lugar de generatedAt
  S.planCrypto = c.status === 'fulfilled' && c.value && (c.value.generatedAt || c.value.builtAt) ? c.value : null;
  S.intraday = z.status === 'fulfilled' ? z.value : null;
}

async function loadMacro() {
  try { const r = await fetch('/api/cc-macro', { cache: 'no-store' }); S.macro = r.ok ? await r.json() : null; } catch { S.macro = null; }
}
async function loadNews() {
  try { const r = await fetch('/api/cc-news', { cache: 'no-store' }); S.news = r.ok ? await r.json() : null; } catch { S.news = null; }
}
// Noticias fuertes de USD (las mismas que cierran la puerta en el servidor)
// ForexFactory trae la semana en curso; Nasdaq (eventsAhead) los dias que siguen. Se juntan sin repetir.
function newsAll() {
  const a = (S.news && S.news.events) || [], b = (S.news && S.news.eventsAhead) || [];
  const out = a.slice();
  for (const e of b) if (!out.some((x) => Math.abs(x.ts - e.ts) < 10 * 60e3 && String(x.title).slice(0, 6).toLowerCase() === String(e.title).slice(0, 6).toLowerCase())) out.push(e);
  return out.sort((x, y) => x.ts - y.ts);
}
const bigNews = () => newsAll().filter((e) => e.impact === 'high' && e.currency === 'USD');
function newsLock(now = Date.now()) {
  const e = bigNews().filter((x) => Math.abs(x.ts - now) <= 10 * 60e3).sort((a, b) => a.ts - b.ts)[0];
  return e ? { title: e.title, ts: e.ts, until: e.ts + 10 * 60e3 } : null;
}
const mmss = (ms) => { const q = Math.max(0, Math.round(ms / 1000)), h = Math.floor(q / 3600), m = Math.floor((q % 3600) / 60), x = q % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const cdText = (ms) => {
  const s = Math.max(0, Math.round(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h} h ${m} min` : m >= 10 ? `${m} min` : `${m}:${String(x).padStart(2, '0')}`;
};

// ---------- idioma ----------
function setLang(l, persist = true) {
  S.lang = l === 'en' ? 'en' : 'es';
  document.documentElement.lang = S.lang;
  try { localStorage.setItem('tdl_lang', S.lang); } catch { /* nada */ }
  if (persist && S.phase === 'app' && S.data) {
    S.data.settings.lang = S.lang;
    api('settings', { body: { lang: S.lang } }).catch(() => {});
  }
}

// ---------- render principal ----------
function render() {
  document.documentElement.lang = S.lang;
  document.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === S.lang)));
  const pub = S.phase !== 'app';
  document.body.classList.toggle('pub', S.phase === 'landing');
  $('#landing').hidden = S.phase !== 'landing';
  $('.top').classList.toggle('hidden', S.phase === 'landing');
  $('#app').classList.toggle('hidden', S.phase === 'landing');
  if (S.phase === 'landing') { renderLanding(); return; }
  $('#settingsBtn').innerHTML = `${ic('sliders-horizontal')}<span class="hide-sm">${t().settings}</span>`;
  $('#settingsBtn').setAttribute('aria-label', t().settings);
  $('#settingsBtn').hidden = pub;
  renderNav();
  if (S.phase === 'loading') {
    $('#v-inicio').hidden = false; $('#v-journal').hidden = true; $('#v-revision').hidden = true;
    $('#v-inicio').innerHTML = `<div class="state"><div class="orb" aria-hidden="true"></div><p>${t().loading}</p></div>`;
    return;
  }
  if (S.phase === 'denied') {
    $('#v-inicio').hidden = false; $('#v-journal').hidden = true; $('#v-revision').hidden = true;
    $('#v-inicio').innerHTML = `<div class="state">${ic('shield')}<h2>${t().denied}</h2><p>${t().deniedP}</p><button class="btn gold" data-act="signout">${ic('log-out')}${t().signOut}</button></div>`;
    return;
  }
  $('#v-inicio').hidden = S.view !== 'inicio';
  $('#v-journal').hidden = S.view !== 'journal';
  $('#v-revision').hidden = S.view !== 'revision';
  if (S.view === 'inicio') renderHome(); else if (S.view === 'journal') renderJournal(); else renderRevision();
  renderPause();
  renderBuy();
}
function renderNav() {
  const n = $('#views');
  if (S.phase !== 'app') { n.innerHTML = ''; return; }
  n.setAttribute('aria-label', 'TDL Command');
  n.innerHTML = [['inicio', 'house', t().views.inicio], ['journal', 'notebook-pen', t().views.journal], ['revision', 'search-check', t().viewsRev]].map(([v, i, label]) =>
    `<a href="#${v}" ${S.view === v ? 'aria-current="page"' : ''}>${ic(i)}${label}</a>`).join('');
}

// ---------- landing ----------
function renderLanding() {
  const l = t();
  $('#landing').innerHTML = `<header><div class="lw2"><div class="brand"><i></i>TDL COMMAND</div>
   <nav aria-label="${esc(l.nav[0])}"><a href="#l-como" data-go="l-como">${l.nav[0]}</a><a href="#l-func" data-go="l-func">${l.nav[1]}</a><a href="#l-faq" data-go="l-faq">${l.nav[2]}</a></nav>
   <div class="lang" role="group" aria-label="Idioma / Language"><button data-lang="es" aria-pressed="${S.lang === 'es'}">ES</button><button data-lang="en" aria-pressed="${S.lang === 'en'}">EN</button></div>
   <button class="btn" data-act="login">${l.login}</button></div></header>
  <div class="lw2"><section class="lhero"><div><h1>${l.h1}</h1><p class="sub">${l.sub}</p>
   <div class="ctas"><button class="btn gold lg" data-act="login">${l.cta1}</button><button class="btn ghost lg" data-go="l-como">${l.cta2}</button></div>
   <p class="trust">${ic('sparkles')}${l.trust}</p></div>
   <div class="frame" aria-hidden="true"><div class="fbar"><i></i><i></i><i></i><span>TDL COMMAND</span></div>
    <div class="fcard"><h4>${ic('door-open')}${l.prevGate}</h4>
     ${l.prevItems.map((x, i) => `<div class="check"><input type="checkbox" tabindex="-1" ${i < 4 ? 'checked' : ''}><span>${x}</span></div>`).join('')}
     <div style="padding:8px 10px"><span class="btn gold" style="width:100%">${ic('door-open')}${l.prevOpen}</span></div></div>
    <div class="center" style="margin-top:12px"><div class="mini"></div><span class="small">${l.q}</span></div></div></section>
  <section class="moments">${l.mo.map((m) => `<div class="moment"><b>${ic(m[1])}${m[0]}</b><p>${m[2]}</p></div>`).join('')}</section>
  <section class="lsec" id="l-func"><h2>${l.fh}</h2><p class="lead2">${l.fp}</p><div class="feats">${l.fe.map((f) => `<div class="feat">${ic(f[0])}<h3>${f[1]}</h3><p>${f[2]}</p></div>`).join('')}</div></section>
  <section class="lsec" id="l-como"><h2>${l.hh}</h2><div class="steps4">${l.st.map((s, i) => `<div class="step4"><em>${i + 1}</em><h3>${s[0]}</h3><p>${s[1]}</p></div>`).join('')}</div></section>
  <section class="lsec"><div class="calm"><div class="orb" aria-hidden="true"></div><div><blockquote>${l.q}</blockquote><p>${l.qp}</p></div></div></section>
  <section class="lsec" id="l-faq"><h2>${l.faqh}</h2><div class="faq">${l.faq.map((f) => `<details><summary>${f[0]}</summary><p>${f[1]}</p></details>`).join('')}</div></section>
  <section class="final"><h2>${l.fin}</h2><button class="btn gold lg" data-act="login">${l.fin2}</button></section></div>
  <footer><div class="lw2"><span>${l.foot}</span><span>© TDL Command</span></div></footer>`;
}
let loginErr = '';
function openLogin(step, email = '') {
  const l = t();
  const g = $('#login');
  g.querySelector('.in').innerHTML = step === 2
    ? `<div class="mail">${ic('mail')}</div><h3 id="lgT" style="text-align:center">${l.l2}</h3><p class="mute" style="margin:0;text-align:center">${esc(l.l2p(email))}</p>
       <button class="btn ghost" data-act="login">${l.l2c}</button><button class="btn ghost" data-act="loginClose">${l.close}</button>`
    : `<div class="row"><h3 id="lgT">${l.lt}</h3><button class="btn ghost" data-act="loginClose" aria-label="${l.close}">${ic('x')}</button></div>
       <label class="small" for="lmail">${l.ll}</label>
       <input type="email" id="lmail" autocomplete="email" inputmode="email" value="${esc(email)}" placeholder="tu@correo.com">
       <button class="btn gold lg" data-act="sendLink" disabled>${l.lb}</button>
       <p class="err" id="lerr" ${loginErr ? '' : 'hidden'}>${esc(loginErr)}</p>
       <p class="small" style="margin:0">${l.ln}</p>`;
  g.hidden = false;
  const i = $('#lmail');
  if (i) {
    const btn = g.querySelector('[data-act=sendLink]');
    const ok = () => { btn.disabled = !/^\S+@\S+\.\S+$/.test(i.value.trim()); };
    i.addEventListener('input', ok);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !btn.disabled) { e.preventDefault(); btn.click(); } });
    ok(); i.focus();
  } else g.querySelector('button').focus();
}
async function doSendLink() {
  const i = $('#lmail'); const btn = $('[data-act=sendLink]');
  const email = i.value.trim().toLowerCase();
  btn.disabled = true; btn.textContent = t().lsending;
  let ok = false;
  try { ok = await sendLink(email); } catch { ok = false; }
  if (ok) { loginErr = ''; openLogin(2, email); }
  else { loginErr = t().lfail; openLogin(1, email); }
}

// ---------- inicio ----------
function todayTrades() {
  const today = S.data.today;
  return ((S.trades && S.trades.trades) || []).filter((x) => x.closedAt && chiDate(x.closedAt) === today);
}
function matchFicha(tr, fichas) {
  if (!tr.openedAt) return null;
  const c = (fichas || []).filter((f) => f.fam === tr.fam && f.side === tr.side && f.at <= tr.openedAt + 60e3 && tr.openedAt - f.at <= 45 * 60e3);
  return c.sort((a, b) => b.at - a.at)[0] || null;
}
function allFichas() {
  const m = new Map();
  for (const f of ((S.trades && S.trades.fichas) || []).concat((S.data && S.data.day.fichas) || [])) m.set(f.id, f);
  return [...m.values()];
}
const isPaused = () => { const p = S.data && S.data.day.pause; return !!(p && p.until > Date.now()); };

function renderHome() {
  const l = t(), d = S.data, s = d.settings;
  const name = s.name || '';
  const mode = curMode();
  const av = s.avatar ? `<div class="avatar" aria-hidden="true" style="background-image:url('${esc(s.avatar)}')"></div>` : `<div class="avatar" aria-hidden="true">${esc((name || 'T').slice(0, 1).toUpperCase())}</div>`;
  $('#v-inicio').innerHTML = `<div class="home">
    <div class="greet">${av}
     <div><h2>${l.hello(chiHour(Date.now()))}${name ? ', ' + esc(name) : ''}</h2>
     <p>${s.why ? `<span class="mute">${l.whyLbl}:</span> ${esc(s.why)}` : `<span class="mute">${l.noWhy}</span>`}</p>
     ${quoteP(mode, 0)}</div></div>
    ${heroHTML(mode)}
    ${modeBar()}
    ${S.offline ? `<div class="alarm">${ic('wifi-off')}<span>${l.offline}</span></div>` : ''}
    ${shockBanner()}
    ${newsBanner()}
    ${lostToday() && mode !== 'despues' ? `<div class="alarm lost">${ic('lock')}<span><b>${l.x.lostT}.</b> ${l.x.lostP}</span></div>` : ''}
    <div class="grid">${homeCards(mode).map((id, i) => sized(mode, id, CARD_FN[id](i === 0))).join('')}</div></div>`;
  bindFicha();
}

function gateCard(isLead) {
  const l = t(), d = S.data, s = d.settings;
  const g = d.day.gate;
  if (g.openAt) {
    const left = Math.max(0, s.maxTrades - todayTrades().length), stopped = lostToday() || left === 0 || netOf(todayTrades()) <= -s.dayLossUsd, win = sessWindow();
    return `<div class="card ${isLead ? 'lead' : ''}"><div class="ch"><h2>${ic('door-open')}${l.gateT}</h2></div>
      <div class="row"><span class="tag ${stopped ? 'warn' : 'up'}">${esc(l.gateOpened(chiHM(g.openAt)))}</span>${win ? `<span class="small">${esc(l.x.canWin(win))}</span>` : ''}</div>
      <p class="big ${stopped ? 'warn' : 'up'}" style="font-size:24px;line-height:1.2;margin:0">${stopped ? l.x.cantTrade : esc(l.x.canTrade(left))}</p>
      <p class="small" style="margin:0">${esc(l.x.canP(money(s.dayLossUsd, false)))}</p>
      <div class="gatefoot"><button class="btn sm ghost" data-act="gateClose">${l.gateClose}</button></div></div>`;
  }
  const items = gateItems();
  const done = items.filter(([id]) => g.checks.includes(id)).length;
  const paused = isPaused();
  const lock = newsLock();
  const fam = familyNow(), pend = pendingReviews();
  return `<div class="card ${isLead ? 'lead' : ''}"><div class="ch"><h2>${ic('door-open')}${l.gateT}</h2>${isLead ? `<span class="now">${t().nowTag}</span>` : ''}</div>
    <p class="small" style="margin:0">${l.gateP}</p>${quoteP('antes', 3, 'sm')}
    <div class="center"><span class="mini" aria-hidden="true"></span><div style="flex:1"><b>${breathedToday() ? l.x.breathDoneT : l.x.breathT}</b><br><span class="small">${breathedToday() ? l.x.breathDoneP : l.x.breathP}</span></div><button class="btn ghost sm" data-act="breathe">${breathedToday() ? l.x.breathAgain : l.x.breathGo}</button></div>
    <div class="row"><b>${esc(l.x.gateOf(done, items.length))}</b><span class="small">${l.x.gateWhen}</span></div>
    <div class="prog" aria-hidden="true"><i style="width:${(done / items.length) * 100}%"></i></div>
    <div class="gate">${items.map(([id, h, sub]) => `<label class="check"><input type="checkbox" data-gate="${id}" ${g.checks.includes(id) ? 'checked' : ''}><span>${esc(h)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></label>`).join('')}</div>
    ${paused ? `<p class="blocked">${l.gatePaused}</p>` : ''}
    ${lostToday() ? `<p class="blocked">${ic('lock')} ${l.x.gateLost}</p>` : ''}
    ${ruleBlockNow() && ruleBlockNow() !== 'lostclose' ? `<p class="blocked">${ic('list-checks')} ${l.x.ruleBlk[ruleBlockNow()]}</p>` : ''}
    ${lock ? `<p class="blocked">${ic('newspaper')} ${esc(l.newsLockP(lock.title, chiHM(lock.until)))}</p>` : ''}
    ${fam ? `<p class="blocked">${ic('calendar-clock')} ${esc(l.gateFamily(fam.name, fam.to))}</p>` : ''}
    ${pend.length ? `<p class="blocked">${ic('search-check')} ${esc(l.gateReview(pend.length))} <button class="btn sm ghost" data-goto="${esc(pend[0].tr.id)}">${l.gateReviewGo}</button></p>` : ''}
    <div class="gatefoot"><button class="btn gold" data-act="gateOpen" ${done < items.length || paused || lock || fam || pend.length || lostToday() || ruleBlockNow() ? 'disabled' : ''}>${ic('door-open')}${done < items.length ? l.gateNeed(items.length - done) : l.gateOpen}</button>
     </div></div>`;
}

function verdictOf(sig) {
  const v = String(sig || '').toUpperCase().replace(/[^A-Z]/g, '');
  return ['GO', 'WAIT', 'NOGO', 'STOP', 'NO'].includes(v) ? v : 'WAIT';
}
const planTime = (p) => (p && (p.generatedAt || p.builtAt) ? Date.parse(p.generatedAt || p.builtAt) : null);
function planCard(isLead) {
  const l = t(), loading = S.plan === undefined;
  const sym = loading ? '' : curSym();
  const p = loading ? undefined : planFor(sym);
  const head = `<div class="ch"><h2>${ic('map')}${l.planT}</h2>${loading ? '' : planSymSelect(sym)}${p && p.session ? `<span class="tag">${esc(l.session[p.session] || p.session)}</span>` : ''}</div>`;
  const wrap = (body) => `<div class="card w2 ${isLead ? 'lead' : ''}">${head}${body}</div>`;
  if (loading) return wrap('<div class="lw skel sm"></div>');
  if (p === null) return wrap(`<p class="mute">${l.planFail}</p>`);
  if (!p || (!p.focus && !p.instruments)) return wrap(`<p class="mute">${l.planNone}</p>`);
  const age = planTime(p) != null ? minsAgo(planTime(p)) : null;
  const key = ZKEY(sym);
  const f = p.focus && FAM_OF(String(p.focus.sym || '').toUpperCase()) === sym ? p.focus : null;
  const ins = (p.instruments && (p.instruments[key] || p.instruments[sym])) || null;
  const sig = verdictOf((ins && ins.verdict && ins.verdict.signal) || (f && f.verdict));
  // fuera del mercado foco, la mejor zona del plan para ese mercado
  const pz = ins && Array.isArray(ins.zones) && ins.zones[0];
  const rows = [];
  if (f) {
    if (f.window) rows.push([l.planWindow, L(f.window)]);
    if (f.setup) rows.push([l.planSetup, L(f.setup)]);
    if (f.trigger) rows.push([l.planTrigger, L(f.trigger)]);
    if (f.invalid) rows.push([l.planInvalid, L(f.invalid)]);
    if (f.note) rows.push([l.planNote, L(f.note)]);
  } else {
    if (ins && ins.verdict && ins.verdict.reason) rows.push([l.planWhy, L(ins.verdict.reason)]);
    if (pz) {
      rows.push([l.planZone, `${pz.dir === 'SHORT' ? l.short : l.long} ${px(pz.range && pz.range[0])}–${px(pz.range && pz.range[1])}${pz.risk && pz.risk.rr ? ` · R:R ${pz.risk.rr}` : ''}`]);
      if (pz.play && pz.play.window) rows.push([l.planWindow, L(pz.play.window)]);
      if (pz.play && pz.play.trigger) rows.push([l.planTrigger, L(pz.play.trigger)]);
      if (pz.play && pz.play.structStop) rows.push([l.stop, L(pz.play.structStop)]);
    }
    if (ins && ins.invalidation && ins.invalidation.text) rows.push([l.planInvalid, L(ins.invalidation.text)]);
  }
  if (p.newsRisk && p.newsRisk.note) rows.push([l.news, L(p.newsRisk.note)]);
  // la tesis, cuando se rompe, ideas a favor y en contra del sesgo y cuanto rango del dia ya se gasto
  const X = l.x, thesis = L((ins && ins.scenarioA && ins.scenarioA.text) || (ins && ins.verdict && ins.verdict.reason) || '');
  const brk = L((ins && ins.invalidation && ins.invalidation.text) || (f && f.invalid) || '');
  const kv = rows.filter(([k]) => !(thesis && k === l.planWhy) && !(brk && k === l.planInvalid));
  const bias = biasOf(sym);
  const pzs = ins && Array.isArray(ins.zones) ? ins.zones.slice(0, 3) : [];
  const noIdea = ['NOGO', 'STOP', 'NO'].includes(sig) || !pzs.length;
  const ideas = noIdea ? [] : pzs.map((z) => { const sh = z.dir === 'SHORT'; return [X.ideaZone(sh ? l.short : l.long, px(z.range && z.range[0]), px(z.range && z.range[1]), z.grade || ''), bias ? (bias === 'SHORT') === sh : null]; });
  const mkp = mkOf(sym), gp = mkp && mkp.geo, pd = S.pulse[sym] && S.pulse[sym].day;
  const ziR = S.intraday && S.intraday.symbols && S.intraday.symbols[key];
  const used = pd && pd.rangePct != null ? pd.rangePct : ziR && ziR.rangePct != null ? Math.round(ziR.rangePct) : gp && gp.rangePct != null ? Math.round(gp.rangePct) : null;
  const thesisHTML = `${thesis || brk ? `<div class="two">${thesis ? `<div><span class="small">${X.thesis}</span><p style="margin:2px 0 0">${esc(thesis)}</p></div>` : ''}${brk ? `<div><span class="small">${X.breaks}</span><p style="margin:2px 0 0">${esc(brk)}</p></div>` : ''}</div>` : ''}
    ${f || ins ? `<span class="small">${X.ideas}</span><ul class="list">${noIdea ? `<li><span>${X.ideaNone}</span><span class="tag">${X.ideaNoneTag}</span></li>` : ideas.map(([txt, fav], i) => `<li><span>${i + 1}. ${esc(txt)}</span>${fav == null ? '' : `<span class="tag ${fav ? 'up' : ''}">${fav ? X.ideaFor : X.ideaAgainst}</span>`}</li>`).join('')}</ul>` : ''}
    ${used != null ? `<div><div class="row small"><span>${X.rangeUsed}</span><span class="num">${esc(X.rangeOf(used))}${gp && gp.remPts != null ? esc(X.rangeLeft(px(gp.remPts))) : ''}</span></div><div class="prog"><i style="width:${Math.min(100, used)}%;${used >= 90 ? 'background:var(--warn)' : ''}"></i></div></div>` : ''}`;
  const summary = L(p.summary);
  const zi = S.intraday && S.intraday.symbols && S.intraday.symbols[key];
  const zones = zi && Array.isArray(zi.zones) ? zi.zones.filter((z) => !z.status || /activ|active/i.test(z.status)).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 3) : null;
  return wrap(`
    ${p === S.planCrypto ? `<span class="tag">${l.planCrypto}</span>` : ''}
    ${age != null && age > 18 * 60 ? `<div class="stalebox">${ic('wifi-off')}<span>${esc(l.planStale(l.ago(age)))}</span></div>` : ''}
    ${p.alarm ? `<div class="alarm">${ic('wifi-off')}<span>${esc(L(p.alarm))}</span></div>` : ''}
    <div class="verdictrow"><span class="small">${f ? l.planFocus : l.sym}</span><b style="font:800 22px var(--display)">${esc(sym)}</b>${f || ins ? `<span class="verdict ${sig}">${sig}</span>` : ''}</div>
    ${!f && !ins ? `<p class="mute small" style="margin:0">${esc(l.planNoSym(sym))}</p>` : ''}
    ${thesisHTML}
    ${kv.length ? `<dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    ${zones ? `<div><p class="small" style="margin:0 0 6px">${l.zonesT(esc(sym))}</p>${staleBox(intraAge(), l.zonesStale)}${zones.length ? `<div class="zones">${zones.map((z) => `<div class="zone"><div class="row"><span><span class="tag ${z.side === 'short' ? 'down' : 'up'}">${z.side === 'short' ? l.short : l.long}</span> <b>${px(z.lo)}–${px(z.hi)}</b></span><span class="tag">${l.grade} ${esc(z.grade || '—')}</span></div>
      <span class="small">${l.entry} <b class="num">${px(z.entry)}</b> · ${l.stop} <b class="num">${px(z.stop)}</b> · ${l.target} <b class="num">${px(z.tp1)}</b></span>
      ${z.trigger ? `<span class="small">${esc(L(z.trigger))}</span>` : ''}</div>`).join('')}</div>` : `<p class="mute small">${l.zonesNone}</p>`}</div>` : ''}
    ${Array.isArray(summary) && summary.length ? `<details class="more"><summary>${l.planAll}</summary><ul class="sumlist">${summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    <span class="small">${age != null ? l.planBuilt(l.ago(age)) : ''}</span>`);
}

function dayCard() {
  const l = t(), s = S.data.settings;
  const tr = todayTrades();
  const net = tr.reduce((a, x) => a + x.net, 0);
  const lossUsed = Math.max(0, -net);
  const fichas = allFichas();
  const sinFicha = tr.filter((x) => !matchFicha(x, fichas)).length;
  const pauses = S.data.day.pauses || [];
  const early = pauses.filter((p) => p.end === 'early').length;
  const note = S.trades && S.trades.note ? l.tradeNote[S.trades.note] : '';
  let msg = '';
  if (net <= -s.dayLossUsd) msg = `<p class="blocked">${l.lossHit}</p>`;
  else if (tr.length >= s.maxTrades) msg = `<p class="blocked">${l.maxHit}</p>`;
  return `<div class="card"><div class="ch"><h2>${ic('calendar')}${l.todayT}</h2></div>
    ${S.trades == null ? '<div class="lw skel sm"></div>' : `
    <div class="kpis3"><div><span>${l.trades}</span><b>${tr.length}<span class="mute" style="font-size:14px">/${s.maxTrades}</span></b></div>
     <div><span>${l.net}</span><b class="${cls(net)}">${amt(net)}</b></div>
     <div><span>${l.dayLeft}</span><b>${money(Math.max(0, s.dayLossUsd - lossUsed), false)}</b></div></div>
    <div class="prog" aria-hidden="true"><i style="width:${Math.min(100, (lossUsed / s.dayLossUsd) * 100)}%;background:linear-gradient(90deg,var(--warn),var(--down))"></i></div>
    ${tr.length ? `<p class="small" style="margin:0">${sinFicha ? l.noFicha(sinFicha) + ' · ' : ''}${pauses.length ? l.pausesToday(pauses.length, early) : ''}</p>` : `<p class="small" style="margin:0">${l.noTradesToday}</p>`}
    ${tr.length ? (() => { const r = rulesOf(tr); return `<p class="small" style="margin:0">${l.rulesToday(`<b class="num ${cls(r.rulesNet)}">${money(r.rulesNet)}</b>`, r.cost > 0 ? `<b class="num down">${money(r.cost, false)}</b>` : '')}</p>`; })() : ''}
    ${msg}`}
    <div class="gatefoot"><button class="btn sm" data-act="pause">${ic('pause')}${l.takePause}</button></div>
    <span class="small">${S.trades && S.trades.at ? l.updated(l.ago(minsAgo(S.trades.at))) : ''}${note ? ' · ' + note : ''}</span></div>`;
}

const MIN_RR = 1.5;
// zonas para la ficha: las del plan y las intradia activas del mercado elegido
function zoneOpts(fam) {
  const out = [], key = ZKEY(fam), l = t();
  const p = planFor(fam), ins = p && p.instruments && (p.instruments[key] || p.instruments[fam]);
  for (const z of (ins && Array.isArray(ins.zones) ? ins.zones : []).slice(0, 4)) {
    if (!z || !Array.isArray(z.range)) continue;
    out.push({ id: `p:${z.range[0]}-${z.range[1]}`, label: `${l.planT} · ${z.dir === 'SHORT' ? l.short : l.long} ${px(z.range[0])}–${px(z.range[1])}`, side: z.dir === 'SHORT' ? 'short' : 'long' });
  }
  const zi = S.intraday && S.intraday.symbols && S.intraday.symbols[key];
  for (const z of (zi && Array.isArray(zi.zones) ? zi.zones : []).filter((z) => !z.status || /activ|active/i.test(z.status)).slice(0, 6)) {
    out.push({ id: `z:${z.lo}-${z.hi}`, label: `${l.grade} ${z.grade || '—'} · ${z.side === 'short' ? l.short : l.long} ${px(z.lo)}–${px(z.hi)}`, side: z.side === 'short' ? 'short' : 'long', entry: z.entry, stop: z.stop, target: z.tp1 });
  }
  return out;
}
const DIR_OF = (d) => { d = String(d || '').toUpperCase(); return d === 'LONG' || d === 'ALCISTA' ? 'LONG' : d === 'SHORT' || d === 'BAJISTA' ? 'SHORT' : d ? 'NEUTRAL' : null; };
function biasOf(fam) {
  const pb = S.pulse[fam] && S.pulse[fam].bias;
  if (pb && minsAgo(pb.t) <= 20) return pb.dir === 'NEUTRAL' ? null : pb.dir;
  const zi = S.intraday && S.intraday.symbols && S.intraday.symbols[ZKEY(fam)];
  const d = DIR_OF(zi && zi.bias && zi.bias.dir);
  return d === 'LONG' || d === 'SHORT' ? d : null;
}
const againstBias = (f) => { const b = biasOf(f.fam); return !!b && ((b === 'LONG' && f.side === 'short') || (b === 'SHORT' && f.side === 'long')); };
function pausedSetup(name) {
  const k = String(name || '').trim().toLowerCase();
  return k ? setupStats().find((x) => x.name.toLowerCase() === k && x.paused) || null : null;
}
function fichaWarn(f) {
  const l = t(), out = [];
  const n = (S.data.day.fichas || []).length;
  if (n >= S.data.settings.maxTrades) out.push(['blocked', l.fichaMax(n)]);
  if (againstBias(f)) out.push(['warn', l.fichaAgainst(l.bDir[biasOf(f.fam)].toLowerCase())]);
  if (!f.zone) out.push(['mute', l.fichaImprov]);
  const ps = pausedSetup(f.setup);
  if (ps) out.push(['warn', l.fichaSetupPaused(ps.name)]);
  return out;
}
const fichaWarnHTML = (f) => fichaWarn(f).map(([c, x]) => `<p class="small ${c === 'blocked' ? 'blocked' : c === 'warn' ? 'warn' : 'mute'}" style="margin:0">${esc(x)}</p>`).join('');
function fichaCalc(f) {
  const e = +f.entry, st = +f.stop, tg = +f.target, r = +(f.riskUsd || (S.data && S.data.settings.riskUsd));
  if (!f.entry || !f.stop || !Number.isFinite(e) || !Number.isFinite(st)) return { ok: false };
  const okSide = f.side === 'long' ? st < e : st > e;
  if (!okSide) return { ok: false, bad: true };
  const dist = Math.abs(e - st);
  const rr = f.target && Number.isFinite(tg) ? (f.side === 'long' ? tg - e : e - tg) / dist : null;
  const size = r > 0 ? r / dist : null;
  return { ok: true, dist, rr, size };
}
function fichaCard(isLead) {
  const l = t(), f = S.ficha, s = S.data.settings;
  const fams = [...new Set(FAMS.concat(((S.trades && S.trades.trades) || []).map((x) => x.fam)).filter(Boolean))];
  const c = fichaCalc(f);
  const today = S.data.day.fichas || [];
  return `<div class="card ${isLead ? 'lead' : ''}" id="fichaCard"><div class="ch"><h2>${ic('clipboard-check')}${l.fichaT}</h2>${isLead ? `<span class="now">${t().nowTag}</span>` : ''}</div>
    <div class="row"><span class="small">${esc(l.x.fiHead(Math.min(todayTrades().length + 1, s.maxTrades), s.maxTrades, Math.round(s.riskUsd * sizeOf().k)))}</span>${todayTrades().length >= s.maxTrades ? `<span class="tag warn">${l.x.fiFull}</span>` : ''}</div>
    <p class="small" style="margin:0">${l.fichaP}</p>${quoteP('durante', 2, 'sm')}
    <form class="fform" id="fform" novalidate>
      <label>${l.market}<select name="fam">${fams.map((x) => `<option ${x === f.fam ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <label>${l.side}<span class="seg" role="group"><button type="button" data-fside="long" aria-pressed="${f.side === 'long'}">${l.long}</button><button type="button" data-fside="short" aria-pressed="${f.side === 'short'}">${l.short}</button></span></label>
      <label>${l.entry}<input type="number" step="any" inputmode="decimal" name="entry" value="${esc(f.entry)}"></label>
      <label>${l.stop}<input type="number" step="any" inputmode="decimal" name="stop" value="${esc(f.stop)}"></label>
      <label>${l.target}<input type="number" step="any" inputmode="decimal" name="target" value="${esc(f.target)}"></label>
      <label>${l.riskUsd}<input type="number" step="any" inputmode="decimal" name="riskUsd" value="${esc(f.riskUsd)}" placeholder="${s.riskUsd}"></label>
      <label class="full">${l.fichaZone}<select name="zone"><option value="">${l.fichaNoZone}</option>${zoneOpts(f.fam).map((z) => `<option value="${esc(z.id)}" ${z.id === f.zone ? 'selected' : ''}>${esc(z.label)}</option>`).join('')}</select></label>
      <label class="full">${l.setup}<input type="text" name="setup" maxlength="80" value="${esc(f.setup)}"></label>
    </form>
    ${ruleBlockNow() ? `<p class="blocked" style="margin:0">${l.x.ruleBlk[ruleBlockNow()]}</p>` : waitLeft() ? `<p class="blocked" style="margin:0">${esc(l.x.waitLeft(waitLeft()))}</p>` : ''}
    <div id="fwarn">${fichaWarnHTML(f)}</div>
    <div class="calc" id="fcalc">${calcHTML(c)}</div>
    <p class="note" style="margin:0">${l.sizeNote}</p>
    <p class="err" id="ferr" hidden></p>
    <div class="gatefoot"><button class="btn gold" data-act="fsave">${ic('clipboard-check')}${l.save}</button></div>
    ${today.length ? `<div><p class="small" style="margin:0 0 6px">${l.fichasToday}</p><ul class="flist">${today.slice().reverse().map((x) => `<li><span><b class="num">${chiHM(x.at)}</b> ${esc(x.fam)} <span class="tag ${x.side === 'short' ? 'down' : 'up'}">${x.side === 'short' ? l.short : l.long}</span> <span class="num">${px(x.entry)} / ${px(x.stop)}${x.target != null ? ' / ' + px(x.target) : ''}</span>${x.rr != null ? ` · ${l.rr} ${x.rr}` : ''}${x.improv ? ` <span class="tag">${l.improvTag}</span>` : ''}${x.against ? ` <span class="tag warn">${l.againstTag}</span>` : ''}</span><button class="btn ghost" data-fdel="${esc(x.id)}" aria-label="${l.del}">${ic('trash-2')}</button></li>`).join('')}</ul></div>` : ''}
  </div>`;
}
function calcHTML(c) {
  const l = t();
  return `<div><span>${l.riskPts}</span><b>${c.ok ? px(c.dist) : '—'}</b></div><div><span>${l.rr}</span><b>${c.ok && c.rr != null ? c.rr.toFixed(2) : '—'}</b></div><div><span>${l.size}</span><b>${c.ok && c.size != null ? (+c.size.toFixed(4)).toString() : '—'}</b></div>`;
}
function bindFicha() {
  const form = $('#fform');
  if (!form) return;
  form.addEventListener('input', (e) => {
    const el = e.target;
    if (el.name) S.ficha[el.name] = el.value;
    // al elegir una zona intradia se llenan lado, entrada, stop y objetivo que esten vacios
    if (el.name === 'zone' || el.name === 'fam') {
      if (el.name === 'fam') S.ficha.zone = '';
      const z = zoneOpts(S.ficha.fam).find((x) => x.id === S.ficha.zone);
      if (z) {
        S.ficha.side = z.side;
        for (const k of ['entry', 'stop', 'target']) if (!S.ficha[k] && z[k] != null) S.ficha[k] = String(z[k]);
      }
      renderHome();
      return;
    }
    const c = fichaCalc(S.ficha);
    $('#fcalc').innerHTML = calcHTML(c);
    const err = $('#ferr');
    err.hidden = !c.bad; err.textContent = c.bad ? t().fichaBad : '';
    const w = $('#fwarn'); if (w && el.name === 'setup') w.innerHTML = fichaWarnHTML(S.ficha);
  });
}
async function saveFicha() {
  const c = fichaCalc(S.ficha);
  const err = $('#ferr');
  const l = t();
  if (!c.ok) { err.hidden = false; err.textContent = c.bad ? l.fichaBad : l.fichaNeed; return; }
  if (c.rr == null) { err.hidden = false; err.textContent = l.fichaNeedTarget; return; }
  if (c.rr < MIN_RR) { err.hidden = false; err.textContent = l.fichaRR(c.rr.toFixed(2)); return; }
  const n = (S.data.day.fichas || []).length;
  if (n >= S.data.settings.maxTrades) { err.hidden = false; err.textContent = l.fichaMax(n); return; }
  if (ruleBlockNow()) { err.hidden = false; err.textContent = l.x.ruleBlk[ruleBlockNow()]; return; }
  if (waitLeft()) { err.hidden = false; err.textContent = l.x.waitLeft(waitLeft()); return; }
  const z = zoneOpts(S.ficha.fam).find((x) => x.id === S.ficha.zone);
  try {
    const j = await api('ficha', { body: { ...S.ficha, zone: z ? z.label : '', against: againstBias(S.ficha), riskUsd: S.ficha.riskUsd || S.data.settings.riskUsd } });
    S.data.day = j.day;
    S.ficha = { fam: S.ficha.fam, side: S.ficha.side, entry: '', stop: '', target: '', riskUsd: '', setup: '', zone: '' };
    toast(t().saved);
    render();
  } catch (e) {
    err.hidden = false;
    err.textContent = e.code === 'ficha-invalid' ? l.fichaBad : e.code === 'ficha-rr' ? l.fichaRR(c.rr.toFixed(2)) : e.code === 'ficha-max' ? l.fichaMax(n) : e.code === 'rule' ? (l.x.ruleBlk[ruleBlockNow()] || l.x.ruleBlk.lostclose) : l.saveFail;
  }
}

// ---------- puerta ----------
// bloques de familia: la puerta no se abre encima de ellos (el servidor tambien lo revisa)
const FAMILY_RE = /famil|niñ|nin(o|a)s|hij|kids|child|escuela|school|colegio|esposa|wife|husband|esposo/i;
function familyNow() {
  const m = chiMin(Date.now());
  return (S.data.settings.blocks || []).find((b) => b && FAMILY_RE.test(b.name || '') && (hmMin(b.from) <= hmMin(b.to) ? m >= hmMin(b.from) && m < hmMin(b.to) : m >= hmMin(b.from) || m < hmMin(b.to))) || null;
}
// trades de tu ultimo dia operado que rompieron una regla y siguen sin revisar: la puerta espera esa revision
function pendingReviews() {
  const T = allTrades(), rv = S.data.reviews || {};
  const prev = [...new Set(T.map((x) => chiDate(x.closedAt)))].filter((d) => d < today()).sort().pop();
  if (!prev) return [];
  const tr = T.filter((x) => chiDate(x.closedAt) === prev);
  return rulesOf(tr).items.filter((o) => o.breaks.length && !rv[o.tr.id]);
}
let gateTimer = null;
function onGateCheck(input) {
  const g = S.data.day.gate;
  const set = new Set(g.checks);
  input.checked ? set.add(input.dataset.gate) : set.delete(input.dataset.gate);
  g.checks = GATE_IDS.concat(ruleChecks().map((r) => r[0])).filter((x) => set.has(x));
  renderHome();
  const again = $(`[data-gate="${input.dataset.gate}"]`); if (again) again.focus();
  clearTimeout(gateTimer);
  gateTimer = setTimeout(() => api('gate', { body: { checks: g.checks } }).catch(() => {}), 400);
}
async function gateSet(open) {
  clearTimeout(gateTimer);
  try {
    const j = await api('gate', { body: { checks: S.data.day.gate.checks, open } });
    S.data.day = j.day;
  } catch (e) {
    if (e.code === 'news') { await loadNews(); toast(t().newsRule); } else if (e.code === 'family') toast(t().gateFamilyShort); else if (e.code === 'rule') toast(t().x.ruleBlk[ruleBlockNow()] || t().x.ruleBlk.lostclose); else toast(t().saveFail);
  }
  render();
}

// ---------- pausa ----------
let pauseTick = null;
async function startPause(extra = {}) {
  try {
    const j = await api('pause', { body: { start: true, min: S.data.settings.pauseMin, ...extra } });
    S.data.day = j.day;
  } catch (e) { toast(t().saveFail); }
  render();
}
async function endPause(how) {
  try {
    const j = await api('pause', { body: { end: how } });
    S.data.day = j.day;
    if (how === 'day') { const g = await api('gate', { body: { checks: S.data.day.gate.checks, open: false } }); S.data.day = g.day; }
  } catch (e) { toast(t().saveFail); }
  render();
}
async function maybeAutoPause() {
  if (!S.data || isPaused()) return;
  if (lostToday() && !(S.data.day.pauses || []).some((p) => p.reason === 'lost') && !lsGet('tdlc.lostPause.' + today())) {
    lsSet('tdlc.lostPause.' + today(), '1');
    await startPause({ reason: 'lost', lossId: 'lost:' + today(), min: 240 });
    return;
  }
  if (!S.data.settings.autoPause) return;
  const s = S.data.settings;
  const recent = todayTrades().filter((x) => x.net < 0 && x.closedAt > Date.now() - s.pauseMin * 60e3).sort((a, b) => b.closedAt - a.closedAt)[0];
  if (!recent) return;
  const done = (S.data.day.pauses || []).some((p) => p.lossId === recent.id) || (S.data.day.pause && S.data.day.pause.lossId === recent.id);
  if (done) return;
  const left = Math.max(1, Math.ceil(s.pauseMin - (Date.now() - recent.closedAt) / 60e3));
  await startPause({ reason: 'loss', lossId: recent.id, min: left });
}
function renderPause() {
  const box = $('#pause');
  const p = S.data && S.data.day.pause;
  if (!p) { box.hidden = true; clearInterval(pauseTick); pauseTick = null; return; }
  const l = t();
  const wasHidden = box.hidden;
  box.hidden = false;
  const draw = () => {
    const left = Math.max(0, Math.round((p.until - Date.now()) / 1000));
    const over = left <= 0;
    const cd = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    const inner = box.querySelector('.in');
    if (over && inner.dataset.state !== 'over') {
      inner.dataset.state = 'over';
      inner.innerHTML = `<div class="orb" aria-hidden="true"></div><h3 id="pzT">${l.pauseDoneT}</h3><p>${l.pauseDoneP}</p>
        <div class="row" style="gap:10px;flex-wrap:wrap;justify-content:center"><button class="btn gold" data-act="pauseBack">${l.back}</button><button class="btn" data-act="pauseDay">${l.endDay}</button></div>`;
      inner.querySelector('button').focus();
    } else if (!over && inner.dataset.state !== 'run') {
      inner.dataset.state = 'run';
      inner.innerHTML = `<div class="orb" aria-hidden="true"></div><h3 id="pzT">${l.pauseT}</h3><p>${p.reason === 'lost' ? l.x.lostP : p.reason === 'loss' ? l.pauseLoss : l.pauseManual}</p>
        <div class="cd" id="pcd" aria-live="off">${cd}</div>
        <p class="small">${esc(l.phraseP(l.phrase))}</p>
        <input type="text" id="phrase" autocomplete="off" aria-label="${esc(l.phrase)}">
        <div class="row" style="gap:10px;flex-wrap:wrap;justify-content:center"><button class="btn gold" data-act="pauseDay">${l.endDay}</button><button class="btn" data-act="pauseEarly" disabled>${l.anyway}</button></div>`;
      $('#phrase').addEventListener('input', (e) => {
        $('[data-act=pauseEarly]').disabled = e.target.value.trim().toUpperCase() !== l.phrase;
      });
      if (wasHidden) inner.querySelector('[data-act=pauseDay]').focus();
    } else if (!over) { const c = $('#pcd'); if (c) c.textContent = cd; }
  };
  draw();
  clearInterval(pauseTick);
  pauseTick = setInterval(draw, 1000);
}

// ---------- respiracion ----------
let brTick = null;
function openBreath() {
  const l = t(), b = $('#breath');
  let s = 60;
  b.querySelector('.in').innerHTML = `<div class="orb" aria-hidden="true"></div><h3 id="brT">${l.brT}</h3><p class="mute" style="margin:0">${l.brP}</p><div class="cd" id="bcd">1:00</div><button class="btn" data-act="breathClose">${l.close}</button>`;
  b.hidden = false;
  b.querySelector('button').focus();
  clearInterval(brTick);
  brTick = setInterval(() => {
    s--;
    const c = $('#bcd'); if (c) c.textContent = s > 0 ? `0:${String(s).padStart(2, '0')}` : l.brDone;
    if (s <= 0) clearInterval(brTick);
  }, 1000);
}
function closeBreath() { clearInterval(brTick); $('#breath').hidden = true; if (!breathedToday()) { lsSet('tdlc.breath.' + today(), '1'); if (S.view === 'inicio') renderHome(); } }

// ---------- journal ----------
function monthKey(d) { return d.slice(0, 7); }
function renderJournal() {
  const l = t();
  const trades = (S.trades && S.trades.trades) || [];
  const fichas = allFichas();
  const reviews = S.data.reviews || {};
  const nowKey = monthKey(S.data.today);
  if (!S.month) S.month = nowKey;
  const [y, m] = S.month.split('-').map(Number);
  const inMonth = trades.filter((x) => x.closedAt && monthKey(chiDate(x.closedAt)) === S.month);
  const byDay = {};
  for (const x of inMonth) (byDay[chiDate(x.closedAt)] ||= []).push(x);
  if (!S.selDay || monthKey(S.selDay) !== S.month) S.selDay = Object.keys(byDay).sort().pop() || null;

  // estadisticas del mes
  const net = inMonth.reduce((a, x) => a + x.net, 0);
  const W = inMonth.filter((x) => x.net > 0), Lo = inMonth.filter((x) => x.net < 0);
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x.net, 0) / a.length : 0);
  const withF = inMonth.filter((x) => matchFicha(x, fichas)).length;
  const rev = inMonth.filter((x) => reviews[x.id]).length;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');

  // calendario (lunes primero, total semanal)
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells = [];
  let wk = 0;
  const maxAbs = Math.max(1, ...Object.values(byDay).map((a) => Math.abs(a.reduce((s, x) => s + x.net, 0))));
  for (let i = 0; i < lead; i++) cells.push('<div class="em" aria-hidden="true"></div>');
  for (let dnum = 1; dnum <= days; dnum++) {
    const key = `${S.month}-${String(dnum).padStart(2, '0')}`;
    const list = byDay[key];
    if (list) {
      const v = list.reduce((s, x) => s + x.net, 0);
      wk += v;
      cells.push(`<button data-day="${key}" aria-pressed="${S.selDay === key}" class="${v > 0 ? 'g' : v < 0 ? 'r' : ''}${Math.abs(v) > maxAbs * 0.5 ? ' x' : ''}" aria-label="${dayLabel(key)}: ${money(v)}, ${list.length}"><b>${dnum}</b><span>${money(v)}</span><b>${list.length}</b></button>`);
    } else cells.push(`<div class="em" style="opacity:.55;border-style:solid"><b class="mute" style="font:500 11.5px var(--mono)">${dnum}</b></div>`);
    const col = (lead + dnum - 1) % 7;
    if (col === 6 || dnum === days) {
      if (col !== 6) for (let k = col + 1; k <= 6; k++) cells.push('<div class="em" aria-hidden="true"></div>');
      cells.push(`<div class="wk"><span class="small">${l.week}</span><b class="num ${cls(wk)}">${money(wk)}</b></div>`);
      wk = 0;
    }
  }
  const prevKey = (() => { const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); })();
  const nextKey = (() => { const d = new Date(Date.UTC(y, m, 1)); return d.toISOString().slice(0, 7); })();
  const minKey = monthKey(chiDate(Date.now() - 61 * 86400e3));

  const dayList = (S.selDay && byDay[S.selDay] || []).slice().sort((a, b) => (a.openedAt || 0) - (b.openedAt || 0));
  const sel = S.selTrade ? trades.find((x) => x.id === S.selTrade) : null;
  const note = S.trades && S.trades.note ? l.tradeNote[S.trades.note] : '';

  $('#v-journal').innerHTML = `<div class="jhead"><h1>${l.jT}</h1>
    <div class="monthnav"><button class="btn ghost iconbtn" data-month="${prevKey}" ${prevKey < minKey ? 'disabled' : ''} aria-label="‹">${ic('chevron-left')}</button><b>${esc(l.month(new Date(Date.UTC(y, m - 1, 15))))}</b><button class="btn ghost iconbtn" data-month="${nextKey}" ${nextKey > nowKey ? 'disabled' : ''} aria-label="›">${ic('chevron-right')}</button>
    <button class="btn ghost iconbtn" data-act="refreshTrades" aria-label="${l.retry}">${ic('refresh-cw')}</button></div></div>
    <p class="small" style="margin:0">${l.jP} ${S.trades && S.trades.at ? '· ' + l.updated(l.ago(minsAgo(S.trades.at))) : ''}${note ? ' · ' + note : ''}</p>${quoteP('journal', 0, 'sm')}
    ${S.trades == null ? '<div class="lw skel" style="margin-top:14px"></div>' : `
    <div class="stats4" style="margin-top:14px">
      <div><span>${l.sNet}</span><b class="${cls(net)}">${money(net)}</b></div>
      <div><span>${l.sTrades}</span><b>${inMonth.length}</b></div>
      <div><span>${l.sWin}</span><b>${pct(W.length, inMonth.length)}</b></div>
      <div><span>${l.sAvg}</span><b style="font-size:15px;white-space:nowrap"><span class="up">${money(avg(W))}</span> / <span class="down">${money(avg(Lo))}</span></b></div>
      <div><span>${l.sFicha}</span><b>${pct(withF, inMonth.length)}</b></div>
      <div><span>${l.sReview}</span><b>${pct(rev, inMonth.length)}</b></div>
    </div>
    ${journalExtras(inMonth)}
    <div class="jgrid">
      <div class="card"><div class="cal">${l.wd.map((w) => `<span class="hd">${w}</span>`).join('')}<span class="hd hdw">${l.week}</span>${cells.join('')}</div>
        ${!inMonth.length ? `<p class="mute">${l.noData}</p>` : ''}</div>
      <div class="card"><div class="ch"><h2>${ic('notebook-pen')}${S.selDay ? l.dayTrades(esc(dayLabel(S.selDay))) : l.pickDay}</h2></div>
        ${S.selDay ? (dayList.length ? dayList.map((x) => tradeRow(x, fichas, reviews)).join('') : `<p class="mute">${l.noTradesDay}</p>`) : ''}</div>
    </div>
    <div class="card" style="margin-top:18px" id="detail">${sel ? detailHTML(sel, fichas, reviews) : `<div class="ch"><h2>${ic('notebook-pen')}${l.detailT}</h2></div><p class="mute">${l.pickTrade}</p>`}</div>`}`;
  bindReview(sel);
  if (sel) { mountReplay(sel, matchFicha(sel, fichas)); mountEntry(sel); mountShot(sel); }
}
function tradeRow(x, fichas, reviews) {
  const l = t();
  const f = matchFicha(x, fichas);
  return `<button class="trade" data-trade="${esc(x.id)}" aria-current="${S.selTrade === x.id}">
    <span class="t">${x.openedAt ? chiHM(x.openedAt) : '—'}</span>
    <span><b>${esc(x.fam)}</b> <span class="tag ${x.side === 'short' ? 'down' : 'up'}">${x.side === 'short' ? l.short : l.long}</span></span>
    <span class="pnl ${cls(x.net)}">${money(x.net)}</span>
    <span class="why"><span class="tag ${f ? 'up' : 'warn'}">${f ? l.withFicha : l.withoutFicha}</span>${reviews[x.id] ? `<span class="tag">${ic('circle-check')} ${l.reviewed}</span>` : ''}</span></button>`;
}
function detailHTML(x, fichas, reviews) {
  const l = t();
  const f = matchFicha(x, fichas);
  const r = reviews[x.id] || {};
  const dur = x.openedAt && x.closedAt ? l.dur(Math.max(0, Math.round((x.closedAt - x.openedAt) / 60000))) : '—';
  return `<div class="ch"><h2>${ic('notebook-pen')}${l.detailT} · ${esc(x.fam)} ${x.side === 'short' ? l.short : l.long}</h2><span class="pnl num ${cls(x.net)}" style="font-weight:700">${money(x.net)}</span></div>
   <div class="two">
    <dl class="kv detail">
      <dt>${l.acct}</dt><dd>${esc(x.acctName || x.acct)}</dd>
      <dt>${l.opened}</dt><dd class="num">${x.openedAt ? chiHM(x.openedAt) : '—'} · ${px(x.entry)}</dd>
      <dt>${l.closed}</dt><dd class="num">${x.closedAt ? chiHM(x.closedAt) : '—'} · ${px(x.exit)}</dd>
      <dt>${l.size}</dt><dd class="num">${px(x.size)}</dd>
      <dt>${l.duration}</dt><dd>${dur}</dd>
      <dt>${l.exitBy}</dt><dd>${esc(l.reasons[x.reason] || x.reason || '—')}</dd>
      <dt>${l.fees}</dt><dd class="num">${money(-x.fees, false)}</dd>
      <dt>${l.fichaMatch}</dt><dd>${f ? `<span class="num">${chiHM(f.at)} · ${px(f.entry)} / ${px(f.stop)}${f.target != null ? ' / ' + px(f.target) : ''}</span>${f.rr != null ? ` · ${l.rr} ${f.rr}` : ''}${f.setup ? ' · ' + esc(f.setup) : ''}` : `<span class="warn">${l.withoutFicha}</span>`}</dd>
    </dl>
    <form id="rform" class="fform" style="grid-template-columns:minmax(0,1fr)" novalidate>
      <label>${l.setup}<input type="text" name="setup" maxlength="80" value="${esc(r.setup || (f && f.setup) || '')}"></label>
      <div><span class="small">${l.emotion}</span><div class="faces" role="group" aria-label="${l.emotion}" style="margin-top:6px">${Object.keys(EMO_ICON).map((k) => `<button type="button" data-emo="${k}" aria-pressed="${r.emotion === k}" aria-label="${l.emotions[k]}" title="${l.emotions[k]}">${ic(EMO_ICON[k])}</button>`).join('')}</div></div>
      <div><span class="small">${l.kept}</span><div class="yn" style="margin-top:6px"><button type="button" data-kept="yes" aria-pressed="${r.kept === true}">${l.yes}</button><button type="button" data-kept="no" aria-pressed="${r.kept === false}">${l.no}</button></div></div>
      <label>${l.oneLine}<textarea name="note" maxlength="500">${esc(r.note || '')}</textarea></label>
      <div><span class="small">${l.shotT}</span><div class="shot" id="shotBox">${r.shot ? `<span class="small">${l.replayLoading}</span>` : ''}</div>
        <label class="btn sm ghost" style="margin-top:6px">${ic('log-in')}${r.shot ? l.shotChange : l.shotAdd}<input type="file" accept="image/*" id="shotIn" hidden></label>${r.shot ? ` <button type="button" class="btn sm ghost" data-act="shotDel">${l.shotDel}</button>` : ''}</div>
      <div class="gatefoot"><button type="submit" class="btn gold">${ic('circle-check')}${l.saveReview}</button></div>
    </form></div>
   <div class="entryctx" id="entryCtx" style="margin-top:12px"><p class="small" style="margin:0"><b>${l.ecT}</b> ${l.replayLoading}</p></div>
   <div style="margin-top:14px"><div class="row"><span class="small">${l.replayT}</span><button type="button" class="btn sm" data-act="replay" disabled>${ic('play')}${l.replay}</button></div>
    <div class="lw" id="replay" style="margin-top:8px"><span class="lg">${l.replayLoading}</span></div>
    <p class="note" style="margin:6px 0 0">${l.replayNote}</p></div>`;
}
const draft = { emotion: '', kept: null };
function bindReview(sel) {
  const form = $('#rform');
  if (!form || !sel) return;
  const fin = $('#shotIn');
  if (fin) fin.addEventListener('change', async () => {
    const f = fin.files && fin.files[0];
    if (!f) return;
    let data;
    try { data = await shrinkImage(f); } catch { toast(t().saveFail); return; }
    if (data.length > 800000) { toast(t().shotBig); return; }
    await saveShot(sel, data);
  });
  const del = form.querySelector('[data-act=shotDel]');
  if (del) del.addEventListener('click', () => saveShot(sel, ''));
  const r = (S.data.reviews || {})[sel.id] || {};
  draft.emotion = r.emotion || ''; draft.kept = r.kept === undefined ? null : r.kept;
  form.addEventListener('click', (e) => {
    const emo = e.target.closest('[data-emo]');
    if (emo) { draft.emotion = emo.dataset.emo; form.querySelectorAll('[data-emo]').forEach((b) => b.setAttribute('aria-pressed', String(b === emo))); }
    const k = e.target.closest('[data-kept]');
    if (k) { draft.kept = k.dataset.kept === 'yes'; form.querySelectorAll('[data-kept]').forEach((b) => b.setAttribute('aria-pressed', String(b === k))); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      const j = await api('review', { body: { id: sel.id, setup: fd.get('setup'), note: fd.get('note'), emotion: draft.emotion, kept: draft.kept } });
      S.data.reviews = { ...(S.data.reviews || {}), [sel.id]: j.review };
      toast(t().reviewSaved);
      coachCapture(sel, j.review);
      renderJournal();
    } catch { toast(t().saveFail); }
  });
}

// La razon y la emocion de cada trade de hoy tambien llegan a la revision del Coach (trader-os-bus),
// por el mismo camino que usaba La Mesa. Es lo unico que la API de MFP no ve.
function coachCapture(tr, rv) {
  if (!tr || !tr.openedAt || chiDate(tr.openedAt) !== today() || !rv) return;
  const reason = [rv.setup, rv.note].filter(Boolean).join(' · ').slice(0, 1200);
  if (!reason && !rv.emotion) return;
  fetch('/api/tos-capture', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ acct: tr.acct || '', openedAt: tr.openedAt, date: today(), sym: tr.fam, side: tr.side, entry: tr.entry, pnl: tr.net, reason, emotion: rv.emotion || '' }) })
    .then((r) => { if (r.ok) toast(t().x.coachCap); }).catch(() => {});
}

// ---------- lo que marcaban tus indicadores al entrar ----------
async function mountEntry(tr) {
  const el = $('#entryCtx');
  if (!el || !tr.openedAt) return;
  let ctx = null;
  try { ctx = (await api('entry', { query: `&fam=${encodeURIComponent(tr.fam)}&t=${tr.openedAt}` })).ctx; } catch { ctx = null; }
  if (!el.isConnected) return;
  const l = t();
  if (!ctx) { el.innerHTML = `<p class="small mute" style="margin:0"><b>${l.ecT}</b> ${l.ecNone}</p>`; return; }
  const a = ctx.at || {}, out = [];
  if (ctx.vote) out.push(l.ecBias(l.bDir[ctx.vote.dir], (ctx.vote.score > 0 ? '+' : '') + ctx.vote.score, (tr.side === 'long' && ctx.vote.dir === 'SHORT') || (tr.side === 'short' && ctx.vote.dir === 'LONG')));
  if (a.vwap != null && a.c != null) out.push(l.ecVwap(px(Math.abs(a.c - a.vwap)), a.c >= a.vwap));
  if (a.ema20 != null && a.ema50 != null) out.push(l.ecCloud(a.ema20 > a.ema50));
  const lv = ['pdh', 'pdl', 'onh', 'onl', 'asH', 'asL', 'ibh', 'ibl', 'do'].filter((k) => a[k] != null).map((k) => ({ k, d: a.c - a[k] })).sort((x, y) => Math.abs(x.d) - Math.abs(y.d))[0];
  if (lv && a.atr5) out.push(l.ecLevel(LV(lv.k), px(Math.abs(lv.d)), lv.d >= 0, Math.abs(lv.d) <= a.atr5));
  if (a.chopIdx != null) out.push(l.ecChop(Math.round(a.chopIdx)));
  if (a.stretchAtr != null) out.push(l.ecStretch((+a.stretchAtr).toFixed(1)));
  if (a.vix != null) out.push(l.ecVix(px(a.vix)));
  out.push(ctx.zone ? l.ecZone(ctx.zone.grade || '—', ctx.zone.side === 'short' ? l.short : l.long, px(ctx.zone.lo), px(ctx.zone.hi)) : l.ecNoZone);
  el.innerHTML = `<p class="small" style="margin:0 0 4px"><b>${l.ecT}</b> ${esc(l.ecAt(chiHM(ctx.barAt + 5 * 60e3)))}</p><ul class="eclist">${out.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

// ---------- captura opcional del trade ----------
async function mountShot(tr) {
  const box = $('#shotBox'), r = (S.data.reviews || {})[tr.id];
  if (!box || !r || !r.shot) return;
  let j = null;
  try { j = await api('shot', { query: `&id=${encodeURIComponent(tr.id)}` }); } catch { j = null; }
  if (!box.isConnected) return;
  box.innerHTML = j && j.shot && /^data:image\//.test(j.shot.data) ? `<img src="${j.shot.data}" alt="${esc(t().shotAlt)}">` : '';
}
// reduce la imagen en la pagina (lado largo 1280 px, JPEG) para que pese poco
function shrinkImage(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onerror = () => rej(new Error('read'));
    fr.onload = () => {
      const src = String(fr.result);
      const img = new Image();
      img.onload = () => {
        try {
          const k = Math.min(1, 1280 / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          res(c.toDataURL('image/jpeg', 0.82));
        } catch { res(src); }
      };
      img.onerror = () => res(src);
      img.src = src;
    };
    fr.readAsDataURL(file);
  });
}
async function saveShot(tr, data) {
  try {
    const j = await api('shot', { body: { id: tr.id, data } });
    S.data.reviews = { ...(S.data.reviews || {}), [tr.id]: j.review };
    toast(data ? t().shotSaved : t().shotGone);
    renderJournal();
  } catch (e) { toast(e.code === 'shot-invalid' ? t().shotBig : t().saveFail); }
}

// ---------- ajustes ----------
function openSettings(first = false) {
  const l = t(), s = S.data.settings, d = $('#drawer');
  d.querySelector('.in').innerHTML = `<div class="row"><h3 id="drT">${first ? l.firstT : l.setT}</h3>${first ? '' : `<button class="btn ghost" data-act="drawerClose" aria-label="${l.close}">${ic('x')}</button>`}</div>
    ${first ? `<p class="small" style="margin:0">${l.firstP}</p>` : ''}
    <form id="sform" novalidate>
      <label>${l.name}<input type="text" name="name" maxlength="40" value="${esc(s.name)}"></label>
      <label>${l.why}<textarea name="why" maxlength="400">${esc(s.why)}</textarea></label>
      <label>${l.risk}<input type="number" name="riskUsd" min="1" step="any" inputmode="decimal" value="${s.riskUsd}"></label>
      <label>${l.dayLoss}<input type="number" name="dayLossUsd" min="1" step="any" inputmode="decimal" value="${s.dayLossUsd}"></label>
      <label>${l.maxTrades}<input type="number" name="maxTrades" min="1" max="50" step="1" inputmode="numeric" value="${s.maxTrades}"></label>
      <label>${l.pauseMinL}<input type="number" name="pauseMin" min="1" max="240" step="1" inputmode="numeric" value="${s.pauseMin}"></label>
      <label class="inline"><input type="checkbox" name="autoPause" ${s.autoPause ? 'checked' : ''}>${l.autoPause}</label>
      <label class="inline"><input type="checkbox" name="focusR" ${s.focusR ? 'checked' : ''}>${l.setFocus}</label>
      <label>${l.setSessions}<textarea name="sessions">${esc(spansToText(s.sessions))}</textarea></label>
      <label>${l.setBlocks}<textarea name="blocks">${esc(spansToText(s.blocks))}</textarea></label>
      <label>${l.setRitual}<input type="time" name="ritualHour" value="${esc(s.ritualHour || '')}"></label>
      <label>${l.setPrice}<input type="number" name="accountPrice" min="0" step="any" inputmode="decimal" value="${s.accountPrice || ''}"></label>
      <label>${l.x.capLbl}<input type="number" name="monthCap" min="0" step="any" inputmode="decimal" value="${s.monthCap || ''}"></label>
      <div class="field"><span>${l.setAvatar}</span><div class="row" style="justify-content:flex-start;gap:10px">${s.avatar ? `<div class="avatar" style="background-image:url('${esc(s.avatar)}')"></div>` : ''}<input type="file" id="avatarFile" accept="image/*">${s.avatar ? `<button type="button" class="btn sm ghost" data-act="avatarDel">${l.setAvatarDel}</button>` : ''}</div></div>
      <label>${l.lang}<select name="lang"><option value="es" ${S.lang === 'es' ? 'selected' : ''}>Español</option><option value="en" ${S.lang === 'en' ? 'selected' : ''}>English</option></select></label>
      <p class="err" id="serr" hidden></p>
      <button type="submit" class="btn gold">${l.saveSet}</button>
      <div class="sep"></div>
      <div class="field"><b style="color:var(--ink)">${ic('bell-ring')} ${l.pushT}</b><p class="small" style="margin:0">${l.pushP}</p>
        <p class="small" id="pushState" style="margin:0"></p>
        <button type="button" class="btn" data-act="pushToggle" id="pushBtn" disabled>${l.pushOn}</button>
        <p class="note" style="margin:0">${l.pushIos}</p></div>
      <div class="sep"></div>
      <button type="button" class="btn ghost" data-act="signout">${ic('log-out')}${l.signOut}</button>
    </form>`;
  d.hidden = false;
  d.querySelector('input').focus();
  paintPush();
  $('#sform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    body.autoPause = fd.get('autoPause') === 'on';
    body.focusR = fd.get('focusR') === 'on';
    body.sessions = textToSpans(fd.get('sessions'));
    body.blocks = textToSpans(fd.get('blocks'));
    body.accountPrice = +fd.get('accountPrice') || 0;
    body.monthCap = +fd.get('monthCap') || 0;
    try {
      const j = await api('settings', { body });
      S.data.settings = j.settings; S.data.firstRun = false;
      setLang(j.settings.lang, false);
      d.hidden = true;
      toast(t().setSaved);
      render();
    } catch { const er = $('#serr'); er.hidden = false; er.textContent = t().saveFail; }
  });
}

// ---------- guardian de cuentas ----------
// Regla de consistencia de MFP: la regla viene en la politica de la cuenta. Si trae un porcentaje,
// se compara tu mejor dia contra la ganancia del ciclo (desde el ultimo retiro o desde que abriste la cuenta).
function consInfo(a) {
  const rule = (a.rules || []).find((r) => /consist/i.test(`${r.id} ${r.name || ''}`));
  if (!rule) return null;
  const params = { ...(rule.parameters || {}) };
  const k = Object.keys(params).find((x) => typeof params[x] === 'number' && /pct|percent|ratio|share|max|limit|threshold/i.test(x)) || Object.keys(params).find((x) => typeof params[x] === 'number');
  const raw = k ? params[k] : null;
  const lim = raw == null ? null : raw > 1 ? raw / 100 : raw;
  const paid = (S.data.payouts || []).filter((p) => p.accountId === a.id).map((p) => p.at);
  const start = Math.max(0, ...paid, a.createdAt || 0);
  const T = allTrades().filter((x) => x.acct === a.id && x.closedAt > start);
  const by = {};
  for (const x of T) by[chiDate(x.closedAt)] = (by[chiDate(x.closedAt)] || 0) + x.net;
  const days = Object.entries(by), total = days.reduce((t, [, v]) => t + v, 0);
  const best = days.reduce((m, d) => (d[1] > m[1] ? d : m), ['', -Infinity]);
  const st = rule.status || {}, sk = Object.keys(st).find((x) => typeof st[x] === 'number' && /pct|percent|ratio|current|value/i.test(x));
  const out = { name: rule.name || rule.id, lim, total, best: best[1] > 0 ? best : null, mfp: sk ? (st[sk] > 1 ? st[sk] : st[sk] * 100) : null };
  if (lim && total > 0 && out.best) {
    out.pct = out.best[1] / total;
    out.need = out.pct > lim ? out.best[1] / lim - total : 0;
  }
  return out;
}
function consHTML(a) {
  const l = t(), c = consInfo(a);
  if (!c) return '';
  let txt;
  if (c.lim == null) txt = l.guardConsRule(c.name);
  else if (!(c.total > 0) || !c.best) txt = l.guardConsNoGain;
  else txt = `${l.guardConsTxt(money(c.best[1], false), Math.round(c.pct * 100) + '%', Math.round(c.lim * 100) + '%')} ${c.need > 0 ? l.guardConsNeed(money(c.need, false)) : l.guardConsOk}`;
  if (c.mfp != null) txt += ' ' + l.guardConsMfp(Math.round(c.mfp) + '%');
  const bar = c.lim && c.pct != null ? `<div class="row small"><span>${esc(l.x.guCons(Math.round(c.lim * 100) + '%'))}</span><span class="num ${c.pct > c.lim ? 'down' : ''}">${esc(l.x.guConsOf(Math.round(c.pct * 100) + '%'))}</span></div><div class="prog"><i style="width:${Math.min(100, (c.pct / c.lim) * 100)}%;background:${c.pct > c.lim ? 'var(--down)' : c.lim - c.pct <= 0.03 ? 'var(--warn)' : 'var(--up)'}"></i></div>${c.pct > c.lim ? `<span class="small down">${l.x.guConsOver}</span>` : c.lim - c.pct <= 0.03 ? `<span class="small warn">${l.x.guConsNear}</span>` : ''}` : '';
  return `<div class="row"><span class="small">${l.guardCons}</span><span class="small ${c.need > 0 ? 'warn' : ''}" style="text-align:right">${esc(txt)}</span></div>${bar}`;
}
function guardCard() {
  const l = t(), s = S.data.settings;
  const accts = (S.data.accounts || []).filter((a) => a.status === 'active');
  const read = S.data.accountsAt ? l.guardRead(l.ago(minsAgo(S.data.accountsAt))) : '';
  const tone = (room) => (room == null ? '' : room < s.riskUsd ? 'down' : room < 2 * s.riskUsd ? 'warn' : 'up');
  const bar = (room, lim) => (room == null || !lim ? '' : `<div class="prog"><i style="width:${Math.max(0, Math.min(100, (room / lim) * 100))}%;background:${room < s.riskUsd ? 'var(--down)' : room / lim < 0.5 ? 'var(--warn)' : 'var(--up)'}"></i></div>`);
  const row = (label, room, lim) => room == null ? '' : `<div class="row"><span class="small">${label}</span><span><b class="num ${tone(room)}">${money(room, false)}</b> <span class="small">${l.guardTrades(Math.floor(room / s.riskUsd))}</span></span></div>${bar(room, lim)}`;
  // el limite de cada regla: el de MFP si lo trae, si no lo que queda mas lo que ya se uso hoy
  const ruleNum = (a, re) => { const r = (a.rules || []).find((q) => re.test(`${q.id} ${q.name || ''}`)); const P = (r && r.parameters) || {}; const k = Object.keys(P).find((q) => typeof P[q] === 'number' && /amount|limit|max|usd|value/i.test(q)); return k ? P[k] : null; };
  return `<div class="card"><div class="ch"><h2>${ic('shield')}${l.guardT}</h2></div>
    ${accts.length ? accts.map((a) => {
      const r = a.risk || {};
      const open = a.open || [];
      const pnl = a.balance != null && a.startingBalance ? a.balance - a.startingBalance : null;
      return `<div class="zone"><div class="row"><b>${esc(String(a.name || '').replace(/ Challenge$/, ''))} · ${esc(a.number || '')}</b><span class="tag">${a.stage === 'funded' ? l.funded : l.evaluation}</span></div>
        ${pnl != null ? `<div class="row"><span class="small">${money(a.balance, false)}</span><b class="num ${cls(pnl)}">${money(pnl)}</b></div>` : ''}
        ${row(l.guardDay, r.daily_loss_room, ruleNum(a, /daily|diari/i) || (r.daily_loss_room != null ? r.daily_loss_room + Math.max(0, -netOf(todayTrades().filter((q) => q.acct === a.id))) : null))}${row(l.guardMax, r.max_drawdown_room, ruleNum(a, /drawdown|trailing|max.?loss/i) || (r.max_drawdown_room != null && pnl != null ? r.max_drawdown_room + Math.max(0, -pnl) : null))}${consHTML(a)}
        ${a.inactivity && a.inactivity.daysLeft != null && a.inactivity.daysLeft <= 5 ? `<span class="small warn">${l.guardInact(a.inactivity.daysLeft)}</span>` : ''}
        ${open.length ? `<span class="small">${l.guardOpen(open.length)}: ${open.map((p) => `${esc(p.fam)} ${p.side === 'short' ? l.short : l.long}${p.stop ? '' : ` <b class="down">${l.guardNoStop}</b>`}`).join(', ')}</span>` : ''}</div>`;
    }).join('') : `<p class="mute">${l.guardNone}</p>`}
    <span class="small">${read}</span></div>`;
}

// ---------- noticias ----------
function newsBanner() {
  const lock = newsLock();
  if (!lock || !S.data.day.gate.openAt) return '';
  return `<div class="alarm">${ic('newspaper')}<span>${esc(t().newsLockOpen(lock.title, chiHM(lock.until)))}</span></div>`;
}
function newsCard() {
  const l = t(), now = Date.now();
  const head = `<div class="ch"><h2>${ic('newspaper')}${l.newsT}</h2></div>`;
  if (S.news === undefined) return `<div class="card">${head}<div class="lw skel sm"></div></div>`;
  if (S.news === null) return `<div class="card">${head}<p class="mute">${l.newsFail}</p></div>`;
  const list = ((newsAll()).filter((e) => e.currency === 'USD' && e.ts > now - 30 * 60e3 && e.ts < now + 24 * 3600e3)).slice(0, 6);
  const lock = newsLock(), nx = nextHigh(now), X = l.x;
  return `<div class="card ${lock ? 'hot' : ''}">${head}
    ${nx ? `<div class="row"><span><span class="small">${X.nwNext}</span><br><b>${chiHM(nx.ts)} · ${esc(nx.title)}</b></span><span class="tag ${lock ? 'down' : 'warn'}">USD · ${l.high}</span></div>
      <div class="big num ${lock ? 'down' : ''}" style="font-size:38px" data-cdbig="${nx.ts}">${nx.ts > now ? mmss(nx.ts - now) : X.nwOut}</div>
      <p class="${lock ? 'blocked' : 'small'}" style="margin:0">${lock ? X.nwLock : X.nwRule}</p>${lock ? `<p class="small" style="margin:0">${X.nwWhile}</p>` : ''}` : `<p class="small" style="margin:0">${X.nwNone}</p>`}
    ${list.length ? `<ul class="list">${list.map((e) => `<li><span><b class="num">${chiHM(e.ts)}</b> ${esc(e.title)} <span class="tag ${e.impact === 'high' ? 'warn' : ''}">${e.impact === 'high' ? l.high : l.medium}</span></span><span class="small num" data-cd="${e.ts}">${e.ts > now ? l.newsIn(cdText(e.ts - now)) : l.newsAgo(cdText(now - e.ts))}</span></li>`).join('')}</ul>` : `<p class="mute">${l.newsNone}</p>`}
    <span class="small">${l.newsRule}</span></div>`;
}

// ---------- reglas y costo de no seguirte ----------
// Cada trade se mide contra tus reglas de hoy. Ficha y puerta solo cuentan desde que usas TDL Command.
function rulesOf(trades) {
  const s = S.data.settings, fichas = allFichas();
  const gates = (S.trades && S.trades.gates) || {};
  if (S.data.day.gate.openAt && !gates[S.data.today]) gates[S.data.today] = S.data.day.gate.openAt;
  const since = s.since || Infinity;
  const all = ((S.trades && S.trades.trades) || []);
  const out = [];
  for (const tr of trades) {
    if (!tr.openedAt) { out.push({ tr, breaks: [] }); continue; }
    const day = chiDate(tr.openedAt);
    const dayAll = all.filter((x) => x.openedAt && chiDate(x.openedAt) === day);
    const before = dayAll.filter((x) => x.closedAt && x.closedAt <= tr.openedAt && x.id !== tr.id);
    const lastLoss = Math.max(0, ...before.filter((x) => x.net < 0).map((x) => x.closedAt));
    const idx = dayAll.filter((x) => x.openedAt < tr.openedAt || (x.openedAt === tr.openedAt && x.id < tr.id)).length;
    const realized = before.reduce((a, x) => a + x.net, 0);
    const breaks = [];
    if (tr.openedAt >= since) {
      if (!matchFicha(tr, fichas)) breaks.push('ficha');
      if (!gates[day] || tr.openedAt < gates[day]) breaks.push('gate');
    }
    if (lastLoss && tr.openedAt - lastLoss < s.pauseMin * 60e3) breaks.push('revenge');
    if (idx >= s.maxTrades) breaks.push('over');
    if (realized <= -s.dayLossUsd) breaks.push('limit');
    if (S.data.lostAt && chiDate(S.data.lostAt) === day && tr.openedAt > S.data.lostAt) breaks.push('lost');
    const on = s.rulesOn || [], om = chiMin(tr.openedAt);
    if (on.includes('nasia') && (om >= 17 * 60 || om < 2 * 60)) breaks.push('asia');
    if (on.includes('n810') && om >= 8 * 60 && om < 10 * 60) breaks.push('hours');
    if (on.includes('w15')) { const prevC = Math.max(0, ...dayAll.filter((x) => x.id !== tr.id && x.closedAt && x.closedAt <= tr.openedAt).map((x) => x.closedAt)); if (prevC && tr.openedAt - prevC < 15 * 60e3) breaks.push('wait'); }
    out.push({ tr, breaks });
  }
  const real = trades.reduce((a, x) => a + x.net, 0);
  const brokenNet = out.filter((o) => o.breaks.length).reduce((a, o) => a + o.tr.net, 0);
  const leaks = {};
  for (const o of out) for (const b of o.breaks) { (leaks[b] ||= { n: 0, net: 0 }); leaks[b].n++; leaks[b].net += o.tr.net; }
  return { items: out, real, rulesNet: real - brokenNet, cost: -brokenNet, leaks };
}

// ---------- revision semanal ----------
const mondayOf = (d) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function renderRevision() {
  const l = t();
  const nowWk = mondayOf(S.data.today);
  if (!S.week) S.week = nowWk;
  const wk = S.week, end = addDays(wk, 6);
  const minWk = mondayOf(chiDate(Date.now() - 61 * 86400e3));
  const all = (S.trades && S.trades.trades) || [];
  const tr = all.filter((x) => x.closedAt && chiDate(x.closedAt) >= wk && chiDate(x.closedAt) <= end).sort((a, b) => a.closedAt - b.closedAt);
  const r = S.trades ? rulesOf(tr) : null;
  const reviews = S.data.reviews || {};
  const fichas = allFichas();
  const W = tr.filter((x) => x.net > 0);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
  const refl = (S.data.weeks || {})[wk] || {};
  // emociones de lo revisado
  const emo = {};
  for (const x of tr) { const e = reviews[x.id] && reviews[x.id].emotion; if (e) { (emo[e] ||= { n: 0, net: 0 }); emo[e].n++; emo[e].net += x.net; } }
  const days = [...Array(7)].map((_, i) => addDays(wk, i)).map((d) => { const a = tr.filter((x) => chiDate(x.closedAt) === d); return { d, n: a.length, net: a.reduce((s, x) => s + x.net, 0) }; });
  const maxDay = Math.max(1, ...days.map((x) => Math.abs(x.net)));
  $('#v-revision').innerHTML = `<div class="jhead"><div><h1>${l.revT}</h1>${quoteP('semana', 0, 'sm')}</div>
    <div class="monthnav"><button class="btn ghost iconbtn" data-week="${addDays(wk, -7)}" ${addDays(wk, -7) < minWk ? 'disabled' : ''} aria-label="‹">${ic('chevron-left')}</button><b>${esc(l.revP(dayLabel(wk), dayLabel(end)))}</b><button class="btn ghost iconbtn" data-week="${addDays(wk, 7)}" ${addDays(wk, 7) > nowWk ? 'disabled' : ''} aria-label="›">${ic('chevron-right')}</button></div></div>
    <p class="small" style="margin:0">${l.rulesNote}</p>
    <div class="subtabs" role="tablist"><a href="#revision" role="tab" data-revtab="week" aria-selected="${S.revTab === 'week'}" ${S.revTab === 'week' ? 'aria-current="page"' : ''}>${l.tabWeek}</a><a href="#revision" role="tab" data-revtab="prog" aria-selected="${S.revTab === 'prog'}" ${S.revTab === 'prog' ? 'aria-current="page"' : ''}>${l.tabProg}</a></div>
    ${S.revTab === 'prog' ? (S.trades ? progressHTML() : '<div class="lw skel" style="margin-top:14px"></div>') : !r ? '<div class="lw skel" style="margin-top:14px"></div>' : `
    <div class="stats4" style="margin-top:14px">
      <div><span>${l.revReal}</span><b class="${cls(r.real)}">${money(r.real)}</b></div>
      <div><span>${l.revRules}</span><b class="${cls(r.rulesNet)}">${money(r.rulesNet)}</b></div>
      <div><span>${l.revCost}</span><b class="${r.cost > 0 ? 'down' : ''}">${money(Math.max(0, r.cost), false)}</b></div>
      <div><span>${l.sTrades}</span><b>${tr.length}</b></div>
      <div><span>${l.sWin}</span><b>${pct(W.length, tr.length)}</b></div>
      <div><span>${l.sFicha}</span><b>${pct(tr.filter((x) => matchFicha(x, fichas)).length, tr.length)}</b></div>
      <div><span>${l.sReview}</span><b>${pct(tr.filter((x) => reviews[x.id]).length, tr.length)}</b></div>
    </div>
    <div class="jgrid">
      <div class="card"><div class="ch"><h2>${ic('chart-line')}${l.revCurve}</h2></div>
        ${tr.length ? `<div class="lw sm" id="curve"></div><p class="small" style="margin:0"><span style="color:var(--gold2)">━</span> ${l.revRules} · <span style="color:var(--ink2)">━</span> ${l.revReal}</p>` : `<p class="mute">${l.noData}</p>`}</div>
      <div class="card"><div class="ch"><h2>${ic('scale')}${l.revLeaks}</h2></div>
        ${Object.keys(r.leaks).length ? `<ul class="list">${Object.entries(r.leaks).sort((a, b) => a[1].net - b[1].net).map(([k, v]) => `<li><span>${esc(l.leaks[k])} <span class="tag">${v.n}</span></span><b class="num ${cls(v.net)}">${money(v.net)}</b></li>`).join('')}</ul>` : `<p class="mute">${l.revLeakNone}</p>`}</div>
      <div class="card"><div class="ch"><h2>${ic('calendar-clock')}${l.revDays}</h2></div>
        <div class="bars">${days.map((x) => `<div class="br"><span>${esc(dayLabel(x.d))} <span class="small">${x.n || ''}</span></span><div class="tr"><i style="width:${(Math.abs(x.net) / maxDay) * 100}%;background:var(--${x.net >= 0 ? 'up' : 'down'})"></i></div><span class="v ${cls(x.net)}">${x.n ? money(x.net) : '—'}</span></div>`).join('')}</div></div>
      <div class="card"><div class="ch"><h2>${ic('smile')}${l.revEmo}</h2></div>
        ${Object.keys(emo).length ? `<ul class="list">${Object.entries(emo).map(([k, v]) => `<li><span>${ic(EMO_ICON[k])} ${l.emotions[k]} <span class="tag">${v.n}</span></span><b class="num ${cls(v.net)}">${money(v.net)}</b></li>`).join('')}</ul>` : `<p class="mute">${l.revEmoNone}</p>`}</div>
      ${estadoResHTML(tr)}
    </div>`}
    <div class="card" style="margin-top:18px" ${S.revTab === 'prog' ? 'hidden' : ''}><div class="ch"><h2>${ic('notebook-pen')}${l.revWrite}</h2></div>
      <form class="fform" id="wform" style="grid-template-columns:minmax(0,1fr)" novalidate>
        <label>${l.revGood}<textarea name="good" maxlength="500">${esc(refl.good || '')}</textarea></label>
        <label>${l.revChange}<textarea name="change" maxlength="500">${esc(refl.change || '')}</textarea></label>
        <label>${l.revRule}<input type="text" name="rule" maxlength="200" value="${esc(refl.rule || '')}"></label>
        <div class="gatefoot"><button type="button" class="btn gold" data-act="weekSave">${ic('circle-check')}${l.revSave}</button></div>
      </form></div>`;
  if (S.revTab === 'prog') { if (S.trades) mountProgress(); }
  else if (r && tr.length) mountCurve(r);
}
async function saveWeek() {
  const fd = new FormData($('#wform'));
  try {
    const j = await api('week', { body: { week: S.week, good: fd.get('good'), change: fd.get('change'), rule: fd.get('rule') } });
    S.data.weeks = { ...(S.data.weeks || {}), [S.week]: j.week };
    toast(t().revSaved);
  } catch { toast(t().saveFail); }
}

// ---------- graficos (Lightweight Charts de TradingView, archivo propio lwc.js) ----------
let lwcP = null;
function loadLWC() {
  if (window.LightweightCharts) return Promise.resolve(window.LightweightCharts);
  if (!lwcP) lwcP = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = '/command/lwc.js'; sc.onload = () => res(window.LightweightCharts); sc.onerror = rej; document.head.appendChild(sc); });
  return lwcP;
}
function chartOpts(el) {
  const tf = (sec) => chiHM(sec * 1000);
  return {
    width: el.clientWidth || 600, height: el.clientHeight || 280,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#a3aab5', fontFamily: 'JetBrains Mono, monospace', fontSize: (el.clientWidth || 600) < 420 ? 12 : 11 },
    grid: { vertLines: { color: 'rgba(255,255,255,.04)' }, horzLines: { color: 'rgba(255,255,255,.05)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,.1)' },
    timeScale: { borderColor: 'rgba(255,255,255,.1)', timeVisible: true, secondsVisible: false, tickMarkFormatter: tf },
    localization: { timeFormatter: tf },
    crosshair: { mode: 0 }
  };
}
function autoWidth(chart, el) {
  if (!window.ResizeObserver) return;
  const ro = new ResizeObserver(() => { if (!el.isConnected) { ro.disconnect(); return; } chart.applyOptions({ width: el.clientWidth }); });
  ro.observe(el);
}
async function mountCurve(r) {
  const el = $('#curve');
  if (!el) return;
  let LW;
  try { LW = await loadLWC(); } catch { el.classList.add('fail'); return; }
  if (!el.isConnected) return;
  const chart = LW.createChart(el, chartOpts(el));
  autoWidth(chart, el);
  const real = chart.addLineSeries({ color: '#c9c3b6', lineWidth: 2, priceLineVisible: false });
  const rules = chart.addLineSeries({ color: '#e6b964', lineWidth: 2, priceLineVisible: false });
  let a = 0, b = 0, last = 0;
  const A = [], B = [];
  for (const o of r.items) {
    let tm = Math.floor(o.tr.closedAt / 1000);
    if (tm <= last) tm = last + 1;
    last = tm;
    a += o.tr.net; if (!o.breaks.length) b += o.tr.net;
    A.push({ time: tm, value: +a.toFixed(2) }); B.push({ time: tm, value: +b.toFixed(2) });
  }
  real.setData(A); rules.setData(B);
  chart.timeScale().fitContent();
}

let RP = null;   // replay en curso { chart, series, bars, n, timer }
async function mountReplay(tr, ficha) {
  const el = $('#replay');
  if (!el || !tr.openedAt) return;
  clearInterval(RP && RP.timer); RP = null;
  const from = tr.openedAt - 45 * 60e3, to = (tr.closedAt || tr.openedAt) + 30 * 60e3;
  let data, LW;
  try { [data, LW] = await Promise.all([api('bars', { query: `&fam=${encodeURIComponent(tr.fam)}&from=${from}&to=${Math.min(to, from + 2 * 86400e3 - 1)}` }), loadLWC()]); }
  catch { el.innerHTML = `<span class="lg">${t().replayNone}</span>`; return; }
  if (!el.isConnected || S.selTrade !== tr.id) return;
  const rows = data.bars || [];
  if (!rows.length) { el.innerHTML = `<span class="lg">${t().replayNone}</span>`; return; }
  // los perps de MFP no valen lo mismo que el futuro: se mueve todo por la diferencia en la vela de entrada
  const at = rows.filter((x) => x[0] * 1000 <= tr.openedAt).pop() || rows[0];
  const off = tr.entry ? tr.entry - at[4] : 0;
  const bars = rows.map((x) => ({ time: x[0], open: x[1] + off, high: x[2] + off, low: x[3] + off, close: x[4] + off }));
  el.innerHTML = '';
  const chart = LW.createChart(el, chartOpts(el));
  autoWidth(chart, el);
  const series = chart.addCandlestickSeries({ upColor: '#5fb88a', downColor: '#d97a70', borderVisible: false, wickUpColor: '#5fb88a', wickDownColor: '#d97a70', priceLineVisible: false });
  series.setData(bars);
  const l = t();
  const line = (price, color, title) => price != null && series.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title });
  line(tr.entry, '#c9c3b6', l.entry);
  if (ficha) { line(ficha.stop, '#d97a70', l.stop); line(ficha.target, '#5fb88a', l.target); }
  const barAt = (ms) => { const b = bars.filter((x) => x.time * 1000 <= ms).pop(); return b ? b.time : bars[0].time; };
  const long = tr.side !== 'short';
  const marks = [{ time: barAt(tr.openedAt), position: long ? 'belowBar' : 'aboveBar', color: '#e6b964', shape: long ? 'arrowUp' : 'arrowDown', text: l.entry }];
  if (tr.closedAt) marks.push({ time: barAt(tr.closedAt), position: long ? 'aboveBar' : 'belowBar', color: tr.net >= 0 ? '#5fb88a' : '#d97a70', shape: 'circle', text: money(tr.net) });
  marks.sort((a, b) => a.time - b.time);
  series.setMarkers(marks);
  chart.timeScale().fitContent();
  RP = { chart, series, bars, marks, timer: null };
  const btn = $('[data-act=replay]'); if (btn) btn.disabled = false;
}
function playReplay() {
  if (!RP) return;
  clearInterval(RP.timer);
  let n = Math.min(10, RP.bars.length);
  RP.series.setMarkers([]);
  RP.series.setData(RP.bars.slice(0, n));
  RP.chart.timeScale().fitContent();
  RP.timer = setInterval(() => {
    n++;
    if (n > RP.bars.length || !$('#replay')) { clearInterval(RP.timer); return; }
    RP.series.update(RP.bars[n - 1]);
    const t0 = RP.bars[n - 1].time;
    RP.series.setMarkers(RP.marks.filter((m) => m.time <= t0));
  }, RM() ? 40 : 220);
}

// ---------- avisos al telefono ----------
const pushOK = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function pushSub() {
  if (!pushOK()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/command/');
  return reg ? reg.pushManager.getSubscription() : null;
}
async function paintPush(msg) {
  const st = [...document.querySelectorAll('#pushState,[data-push-state]')], btns = [...document.querySelectorAll('#pushBtn,[data-push-btn]')];
  if (!st.length && !btns.length) return;
  const l = t();
  const set = (txt, label, on, dis) => { st.forEach((x) => { x.textContent = txt; }); btns.forEach((b) => { b.disabled = dis; b.dataset.on = on ? '1' : ''; if (label) b.textContent = label; }); };
  if (!pushOK()) { set(l.pushNo, null, false, true); return; }
  let sub = null;
  try { sub = await pushSub(); } catch { sub = null; }
  set(msg || (sub ? l.pushIsOnShort : Notification.permission === 'denied' ? l.pushDenied : ''), sub ? l.pushOff : l.pushOn, !!sub, false);
}
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function togglePush() {
  const l = t(), btn = document.activeElement && document.activeElement.matches('[data-push-btn],#pushBtn') ? document.activeElement : ($('#pushBtn') || $('[data-push-btn]'));
  if (btn) btn.disabled = true;
  try {
    const tk = await token();
    if (btn && btn.dataset.on) {
      const sub = await pushSub();
      if (sub) {
        await fetch('/api/push-subscribe', { method: 'DELETE', headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
        await sub.unsubscribe();
      }
      return paintPush();
    }
    const reg = await navigator.serviceWorker.register('/command/sw.js', { scope: '/command/' });
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return paintPush(perm === 'denied' ? l.pushDenied : '');
    const { publicKey } = await (await fetch('/api/push-subscribe')).json();
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
    const r = await fetch('/api/push-subscribe?test=1', { method: 'POST', headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), prefs: { lang: S.lang } }) });
    if (!r.ok) throw new Error('subscribe');
    return paintPush(l.pushIsOn);
  } catch { paintPush(l.pushFail); }
}

// ================= v3: modos, tarjetas de la demo, progreso =================
const MODES = ['antes', 'durante', 'despues'];
const MODE_CARDS = {
  antes: ['puerta', 'plan', 'acuerdo', 'estado', 'huella', 'noticias', 'contexto', 'lectura', 'pulso', 'zonas', 'sesgo', 'dia', 'escenarios', 'rutina', 'reglas', 'setups', 'pregunta', 'movil', 'cuentas', 'senales'],
  durante: ['ficha', 'huella', 'vivo', 'tudia', 'guardian', 'zonas', 'sesgo', 'alerta', 'senales', 'lectura', 'noticias', 'tamano', 'dia', 'cuentas', 'puerta'],
  despues: ['cierre', 'costo', 'tudia', 'revdia', 'racha', 'setups', 'pregunta', 'dinero', 'ritual', 'lab', 'salud', 'escenarios', 'reglas', 'dia', 'movil']
};
const CARD_ICON = { acuerdo: 'notebook-pen', contexto: 'globe', pulso: 'chart-line', salud: 'signal', estado: 'heart-pulse', huella: 'gauge', zonas: 'layers', sesgo: 'compass', escenarios: 'git-branch', rutina: 'calendar-clock', reglas: 'list-checks', movil: 'smartphone', vivo: 'radio', tamano: 'sliders-horizontal', dia: 'clock', cierre: 'sunset', revdia: 'search-check', racha: 'flame', setups: 'book-open', pregunta: 'message-circle', dinero: 'piggy-bank', ritual: 'moon-star', lab: 'flask-conical', costo: 'coins', alerta: 'target', cuentas: 'wallet', lectura: 'radar', senales: 'activity' };
const today = () => S.data.today;
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* nada */ } };

// ---------- utilidades de datos ----------
const pctOf = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
const winOf = (arr) => pctOf(arr.filter((x) => x.net > 0).length, arr.length);
const netOf = (arr) => arr.reduce((a, x) => a + x.net, 0);
const hmMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
const chiMin = (ms) => { const p = chiParts(ms); return +p.hour * 60 + +p.minute; };
// sesion por hora de Chicago: Asia 17:00-02:00, Londres 02:00-08:30, NY 08:30-11:30 y 11:30-17:00
function sessOf(ms) {
  const m = chiMin(ms);
  if (m >= 17 * 60 || m < 2 * 60) return 'asia';
  if (m < 8 * 60 + 30) return 'london';
  if (m < 11 * 60 + 30) return 'nyam';
  return 'nypm';
}
const allTrades = () => ((S.trades && S.trades.trades) || []).filter((x) => x.openedAt && x.closedAt);
const median = (a) => { if (!a.length) return 0; const b = a.slice().sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
const durMin = (x) => Math.max(0, Math.round((x.closedAt - x.openedAt) / 60000));
let rulesMemo = { key: '', v: null };
function allRules() {
  const key = (S.trades && S.trades.at) + '|' + JSON.stringify(S.data.settings) + '|' + allFichas().length + '|' + (S.data.day.gate.openAt || '');
  if (rulesMemo.key !== key) rulesMemo = { key, v: rulesOf(allTrades().slice().sort((a, b) => a.openedAt - b.openedAt)) };
  return rulesMemo.v;
}
// dias: { fecha: { n, broken, net } } por dia de cierre en Chicago
function daysOf() {
  const out = {};
  for (const o of allRules().items) {
    const d = chiDate(o.tr.closedAt);
    const x = (out[d] ||= { n: 0, broken: 0, net: 0 });
    x.n++; x.net += o.tr.net; if (o.breaks.length) x.broken++;
  }
  return out;
}

// ---------- reglas propuestas (salen de sus trades) ----------
function proposals() {
  const T = allTrades().slice().sort((a, b) => a.openedAt - b.openedAt);
  const sameDay = (a, b) => chiDate(a.openedAt) === chiDate(b.openedAt);
  const tests = {
    r15: (x) => T.some((y) => y !== x && sameDay(x, y) && y.net < 0 && y.closedAt <= x.openedAt && x.openedAt - y.closedAt < 15 * 60e3),
    rasia: (x) => sessOf(x.openedAt) === 'asia',
    r2l: (x) => { const prev = T.filter((y) => sameDay(x, y) && y.closedAt <= x.openedAt).sort((a, b) => a.closedAt - b.closedAt); return prev.length >= 2 && prev.at(-1).net < 0 && prev.at(-2).net < 0; },
    rfast: (x) => T.some((y) => y !== x && sameDay(x, y) && y.openedAt < x.openedAt && x.openedAt - y.openedAt < 10 * 60e3)
  };
  const out = [];
  for (const [id, fn] of Object.entries(tests)) {
    const A = T.filter(fn), B = T.filter((x) => !fn(x));
    const on = (S.data.settings.rulesOn || []).includes(id);
    const bad = A.length >= 5 && netOf(A) < 0 && A.filter((x) => x.net > 0).length / A.length <= (B.length ? B.filter((x) => x.net > 0).length / B.length : 1);
    if (bad || on) out.push({ id, on, n: A.length, w: winOf(A), net: netOf(A), w2: winOf(B) });
  }
  for (const id of SHEET_RULES) out.push({ id, on: (S.data.settings.rulesOn || []).includes(id), sheet: true });
  return out;
}
// las sugerencias de "Mis reglas de trading" (Claude Doc), con lo que dicen tus datos de cada una
const SHEET_RULES = ['nasia', 'n810', 'lostclose', 'max5', 'w15', 'trail'];
const ruleOn = (id) => (S.data.settings.rulesOn || []).includes(id);
// lo que tus reglas aceptadas cierran ahora mismo (igual que el servidor)
function ruleBlockNow(now = Date.now()) {
  const m = chiMin(now);
  if (ruleOn('nasia') && (m >= 17 * 60 || m < 2 * 60)) return 'nasia';
  if (ruleOn('n810') && m >= 8 * 60 && m < 10 * 60) return 'n810';
  if (ruleOn('lostclose') && lostToday()) return 'lostclose';
  return null;
}
// minutos que faltan de la regla de 15 minutos entre trades (0 si no aplica)
function waitLeft(now = Date.now()) {
  if (!ruleOn('w15')) return 0;
  const last = Math.max(0, ...todayTrades().map((x) => x.closedAt || 0), ...(S.data.day.fichas || []).map((f) => f.at || 0));
  return last ? Math.max(0, Math.ceil((last + 15 * 60e3 - now) / 60e3)) : 0;
}
const ruleChecks = () => (S.data.settings.rulesOn || []).filter((id) => t().rules[id]).map((id) => ['r:' + id, t().rules[id][2]]);

// ---------- modo del dia ----------
function autoMode() {
  const d = S.data.day, s = S.data.settings;
  const tr = todayTrades();
  if (d.ritualAt || lsGet('tdlc.dayEnd.' + today())) return 'despues';
  if (netOf(tr) <= -s.dayLossUsd || tr.length >= s.maxTrades) return 'despues';
  if (d.gate.openAt) return 'durante';
  const ses = s.sessions || [];
  if (ses.length) {
    const m = chiMin(Date.now()), last = Math.max(...ses.map((x) => hmMin(x.to)));
    if (tr.length && m > last) return 'despues';
  }
  return 'antes';
}
function curMode() { const m = lsGet('tdlc.mode.' + today()); return MODES.includes(m) ? m : autoMode(); }
const isManual = () => MODES.includes(lsGet('tdlc.mode.' + today()));
// en Durante con el modo enfoque, el dinero se ve en R
const amt = (n, sign = true) => (S.data.settings.focusR && curMode() === 'durante' ? `${(+n || 0) >= 0 && sign ? '+' : ''}${((+n || 0) / S.data.settings.riskUsd).toFixed(1)}R` : money(n, sign));

// ---------- simbolo de las tarjetas de mercado ----------
const ZKEY = (f) => (f === 'BTC' ? 'BTCUSDT' : f === 'ETH' ? 'ETHUSDT' : f);
const FAM_OF = (k) => (k === 'BTCUSDT' ? 'BTC' : k === 'ETHUSDT' ? 'ETH' : k);
const CRYPTO_FAMS = ['ETH', 'BTC'];
// el plan que cubre ese mercado: cripto para ETH y BTC, el de futuros para lo demas
function planFor(sym) {
  if (CRYPTO_FAMS.includes(sym)) return S.planCrypto || null;
  return S.plan || null;
}
function curPlan() { return planFor(curSym()); }
// mercados que puedes elegir: los del plan de futuros, ETH y BTC, y los que tienen zonas
function symList() {
  const out = [];
  const add = (k) => { const f = FAM_OF(String(k).toUpperCase()); if (f && !out.includes(f)) out.push(f); };
  Object.keys((S.plan && S.plan.instruments) || {}).forEach(add);
  if (S.planCrypto) { if (S.planCrypto.focus && S.planCrypto.focus.sym) add(S.planCrypto.focus.sym); Object.keys(S.planCrypto.instruments || {}).forEach(add); }
  Object.keys((S.intraday && S.intraday.symbols) || {}).forEach(add);
  return out;
}
function curSym() {
  const keys = symList();
  const saved = lsGet('tdlc.sym');
  if (saved && keys.includes(saved)) return saved;
  // sin eleccion: el foco del plan mas nuevo
  const plans = [S.plan, S.planCrypto].filter((x) => x && x.focus && x.focus.sym).sort((a, b) => (planTime(b) || 0) - (planTime(a) || 0));
  const ff = plans[0] ? FAM_OF(String(plans[0].focus.sym).toUpperCase()) : null;
  return ff && keys.includes(ff) ? ff : keys[0] || 'NQ';
}
function planSymSelect(sym) {
  const keys = symList();
  if (keys.length < 2) return '';
  return `<select data-sym aria-label="${t().sym}">${keys.map((k) => `<option ${k === sym ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>`;
}
const zInfo = () => (S.intraday && S.intraday.symbols && S.intraday.symbols[ZKEY(curSym())]) || null;
const intraAge = () => (S.intraday && S.intraday.builtAt ? minsAgo(Date.parse(S.intraday.builtAt)) : null);
function symSelect() { return planSymSelect(curSym()); }
function staleBox(min, fn) { return min != null && min > 45 ? `<div class="stalebox">${ic('wifi-off')}<span>${esc(fn(t().ago(min)))}</span></div>` : ''; }

// ---------- tarjeta generica ----------
function card(id, body, { lead = false, w2 = false, cls = '', tools = '' } = {}) {
  return `<div class="card ${lead ? 'lead' : ''} ${w2 ? 'w2' : ''} ${cls}" data-card="${id}"><div class="ch"><h2>${ic(CARD_ICON[id] || 'sparkles')}${t().cards[id]}</h2>${tools}${lead ? `<span class="now">${t().nowTag}</span>` : ''}</div>${body}</div>`;
}

// ---------- estado (check-in) ----------
const estLow = (e) => !!e && (e.sleep <= 2 || e.mood <= 2 || e.stake >= 4);
let estDraft = null;
function estadoCard(lead) {
  const l = t(), e = S.data.day.estado;
  const v = estDraft || e || { sleep: 3, mood: 3, stake: 3 };
  const row = (k, label) => `<div class="field"><span>${label}</span><div class="tier" role="group" aria-label="${label}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="${v[k] === n ? 'on' : ''}" data-est="${k}:${n}" aria-pressed="${v[k] === n}" style="flex:1;border:0;padding:8px 0;border-radius:9px;background:${v[k] === n ? 'var(--goldbg)' : 'var(--panel2)'};color:${v[k] === n ? 'var(--gold2)' : 'var(--mute)'};font:600 14px var(--mono)">${n}</button>`).join('')}</div></div>`;
  return card('estado', `<p class="small" style="margin:0">${l.estP}</p>${row('sleep', l.estSleep)}${row('mood', l.estMood)}${row('stake', l.estStake)}
    ${e ? `<p class="${estLow(e) ? 'blocked' : 'small'}" style="margin:0">${estLow(e) ? l.estLow : l.estOk}</p>` : ''}
    <p class="small" style="margin:0">${esc(estEvidence())}</p>
    <div class="gatefoot"><button class="btn sm gold" data-act="estSave">${l.estSave}</button></div>`, { lead });
}

// lo que dice tu historia: promedio por trade los dias que llegas cansado o presionado contra los demas
function estEvidence() {
  const l = t().x, est = (S.trades && S.trades.estados) || {};
  const days = Object.keys(est).filter((d) => d < today());
  if (days.length < 5) return l.estEvWait;
  const T = allTrades(), lo = [], ok = [];
  for (const x of T) { const e = est[chiDate(x.openedAt)]; if (e) (estLow(e) ? lo : ok).push(x); }
  if (!lo.length || !ok.length) return l.estEvWait;
  return l.estEv(money(netOf(lo) / lo.length), money(netOf(ok) / ok.length), days.length);
}

// ---------- huella de riesgo ----------
function huella() {
  const now = Date.now(), tr = todayTrades();
  const f = [];
  if (S.data.lostAt && chiDate(S.data.lostAt) === today()) f.push(['lost', 30]);
  if (estLow(S.data.day.estado)) f.push(['estado', 20]);
  if (sessOf(now) === 'asia') f.push(['asia', 15]);
  const lastLoss = Math.max(0, ...tr.filter((x) => x.net < 0).map((x) => x.closedAt));
  if (lastLoss && now - lastLoss < 30 * 60e3) f.push(['loss', 20]);
  const lastOpen = Math.max(0, ...allTrades().map((x) => x.openedAt));
  if (lastOpen && now - lastOpen < 10 * 60e3) f.push(['fast', 10]);
  const p = curPlan(), ins = p && p.instruments && p.instruments[ZKEY(curSym())];
  const sig = ins && ins.verdict && ins.verdict.signal;
  if (!p || planTime(p) == null || now - planTime(p) > 18 * 3600e3 || (sig && verdictOf(sig) !== 'GO')) f.push(['noplan', 10]);
  const zi = zInfo();
  if (zi && zi.price && Array.isArray(zi.zones) && zi.zones.length) {
    const atr = +zi.atr5 || 0;
    const near = zi.zones.some((z) => zi.price >= z.lo - 1.5 * atr && zi.price <= z.hi + 1.5 * atr);
    if (!near) f.push(['nml', 10]);
  }
  if (S.ficha && pausedSetup(S.ficha.setup)) f.push(['setup', 10]);
  if (ruleBlockNow(now) === 'nasia' || ruleBlockNow(now) === 'n810') f.push(['rule', 20]);
  // pesos recalibrados con tus trades de las 4 semanas anteriores a este lunes
  const W = huellaWeights().w;
  for (const x of f) if (W[x[0]] != null) x[1] = W[x[0]];
  return { score: Math.min(100, f.reduce((a, x) => a + x[1], 0)), f };
}
const H_BASE = { lost: 30, estado: 20, asia: 15, loss: 20, fast: 10, noplan: 10, nml: 10, setup: 10, rule: 20 };
let hwCache = null;
function huellaWeights() {
  const mon = mondayOf(today());
  const key = mon + ':' + allTrades().length;
  if (hwCache && hwCache.key === key) return hwCache;
  const end = Date.parse(mon + 'T00:00:00-06:00'), start = end - 28 * 86400e3;
  const T = allTrades().filter((x) => x.openedAt >= start && x.openedAt < end).sort((a, b) => a.openedAt - b.openedAt);
  const win = (arr) => (arr.length ? arr.filter((x) => x.net > 0).length / arr.length : null);
  const base = win(T);
  const est = (S.trades && S.trades.estados) || {};
  const flag = {
    asia: (x) => sessOf(x.openedAt) === 'asia',
    loss: (x, i) => T.slice(0, i).some((y) => y.net < 0 && x.openedAt - y.closedAt >= 0 && x.openedAt - y.closedAt < 30 * 60e3),
    fast: (x, i) => i > 0 && x.openedAt - T[i - 1].openedAt < 10 * 60e3,
    estado: (x) => estLow(est[chiDate(x.openedAt)])
  };
  const w = { ...H_BASE }, ev = {};
  if (base != null && T.length >= 20) {
    for (const [k, fn] of Object.entries(flag)) {
      const hit = T.filter((x, i) => fn(x, i));
      if (hit.length < 8) continue;
      const fw = win(hit);
      // si con ese factor ganas menos que tu promedio, pesa mas; si ganas igual o mas, pesa menos
      const mult = Math.max(0.5, Math.min(2, 1 + (base - fw) / Math.max(base, 0.1)));
      w[k] = Math.round(H_BASE[k] * mult);
      ev[k] = { n: hit.length, win: Math.round(fw * 100) };
    }
  }
  hwCache = { key, w, ev, base: base == null ? null : Math.round(base * 100), n: T.length, mon };
  return hwCache;
}
function gaugeSVG(v) {
  const a = Math.PI * (1 - v / 100), r = 80, cx = 100, cy = 100;
  const x = cx + r * Math.cos(a), y = cy - r * Math.sin(a);
  const col = v >= 70 ? 'var(--down)' : v >= 40 ? 'var(--warn)' : 'var(--up)';
  return `<svg viewBox="0 0 200 115" class="gauge" role="img" aria-label="${v}/100" style="width:100%;max-width:240px;display:block;margin:0 auto">
    <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="var(--panel2)" stroke-width="14" stroke-linecap="round"/>
    <path d="M20 100 A80 80 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="${col}" stroke-width="14" stroke-linecap="round"/>
    <text x="100" y="96" text-anchor="middle" style="font:700 30px var(--mono);fill:var(--ink)">${v}</text></svg>`;
}
function huellaCard(lead) {
  const l = t(), h = huella();
  const T = allTrades();
  const asia = T.filter((x) => sessOf(x.openedAt) === 'asia');
  const ev = asia.length >= 5 ? `<p class="small" style="margin:0">${esc(l.hEv(l.cutSess.asia, winOf(asia), asia.length))} ${esc(l.hEv(l.hEvRest, winOf(T.filter((x) => sessOf(x.openedAt) !== 'asia')), T.length - asia.length))}</p>` : '';
  const word = h.score >= 70 ? l.x.hHighT : h.score >= 40 ? l.x.hMidT : l.x.hLowT;
  const hw = huellaWeights();
  const prof = huellaProfile(h.f.map((q) => q[0]));
  const top = h.f.slice().sort((a, b) => b[1] - a[1])[0];
  return card('huella', `<p class="small" style="margin:0">${l.hP}</p>${gaugeSVG(h.score)}<p style="margin:0;text-align:center;font-weight:700" class="${toneH(h.score)}">${word}</p>
    <p class="small" style="margin:0;text-align:center">${esc(l.x.hWhy[h.score >= 70 ? 'high' : h.score >= 40 ? 'mid' : 'low'])}</p>
    ${prof || top ? `<p class="small" style="margin:0;text-align:center">${prof ? esc(l.x.hWin(prof.w, prof.n)) : ''}${top ? ' ' + esc(l.x.hTop(String(l.hF[top[0]] || '').toLowerCase())) : ''}</p>` : ''}
    ${h.f.length ? `<ul class="list">${h.f.map(([k, w]) => `<li><span>${esc(l.hF[k])}${hw.ev[k] ? `<br><span class="small">${esc(l.hFev(hw.ev[k].win, hw.ev[k].n, hw.base))}</span>` : ''}</span><b class="num">+${w}</b></li>`).join('')}</ul>` : `<p class="mute small" style="margin:0">${l.hNone}</p>`}${ev}
    <span class="small">${hw.n >= 20 ? l.hCal(hw.n) : l.hCalWait}</span>`, { lead, cls: h.score >= 70 ? 'hot' : '' });
}

// ---------- mapa de zonas y alerta ----------
function zonasCard() {
  const l = t(), zi = zInfo();
  const tools = symSelect();
  if (!zi) return card('zonas', `<p class="mute">${l.zonesNone}</p>`, { tools });
  const atr = +zi.atr5 || 0, price = +zi.price || null;
  const zones = (zi.zones || []).filter((z) => z.status !== 'invalidada' && z.status !== 'funciono').slice().sort((a, b) => b.hi - a.hi);
  const rows = zones.map((z) => ({ px: (z.lo + z.hi) / 2, html: `<div class="lv lz"><span class="px">${px(z.hi)}<br>${px(z.lo)}</span><span class="b">${z.side === 'short' ? l.short : l.long} · ${l.grade} ${esc(z.grade || '—')} · ${l.stop} ${px(z.stop)} · ${l.target} ${px(z.tp1)}</span></div>` }));
  let inside = null;
  if (price != null) {
    inside = zones.find((z) => price >= z.lo - atr * 0.15 && price <= z.hi + atr * 0.15) || null;
    rows.push({ px: price, html: `<div class="lv ln"><span class="px">${px(price)}</span><span class="b">${l.zNow}${inside ? '' : ` · ${l.zNml}`}</span></div>` });
  }
  rows.sort((a, b) => b.px - a.px);
  let msg = '';
  if (price == null) msg = `<p class="mute small" style="margin:0">${l.zNoPrice}</p>`;
  else if (inside) {
    const b = biasOf(curSym()), sh = inside.side === 'short';
    const fav = b ? (b === 'SHORT') === sh : null;
    const rr = inside.entry != null && inside.stop != null && inside.tp1 != null && inside.entry !== inside.stop ? (Math.abs(inside.tp1 - inside.entry) / Math.abs(inside.entry - inside.stop)).toFixed(1) : '';
    msg = `<div class="blocked" style="margin:0;display:flex;flex-direction:column;gap:6px"><b>${esc(l.x.zInWhat(inside.grade || '', (sh ? l.short : l.long).toLowerCase(), fav))}</b>
      ${inside.entry != null ? `<span class="small num">${esc(l.x.zInPlan(px(inside.entry), px(inside.stop), px(inside.tp1), rr))}</span>` : ''}
      <ol class="steps0" style="margin:0;padding-left:18px">${l.x.zInSteps.map((q) => `<li class="small">${esc(q)}</li>`).join('')}</ol></div>`;
    zoneHitCheck(curSym(), zi);
  } else if (zones.length) {
    const d = Math.min(...zones.map((z) => Math.min(Math.abs(price - z.lo), Math.abs(price - z.hi))));
    const g = zones.find((z) => Math.min(Math.abs(price - z.lo), Math.abs(price - z.hi)) === d);
    msg = `<p class="small" style="margin:0">${esc(d <= Math.max(2 * atr, 1e-9) ? l.x.zNearClose(px(d), g.grade || '') : l.x.zNearFar(px(d), g.grade || ''))}</p>`;
  }
  return card('zonas', `${staleBox(intraAge(), l.zonesStale)}${zones.length ? `<div class="ladder">${rows.map((r) => r.html).join('')}</div>` : `<p class="mute">${l.zonesNone}</p>`}${msg}`, { tools });
}

// ---------- contexto del mercado (fuera del grafico) ----------
// VIX y su curva, dolar, bonos, amplitud y lideres del NQ, de /api/cc-macro (Yahoo y otras fuentes
// publicas, cache de 10 min, sin creditos de Claude). Es contexto para leer el dia, no una senal.
const ctxDir = (c, th = 0.15) => (c == null ? 'flat' : c > th ? 'up' : c < -th ? 'down' : 'flat');
const ctxChg = (c) => (c == null ? '' : `${c > 0 ? '▲' : c < 0 ? '▼' : '·'} ${c > 0 ? '+' : ''}${(+c).toFixed(2)}%`);
function ctxRead(sym, im, cr) {
  const l = t().ctx, vix = im.VIX || {}, curve = im.vixCurve && im.vixCurve.state;
  const dxy = ctxDir((im.DXY || {}).chgPct), y10 = ctxDir((im.US10Y || {}).chgPct, 0.5);
  const nervous = curve === 'backwardation' || curve === 'short-term-stress' || (vix.chgPct != null && vix.chgPct > 8);
  const calm = curve === 'contango' && vix.chgPct != null && vix.chgPct <= 0;
  if (sym === 'GC') return dxy === 'up' && y10 === 'up' ? l.rGcAgainst : dxy === 'down' && y10 === 'down' ? l.rGcWith : l.rGcMixed;
  if (sym === 'ETH' || sym === 'BTC') { const fg = cr && cr.fearGreed && cr.fearGreed.value; return fg != null ? l.rCrypto(fg, nervous) : nervous ? l.rNervous : l.rMixed; }
  if (sym === 'CL') return dxy === 'up' ? l.rClDollar : nervous ? l.rNervous : l.rMixed;
  const narrow = im.breadth && im.breadth.state === 'narrow' && (sym === 'NQ' || sym === 'ES');
  return (nervous ? l.rNervous : calm ? l.rCalm : l.rMixed) + (narrow ? ' ' + l.rNarrow : '');
}
function contextoCard() {
  const l = t(), c = l.ctx, tools = symSelect(), sym = curSym();
  if (S.macro === undefined) return card('contexto', '<div class="lw skel sm"></div>', { tools });
  const im = S.macro && S.macro.intermarket;
  if (!im || !im.VIX || im.VIX.error) return card('contexto', `<p class="mute">${c.fail}</p>`, { tools });
  const cr = S.macro.crypto || {};
  const rows = [];
  const v = im.VIX;
  if (v.last != null) rows.push([c.vix, px(v.last), ctxChg(v.chgPct), im.vixCurve ? c.curve[im.vixCurve.state] || '' : '']);
  const d = im.DXY; if (d && d.last != null) rows.push([c.dxy, px(d.last), ctxChg(d.chgPct), d.brokePrevHigh ? c.brokeHigh : d.brokePrevLow ? c.brokeLow : '']);
  const y = im.US10Y; if (y && y.last != null) rows.push([c.y10, `${(+y.last).toFixed(2)}%`, ctxChg(y.chgPct), y.brokePrevHigh ? c.brokeHigh : y.brokePrevLow ? c.brokeLow : '']);
  const z = im.ZT; if (z && z.chgPct != null) rows.push([c.y2, '', ctxChg(z.chgPct), ctxDir(z.chgPct, 0.05) === 'up' ? c.ratesDown : ctxDir(z.chgPct, 0.05) === 'down' ? c.ratesUp : '']);
  if ((sym === 'NQ' || sym === 'ES' || sym === 'YM') && im.breadth) rows.push([c.breadth, '', '', c.breadthState[im.breadth.state] || '']);
  if (sym === 'NQ' && im.leaders) rows.push([c.leaders, '', '', c.leadersTxt(im.leaders.up, im.leaders.down)]);
  if ((sym === 'ETH' || sym === 'BTC') && cr.fearGreed && cr.fearGreed.value != null) rows.push([c.fng, String(cr.fearGreed.value), '', esc(cr.fearGreed.label || '')]);
  if (sym === 'ETH' && cr.ethBtc && cr.ethBtc.last != null) rows.push(['ETH/BTC', px(cr.ethBtc.last), ctxChg(cr.ethBtc.chg24hPct), '']);
  const fl = (S.macro.flows || []).find((f) => f.inDays <= 5);
  const re = (S.macro.reactions || []).slice(-2);
  const mc = S.plan && S.plan.macroContext, pAge = S.plan && planTime(S.plan) != null ? minsAgo(planTime(S.plan)) : null;
  // la lectura del plan solo si el plan es de hoy; uno viejo describe otro dia
  const pn = mc && mc.crossAsset && pAge != null && pAge <= 18 * 60 ? L(mc.crossAsset.notes) : '';
  return card('contexto', `
    <p style="margin:0 0 8px">${esc(ctxRead(sym, im, cr))}</p>
    <div class="ctx">${rows.map(([k, a, b, n]) => `<div class="row"><span>${k}</span><span><b class="num">${a}</b> <span class="small num">${b}</span>${n ? ` <span class="small">${n}</span>` : ''}</span></div>`).join('')}</div>
    ${fl ? `<p class="small" style="margin:8px 0 0">${c.flow(c.flowType[fl.type] || fl.type, fl.inDays)}</p>` : ''}
    ${re.length ? `<p class="small" style="margin:6px 0 0">${re.map((r) => c.react(esc(r.title), r.moves && r.moves.NQ && r.moves.NQ.pct15)).join(' ')}</p>` : ''}
    ${pn ? `<p class="small" style="margin:8px 0 0"><b>${c.planRead}</b> ${esc(pn)}</p>` : ''}
    <span class="small">${c.note}</span>`, { tools });
}

// ---------- pulso del mercado (velas de 5 min del TDL Feed) ----------
S.pulse = {};
async function loadPulse(fam, force) {
  const c = S.pulse[fam];
  if (!force && c && (c.loading || Date.now() - c.at < 4 * 60e3)) return c;
  S.pulse[fam] = { ...(c || {}), loading: true, at: (c && c.at) || 0 };
  try { const j = await api('pulse', { query: `&fam=${encodeURIComponent(fam)}` }); S.pulse[fam] = { ...j, at: Date.now() }; }
  catch { S.pulse[fam] = { ...(c || {}), at: Date.now(), failed: true }; }
  return S.pulse[fam];
}
// pide el pulso del mercado que se esta viendo y repinta cuando llega
function wantPulse(fam) {
  const c = S.pulse[fam];
  if (c && (c.loading || Date.now() - c.at < 4 * 60e3)) return;
  loadPulse(fam).then(() => { if (S.view === 'inicio') renderHome(); });
}
const LV = (k) => t().lvl[k] || k;

// ---------- sesgo ----------
function sesgoCard() {
  const l = t(), fam = curSym(), tools = symSelect();
  wantPulse(fam);
  const pb = S.pulse[fam] && S.pulse[fam].bias;
  if (pb) {
    const dir = pb.dir, age = minsAgo(pb.t);
    const pos = Math.max(0, Math.min(100, ((pb.score + 7) / 14) * 100));
    const votes = Object.entries(pb.votes || {});
    const strip = pb.strip || [], prev = strip.length > 1 ? strip[strip.length - 2] : null;
    const strong = dir !== 'NEUTRAL' && Math.abs(pb.score) >= 5, flip = prev && prev.dir !== dir;
    const nx = pb.t + 5 * 60e3 + 60e3;
    return card('sesgo', `${age > 20 ? `<div class="stalebox">${ic('wifi-off')}<span>${esc(l.bOld(l.ago(age)))}</span></div>` : ''}
      <div class="row"><b style="font:800 24px var(--display)" class="${dir === 'LONG' ? 'up' : dir === 'SHORT' ? 'down' : ''}">${l.bDir[dir]}${strong ? l.x.strong : ''}</b><span class="tag num">${pb.score > 0 ? '+' : ''}${pb.score} / 7</span></div>
      <div class="meter" aria-hidden="true"><i style="left:${pos}%"></i></div>
      <div class="row small"><span>${esc(l.x.readAt(chiHM(pb.t)))}</span>${age <= 20 ? `<span>${l.x.nextIn} <b class="num" data-nx="${nx}">${mmss(Math.max(0, nx - Date.now()))}</b></span>` : ''}</div>
      ${flip ? `<span class="tag ${dir === 'LONG' ? 'up' : dir === 'SHORT' ? 'down' : ''}">${esc(l.x.flipped(String(l.bDir[dir] || dir).toLowerCase()))}</span>` : ''}
      <div class="strip" role="img" aria-label="${esc(l.bStrip)}">${(pb.strip || []).map((x) => `<i class="${x.dir === 'LONG' ? 'su' : x.dir === 'SHORT' ? 'sd' : 'sn'}" title="${chiHM(x.t)} · ${x.score > 0 ? '+' : ''}${x.score}"></i>`).join('')}</div>
      <p class="small" style="margin:0">${l.bStrip}</p>
      <div class="votes">${votes.map(([k, v]) => `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${esc(l.bVote[k] || k)} ${v > 0 ? '▲' : v < 0 ? '▼' : '·'}</span>`).join('')}</div>
      <p class="small" style="margin:0">${esc(l.x.bExplain(Math.abs(pb.score), dir))}</p>
      <span class="small">${l.bEvery5}</span>`, { tools });
  }
  const zi = zInfo();
  if (!zi || !zi.bias) return card('sesgo', `<p class="mute">${S.pulse[fam] && S.pulse[fam].loading ? l.replayLoading : l.zonesNone}</p>`, { tools });
  const b = zi.bias, dir = DIR_OF(b.dir) || 'NEUTRAL';
  const pos = Math.max(0, Math.min(100, (+b.score || 0.5) * 100));
  return card('sesgo', `${staleBox(intraAge(), l.zonesStale)}
    <div class="row"><b style="font:800 22px var(--display)" class="${dir === 'LONG' ? 'up' : dir === 'SHORT' ? 'down' : ''}">${l.bDir[dir] || dir}</b><span class="tag">${esc(zi.verdict || '')}</span></div>
    <div class="meter" aria-hidden="true"><i style="left:${pos}%"></i></div>
    ${Array.isArray(b.parts) && b.parts.length ? `<div class="votes">${b.parts.map((x) => `<span>${esc(L(x))}</span>`).join('')}</div>` : ''}
    <dl class="kv">${zi.regime ? `<dt>${l.bRegime}</dt><dd>${esc(zi.regime)}</dd>` : ''}${zi.chop != null ? `<dt>${l.bChop}</dt><dd class="num">${px(zi.chop)}</dd>` : ''}${zi.stretch != null ? `<dt>${l.bStretch}</dt><dd class="num">${px(zi.stretch)}</dd>` : ''}</dl>
    <span class="small">${l.bEvery}</span>`, { tools });
}

// ---------- escenarios ----------
// Como salieron los escenarios del plan: el primero que toco su objetivo (o salio de su zona)
// en las velas de 5 min de futuros despues de escribirse el plan. Se guarda uno por dia y mercado.
S.scenGrade = {};
function scenLevel(x, p0) {
  if (!x) return null;
  if (x.target != null && Number.isFinite(+x.target)) return { lvl: +x.target, up: +x.target > p0 };
  if (Array.isArray(x.zone) && x.zone.length === 2) { const lo = Math.min(...x.zone), hi = Math.max(...x.zone); return (lo + hi) / 2 > p0 ? { lvl: hi, up: true } : { lvl: lo, up: false }; }
  return null;
}
async function gradeScen(sym) {
  const p = planFor(sym), ins = p && p.instruments && (p.instruments[ZKEY(sym)] || p.instruments[sym]);
  const from = p && planTime(p);
  if (!ins || !from || (!ins.scenarioA && !ins.scenarioB) || CRYPTO_FAMS.includes(sym)) return null;
  const key = sym + ':' + from;
  if (S.scenGrade[key] !== undefined) return S.scenGrade[key];
  S.scenGrade[key] = null;
  const to = Math.min(Date.now(), from + 2 * 86400e3 - 1);
  let data;
  try { data = await api('bars', { query: `&fam=${encodeURIComponent(sym)}&from=${from}&to=${to}` }); } catch { delete S.scenGrade[key]; return null; }
  const rows = (data && data.bars) || [];
  if (!rows.length) { delete S.scenGrade[key]; return null; }
  const p0 = rows[0][1];
  const hit = (x) => {
    const L0 = scenLevel(x, p0);
    if (!L0) return null;
    const r = rows.find((b) => (L0.up ? b[2] >= L0.lvl : b[3] <= L0.lvl));
    return r ? r[0] * 1000 : null;
  };
  const g = { a: hit(ins.scenarioA), b: hit(ins.scenarioB), date: chiDate(from), sym };
  S.scenGrade[key] = g;
  const prev = (S.data.scen || {})[g.date + ':' + sym];
  if ((g.a || g.b) && (!prev || prev.a !== g.a || prev.b !== g.b)) {
    api('scen', { body: g }).then((j) => { if (j && j.scen) S.data.scen = j.scen; }).catch(() => {});
  }
  return g;
}
function scenText(g) {
  const l = t();
  if (!g) return '';
  if (!g.a && !g.b) return l.scNoHit;
  const first = g.a && (!g.b || g.a <= g.b) ? ['a', g.a] : ['b', g.b];
  return l.scHit(first[0] === 'a' ? l.scA : l.scB, chiHM(first[1]));
}
function scenRate() {
  const all = Object.values(S.data.scen || {}).filter((x) => x.a || x.b);
  const a = all.filter((x) => x.a && (!x.b || x.a <= x.b)).length;
  return all.length >= 3 ? t().scRate(a, all.length) : '';
}
function mountScen() {
  for (const el of document.querySelectorAll('[data-scsym]')) {
    if (el.dataset.done) continue;
    el.dataset.done = '1';
    gradeScen(el.dataset.scsym).then((g) => {
      if (el.isConnected && g) el.textContent = scenText(g);
      if (!g) return;
      // el primero que toco su objetivo se dio; el otro no. Si ninguno, sigue abierto (o no se dio al cierre)
      const first = g.a && (!g.b || g.a <= g.b) ? 'a' : g.b ? 'b' : null, X = t().x, after = curMode() === 'despues';
      for (const k of ['a', 'b']) {
        const tg = document.querySelector(`[data-sctag="${k}"]`), bx = document.querySelector(`[data-scbox="${k}"]`);
        if (!tg) continue;
        const st = first === k ? 'hit' : first || after ? 'miss' : 'open';
        tg.textContent = st === 'hit' ? X.scHit : st === 'miss' ? X.scMiss : X.scOpen;
        tg.className = 'tag ' + (st === 'hit' ? 'up' : '');
        if (bx) { bx.classList.toggle('hit', st === 'hit'); bx.classList.toggle('miss', st === 'miss'); }
      }
    });
  }
}
function escenariosCard() {
  const l = t(), p = curPlan(), sym = ZKEY(curSym());
  const ins = p && p.instruments && (p.instruments[sym] || p.instruments[curSym()]);
  const tools = symSelect();
  if (!ins || (!ins.scenarioA && !ins.scenarioB)) return card('escenarios', `<p class="mute">${l.scNone}</p>`, { tools, w2: true });
  const prob = (x) => { const v = x.prob ?? x.probability ?? x.pct; return Number.isFinite(+v) && v !== '' && v != null ? l.x.scProb(Math.round(+v > 1 ? +v : +v * 100)) : ''; };
  const sc = (x, label, k) => x ? `<div class="scen" data-scbox="${k}"><div class="row"><b>${label}${prob(x)}</b><span class="tag" data-sctag="${k}"></span></div><p style="margin:6px 0 0">${esc(L(x.text))}</p>${x.trigger ? `<p class="small" style="margin:4px 0 0">${l.planTrigger}: ${esc(L(x.trigger))}</p>` : ''}${x.target != null ? `<p class="small num" style="margin:4px 0 0">${l.scTarget} ${px(x.target)}${x.target2 != null ? ' · ' + px(x.target2) : ''}</p>` : ''}</div>` : '';
  setTimeout(mountScen, 0);
  const rate = scenRate();
  const symC = curSym();
  return card('escenarios', `<div class="two">${sc(ins.scenarioA, l.scA, 'a')}${sc(ins.scenarioB, l.scB, 'b')}</div><p class="small" style="margin:0">${curMode() === 'despues' ? l.x.scAfter : l.x.scBefore}</p>${ins.invalidation ? `<p class="small" style="margin:0">${l.scInv}: ${esc(L(ins.invalidation.text))}</p>` : ''}
    ${CRYPTO_FAMS.includes(symC) ? '' : `<p class="small" style="margin:0"><b>${l.scGradeT}:</b> <span data-scsym="${esc(symC)}">${l.replayLoading}</span></p>`}${rate ? `<p class="small" style="margin:0">${esc(rate)}</p>` : ''}`, { tools, w2: true });
}

// ---------- rutina ----------
function rutinaCard() {
  const l = t(), bl = (S.data.settings.blocks || []).slice().sort((a, b) => hmMin(a.from) - hmMin(b.from));
  if (!bl.length) return card('rutina', `<p class="mute">${l.rNone}</p>`);
  const m = chiMin(Date.now());
  const fam = (b) => FAMILY_RE.test(b.name || '');
  return card('rutina', `<ul class="blocks">${bl.map((b) => { const now = m >= hmMin(b.from) && m < hmMin(b.to); return `<li class="${now ? 'now' : ''} ${fam(b) ? 'fam' : ''}"><b>${esc(b.from)}</b><span>${esc(b.name)}</span>${now ? `<span class="tag warn">${l.rNow}</span>` : fam(b) ? `<span class="tag">${l.x.rtFixed}</span>` : `<span class="small">${esc(b.to)}</span>`}</li>`; }).join('')}</ul>${bl.some(fam) ? `<p class="small" style="margin:0">${l.x.rtNote}</p>` : ''}`);
}

// ---------- reglas ----------
// foco de la semana: la regla que mas te costo de lunes a hoy
function weekFocus() {
  const mon = mondayOf(today());
  const it = allRules().items.filter((o) => chiDate(o.tr.closedAt) >= mon);
  const by = {};
  for (const o of it) for (const b of o.breaks) { (by[b] ||= { n: 0, net: 0 }); by[b].n++; by[b].net += o.tr.net; }
  const top = Object.entries(by).sort((a, b) => a[1].net - b[1].net)[0];
  return top ? { k: top[0], ...top[1] } : null;
}
function reglasCard() {
  const l = t(), X = l.x, s = S.data.settings, pr = proposals(), off = new Set(s.rulesOff || []);
  const act = pr.filter((r) => r.on), prop = pr.filter((r) => !r.on), wf = weekFocus();
  const ac = (S.coach && S.coach.agreement) || '';
  return card('reglas', `<div class="two"><div><span class="small">${X.rlActive}</span><ul class="list"><li><span><b>${X.rlBase}</b><br><span class="small">${esc(l.rlRisk(s))}</span></span><span class="tag up">${l.rlOn}</span></li>
      ${act.map((r) => `<li><span>${esc(l.rules[r.id][0])}</span><button class="btn sm ghost" data-rule="${r.id}" data-on="0">${l.rlRemove}</button></li>`).join('')}</ul></div>
     <div><span class="small">${X.rlFocus}</span><p style="margin:2px 0 6px;font:700 17px/1.3 var(--display)">${wf ? esc(l.leaks[wf.k] || wf.k) : esc(X.rlFocusNone)}</p>${wf ? `<span class="small">${esc(X.rlFocusTxt(l.leaks[wf.k] || wf.k, wf.n, money(wf.net)))}</span>` : ''}
      ${ac ? `<p style="margin:10px 0 0"><span class="small">${l.cards.acuerdo}</span><br>${esc(ac)}</p>` : ''}</div></div>
    ${prop.length ? `<span class="small">${X.rlPropT}</span>${prop.some((r) => r.sheet) ? `<p class="small" style="margin:0"><b>${X.sheetT}.</b> ${X.sheetP}</p>` : ''}${prop.map((r) => { const R = l.rules[r.id], o = off.has(r.id); return `<div class="rule"><div class="row"><b>${esc(R[0])}</b>${o ? `<span class="tag">${X.rlOffTag}</span>` : ''}</div>${o ? '' : `<span class="small">${esc(r.sheet ? R[1]() : R[1](r.n, r.w, money(r.net), r.w2))}</span>`}
      <div class="gatefoot">${o ? `<button class="btn sm ghost" data-ruleoff="${r.id}" data-off="0">${X.rlBack}</button>` : `<button class="btn sm gold" data-rule="${r.id}" data-on="1">${l.rlAccept}</button><button class="btn sm ghost" data-ruleoff="${r.id}" data-off="1">${X.rlOff}</button>`}</div></div>`; }).join('')}` : `<p class="mute small" style="margin:0">${l.rlNone}</p>`}`, { w2: true });
}
async function setRuleOff(id, off) {
  const cur = new Set(S.data.settings.rulesOff || []);
  off ? cur.add(id) : cur.delete(id);
  try { const j = await api('settings', { body: { rulesOff: [...cur] } }); S.data.settings = j.settings; render(); } catch { toast(t().saveFail); }
}
async function setRule(id, on) {
  const cur = new Set(S.data.settings.rulesOn || []);
  on ? cur.add(id) : cur.delete(id);
  const body = { rulesOn: [...cur] };
  if (id === 'max5' && on && S.data.settings.maxTrades > 5) body.maxTrades = 5;
  try { const j = await api('settings', { body }); S.data.settings = j.settings; render(); } catch { toast(t().saveFail); }
}

// ---------- en tu telefono ----------
function movilCard() {
  const l = t();
  setTimeout(paintPush, 0);
  const X = l.x, s = S.data.settings, nx = nextHigh();
  const N = [[X.mvNow, X.mvZone(curSym())], nx ? [chiHM(nx.ts - 15 * 60e3), X.mvNews(nx.title, chiHM(nx.ts + 10 * 60e3))] : null, [X.mvNow, X.mvPause], s.ritualHour ? [s.ritualHour, X.mvRitual(s.ritualHour)] : null].filter(Boolean);
  return card('movil', `<p class="small" style="margin:0">${l.mvP}</p>
    <div class="phone" aria-label="${esc(X.mvPrev)}">${N.map(([tm, m]) => `<div class="notif"><b><span><i></i>TDL Command</span><span>${esc(tm)}</span></b>${esc(m)}</div>`).join('')}</div>
    <p class="small" style="margin:0">${X.mvHome}</p><p class="small" data-push-state style="margin:0"></p>
    <div class="gatefoot"><button class="btn sm" data-act="pushToggle" data-push-btn disabled>${l.pushOn}</button></div><p class="note" style="margin:0">${l.pushIos}</p>`);
}

// ---------- en vivo ----------
function vivoCard() {
  const l = t(), acc = (S.data.accounts || []).filter((a) => a.status === 'active');
  const open = acc.flatMap((a) => (a.open || []).map((p) => ({ ...p, acct: String(a.name || '').replace(/ Challenge$/, '') + ' · ' + (a.number || '') })));
  const read = S.data.accountsAt ? l.guardRead(l.ago(minsAgo(S.data.accountsAt))) : '';
  const s = S.data.settings, room = dayRoom(), left = Math.max(0, s.maxTrades - todayTrades().length);
  const extra = `<ul class="list"><li><span>${l.x.vvRoom}</span><b class="num ${room < s.riskUsd ? 'down' : ''}">${s.focusR ? (room / s.riskUsd).toFixed(1) + ' R' : money(room, false)}</b></li><li><span>${l.x.vvLeft}</span><b class="num ${left ? '' : 'warn'}">${esc(l.x.vvLeftOf(left, s.maxTrades))}</b></li></ul>`;
  const trailHTML = (p) => {
    const tr = p.trail, X = l.x;
    if (!tr || !tr.r0) return p.stop ? '' : `<br><span class="small warn">${X.trNoR}</span>`;
    const r = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(1));
    return `<br><span class="small num ${tr.rNow > 0 ? 'up' : tr.rNow < 0 ? 'down' : ''}">${esc(X.trR(r(tr.rNow), r(tr.bestR)))}</span><br><span class="small ${tr.behind ? 'warn' : ''}">${tr.rec != null ? esc(X.trRec(px(tr.rec))) : X.trWait}</span>`;
  };
  const tagOf = (p) => (!p.stop ? `<span class="tag down">${l.vNoStop}</span>` : p.trail && p.trail.behind ? `<span class="tag warn">${l.x.trUp}</span>` : `<span class="tag up">${p.trail && p.trail.rec != null ? l.x.trOk : l.vStop}</span>`);
  return card('vivo', `${open.length ? `<ul class="list">${open.map((p) => `<li><span><b>${esc(p.fam)}</b> <span class="tag ${p.side === 'short' ? 'down' : 'up'}">${p.side === 'short' ? l.short : l.long}</span> <span class="small">${esc(p.acct)}</span><br><span class="small num">${l.vSize} ${px(p.size)} · ${l.vEntry} ${px(p.entry)}${p.stopPx ? ` · ${l.stop} ${px(p.stopPx)}` : ''}</span>${trailHTML(p)}</span>${tagOf(p)}</li>`).join('')}</ul><p class="small" style="margin:0">${l.x.trP}</p>` : `<div class="empty">${ic('circle-check')}<span>${l.vNone}</span></div>`}${extra}<span class="small">${read}</span>`, { cls: open.some((p) => !p.stop) ? 'hot' : '' });
}

// ---------- tamaño que se gana ----------
// El tamano se gana: 5 dias limpios seguidos suben a 1.5x; 2 limpios seguidos (o tus 3 ultimos) dejan tu base;
// si tus ultimos 3 dias rompieron reglas, baja a la mitad o a un cuarto. Llegar cansado lo deja en media.
function sizeOf() {
  const l = t(), days = daysOf();
  const past = Object.keys(days).filter((d) => d < today()).sort();
  let run = 0; for (const d of past.slice().reverse()) { if (days[d].broken) break; run++; }
  const last3 = past.slice(-3), clean = last3.filter((d) => !days[d].broken).length;
  let k, why;
  if (!past.length) { k = 1; why = l.tzWhy.full; }
  else if (run >= 5) { k = 1.5; why = l.x.tzWhyMax; }
  else if (run >= 2 || clean === 3) { k = 1; why = l.tzWhy.full; }
  else if (clean >= 1) { k = 0.5; why = l.tzWhy.half; }
  else { k = 0.25; why = l.tzWhy.quarter; }
  if (estLow(S.data.day.estado) && k > 0.5) { k = 0.5; why = l.tzWhy.estado; }
  return { k, why, run };
}
function tamanoCard() {
  const l = t(), s = S.data.settings, X = l.x, { k, why, run } = sizeOf();
  const b = s.riskUsd, cur = Math.round(b * k);
  const tiers = [0.25, 0.5, 1, 1.5];
  const D = Object.entries(allRules().items.reduce((m, o) => { const d = chiDate(o.tr.closedAt); (m[d] ||= [0, 0]); m[d][1]++; if (!o.breaks.length) m[d][0]++; return m; }, {})).sort((a, c) => (a[0] < c[0] ? -1 : 1)).slice(-5);
  return card('tamano', `<div class="row"><span><span class="small">${l.tzP}</span><br><b class="big ${k < 1 ? 'warn' : k > 1 ? 'up' : ''}">$${cur}</b></span>${k < 1 ? `<span class="tag warn">${esc(X.tzDown(b))}</span>` : k > 1 ? `<span class="tag up">${esc(X.tzUp(b))}</span>` : ''}</div>
    <div class="tier">${tiers.map((x) => `<span class="${x === k ? 'on' : ''}">$${Math.round(b * x)}</span>`).join('')}</div>
    <p style="margin:0"><b>${esc(l.tzToday(cur))}</b></p><p class="small" style="margin:0">${esc(why)} ${k >= 1.5 ? '' : esc(X.tzNext(b, Math.round(b * 1.5)))}</p>
    ${D.length ? `<div class="bars">${D.map(([d, [c, n]]) => { const pc = Math.round((c / n) * 100); return `<div class="br" style="grid-template-columns:52px minmax(0,1fr) 44px"><span class="small">${esc(l.wd[(new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7] || d.slice(5))}</span><span class="tr"><i style="width:${pc}%;background:${pc >= 80 ? 'var(--up)' : pc >= 50 ? 'var(--warn)' : 'var(--down)'}"></i></span><span class="v">${pc}%</span></div>`; }).join('')}</div><p class="small" style="margin:0">${X.tzBars}</p>` : ''}
    ${quoteP('tamano', 0, 'sm')}`);
}

// ---------- como va el dia ----------
function dayLines(d) {
  const l = t(), out = [];
  if (!d) return out;
  // [hora, texto, etiqueta cuando no hay hora, si es un evento del dia]
  const ranges = [], evs = [];
  for (const e of d.events || []) {
    if (e.k === 'asia') ranges.push([null, l.dAsia(px(e.lo), px(e.hi)), 'asia']);
    else if (e.k === 'london') ranges.push([null, l.dLondon(px(e.lo), px(e.hi)), 'london']);
    else if (e.k === 'ib') ranges.push([null, l.dIb(px(e.lo), px(e.hi)), 'ib']);
    else if (e.k === 'sweep') evs.push([e.t, l.dSweep(LV(e.lvl), px(e.v)), null, true]);
    else if (e.k === 'break') evs.push([e.t, l.dBreak(LV(e.lvl), px(e.v)), null, true]);
    else if (e.k === 'vwap') evs.push([e.t, e.up ? l.x.dVwUp : l.x.dVwDn, null, true]);
    else if (e.k === 'do') evs.push([e.t, l.x.dDo(px(e.v)), null, true]);
  }
  out.push(...ranges, ...evs.sort((a, b) => a[0] - b[0]));
  if (d.hod && d.lod) out.push([null, l.dHiLo(px(d.hod.v), chiHM(d.hod.t), px(d.lod.v), chiHM(d.lod.t)), 'hoy']);
  if (d.vwapCrosses != null) out.push([null, l.dVwap(d.vwapCrosses), 'vwap']);
  if (d.near) out.push([null, l.dNow(px(d.last), Math.abs(d.near.d) < 0.005 ? null : px(Math.abs(d.near.d)), d.near.d >= 0 ? l.dAbove : l.dBelow, LV(d.near.k)), 'now', true]);
  return out;
}
function diaCard() {
  const l = t(), zi = zInfo(), fam = curSym(), tools = symSelect();
  wantPulse(fam);
  setTimeout(mountDia, 0);
  const d = S.pulse[fam] && S.pulse[fam].day;
  const lines = dayLines(d);
  const rp = d && d.rangePct != null ? d.rangePct : zi && zi.rangePct != null ? Math.round(zi.rangePct) : null;
  return card('dia', `${rp != null ? `<p style="margin:0">${esc(l.dP(rp, (zi && zi.regime) || ''))}</p>` : ''}
    ${lines.length ? `<ul class="tlx">${lines.map(([tm, x, lb, ev], i) => `<li class="${ev ? 'ev' : ''}${i === lines.length - 1 && ev ? ' last' : ''}"><b class="num">${tm ? chiHM(tm) : esc(l.x.dLbl[lb] || '')}</b><i></i><span>${esc(x)}</span></li>`).join('')}</ul>` : `<p class="mute small" style="margin:0">${S.pulse[fam] && S.pulse[fam].loading ? l.replayLoading : l.dNone}</p>`}
    <div class="lw sm" id="diaChart"><span class="lg">${l.replayLoading}</span></div><span class="small">${d ? l.dLive(l.ago(minsAgo(d.at))) : l.dLag}</span>`, { tools, w2: true });
}
async function mountDia() {
  const el = $('#diaChart');
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  const fam = curSym(), to = Date.now(), from = to - 10 * 3600e3;
  let data, LW;
  try { [data, LW] = await Promise.all([api('bars', { query: `&fam=${encodeURIComponent(fam)}&from=${from}&to=${to}` }), loadLWC()]); } catch { el.innerHTML = `<span class="lg">${t().replayNone}</span>`; return; }
  if (!el.isConnected) return;
  const rows = data.bars || [];
  if (!rows.length) { el.innerHTML = `<span class="lg">${t().replayNone}</span>`; return; }
  el.innerHTML = '';
  const chart = LW.createChart(el, chartOpts(el));
  autoWidth(chart, el);
  const sr = chart.addCandlestickSeries({ upColor: '#5fb88a', downColor: '#d97a70', borderVisible: false, wickUpColor: '#5fb88a', wickDownColor: '#d97a70', priceLineVisible: false });
  sr.setData(rows.map((x) => ({ time: x[0], open: x[1], high: x[2], low: x[3], close: x[4] })));
  chart.timeScale().fitContent();
}

// ---------- resumen al cierre ----------
function cierreCard(lead) {
  const l = t(), tr = todayTrades(), zi = zInfo();
  setTimeout(mountScen, 0);
  const r = tr.length ? rulesOf(tr) : null;
  const broken = r ? r.items.filter((o) => o.breaks.length) : [];
  const pauses = S.data.day.pauses || [];
  return card('cierre', `${quoteP('despues', 1, 'sm')}<div class="two">
     <div><p class="small" style="margin:0">${l.ciPrice} · ${esc(curSym())}</p><p style="margin:4px 0 0">${zi && zi.rangePct != null ? esc(l.dP(Math.round(zi.rangePct), zi.regime || '')) : '—'}</p></div>
     <div><p class="small" style="margin:0">${l.ciYou}</p><p style="margin:4px 0 0">${tr.length ? esc(l.ciYouTxt(tr.length, money(netOf(tr)), winOf(tr))) : l.ciNone}</p></div></div>
    <div class="two">${r ? `<div><span class="small">${l.x.ciRulesQ}</span><p style="margin:2px 0 0" class="${broken.length ? 'warn' : 'ok'}">${broken.length ? esc(l.x.ciRulesTxt(tr.length - broken.length, tr.length, money(r.rulesNet))) : l.ciClean}</p></div>` : ''}
     <div><span class="small">${l.x.ciTomorrow}</span><p style="margin:2px 0 0">${esc(tomorrowTip(r))}</p></div></div>
    ${r && broken.length ? `<p class="small" style="margin:0">${esc(l.ciBroke(broken.length, money(r.cost, false)))}</p>` : ''}
    ${pauses.length ? `<p class="small" style="margin:0">${l.pausesToday(pauses.length, pauses.filter((p) => p.end === 'early').length)}</p>` : ''}
    ${CRYPTO_FAMS.includes(curSym()) ? '' : `<p class="small" style="margin:0"><b>${l.ciScen}:</b> <span data-scsym="${esc(curSym())}">${l.replayLoading}</span></p>`}
    <div class="row"><span class="small">${l.x.ciAuto}</span><span class="row" style="gap:8px"><button class="btn sm ghost" data-act="ciCopy">${ic('copy')}${l.x.ciCopy}</button><button class="btn sm gold" data-act="ritualOpen">${ic('moon-star')}${l.ciEnd}</button></span></div>`, { lead, w2: true });
}
// para manana: la regla que mas te costo hoy, o repetir lo de hoy si fue limpio
function tomorrowTip(r) {
  const l = t();
  if (!r) return l.x.ciTmClean;
  const top = Object.entries(r.leaks || {}).sort((a, b) => a[1].net - b[1].net)[0];
  if (!top) return l.x.ciTmClean;
  const pr = proposals().find((q) => !q.on && l.rules[q.id]);
  return l.x.ciTmLeak(String(l.leaks[top[0]] || top[0]).toLowerCase()) + (pr ? ' ' + l.rules[pr.id][0] + '.' : '');
}
function closeText() {
  const l = t(), tr = todayTrades(), zi = zInfo(), r = tr.length ? rulesOf(tr) : null;
  const lines = [`TDL Command · ${today()}`,
    `${l.ciPrice} · ${curSym()}: ${zi && zi.rangePct != null ? l.dP(Math.round(zi.rangePct), zi.regime || '') : '—'}`,
    `${l.ciYou}: ${tr.length ? l.ciYouTxt(tr.length, money(netOf(tr)), winOf(tr)) : l.ciNone}`];
  if (r) lines.push(`${l.x.ciRulesQ} ${r.cost > 0 ? l.x.ciRulesTxt(r.items.filter((o) => !o.breaks.length).length, tr.length, money(r.rulesNet)) : l.ciClean}`);
  lines.push(`${l.x.ciTomorrow}: ${tomorrowTip(r)}`);
  return lines.join('\n');
}
async function copyClose() {
  try { await navigator.clipboard.writeText(closeText()); toast(t().x.ciCopied); } catch { toast(t().saveFail); }
}

// ---------- revision del dia ----------
function revdiaCard() {
  const l = t(), tr = todayTrades();
  const items = tr.length ? rulesOf(tr).items.filter((o) => o.breaks.length) : [];
  return card('revdia', quoteP('revdia', 0, 'sm') + (items.length ? `<ul class="list">${items.map((o) => `<li><span><b class="num">${chiHM(o.tr.openedAt)}</b> ${esc(o.tr.fam)} <span class="num ${cls(o.tr.net)}">${money(o.tr.net)}</span><br><span class="small">${o.breaks.map((b) => esc(l.leaks[b])).join(' · ')}</span></span><button class="btn sm ghost" data-goto="${esc(o.tr.id)}">${l.rdOpen}</button></li>`).join('')}</ul>` : `<div class="empty">${ic('circle-check')}<span>${l.rdNone}</span></div>`));
}

// ---------- racha ----------
function rachaCard() {
  const l = t(), days = daysOf();
  const ds = Object.keys(days).sort().reverse();
  let n = 0;
  for (const d of ds) { if (days[d].broken) break; n++; }
  const dots = [...Array(30)].map((_, i) => addDays(today(), i - 29)).map((d) => `<i class="${days[d] ? (days[d].broken ? 'b' : 'c') : ''}" title="${d}"></i>`).join('');
  return card('racha', `<p style="margin:0"><b class="big ${n ? 'up' : ''}">${n}</b></p><p style="margin:0">${n ? esc(l.rcDays(n)) : l.rcZero}</p><div class="dots">${dots}</div><span class="small">${l.rcLegend}</span>${quoteP('racha', 0, 'sm')}`);
}

// ---------- setups ----------
function setupStats() {
  const rv = S.data.reviews || {}, fichas = allFichas();
  const by = {};
  for (const x of allTrades().slice().sort((a, b) => a.closedAt - b.closedAt)) {
    const f = matchFicha(x, fichas);
    const name = String((rv[x.id] && rv[x.id].setup) || (f && f.setup) || '').trim();
    if (!name) continue;
    const k = name.toLowerCase();
    (by[k] ||= { name, T: [] }).T.push(x);
  }
  // cada setup se mide en sus ultimos 20 trades; si dejo de funcionar queda en pausa (y suma a la huella)
  return Object.values(by).map((s) => {
    const last = s.T.slice(-20);
    const lw = last.length ? last.filter((x) => x.net > 0).length / last.length : 0;
    const paused = last.length >= 10 && netOf(last) < 0 && lw < 0.4;
    return { ...s, n: s.T.length, w: winOf(s.T), net: netOf(s.T), ln: last.length, lw: winOf(last), lnet: netOf(last), paused };
  }).sort((a, b) => b.net - a.net);
}
function sparkSVG(vals) {
  if (vals.length < 2) return '';
  const W = 90, H = 26, mx = Math.max(1, ...vals.map(Math.abs));
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * W).toFixed(1)},${(H / 2 - (v / mx) * (H / 2 - 2)).toFixed(1)}`).join(' ');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true" class="spark"><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="var(--line2)"/><polyline points="${pts}" fill="none" stroke="${vals[vals.length - 1] < 0 ? 'var(--down)' : 'var(--up)'}" stroke-width="2"/></svg>`;
}
function setupsCard() {
  const l = t(), st = setupStats(), r1 = S.data.settings.riskUsd || 1;
  const curve = (T) => { let a = 0; return T.slice(-20).map((x) => (a += x.net / r1)); };
  return card('setups', st.length ? `<ul class="list">${st.slice(0, 6).map((s) => { const c = curve(s.T); return `<li style="align-items:center"><span><b>${esc(s.name)}</b><br><span class="small">${esc(l.stN(s.n, s.w))} · ${esc(l.stLast(s.ln, s.lw))}${s.paused ? ` · <span class="warn">${l.stPaused}</span>` : ''}</span><br><span class="small num">${esc(l.x.stSpark(((c.at(-1) || 0) > 0 ? '+' : '') + (c.at(-1) || 0).toFixed(1) + ' R'))}</span></span>${sparkSVG(c)}<b class="num ${cls(s.net)}">${money(s.net)}</b></li>`; }).join('')}</ul><span class="small">${l.stRule}</span>` : `<p class="mute">${l.stNone}</p>`);
}

// ---------- preguntale a tu journal (respuestas calculadas, sin IA) ----------
let qHist = [];
const qPush = (q, a) => { qHist = qHist.concat([['me', q], ['ai', a]]).slice(-12); };
function answer(i) {
  const l = t(), T = allTrades();
  if (T.length < 5) return l.qNoData;
  const grp = (fn) => { const g = {}; for (const x of T) (g[fn(x)] ||= []).push(x); return Object.entries(g).map(([k, a]) => ({ k, a, net: netOf(a) })).sort((a, b) => a.net - b.net); };
  if (i === 0) { const g = grp((x) => sessOf(x.openedAt)); const w = g[0], b = g.at(-1); return l.qAns.hour(l.cutSess[w.k], money(w.net), w.a.length, l.cutSess[b.k], money(b.net)); }
  if (i === 1) { const p = proposals(); const ids = new Set(T.filter((x) => T.some((y) => y !== x && chiDate(y.closedAt) === chiDate(x.openedAt) && y.net < 0 && y.closedAt <= x.openedAt && x.openedAt - y.closedAt < 30 * 60e3)).map((x) => x.id)); const A = T.filter((x) => ids.has(x.id)), B = T.filter((x) => !ids.has(x.id)); void p; return l.qAns.loss(winOf(A), A.length, winOf(B)); }
  if (i === 2) { const g = grp((x) => (new Date(chiDate(x.openedAt) + 'T12:00:00Z').getUTCDay() + 6) % 7); return l.qAns.dow(l.wd[g[0].k], money(g[0].net), l.wd[g.at(-1).k], money(g.at(-1).net)); }
  if (i === 3) { const f = T.reduce((a, x) => a + (x.fees || 0), 0); const lost = -netOf(T.filter((x) => x.net < 0)); return l.qAns.fees(money(f, false), T.length, pctOf(f, lost)); }
  if (i === 4) { const st = setupStats(); return st.length ? l.qAns.setup(st[0].name, st[0].w, money(st[0].net)) : l.qAns.setupNone; }
  if (i === 5) { return l.qAns.dur(l.dur(median(T.filter((x) => x.net > 0).map(durMin))), l.dur(median(T.filter((x) => x.net < 0).map(durMin)))); }
  return l.qUnknown;
}
// Preguntas libres: se leen el mercado, el lado, la sesion, el dia, el periodo y la condicion que nombras,
// y se contesta con tus numeros. No usa IA: todo sale de tus trades de My Funded Perps de los ultimos 62 dias.
const NORM = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const Q_SYM = [[/\bnq\b|nasdaq|nas100/, 'NQ'], [/s&p|sp500|\bspx\b/, 'ES'], [/\bgc\b|\boro\b|\bgold\b/, 'GC'], [/\bym\b|dow\b/, 'YM'], [/\bcl\b|petroleo|\boil\b|crude/, 'CL'], [/\beth\b|ether/, 'ETH'], [/\bbtc\b|bitcoin/, 'BTC']];
const Q_DOW = [[/lunes|monday/, 0], [/martes|tuesday/, 1], [/miercoles|wednesday/, 2], [/jueves|thursday/, 3], [/viernes|friday/, 4], [/sabado|saturday/, 5], [/domingo|sunday/, 6]];
const Q_MON = ['enero|january', 'febrero|february', 'marzo|march', 'abril|april', 'mayo|\bmay\b', 'junio|june', 'julio|july', 'agosto|august', 'septiembre|setiembre|september', 'octubre|october', 'noviembre|november', 'diciembre|december'];
const Q_EMO = [[/ansios|anxious|nervios/, 'anxious'], [/frustrad|frustrat|enojad|angry/, 'frustrated'], [/tranquil|calm/, 'calm'], [/enfocad|focused/, 'focused']];
function parseAsk(q) {
  const s = NORM(q), f = {}, d = [];
  // 'es' es tambien una palabra comun: el ES cuenta escrito en mayusculas o despues de en, in o de
  const sym = Q_SYM.find(([rx]) => rx.test(s)); if (sym) f.fam = sym[1];
  else if (/\bES\b/.test(q) || /\b(en|in|del|de|on) es\b/i.test(q)) f.fam = 'ES';
  if (/\b(largo|largos|compra|compras|long|longs|buy|buys)\b/.test(s)) f.side = 'long';
  else if (/\b(corto|cortos|venta|ventas|short|shorts|sell|sells)\b/.test(s)) f.side = 'short';
  if (/\basia\b|de noche|en la noche|at night|overnight/.test(s)) f.sess = 'asia';
  else if (/londres|london/.test(s)) f.sess = 'london';
  else if (/manana de ny|ny manana|apertura de ny|ny open|ny morning|morning/.test(s)) f.sess = 'nyam';
  else if (/tarde|afternoon|ny pm/.test(s)) f.sess = 'nypm';
  const dw = Q_DOW.find(([rx]) => rx.test(s)); if (dw) f.dow = dw[1];
  const td = today();
  if (/\bhoy\b|\btoday\b/.test(s)) f.from = f.to = td;
  else if (/\bayer\b|yesterday/.test(s)) f.from = f.to = addDays(td, -1);
  else if (/semana pasada|last week/.test(s)) { f.from = addDays(mondayOf(td), -7); f.to = addDays(mondayOf(td), -1); }
  else if (/esta semana|this week|en la semana/.test(s)) { f.from = mondayOf(td); f.to = td; }
  else if (/mes pasado|last month/.test(s)) { const m0 = td.slice(0, 7) + '-01'; f.to = addDays(m0, -1); f.from = f.to.slice(0, 7) + '-01'; }
  else if (/este mes|this month/.test(s)) { f.from = td.slice(0, 7) + '-01'; f.to = td; }
  else {
    const nd = s.match(/(ultimos|last)\s+(\d{1,2})\s+(dias|days)/); if (nd) { f.from = addDays(td, -(+nd[2] - 1)); f.to = td; }
    const mi = Q_MON.findIndex((rx) => new RegExp(rx).test(s));
    if (!nd && mi >= 0) { const y = +td.slice(0, 4) - (mi + 1 > +td.slice(5, 7) ? 1 : 0); f.from = `${y}-${String(mi + 1).padStart(2, '0')}-01`; f.to = addDays(`${mi === 11 ? y + 1 : y}-${String(mi === 11 ? 1 : mi + 2).padStart(2, '0')}-01`, -1); }
  }
  if (/despues de (una |un )?(perdida|stop)|tras (una )?perdida|after a loss|after losing/.test(s)) f.afterLoss = true;
  if (/sin ficha|without (a )?ticket/.test(s)) f.ficha = false; else if (/con ficha|with (a )?ticket/.test(s)) f.ficha = true;
  if (/improvis/.test(s)) f.improv = true;
  const em = Q_EMO.find(([rx]) => rx.test(s)); if (em) f.emo = em[1];
  const st = setupStats().find((x) => x.name && s.includes(NORM(x.name))); if (st) f.setup = st.name;
  const dm = s.match(/(mas|more|menos|less) (de|than) (\d{1,4}) ?(min|minutos|minutes)/); if (dm) { f.durOp = /mas|more/.test(dm[1]) ? '>' : '<'; f.durMin = +dm[3]; }
  // que quieres saber
  let what = 'summary';
  if (/comision|fee/.test(s)) what = 'fees';
  else if (/racha|streak|seguidas|in a row/.test(s)) what = 'streak';
  else if (/dura|duracion|how long|cuanto tiempo/.test(s)) what = 'dur';
  else if (/\bmejor\b|\bbest\b/.test(s)) what = 'best';
  else if (/\bpeor\b|\bworst\b/.test(s)) what = 'worst';
  else if (/porcentaje|win ?rate|acierto|cuantas (gane|veces gane)|how often/.test(s)) what = 'win';
  else if (/cuantos trades|how many/.test(s)) what = 'count';
  else if (/cuanto (gane|perdi|llevo|voy)|how much|neto|\bnet\b|p&l|pnl/.test(s)) what = 'net';
  const by = /\bdia|\bday|semana de la semana|weekday/.test(s) ? 'dow' : /hora|sesion|session|hour|time of day/.test(s) ? 'sess' : /setup/.test(s) ? 'setup' : /mercado|simbolo|market|symbol|instrument/.test(s) ? 'fam' : 'trade';
  return { f, what, by };
}
const fmtDay = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString(S.lang === 'en' ? 'en-US' : 'es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
function askFree(q) {
  const l = t(), A = l.qf, { f, what, by } = parseAsk(q);
  const all = allTrades().slice().sort((a, b) => a.openedAt - b.openedAt);
  const fichas = allFichas(), rv = S.data.reviews || {};
  const T = all.filter((x, i) => {
    const day = chiDate(x.openedAt);
    if (f.fam && x.fam !== f.fam) return false;
    if (f.side && x.side !== f.side) return false;
    if (f.sess && sessOf(x.openedAt) !== f.sess) return false;
    if (f.dow != null && (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7 !== f.dow) return false;
    if (f.from && (day < f.from || day > f.to)) return false;
    if (f.afterLoss && !all.slice(0, i).some((y) => y.net < 0 && x.openedAt - y.closedAt >= 0 && x.openedAt - y.closedAt < 30 * 60e3)) return false;
    const fi = matchFicha(x, fichas);
    if (f.ficha === true && !fi) return false;
    if (f.ficha === false && fi) return false;
    if (f.improv && !(fi && fi.improv)) return false;
    if (f.emo && !(rv[x.id] && rv[x.id].emotion === f.emo)) return false;
    if (f.setup && NORM((rv[x.id] && rv[x.id].setup) || (fi && fi.setup)) !== NORM(f.setup)) return false;
    if (f.durOp && !(f.durOp === '>' ? durMin(x) > f.durMin : durMin(x) < f.durMin)) return false;
    return true;
  });
  const parts = [];
  if (f.fam) parts.push(A.dFam(f.fam));
  if (f.side) parts.push(f.side === 'long' ? A.dLong : A.dShort);
  if (f.sess) parts.push(A.dSess(l.cutSess[f.sess]));
  if (f.dow != null) parts.push(A.dDow(l.wd[f.dow]));
  if (f.from) parts.push(f.from === f.to ? A.dDay(fmtDay(f.from)) : A.dRange(fmtDay(f.from), fmtDay(f.to)));
  if (f.afterLoss) parts.push(A.dAfterLoss);
  if (f.ficha === true) parts.push(A.dFicha); if (f.ficha === false) parts.push(A.dNoFicha);
  if (f.improv) parts.push(A.dImprov);
  if (f.emo) parts.push(A.dEmo(l.emotions[f.emo].toLowerCase()));
  if (f.setup) parts.push(A.dSetup(f.setup));
  if (f.durOp) parts.push(A.dDur(f.durOp === '>', f.durMin));
  const desc = parts.length ? parts.join(', ') : A.dAll;
  if (!T.length) return A.none(desc);
  const W = T.filter((x) => x.net > 0), Lo = T.filter((x) => x.net < 0);
  const avg = (a) => (a.length ? netOf(a) / a.length : 0);
  if (what === 'fees') return A.fees(desc, money(T.reduce((a, x) => a + (x.fees || 0), 0), false), T.length);
  if (what === 'count') return A.count(desc, T.length);
  if (what === 'win') return A.win(desc, winOf(T), T.length);
  if (what === 'net') return A.net(desc, money(netOf(T)), T.length);
  if (what === 'dur') return A.dur(desc, l.dur(median(W.map(durMin))), l.dur(median(Lo.map(durMin))));
  if (what === 'streak') { let m = 0, c = 0; for (const x of T) { c = x.net < 0 ? c + 1 : 0; m = Math.max(m, c); } return A.streak(desc, m); }
  if (what === 'best' || what === 'worst') {
    const key = by === 'dow' ? (x) => l.wd[(new Date(chiDate(x.openedAt) + 'T12:00:00Z').getUTCDay() + 6) % 7] : by === 'sess' ? (x) => l.cutSess[sessOf(x.openedAt)] : by === 'fam' ? (x) => x.fam : by === 'setup' ? (x) => (rv[x.id] && rv[x.id].setup) || ((matchFicha(x, fichas) || {}).setup) || '' : null;
    if (!key) { const x = T.slice().sort((a, b) => (what === 'best' ? b.net - a.net : a.net - b.net))[0]; return A.oneTrade(what === 'best', desc, x.fam, x.side === 'long' ? l.long : l.short, fmtDay(chiDate(x.openedAt)), chiHM(x.openedAt), money(x.net)); }
    const g = {}; for (const x of T) { const k = key(x); if (k) (g[k] ||= []).push(x); }
    const r = Object.entries(g).map(([k, a]) => [k, netOf(a), a.length]).sort((a, b) => (what === 'best' ? b[1] - a[1] : a[1] - b[1]))[0];
    return r ? A.group(what === 'best', desc, r[0], money(r[1]), r[2]) : A.none(desc);
  }
  return A.summary(desc, T.length, money(netOf(T)), winOf(T), money(avg(W), false), money(-avg(Lo), false), money(T.reduce((a, x) => a + (x.fees || 0), 0), false));
}
function askText(q) { return allTrades().length < 5 ? t().qNoData : askFree(q); }
function preguntaCard() {
  const l = t();
  return card('pregunta', `<p class="small" style="margin:0">${l.qP}</p><div class="seg">${l.qList.map((q, i) => `<button type="button" data-q="${i}">${esc(q)}</button>`).join('')}</div>
    <form class="chatform" id="qform"><input type="text" name="q" placeholder="${esc(l.qType)}" aria-label="${esc(l.qType)}"><button class="btn" type="submit">${l.qAsk}</button></form>
    <div class="chat" id="chatBox">${(qHist.length ? qHist : [['ai', l.x.qWelcome]]).map(([w, m]) => `<div class="msg ${w}">${esc(m)}</div>`).join('')}</div>
    ${qHist.length ? `<div class="gatefoot"><button class="btn sm ghost" data-act="qClear">${l.x.qClear}</button></div>` : ''}`, { w2: true });
}

// ---------- dinero y cuentas ----------
// cuentas compradas y perdidas este mes, y lo gastado contra tu tope del mes
function monthMoney() {
  const s = S.data.settings, acc = S.data.accounts || [], mk = today().slice(0, 7);
  const bought = acc.filter((a) => a.createdAt && chiDate(a.createdAt).slice(0, 7) === mk);
  const lost = acc.filter((a) => a.status === 'failed' && a.createdAt && chiDate(a.createdAt).slice(0, 7) === mk).length;
  const spent = s.accountPrice ? bought.length * s.accountPrice : null;
  return { bought: bought.length, lost, spent, cap: s.monthCap || 0, lostToday: lostToday() ? 1 : 0 };
}
function dineroCard() {
  const l = t(), s = S.data.settings, acc = S.data.accounts || [];
  const mm = monthMoney(), X = l.x;
  const capHTML = mm.cap && mm.spent != null ? `<div class="row"><span class="small">${X.mnMonth}</span><b class="num">${esc(X.buyCap(money(mm.spent, false), money(mm.cap, false)).replace(/^[^:]*: /, ''))}</b></div><div class="prog"><i style="width:${Math.min(100, (mm.spent / mm.cap) * 100)}%;background:${mm.spent >= mm.cap ? 'var(--down)' : mm.spent / mm.cap >= 0.8 ? 'var(--warn)' : 'var(--gold)'}"></i></div>
    <p class="small ${mm.cap - mm.spent < (s.accountPrice || 0) ? 'warn' : ''}" style="margin:0">${esc(X.mnCapLeft(money(Math.max(0, mm.cap - mm.spent), false)))}${mm.cap - mm.spent < (s.accountPrice || 0) ? ' ' + esc(X.mnCapOver) : ''}</p>` : '';
  const lost = acc.filter((a) => a.status === 'failed').length;
  const spent = s.accountPrice ? acc.length * s.accountPrice : null;
  const paid = (S.data.payouts || []).reduce((a, p) => a + (+p.amount || 0), 0);
  return card('dinero', `<div class="kpis3"><div><span>${l.mnSpent}</span><b>${spent != null ? money(spent, false) : '—'}</b></div><div><span>${l.mnPaid}</span><b class="up">${money(paid, false)}</b></div><div><span>${l.mnNet}</span><b class="${spent != null ? cls(paid - spent) : ''}">${spent != null ? money(paid - spent) : '—'}</b></div></div>
    <p class="small" style="margin:0">${esc(l.mnBought(acc.length))} · ${esc(l.mnLost(lost))}</p>${spent == null ? `<p class="note" style="margin:0">${l.mnPrice}</p>` : ''}
    ${capHTML}<p class="small" style="margin:0">${esc(X.buyMonth(mm.bought, mm.lost))}</p>
    <div class="gatefoot"><button class="btn sm" data-act="buyOpen">${ic('wallet')}${l.mnBuy}</button></div>`);
}
let buyTick = null;
function renderBuy() {
  const box = $('#buy'), b = S.data && S.data.day.buy, l = t();
  if (!box) return;
  const open = S.buyOpen || (b && !b.end);
  if (!open) { box.hidden = true; clearInterval(buyTick); return; }
  box.hidden = false;
  const acc = S.data.accounts || [], s = S.data.settings;
  const lostM = acc.filter((a) => a.status === 'failed' && a.createdAt && chiDate(a.createdAt).slice(0, 7) === today().slice(0, 7)).length;
  const mm = monthMoney();
  const stats = esc(l.buyStats(lostM, s.accountPrice ? money(lostM * s.accountPrice, false) : '')) + '<br>' + esc(l.x.buyMonth(mm.bought, mm.lost))
    + (mm.lostToday ? '<br>' + esc(l.x.buyLost(1)) : '')
    + (mm.cap && mm.spent != null ? '<br>' + esc(l.x.buyCap(money(mm.spent, false), money(mm.cap, false))) + (mm.spent + (s.accountPrice || 0) > mm.cap ? ' ' + esc(l.x.buyCapHit) : '') : '');
  const inner = box.querySelector('.in');
  if (!b || b.end) {
    inner.innerHTML = `<h3 id="buyT">${l.buyT}</h3><p>${l.buyP}</p><p class="small">${stats}</p><label class="field" style="width:100%"><span>${l.buyQ}</span><textarea id="buyWhy" maxlength="300"></textarea></label>
      <div class="row" style="gap:10px;flex-wrap:wrap;justify-content:center"><button class="btn gold" data-act="buyStart">${ic('pause')}${l.pauseMin(10)}</button><button class="btn" data-act="buyCancel">${l.buyCancel}</button></div>`;
    $('#buyWhy').focus();
    return;
  }
  const draw = () => {
    const left = Math.max(0, Math.round((b.until - Date.now()) / 1000));
    inner.innerHTML = `<div class="orb" aria-hidden="true"></div><h3 id="buyT">${l.buyT}</h3>${b.why ? `<p>“${esc(b.why)}”</p>` : ''}<p class="small">${stats}</p>
      <div class="cd">${left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : l.buyDone}</div>
      <div class="row" style="gap:10px;flex-wrap:wrap;justify-content:center"><button class="btn gold" data-act="buyCancel">${l.buyCancel}</button><button class="btn" data-act="buyGo" ${left ? 'disabled' : ''}>${l.buyGo}</button></div>`;
    if (!left) clearInterval(buyTick);
  };
  draw();
  clearInterval(buyTick);
  buyTick = setInterval(draw, 1000);
}
async function buyAction(kind) {
  try {
    if (kind === 'start') { const j = await api('buy', { body: { start: true, why: ($('#buyWhy') || {}).value || '' } }); S.data.day = j.day; }
    else if (S.data.day.buy && !S.data.day.buy.end) { const j = await api('buy', { body: { end: kind } }); S.data.day = j.day; }
  } catch { toast(t().saveFail); }
  S.buyOpen = false;
  renderBuy(); render();
}

// ---------- ritual de noche ----------
function ritualCard() {
  const l = t(), s = S.data.settings, done = S.data.day.ritualAt;
  const due = s.ritualHour && chiMin(Date.now()) >= hmMin(s.ritualHour);
  const mon = mondayOf(today()), rl = (S.trades && S.trades.rituals) || {};
  const nights = [...Array(7)].map((_, i) => addDays(mon, i)).filter((d) => d <= today());
  const n = nights.filter((d) => rl[d] || (d === today() && done)).length;
  return card('ritual', `<ul class="list">${l.riSteps.map((x) => `<li><span>${esc(x)}</span><span class="tag ${done ? 'up' : ''}">${done ? '✓' : '·'}</span></li>`).join('')}</ul>
    <p style="margin:0">${done ? l.riDone : esc(l.riP(s.ritualHour))}</p><p class="small" style="margin:0">${esc(l.x.riWeek(n, nights.length))}</p>${done ? '' : `<div class="gatefoot"><button class="btn sm ${due ? 'gold' : ''}" data-act="ritualOpen">${ic('moon-star')}${l.riGo}</button></div>`}`, { cls: due && !done ? 'hot' : '' });
}
function openRitual() {
  const l = t(), box = $('#night');
  box.querySelector('.in').innerHTML = `<div class="moon" aria-hidden="true"></div><h3 id="niT">${l.riT}</h3>
    <div style="width:100%;text-align:left">${l.riSteps.map((x, i) => `<label class="check"><input type="checkbox" data-rit="${i}"><span>${esc(x)}</span></label>`).join('')}</div>
    <div class="row" style="gap:10px;flex-wrap:wrap;justify-content:center"><button class="btn gold" data-act="ritualDone" disabled>${l.riFinish}</button><button class="btn ghost" data-act="ritualClose">${l.close}</button></div>`;
  box.hidden = false;
  box.querySelector('input').focus();
}
async function ritualDone() {
  try { const j = await api('ritual', { body: { done: true } }); S.data.day = j.day; if (S.trades) (S.trades.rituals ||= {})[today()] = Date.now(); } catch { toast(t().saveFail); }
  lsSet('tdlc.dayEnd.' + today(), '1');
  $('#night').hidden = true;
  toast(t().riDone);
  render();
}

// ---------- lab ----------
// ---------- pulso: todos los mercados de un vistazo ----------
function pulsoCard() {
  const l = t(), syms = (S.intraday && S.intraday.symbols) || {};
  const keys = Object.keys(syms);
  if (!keys.length) return card('pulso', `<p class="mute">${S.intraday === undefined ? l.replayLoading : l.zonesNone}</p>`, { w2: true });
  const rows = keys.map((k) => {
    const z = syms[k], fam = FAM_OF(k), pb = S.pulse[fam] && S.pulse[fam].bias;
    const dir = pb && minsAgo(pb.t) <= 20 ? pb.dir : DIR_OF(z.bias && z.bias.dir) || 'NEUTRAL';
    const hb = S.intraday.tvHealth && S.intraday.tvHealth[k];
    const age = z.feedAgeMin != null ? +z.feedAgeMin : null;
    return `<tr><td><b>${esc(fam)}</b></td><td class="num">${px(z.price)}</td><td class="${dir === 'LONG' ? 'up' : dir === 'SHORT' ? 'down' : ''}">${l.bDir[dir] || dir}</td><td>${esc(z.regime || '—')}</td><td><span class="tag ${verdictOf(z.verdict) === 'GO' ? 'up' : ''}">${esc(z.verdict || '—')}</span></td><td class="small ${age != null && age > 30 ? 'warn' : ''}">${age != null ? esc(l.ago(age)) : hb && hb.status ? esc(hb.status) : '—'}</td></tr>`;
  }).join('');
  return card('pulso', `<div class="tscroll"><table class="ptable"><thead><tr><th>${l.sym}</th><th>${l.pPrice}</th><th>${l.pBias}</th><th>${l.bRegime}</th><th>${l.pVerdict}</th><th>${l.pFeed}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <span class="small">${l.pNote}</span>`, { w2: true });
}

// ---------- salud de los datos ----------
S.health = undefined;
async function loadHealth() { try { S.health = await api('health'); } catch { S.health = null; } }
function saludCard() {
  const l = t();
  if (S.health === undefined) { S.health = null; loadHealth().then(() => { if (S.view === 'inicio') renderHome(); }); }
  const H = S.health || {};
  const rowsSrc = [
    [l.hsPlan, S.plan && planTime(S.plan), 18 * 60],
    [l.hsIntra, H.intradayAt ? Date.parse(H.intradayAt) : S.intraday && S.intraday.builtAt ? Date.parse(S.intraday.builtAt) : null, 45],
    [l.hsBias, S.pulse[curSym()] && S.pulse[curSym()].bias && S.pulse[curSym()].bias.t, 20],
    [l.hsNews, H.newsAt || (S.news && S.news.fetchedAt), 60],
    [l.hsMacro, S.macro && S.macro.generatedAt ? Date.parse(S.macro.generatedAt) : null, 45],
    [l.hsMfp, H.mfpAt || S.data.accountsAt, 15]
  ];
  const tone = (age, lim) => (age == null ? 'warn' : age <= lim ? 'up' : age <= lim * 3 ? 'warn' : 'down');
  const mk = (label, ms, lim) => { const age = ms ? minsAgo(ms) : null; return `<li><span>${esc(label)}</span><span class="small ${tone(age, lim)}">${age == null ? l.hsNoData : esc(l.ago(age))}</span></li>`; };
  const bus = H.bus && H.bus.items ? H.bus.items.filter((x) => x.status === 'bad' || x.status === 'warn') : [];
  const closed = H.bus && H.bus.marketOpen === false;
  return card('salud', `<ul class="list">${rowsSrc.map((r) => mk(...r)).join('')}</ul>
    ${H.mfpBudget ? `<p class="small" style="margin:0">${esc(l.hsBudget(H.mfpBudget.used, H.mfpBudget.cap))}</p>` : ''}
    ${bus.length ? `<p class="small warn" style="margin:0">${esc(l.hsBus(bus.map((x) => x.label).join(', ')))}</p>` : H.bus ? `<p class="small" style="margin:0">${closed ? l.hsClosed : l.hsBusOk}</p>` : ''}
    ${tvHealthHTML()}
    <span class="small">${l.hsNote}</span>`);
}
// el latido de cada grafico de TradingView que manda datos (intraday.tvHealth)
function tvHealthHTML() {
  const l = t(), hb = (S.intraday && S.intraday.tvHealth) || {};
  const rows = Object.entries(hb).slice(0, 8);
  if (!rows.length) return '';
  return `<details class="more"><summary>${l.x.hsCharts}</summary><ul class="list">${rows.map(([k, v]) => { const at = v && (v.lastAt || v.at || v.t); const age = at ? minsAgo(typeof at === 'number' ? at : Date.parse(at)) : null; const st = (v && v.status) || ''; return `<li><span>${esc(FAM_OF(k) || k)}</span><span class="small ${/bad|down|stale/i.test(st) || (age != null && age > 30) ? 'warn' : 'up'}">${esc(l.x.hsChartAgo(st || '—', age != null ? l.ago(age) : '—'))}</span></li>`; }).join('')}</ul></details>`;
}

// ---------- acuerdo del Coach ----------
S.coach = undefined;
async function loadCoach() { try { S.coach = await api('coach'); } catch { S.coach = null; } }
function acuerdoCard() {
  const l = t();
  if (S.coach === undefined) { S.coach = null; loadCoach().then(() => { if (S.view === 'inicio') renderHome(); }); }
  const c = S.coach || {}, rv = c.coach && c.coach.lastReview;
  if (!c.agreement) return card('acuerdo', `<p class="mute">${S.coach === null ? l.replayLoading : l.acNone}</p>`);
  return card('acuerdo', `<p style="margin:0;font-size:15.5px;line-height:1.5">${esc(c.agreement)}</p>
    ${rv && rv.date ? `<p class="small" style="margin:6px 0 0">${esc(l.acFrom(rv.date))}</p>` : ''}
    ${c.reviewUrl ? `<div class="gatefoot"><a class="btn sm ghost" href="${esc(c.reviewUrl)}" target="_blank" rel="noopener">${ic('book-open')}${l.acOpen}</a></div>` : ''}`, { w2: true });
}

// ---------- lab dentro de la web ----------
S.lab = undefined;
async function loadLab() { try { S.lab = (await api('lab')).lab || null; } catch { S.lab = null; } }
function labCard() {
  const l = t();
  if (S.lab === undefined) { S.lab = null; loadLab().then(() => { if (S.view === 'inicio') renderHome(); }); }
  const lab = S.lab;
  const foot = `<div class="gatefoot"><a class="btn sm ghost" href="/lab.html">${ic('flask-conical')}${l.labOpen}</a></div>`;
  if (!lab) return card('lab', `<p class="small" style="margin:0">${l.labP}</p>${foot}`);
  const c = lab.counts || {};
  const item = (x) => `<li><span><b>${esc(l.famName[x.fam] || x.fam)}</b><br><span class="small">${esc(String(x.var || '').split('|').join(' · '))}${x.when && Object.keys(x.when).length ? ' · ' + esc(Object.entries(x.when).map(([k, v]) => k + ' ' + v).join(', ')) : ''}</span></span><span class="small" style="text-align:right">${esc(l.labLine(x.n, x.winPct, x.expR))}</span></li>`;
  const best = (lab.edge || [])[0];
  const detail = `${(lab.edge || []).length ? `<p class="small" style="margin:6px 0 0"><b>${l.labEdgeT}</b></p><ul class="list">${lab.edge.map(item).join('')}</ul>` : `<p class="mute small" style="margin:0">${l.labNoEdge}</p>`}
    ${(lab.candidates || []).length ? `<p class="small" style="margin:6px 0 0"><b>${l.labCandT}</b></p><ul class="list">${lab.candidates.slice(0, 3).map(item).join('')}</ul>` : ''}
    ${(lab.stats || []).length ? `<p class="small" style="margin:6px 0 0"><b>${l.labStatsT}</b></p><ul class="list">${lab.stats.slice(0, 4).map((x) => `<li><span>${esc(x.name)}</span><span class="small">${esc(l.labStat[x.status] || x.status)}</span></li>`).join('')}</ul>` : ''}`;
  return card('lab', `<div class="kpis3"><div><span>${l.labEdge}</span><b class="up">${c.edge || 0}</b></div><div><span>${l.labCand}</span><b>${c.candidato || 0}</b></div><div><span>${l.labDead}</span><b class="mute">${c.muerta || 0}</b></div></div>
    <p class="small" style="margin:0">${best ? esc(l.x.labTop(l.famName[best.fam] || best.fam, l.labLine(best.n, best.winPct, best.expR))) : l.x.labTopNone}</p>
    <details class="more" data-keep="lab"${S.labOpen ? ' open' : ''}><summary>${l.x.labMore}</summary><p class="small" style="margin:6px 0 0">${l.labP}</p>${detail}</details>
    <span class="small">${lab.asOf ? esc(l.labAsOf(l.ago(minsAgo(Date.parse(lab.asOf))))) : ''}</span>${foot}`);
}

// ================= v4: lo que faltaba del demo, tus indicadores y lo util de versiones anteriores =================
// Datos de tus indicadores en el bus (trader-os-bus y scalp-cc-bus), leidos por /api/command:
//   market  -> lectura por mercado (fase PO3, regimen, estructura, valor, perfil, barridas, FVG, rango que queda)
//   signals -> ultimas senales del Scalp CC del mercado y la ventaja medida de cada setup
//   shock   -> movimientos bruscos detectados en la ultima hora
S.market = undefined; S.sig = {}; S.shock = [];
async function loadMarket() { try { S.market = (await api('market')).market || null; } catch { S.market = null; } }
async function loadSignals(fam) {
  const cur = S.sig[fam];
  if (cur && (cur.loading || Date.now() - cur.at < 3 * 60e3)) return;
  S.sig[fam] = { ...(cur || {}), loading: true, at: cur ? cur.at : 0 };
  try { const j = await api('signals', { query: `&fam=${encodeURIComponent(fam)}` }); S.sig[fam] = { ...j, at: Date.now() }; } catch { S.sig[fam] = { signals: [], edge: null, at: Date.now(), fail: true }; }
}
async function loadShock() { try { S.shock = (await api('shock')).shock || []; } catch { /* sigue */ } }
const repaint = () => { if (S.view === 'inicio' && S.phase === 'app') renderHome(); };

// ---------- frescura de los datos en la cabecera de cada tarjeta en vivo ----------
const FRESH_LIM = { sesgo: 20, dia: 20, zonas: 45, alerta: 45, pulso: 45, vivo: 5, guardian: 5, cuentas: 5, lectura: 30, senales: 60 };
function freshOf(id) {
  const fam = curSym();
  if (id === 'sesgo') { const pb = S.pulse[fam] && S.pulse[fam].bias; return pb ? minsAgo(pb.t) : intraAge(); }
  if (id === 'dia') { const d = S.pulse[fam] && S.pulse[fam].day; return d ? minsAgo(d.at) : null; }
  if (id === 'zonas' || id === 'alerta' || id === 'pulso') return intraAge();
  if (id === 'vivo' || id === 'guardian' || id === 'cuentas') return S.data.accountsAt ? minsAgo(S.data.accountsAt) : null;
  if (id === 'lectura') { const m = mkOf(fam); return m && m.cortex && m.cortex.asOf ? minsAgo(Date.parse(m.cortex.asOf)) : S.market && S.market.asOf ? minsAgo(Date.parse(S.market.asOf)) : null; }
  if (id === 'senales') { const s = (S.sig[fam] && S.sig[fam].signals) || []; return s.length ? minsAgo(s[0].ts) : null; }
  return null;
}
function freshTag(id) {
  if (!(id in FRESH_LIM)) return '';
  const m = freshOf(id);
  if (m == null || !Number.isFinite(m)) return '';
  const old = m > FRESH_LIM[id];
  return `<span class="fresh${old ? ' old' : ''}"><i></i><b>${esc(old ? t().x.freshOld + ' · ' + t().ago(m) : t().ago(m))}</b></span>`;
}
// subir, bajar o quitar una tarjeta sin abrir Personalizar; las fijas dicen que lo son
function quickTools(mode, id) {
  const x = t().x, name = t().cards[id] || '';
  if (id === leadOf(mode)) return '';
  if (FIXED_CARDS.includes(id)) return `<span class="tag fixtag">${x.fixedTag}</span>`;
  const vis = homeCards(mode).slice(1), i = vis.indexOf(id);
  return `<span class="tools qtools"><button type="button" data-qmove="${mode}:${id}:-1" aria-label="${esc(x.mvUp + ' ' + name)}" title="${esc(x.mvUp)}" ${i <= 0 ? 'disabled' : ''}>${ic('chevron-up')}</button><button type="button" data-qmove="${mode}:${id}:1" aria-label="${esc(x.mvDown + ' ' + name)}" title="${esc(x.mvDown)}" ${i < 0 || i >= vis.length - 1 ? 'disabled' : ''}>${ic('chevron-down')}</button><button type="button" data-qhide="${mode}:${id}" aria-label="${esc(x.mvHide + ': ' + name)}" title="${esc(x.mvHide)}">${ic('x')}</button></span>`;
}
async function quickMove(spec) {
  const [m, id, dir] = spec.split(':');
  const vis = homeCards(m).slice(1), i = vis.indexOf(id), nb = vis[i + +dir];
  if (i < 0 || !nb) return;
  const order = cardOrderOf(m), a = order.indexOf(id), b = order.indexOf(nb);
  [order[a], order[b]] = [order[b], order[a]];
  await saveLayout({ cardOrder: { ...(S.data.settings.cardOrder || {}), [m]: order } });
}

// ---------- cabecera por modo: lo que importa ahora en una linea y tres numeros ----------
function dayRoom() {
  const s = S.data.settings, rooms = (S.data.accounts || []).filter((a) => a.status === 'active').map((a) => a.risk && a.risk.daily_loss_room).filter((v) => v != null);
  const own = s.dayLossUsd - Math.max(0, -netOf(todayTrades()));
  return Math.max(0, rooms.length ? Math.min(own, ...rooms) : own);
}
function nextHigh(now = Date.now()) {
  if (!S.news) return null;
  return newsAll().filter((e) => e.currency === 'USD' && e.impact === 'high' && e.ts > now - 10 * 60e3).sort((a, b) => a.ts - b.ts)[0] || null;
}
function liveState() {
  if (S.offline) return 'off';
  const a = S.data.accountsAt ? minsAgo(S.data.accountsAt) : null, z = intraAge();
  return (a != null && a <= 10) || (z != null && z <= 45) ? 'live' : 'old';
}
const toneH = (v) => (v >= 70 ? 'down' : v >= 40 ? 'warn' : 'up');
function heroHTML(mode) {
  const l = t(), x = l.x, s = S.data.settings, tr = todayTrades(), h = huella();
  let head, sub, k;
  if (mode === 'antes') {
    const g = S.data.day.gate, need = gateItems().filter(([id]) => !g.checks.includes(id)).length, nx = nextHigh();
    head = g.openAt ? x.heroOpen : x.heroNeed(need); sub = x.heroAntesP;
    k = [[x.kRisk, h.score, toneH(h.score)], [x.kTrades, `${tr.length}/${s.maxTrades}`, ''], [x.kNews, nx ? (nx.ts > Date.now() ? cdText(nx.ts - Date.now()) : x.nwOut) : '—', nx && nx.ts - Date.now() < 3600e3 ? 'warn' : '']];
  } else if (mode === 'durante') {
    head = x.heroDur(h.score); sub = s.focusR ? x.heroDurPFocus : x.heroDurP;
    k = [[x.kRisk, h.score, toneH(h.score)], [x.kTrades, `${tr.length}/${s.maxTrades}`, tr.length >= s.maxTrades - 1 ? 'warn' : ''], [x.kRoom, s.focusR ? (dayRoom() / s.riskUsd).toFixed(1) + ' R' : money(dayRoom(), false), dayRoom() < s.riskUsd ? 'down' : '']];
  } else {
    const r = tr.length ? rulesOf(tr) : null, rev = pendingReviews().length;
    const days = daysOf(); let n = 0; for (const d of Object.keys(days).sort().reverse()) { if (days[d].broken) break; n++; }
    head = !r ? x.heroDespNone : r.cost > 0 ? x.heroDesp(money(r.rulesNet), money(r.real)) : x.heroDespClean(money(r.real)); sub = x.heroDespP;
    k = [[x.kCost, r ? money(Math.max(0, r.cost), false) : '—', r && r.cost > 0 ? 'down' : ''], [x.kRev, rev, rev ? 'warn' : ''], [x.kStreak, n || x.kStreakNew, n ? 'up' : '']];
  }
  const st = liveState();
  return `<div class="hero4"><div><span class="pill ${st}"><i></i>${st === 'live' ? x.pillLive : st === 'old' ? x.pillOld : x.pillOff}</span><h1>${esc(head)}</h1><p>${esc(sub)}</p></div>
    <div class="kpis">${k.map(([a, b, c]) => `<div class="kpi"><span>${esc(a)}</span><b class="${c}">${esc(String(b))}</b></div>`).join('')}</div></div>`;
}

// ---------- banner de movimiento brusco (cc-shock) ----------
function shockBanner() {
  const x = t().x, now = Date.now();
  const list = (S.shock || []).filter((s) => now - s.at < 60 * 60e3 && !lsGet('tdlc.shock.' + s.at + '.' + s.sym)).slice(0, 2);
  return list.map((s) => `<div class="alarm shock" role="status">${ic('zap')}<span><b>${x.shockT}.</b> ${esc(x.shock(FAM_OF(String(s.sym || '').toUpperCase()) || s.sym, s.pct != null ? (s.pct > 0 ? '+' : '') + (+s.pct).toFixed(2) + '%' : '', t().ago(minsAgo(s.at))))}</span><button class="btn ghost sm" data-shockok="${s.at}.${esc(s.sym)}" aria-label="${esc(t().close)}">${ic('x')}</button></div>`).join('');
}

// ---------- puerta: lista y estado abierto ----------
function gateItems() {
  const l = t(), s = S.data.settings;
  const v = (h) => (typeof h === 'function' ? h(s) : h);
  return GATE_IDS.map((id) => [id, v(l.gate[id][0]), v(l.gate[id][1])]).concat(ruleChecks().map(([id, txt]) => [id, txt, '']));
}
const lostToday = () => !!(S.data.lostAt && chiDate(S.data.lostAt) === today());
const breathedToday = () => !!lsGet('tdlc.breath.' + today());
function sessWindow() {
  const m = chiMin(Date.now()), ss = S.data.settings.sessions || [];
  const cur = ss.find((x) => m >= hmMin(x.from) && m < hmMin(x.to)) || ss.find((x) => hmMin(x.from) > m) || ss[0];
  return cur ? `${cur.name ? cur.name + ' · ' : ''}${cur.from}–${cur.to} CT` : '';
}

// ---------- huella: perfil parecido en tu historia ----------
let hpCache = null;
function huellaProfile(keys) {
  const T = allTrades().slice().sort((a, b) => a.openedAt - b.openedAt);
  const ck = T.length + ':' + keys.join(',');
  if (hpCache && hpCache.k === ck) return hpCache.v;
  const est = (S.trades && S.trades.estados) || {};
  const F = {
    asia: (x) => sessOf(x.openedAt) === 'asia',
    loss: (x, i) => T.slice(Math.max(0, i - 30), i).some((y) => y.net < 0 && x.openedAt - y.closedAt >= 0 && x.openedAt - y.closedAt < 30 * 60e3),
    fast: (x, i) => i > 0 && x.openedAt - T[i - 1].openedAt < 10 * 60e3,
    estado: (x) => estLow(est[chiDate(x.openedAt)])
  };
  const want = keys.filter((k) => F[k]);
  const hit = T.filter((x, i) => Object.keys(F).every((k) => !!F[k](x, i) === want.includes(k)));
  const v = hit.length >= 8 ? { n: hit.length, w: Math.round((hit.filter((x) => x.net > 0).length / hit.length) * 100) } : null;
  hpCache = { k: ck, v };
  return v;
}

// ---------- costo de no seguirte (fijo en Despues) ----------
function costoCard() {
  const l = t(), x = l.x, tr = todayTrades().slice().sort((a, b) => a.closedAt - b.closedAt);
  if (!tr.length) return card('costo', `<p class="mute" style="margin:0">${x.coNone}</p>${quoteP('costo', 0, 'sm')}`, { w2: true });
  const r = rulesOf(tr), broken = r.items.filter((o) => o.breaks.length);
  setTimeout(mountCosto, 0);
  return card('costo', `<div class="two"><div><span class="small">${x.coReal}</span><div class="big ${cls(r.real)}">${money(r.real)}</div></div><div><span class="small">${x.coRules}</span><div class="big ${cls(r.rulesNet)}">${money(r.rulesNet)}</div></div></div>
    <div class="lw sm" id="costoChart" role="img" aria-label="${esc(x.coChart)}"><span class="lg">${l.replayLoading}</span></div>
    <div class="row small"><span><i class="lgd gold"></i>${x.coLegR}</span><span><i class="lgd up"></i>${x.coLegG}</span></div>
    <div class="kpi costkpi"><span>${x.coCost}</span><b class="num ${r.cost > 0 ? 'down' : 'up'}">${money(Math.max(0, r.cost), false)}</b></div>
    ${broken.length ? `<ul class="list">${broken.map((o) => `<li><span><span class="num mute">${chiHM(o.tr.openedAt)}</span> ${esc(o.tr.fam)} ${o.tr.side === 'short' ? l.short : l.long} · ${esc(o.breaks.map((b) => l.leaks[b]).join(', '))}</span><b class="num ${cls(o.tr.net)}">${money(o.tr.net)}</b></li>`).join('')}</ul>` : `<p class="small ok" style="margin:0">${x.coClean}</p>`}
    <p class="small mute" style="margin:0">${l.x.coWhy}</p>${quoteP('costo', 0, 'sm')}`, { w2: true });
}
async function mountCosto() {
  const el = $('#costoChart');
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  const tr = todayTrades().slice().sort((a, b) => a.closedAt - b.closedAt);
  const r = rulesOf(tr);
  let LW;
  try { LW = await loadLWC(); } catch { el.innerHTML = ''; return; }
  if (!el.isConnected) return;
  el.innerHTML = '';
  const chart = LW.createChart(el, chartOpts(el));
  autoWidth(chart, el);
  let a = 0, g = 0, last = 0;
  const t0 = Math.floor(tr[0].openedAt / 1000) - 60;
  const R1 = [{ time: t0, value: 0 }], G1 = [{ time: t0, value: 0 }];
  for (const o of r.items) {
    let ts = Math.floor(o.tr.closedAt / 1000); if (ts <= last || ts <= t0) ts = Math.max(last, t0) + 1; last = ts;
    a += o.tr.net; if (!o.breaks.length) g += o.tr.net;
    R1.push({ time: ts, value: +a.toFixed(2) }); G1.push({ time: ts, value: +g.toFixed(2) });
  }
  const real = chart.addLineSeries({ color: '#d6ab5c', lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
  real.setData(R1);
  if (real.createPriceLine) real.createPriceLine({ price: 0, color: 'rgba(255,255,255,.25)', lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  chart.addLineSeries({ color: '#5fb88a', lineWidth: 2, lineStyle: 2, priceLineVisible: false }).setData(G1);
  chart.timeScale().fitContent();
}

// ---------- alerta de zona ----------
const mkOf = (fam) => (S.market && S.market.symbols && S.market.symbols[fam]) || null;
function zoneHitCheck(fam, zi) {
  const l = t(), x = l.x;
  if (!zi || zi.price == null || !Array.isArray(zi.zones)) return null;
  const atr = +zi.atr5 || 0, price = +zi.price;
  const z = zi.zones.filter((q) => q.status !== 'invalidada' && q.status !== 'funciono').find((q) => price >= q.lo - atr * 0.15 && price <= q.hi + atr * 0.15);
  if (!z) return null;
  const key = 'tdlc.zalert.' + today() + '.' + fam + '.' + z.id;
  if (!lsGet(key)) {
    lsSet(key, '1');
    const side = z.side === 'short' ? l.short : l.long;
    setTimeout(() => toast(x.alToast(fam, l.zIn(z.grade || '', side), z.entry != null ? x.alPlan(px(z.entry), px(z.stop), px(z.tp1)) : '')), 50);
  }
  return z;
}
function alertaCard() {
  const l = t(), x = l.x, fam = curSym(), zi = zInfo(), tools = symSelect(), mk = mkOf(fam);
  wantMarket();
  const hit = zoneHitCheck(fam, zi);
  const zones = zi && Array.isArray(zi.zones) ? zi.zones.filter((z) => z.status !== 'invalidada' && z.status !== 'funciono').sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 3) : [];
  const g = mk && mk.geo, price = zi && zi.price != null ? +zi.price : g && g.close;
  const lv = [];
  for (const z of zones) lv.push([x.alZone(z.side === 'short' ? l.short.toLowerCase() : l.long.toLowerCase(), px(z.lo), px(z.hi), z.grade || ''), hit && hit.id === z.id, z.entry != null ? x.alPlan(px(z.entry), px(z.stop), px(z.tp1)) : '']);
  if (g) for (const [k, n] of [['pdh', 'PDH'], ['pdl', 'PDL'], ['onh', 'ONH'], ['onl', 'ONL']]) if (g[k] != null) lv.push([x.alLvl(n, px(g[k])), price != null && Math.abs(price - g[k]) <= Math.max(+((zi && zi.atr5) || 0) * 0.2, Math.abs(g[k]) * 0.0004), '']);
  if (!lv.length) return card('alerta', `<p class="mute" style="margin:0">${x.alNone}</p>`, { tools });
  return card('alerta', `<ul class="list">${lv.map(([a, h, p]) => `<li><span>${esc(a)}${p ? `<br><span class="small num">${esc(p)}</span>` : ''}</span><span class="tag ${h ? 'warn' : 'up'}">${h ? x.alHit : x.alArmed}</span></li>`).join('')}</ul><p class="small" style="margin:0">${x.alP}</p>`, { tools, cls: hit ? 'hot' : '' });
}

// ---------- cuentas: lo que le queda al limite diario de cada una ----------
function cuentasCard() {
  const l = t(), x = l.x, s = S.data.settings, acc = S.data.accounts || [];
  const list = acc.filter((a) => a.status === 'active' || (a.status === 'failed' && S.data.lostAt && chiDate(S.data.lostAt) === today()));
  if (!list.length) return card('cuentas', `<p class="mute" style="margin:0">${x.cuNone}</p>`);
  return card('cuentas', `<ul class="list">${list.map((a) => {
    const lost = a.status === 'failed', room = lost ? 0 : a.risk && a.risk.daily_loss_room;
    const used = Math.max(0, -netOf(todayTrades().filter((q) => q.acct === a.id)));
    const lim = room != null ? room + used : null, pc = lim ? Math.round((room / lim) * 100) : 0;
    return `<li style="flex-direction:column;align-items:stretch;gap:6px"><div class="row"><span>${esc(String(a.name || '').replace(/ Challenge$/, ''))} · ${esc(a.number || '')} <span class="tag ${lost ? 'down' : a.stage === 'funded' ? 'up' : ''}">${lost ? x.cuLost : a.stage === 'funded' ? l.funded : l.evaluation}</span></span><b class="num">${room != null ? (s.focusR ? (room / s.riskUsd).toFixed(1) + ' R' : money(room, false)) : '—'}</b></div>${room != null ? `<div class="prog"><i style="width:${pc}%;background:${pc < 30 ? 'var(--down)' : 'var(--gold)'}"></i></div>` : ''}</li>`;
  }).join('')}</ul><p class="small" style="margin:0">${x.cuP}</p>`);
}

// ---------- lectura del mercado (live/market.json de tus indicadores) ----------
function wantMarket() {
  if (S.market === undefined || (S.market && Date.now() - (S.market._at || 0) > 3 * 60e3 && !S.marketLoading)) {
    S.marketLoading = true;
    if (S.market === undefined) S.market = null;
    loadMarket().then(() => { if (S.market) S.market._at = Date.now(); S.marketLoading = false; repaint(); });
  }
}
function lecturaCard() {
  const l = t(), x = l.x, fam = curSym(), tools = symSelect();
  wantMarket();
  const m = mkOf(fam);
  if (!m) return card('lectura', `<p class="mute" style="margin:0">${S.marketLoading ? l.replayLoading : x.leNone}</p>`, { tools, w2: true });
  const c = m.cortex || {}, st = m.struct || {}, z = m.zones || {}, g = m.geo || {};
  const dirC = (d) => (/^(up|bull|long|alc)/i.test(String(d || '')) ? 'up' : /^(down|bear|short|baj)/i.test(String(d || '')) ? 'down' : '');
  const rows = [];
  if (c.phase) rows.push([x.lePhaseL, `${x.lePhase[c.phase] || c.phase}${c.phaseDir ? ' · ' + c.phaseDir : ''}`, dirC(c.phaseDir)]);
  if (c.regime || st.regime) rows.push([x.leRegime, c.regime || st.regime, '']);
  if (st.align || st.cisd) rows.push([x.leStruct, [st.align ? x.leAlign[String(st.align).toLowerCase()] || st.align : '', st.cisd ? 'CISD ' + st.cisd : ''].filter(Boolean).join(' · '), dirC(st.cisd)]);
  if (c.htf) rows.push([x.leHtf, typeof c.htf === 'object' ? Object.entries(c.htf).map(([k, v]) => `${k} ${v}`).join(' · ') : c.htf, '']);
  if (z.value || z.loc) rows.push([x.leValue, [z.value, z.loc].filter(Boolean).join(' · '), '']);
  if (z.main && z.main.name) rows.push([x.leMain, `${z.main.name}${z.main.bot != null ? ` · ${px(z.main.bot)}–${px(z.main.top)}` : ''}`, '']);
  if (z.pvah != null || z.ppoc != null) rows.push([x.leVp, `VAH ${px(z.pvah)} · POC ${px(z.ppoc)} · VAL ${px(z.pval)}`, '']);
  if (g.sweep) rows.push([x.leSweep, g.sweepAgo != null ? x.leSweepAgo(g.sweep, g.sweepAgo) : g.sweep, '']);
  if (g.smt) rows.push([x.leSmt, g.smt, '']);
  if (g.remPts != null) rows.push([x.leRem, x.leRemTxt(px(g.remPts), g.rangePct != null ? Math.round(g.rangePct) : '—'), g.rangePct >= 90 ? 'warn' : '']);
  if (g.exU != null || g.exD != null) rows.push([x.leExt, `▲ ${px(g.exU)} · ▼ ${px(g.exD)}`, '']);
  if (g.gzLong || g.gzShort) rows.push([x.leGz, [g.gzLong ? l.long + ' ' + g.gzLong : '', g.gzShort ? l.short + ' ' + g.gzShort : ''].filter(Boolean).join(' · '), '']);
  if (g.vix != null) rows.push([x.leVix, `${px(g.vix)}${g.vixRank != null ? ' · rank ' + g.vixRank : ''}`, '']);
  const story = Array.isArray(c.story) ? c.story.slice(-4) : [];
  const days = Array.isArray(c.days) ? c.days.slice(-5) : [];
  return card('lectura', `<p class="small" style="margin:0">${x.leP}</p>${c.read ? `<p style="margin:0;font-size:15.5px;line-height:1.45">${esc(L(c.read))}</p>` : ''}
    <dl class="kv">${rows.map(([k, v, cl]) => `<dt>${esc(k)}</dt><dd class="${cl}">${esc(String(v))}</dd>`).join('')}</dl>
    ${c.phase && x.lePhaseWhy[c.phase] ? `<p class="small" style="margin:0">${esc(x.lePhaseWhy[c.phase])}</p>` : ''}${g.rangePct != null ? `<p class="small" style="margin:0">${esc(x.leRemWhy(+g.rangePct))}</p>` : ''}
    ${m.fvg && m.fvg.length ? `<p class="small" style="margin:0"><b>${x.leFvg}:</b> ${esc(m.fvg.slice(0, 4).join(' · '))}</p>` : ''}
    ${story.length ? `<details class="more"><summary>${x.leStory}</summary><ol class="tline">${story.map((s) => `<li>${esc(typeof s === 'string' ? s : [s.t, s.txt || s.msg || s.text].filter(Boolean).join(' · '))}</li>`).join('')}</ol></details>` : ''}
    ${days.length ? `<p class="small" style="margin:0"><b>${x.leDays}:</b> ${esc(days.map((d) => (typeof d === 'string' ? d : [d.date || d.d, d.type || d.kind || d.read].filter(Boolean).join(' '))).join(' · '))}</p>` : ''}`, { tools, w2: true });
}

// ---------- senales del Scalp CC con su ventaja medida ----------
function edgeOf(e, s) {
  if (!e || !e.bySetup) return null;
  const tf = String(s.tf || '').replace(/m$/i, '') + 'm';
  return e.bySetup[`${tf}/${s.kind}/${s.side}`] || e.bySetup[`${s.tf}/${s.kind}/${s.side}`] || null;
}
function senalesCard() {
  const l = t(), x = l.x, fam = curSym(), tools = symSelect();
  const cur = S.sig[fam];
  if (!cur || Date.now() - cur.at > 3 * 60e3) loadSignals(fam).then(repaint);
  const list = (cur && cur.signals) || [], e = cur && cur.edge;
  if (!list.length) return card('senales', `<p class="small" style="margin:0">${x.sgP}</p><p class="mute small" style="margin:0">${cur && !cur.loading ? x.sgNone : l.replayLoading}</p>`, { tools });
  const bias = biasOf(fam);
  return card('senales', `<p class="small" style="margin:0">${x.sgP}</p><ul class="list">${list.slice(0, 5).map((s) => {
    const ed = edgeOf(e, s), sh = String(s.side).toUpperCase() === 'SHORT';
    const al = s.aligned || (bias && ((bias === 'LONG' && !sh) || (bias === 'SHORT' && sh)));
    return `<li><span><b class="num">${chiHM(s.ts)}</b> <span class="tag ${sh ? 'down' : 'up'}">${sh ? l.short : l.long}</span> ${esc(x.sgKind[s.kind] || s.kind || '')} ${esc(s.tf ? s.tf + (String(s.tf).endsWith('m') ? '' : 'm') : '')}${s.tier ? ` · ${esc(s.tier)}` : ''}${al ? ` · <span class="up">${x.sgAligned}</span>` : ''}
      <br><span class="small num">${esc(x.sgLine(px(s.entry), px(s.sl), px(s.tp1), s.rr1 != null ? (+s.rr1).toFixed(1) : ''))}</span>
      <br><span class="small">${ed ? esc(x.sgEdge(ed.n, Math.round(ed.wr > 1 ? ed.wr : ed.wr * 100), (+ed.expRnet || 0).toFixed(2))) : x.sgNoEdge}</span></span>${ed ? `<span class="tag ${ed.hasEdge ? 'up' : ''}">${ed.hasEdge ? x.sgHasEdge : x.sgNoEdgeTag}</span>` : ''}</li>`;
  }).join('')}</ul>${e && e.headline ? `<p class="small" style="margin:0">${esc(x.sgHead(L(e.headline)))}</p>` : ''}<p class="small mute" style="margin:0">${x.sgTierWhy}</p>`, { tools });
}

// ---------- inicio por modos ----------
const CARD_FN = {
  puerta: (lead) => gateCard(lead), plan: (lead) => planCard(lead), ficha: (lead) => fichaCard(lead), tudia: () => dayCard(), guardian: () => guardCard(), noticias: () => newsCard(),
  estado: estadoCard, huella: huellaCard, zonas: zonasCard, sesgo: sesgoCard, escenarios: escenariosCard, rutina: rutinaCard, reglas: reglasCard, movil: movilCard,
  vivo: vivoCard, tamano: tamanoCard, dia: diaCard, cierre: cierreCard, revdia: revdiaCard, racha: rachaCard, setups: setupsCard, pregunta: preguntaCard,
  dinero: dineroCard, ritual: ritualCard, lab: labCard, contexto: contextoCard, pulso: pulsoCard, salud: saludCard, acuerdo: acuerdoCard,
  costo: costoCard, alerta: alertaCard, cuentas: cuentasCard, lectura: lecturaCard, senales: senalesCard
};
function leadOf(mode) {
  if (mode === 'antes') return S.data.day.gate.openAt ? 'plan' : 'puerta';
  return mode === 'durante' ? 'ficha' : 'cierre';
}
// 9 tarjetas por modo al empezar; las demas se prenden desde Personalizar. Cuatro no se quitan:
// la puerta, la huella de riesgo, el resumen al cierre y el costo de no seguirte.
const DEFAULT_ON = {
  antes: ['puerta', 'plan', 'acuerdo', 'estado', 'huella', 'noticias', 'contexto', 'zonas', 'sesgo'],
  durante: ['ficha', 'huella', 'vivo', 'tudia', 'guardian', 'zonas', 'sesgo', 'noticias', 'dia'],
  despues: ['cierre', 'costo', 'tudia', 'revdia', 'racha', 'setups', 'pregunta', 'dinero', 'ritual']
};
const FIXED_CARDS = ['puerta', 'huella', 'cierre', 'costo'];
// ancho que trae cada tarjeta por si sola (se anota al pintarla)
const WIDE_SEEN = {};
const wideDefault = (id) => !!WIDE_SEEN[id];
const MAX_START = 9;
function cardOn(mode, id) {
  const s = S.data.settings, key = mode + ':' + id;
  if (id === leadOf(mode) || FIXED_CARDS.includes(id)) return true;
  if ((s.cardsOff || []).includes(key)) return false;
  return DEFAULT_ON[mode].includes(id) || (s.cardsOn || []).includes(key);
}
function cardOrderOf(mode) {
  const saved = ((S.data.settings.cardOrder || {})[mode] || []).filter((id) => MODE_CARDS[mode].includes(id));
  return saved.concat(MODE_CARDS[mode].filter((id) => !saved.includes(id)));
}
function homeCards(mode) {
  const lead = leadOf(mode);
  const ids = cardOrderOf(mode).filter((id) => cardOn(mode, id));
  return [lead, ...ids.filter((id) => id !== lead)];
}
// el ancho que elegiste para cada tarjeta: se aplica sobre la clase de la tarjeta
function sized(mode, id, html) {
  const sz = (S.data.settings.cardSize || {})[mode + ':' + id];
  return html.replace(/<div class="card([^"]*)"/, (m0, c) => {
    WIDE_SEEN[id] = /\bw2\b/.test(c);
    let k = c.replace(/\bw2\b/g, '').replace(/\s+/g, ' ');
    if (sz === 'w' || (!sz && /\bw2\b/.test(c))) k += ' w2';
    return `<div data-slot="${id}" class="card${k.trimEnd()}"`;
  }).replace(/(<div class="ch">[\s\S]*?)(<\/div>)/, (m0, a, b) => a + freshTag(id) + quickTools(mode, id) + b);
}
function modeBar() {
  const l = t(), m = curMode(), man = isManual();
  return `<div class="bar" style="margin:14px 0 0"><div class="modes" role="group" aria-label="${l.modes[m]}" style="margin-left:0">${MODES.map((x) => `<button data-mode="${x}" aria-pressed="${x === m}">${ic(x === 'antes' ? 'sunrise' : x === 'durante' ? 'crosshair' : 'moon')}${l.modes[x]}</button>`).join('')}</div>
    <button class="focusbtn" data-mode="auto" aria-pressed="${!man}" title="${l.modeAutoP}">${l.modeAuto}</button>
    ${m === 'durante' ? `<button class="focusbtn" data-act="focusR" aria-pressed="${!!S.data.settings.focusR}">${ic('focus')}${l.focus}</button>` : ''}
    <button class="btn ghost sm" data-act="customize" style="margin-left:auto">${ic('sliders-horizontal')}${l.customize}</button></div>`;
}
function openCustomize() {
  const l = t(), m = curMode(), d = $('#drawer'), lead = leadOf(m);
  const order = cardOrderOf(m), on = order.filter((id) => cardOn(m, id)).length;
  const sz = S.data.settings.cardSize || {};
  const icon = (id) => CARD_ICON[id] || (id === 'puerta' ? 'door-open' : id === 'plan' ? 'map' : id === 'ficha' ? 'clipboard-check' : id === 'tudia' ? 'calendar' : id === 'guardian' ? 'shield' : 'newspaper');
  d.querySelector('.in').innerHTML = `<div class="row"><h3 id="drT">${l.custT} · ${l.modes[m]}</h3><button class="btn ghost" data-act="drawerClose" aria-label="${l.close}">${ic('x')}</button></div><p class="small">${l.custP}</p>
    <p class="small ${on > MAX_START ? 'warn' : ''}" style="margin:0 0 8px">${esc(l.custCount(on, MAX_START))}</p>
    ${order.map((id, i) => {
      const fixed = id === lead || FIXED_CARDS.includes(id), k = m + ':' + id;
      const wide = sz[k] === 'w' || (!sz[k] && wideDefault(id));
      return `<div class="addrow custrow">${ic(icon(id))}<div>${l.cards[id]}${fixed ? `<br><span class="small">${id === lead ? l.custLead : l.custFixed}</span>` : ''}</div>
        <span class="custbtns"><button type="button" class="btn ghost sm" data-cardmove="${k}:-1" aria-label="${esc(l.custUp(l.cards[id]))}" ${i === 0 ? 'disabled' : ''}>${ic('chevron-left')}</button><button type="button" class="btn ghost sm" data-cardmove="${k}:1" aria-label="${esc(l.custDown(l.cards[id]))}" ${i === order.length - 1 ? 'disabled' : ''}>${ic('chevron-right')}</button>
        <button type="button" class="btn ghost sm" data-cardsize="${k}" aria-pressed="${wide}">${wide ? l.custWide : l.custNarrow}</button></span>
        <input type="checkbox" data-cardtoggle="${k}" aria-label="${esc(l.cards[id])}" ${cardOn(m, id) ? 'checked' : ''} ${fixed ? 'disabled' : ''}></div>`;
    }).join('')}
    <div class="sep" style="border-top:1px solid var(--line);margin:12px 0"></div><button class="btn ghost" data-act="custReset">${l.custReset}</button> <button class="btn ghost" data-act="wizard">${l.custRedo}</button>`;
  d.hidden = false;
}
async function saveLayout(body) {
  try { const j = await api('settings', { body }); S.data.settings = j.settings; renderHome(); if (!$('#drawer').hidden) openCustomize(); } catch { toast(t().saveFail); }
}
async function toggleCard(key, on) {
  const off = new Set(S.data.settings.cardsOff || []), ons = new Set(S.data.settings.cardsOn || []);
  if (on) { off.delete(key); ons.add(key); } else { off.add(key); ons.delete(key); }
  await saveLayout({ cardsOff: [...off], cardsOn: [...ons] });
}
async function moveCard(spec) {
  const [m, id, dir] = spec.split(':');
  const order = cardOrderOf(m), i = order.indexOf(id), j = i + +dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  await saveLayout({ cardOrder: { ...(S.data.settings.cardOrder || {}), [m]: order } });
}
async function sizeCard(key) {
  const sz = { ...(S.data.settings.cardSize || {}) }, id = key.split(':')[1];
  const wide = sz[key] === 'w' || (!sz[key] && wideDefault(id));
  sz[key] = wide ? 'n' : 'w';
  await saveLayout({ cardSize: sz });
}
async function resetLayout() {
  const m = curMode(), keep = (x) => !String(x).startsWith(m + ':');
  const s = S.data.settings;
  await saveLayout({ cardsOff: (s.cardsOff || []).filter(keep), cardsOn: (s.cardsOn || []).filter(keep), cardOrder: { ...(s.cardOrder || {}), [m]: [] }, cardSize: Object.fromEntries(Object.entries(s.cardSize || {}).filter(([k]) => keep(k))) });
}

// ---------- frases que rotan ----------
let quoteIdx = 0;
// frases por modo: Antes habla de esperar tu zona, Durante de respirar y respetar el stop, Despues de revisar y cerrar
function quoteOf(set, off = 0) {
  const l = t(), q = (l.quotesBy && l.quotesBy[set]) || l.quotes;
  return q[(quoteIdx + off + new Date().getDate()) % q.length];
}
const quoteP = (set, off, cls = '') => `<p class="quote ${cls}" data-qset="${set}" data-qoff="${off}">${esc(quoteOf(set, off))}</p>`;
function rotateQuote() {
  const els = [...document.querySelectorAll('.quote[data-qset]')];
  if (!els.length || RM()) return;
  els.forEach((el) => el.classList.add('fade'));
  setTimeout(() => {
    quoteIdx++;
    els.forEach((el) => { if (el.isConnected) { el.textContent = quoteOf(el.dataset.qset, +el.dataset.qoff || 0); el.classList.remove('fade'); } });
  }, 900);
}

// ---------- arranque guiado (4 pasos) ----------
let WZ = null;
const spansToText = (a) => (a || []).map((x) => `${x.from}-${x.to} ${x.name}`.trim()).join('\n');
const textToSpans = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean).map((x) => { const m = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\s*(.*)$/.exec(x); return m ? { from: m[1].padStart(5, '0'), to: m[2].padStart(5, '0'), name: m[3] } : null; }).filter(Boolean);
function openWizard() {
  const s = S.data.settings;
  WZ = WZ || { step: 0, v: { name: s.name, why: s.why, riskUsd: s.riskUsd, dayLossUsd: s.dayLossUsd, maxTrades: s.maxTrades, pauseMin: s.pauseMin, autoPause: s.autoPause, rulesOn: [...(s.rulesOn || [])], sessions: spansToText(s.sessions), ritualHour: s.ritualHour } };
  const l = t(), v = WZ.v, st = WZ.step, d = $('#drawer');
  const steps = [
    `<label>${l.name}<input type="text" name="name" maxlength="40" value="${esc(v.name)}"></label><label>${l.why}<textarea name="why" maxlength="400">${esc(v.why)}</textarea></label>`,
    `<label>${l.risk}<input type="number" name="riskUsd" min="1" step="any" value="${v.riskUsd}"></label><label>${l.dayLoss}<input type="number" name="dayLossUsd" min="1" step="any" value="${v.dayLossUsd}"></label><label>${l.maxTrades}<input type="number" name="maxTrades" min="1" max="50" step="1" value="${v.maxTrades}"></label><label>${l.pauseMinL}<input type="number" name="pauseMin" min="1" max="240" step="1" value="${v.pauseMin}"></label><label class="inline"><input type="checkbox" name="autoPause" ${v.autoPause ? 'checked' : ''}>${l.autoPause}</label>`,
    `<p class="small" style="margin:0">${l.wzRulesP}</p>${Object.keys(l.rules).map((id) => { const p = proposals().find((x) => x.id === id); return `<label class="inline"><input type="checkbox" name="rule" value="${id}" ${v.rulesOn.includes(id) ? 'checked' : ''}><span>${esc(l.rules[id][0])}${p ? `<br><span class="small">${esc(l.rules[id][1](p.n, p.w, money(p.net), p.w2))}</span>` : ''}</span></label>`; }).join('')}`,
    `<label>${l.setSessions}<textarea name="sessions">${esc(v.sessions)}</textarea></label><label>${l.setRitual}<input type="time" name="ritualHour" value="${esc(v.ritualHour)}"></label>`
  ];
  d.querySelector('.in').innerHTML = `<div class="row"><h3 id="drT">${l.wzT[st]}</h3><span class="small">${l.wzStep(st + 1, 4)}</span></div><div class="steps">${[0, 1, 2, 3].map((i) => `<i class="${i <= st ? 'on' : ''}"></i>`).join('')}</div>
    <form id="wzform" novalidate>${steps[st]}<p class="err" id="wzerr" hidden></p>
    <div class="row">${st ? `<button type="button" class="btn ghost" data-act="wzBack">${l.wzBack}</button>` : '<span></span>'}<button type="submit" class="btn gold">${st < 3 ? l.wzNext : l.wzDone}</button></div></form>`;
  d.hidden = false;
  const f = $('#wzform');
  f.querySelector('input,textarea').focus();
  f.addEventListener('submit', async (e) => { e.preventDefault(); wzCollect(f); if (WZ.step < 3) { WZ.step++; openWizard(); } else await wzSave(); });
}
function wzCollect(f) {
  const fd = new FormData(f), v = WZ.v;
  for (const k of ['name', 'why', 'riskUsd', 'dayLossUsd', 'maxTrades', 'pauseMin', 'sessions', 'ritualHour']) if (fd.has(k)) v[k] = fd.get(k);
  if (WZ.step === 1) v.autoPause = fd.get('autoPause') === 'on';
  if (WZ.step === 2) v.rulesOn = fd.getAll('rule');
}
async function wzSave() {
  const v = WZ.v;
  try {
    const j = await api('settings', { body: { ...v, sessions: textToSpans(v.sessions), onboarded: true } });
    S.data.settings = j.settings; S.data.firstRun = false; WZ = null;
    $('#drawer').hidden = true; toast(t().setSaved); render();
  } catch { const e = $('#wzerr'); e.hidden = false; e.textContent = t().saveFail; }
}

// ---------- journal: mas numeros, cortes y frases ----------
function journalExtras(inMonth) {
  const l = t(), reviews = S.data.reviews || {};
  if (!inMonth.length) return '';
  const byDay = {};
  for (const x of inMonth) (byDay[chiDate(x.closedAt)] ||= []).push(x);
  const dayNets = Object.entries(byDay).map(([d, a]) => [d, netOf(a)]).sort((a, b) => a[1] - b[1]);
  let streak = 0, cur = 0;
  for (const x of inMonth.slice().sort((a, b) => a.closedAt - b.closedAt)) { cur = x.net < 0 ? cur + 1 : 0; streak = Math.max(streak, cur); }
  const fees = inMonth.reduce((a, x) => a + (x.fees || 0), 0);
  const more = `<div class="stats4" style="margin-top:10px">
    <div><span>${l.more.best}</span><b class="up">${money(dayNets.at(-1)[1])}</b><span>${esc(dayLabel(dayNets.at(-1)[0]))}</span></div>
    <div><span>${l.more.worst}</span><b class="down">${money(dayNets[0][1])}</b><span>${esc(dayLabel(dayNets[0][0]))}</span></div>
    <div><span>${l.more.fees}</span><b>${money(fees, false)}</b></div>
    <div><span>${l.more.perDay}</span><b>${(inMonth.length / Object.keys(byDay).length).toFixed(1)}</b></div>
    <div><span>${l.more.dur}</span><b>${esc(l.dur(median(inMonth.filter((x) => x.openedAt).map(durMin))))}</b></div>
    <div><span>${l.more.streak}</span><b>${streak}</b></div></div>`;
  const cut = (title, groups) => `<div><p class="small" style="margin:0 0 6px">${title}</p><div class="bars">${(() => { const mx = Math.max(1, ...groups.map((g) => Math.abs(g.net))); return groups.map((g) => `<div class="br"><span>${esc(g.k)} <span class="small">${g.n}</span></span><div class="tr"><i style="width:${(Math.abs(g.net) / mx) * 100}%;background:var(--${g.net >= 0 ? 'up' : 'down'})"></i></div><span class="v ${cls(g.net)}">${money(g.net)}</span></div>`).join(''); })()}</div></div>`;
  const grp = (fn, order, label) => order.map((k) => { const a = inMonth.filter((x) => x.openedAt && fn(x) === k); return { k: label(k), n: a.length, net: netOf(a), a }; }).filter((g) => g.n);
  const sess = grp((x) => sessOf(x.openedAt), ['asia', 'london', 'nyam', 'nypm'], (k) => l.cutSess[k]);
  const dow = grp((x) => (new Date(chiDate(x.openedAt) + 'T12:00:00Z').getUTCDay() + 6) % 7, [0, 1, 2, 3, 4, 5, 6], (k) => l.wd[k]);
  const durB = (m) => (m < 5 ? '<5 min' : m < 15 ? '5-15 min' : m < 60 ? '15-60 min' : '>60 min');
  const dur = grp((x) => durB(durMin(x)), ['<5 min', '5-15 min', '15-60 min', '>60 min'], (k) => k);
  const emo = grp((x) => (reviews[x.id] && reviews[x.id].emotion) || '', Object.keys(EMO_ICON), (k) => l.emotions[k]);
  // frases: lo peor y lo mejor de cada corte
  const ins = [];
  const worst = (g) => g.length ? g.slice().sort((a, b) => a.net - b.net)[0] : null;
  const best = (g) => g.length ? g.slice().sort((a, b) => b.net - a.net)[0] : null;
  const en = S.lang === 'en';
  if (sess.length > 1) { const w = worst(sess), b = best(sess); ins.push(['bad', en ? `${w.k}: ${money(w.net)} over ${w.n} trades · you win ${winOf(w.a)}` : `${w.k}: ${money(w.net)} en ${w.n} trades · ganas ${winOf(w.a)}`]); if (b.net > 0) ins.push(['good', en ? `${b.k}: ${money(b.net)} · you win ${winOf(b.a)}` : `${b.k}: ${money(b.net)} · ganas ${winOf(b.a)}`]); }
  if (dur.length > 1) { const w = worst(dur); ins.push(['bad', en ? `${w.k}: ${money(w.net)} over ${w.n} trades` : `${w.k}: ${money(w.net)} en ${w.n} trades`]); }
  if (dow.length > 1) { const w = worst(dow); ins.push(['bad', `${w.k}: ${money(w.net)}`]); }
  ins.push(['', `${l.more.fees}: ${money(fees, false)}`]);
  return `${more}<div class="jgrid" style="margin-top:18px"><div class="card"><div class="ch"><h2>${ic('chart-line')}${l.cutT}</h2></div>${cut(l.cutHour, sess)}${cut(l.cutDow, dow)}${cut(l.cutDur, dur)}${emo.length ? cut(l.cutEmo, emo) : ''}</div>
    <div class="card"><div class="ch"><h2>${ic('sparkles')}${l.insT}</h2></div><ul class="ins">${ins.slice(0, 5).map(([c, x]) => `<li class="${c}">${esc(x)}</li>`).join('')}</ul></div></div>`;
}

// ---------- revision: progreso 8 semanas y carta ----------
function weeksBack(n) { const w0 = mondayOf(today()); return [...Array(n)].map((_, i) => addDays(w0, -7 * (n - 1 - i))); }
function weekStats(wk) {
  const end = addDays(wk, 6);
  const items = allRules().items.filter((o) => { const d = chiDate(o.tr.closedAt); return d >= wk && d <= end; });
  const T = items.map((o) => o.tr);
  const days = new Set(T.map((x) => chiDate(x.closedAt))).size;
  const clean = items.filter((o) => !o.breaks.length);
  return { wk, n: T.length, net: netOf(T), rules: netOf(clean.map((o) => o.tr)), disc: T.length ? Math.round((clean.length / T.length) * 100) : null, perDay: days ? T.length / days : 0 };
}
function progressHTML() {
  const l = t(), W = weeksBack(8).map(weekStats);
  const mk = today().slice(0, 7);
  const month = allRules().items.filter((o) => chiDate(o.tr.closedAt).slice(0, 7) === mk);
  const mT = month.map((o) => o.tr);
  const leaks = {};
  for (const o of month) for (const b of o.breaks) leaks[b] = (leaks[b] || 0) + o.tr.net;
  const topLeak = Object.entries(leaks).sort((a, b) => a[1] - b[1])[0];
  const weeksM = W.filter((w) => w.wk.slice(0, 7) === mk && w.n);
  const bestW = weeksM.slice().sort((a, b) => b.net - a.net)[0];
  const refl = Object.entries(S.data.weeks || {}).filter(([k]) => k.slice(0, 7) === mk).sort().pop();
  const letter = mT.length ? l.letter({ n: mT.length, days: new Set(mT.map((x) => chiDate(x.closedAt))).size, net: money(netOf(mT)), rules: money(netOf(month.filter((o) => !o.breaks.length).map((o) => o.tr))), best: bestW ? dayLabel(bestW.wk) : '', leak: topLeak ? `${l.leaks[topLeak[0]]} (${money(topLeak[1])})` : '', rule: refl && refl[1].rule }) : l.noData;
  return `${quoteP('progreso', 0, 'sm')}<div class="jgrid" style="margin-top:14px">
    <div class="card"><div class="ch"><h2>${ic('chart-line')}${l.prT}</h2></div><div class="lw sm" id="progChart"></div><p class="small" style="margin:0">${l.prDisc}</p></div>
    <div class="card"><div class="ch"><h2>${ic('calendar-clock')}${l.revDays}</h2></div><table><thead><tr><th></th><th class="n">${l.sTrades}</th><th class="n">${l.prPerDay}</th><th class="n">%</th><th class="n">${l.revReal}</th></tr></thead><tbody>
      ${W.map((w) => `<tr><td>${esc(dayLabel(w.wk))}</td><td class="n">${w.n || '—'}</td><td class="n">${w.n ? w.perDay.toFixed(1) : '—'}</td><td class="n">${w.disc != null ? w.disc + '%' : '—'}</td><td class="n ${cls(w.net)}">${w.n ? money(w.net) : '—'}</td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="card" style="margin-top:18px"><div class="ch"><h2>${ic('notebook-pen')}${l.prLetter}</h2></div><div class="letter"><p>${esc(letter)}</p><p class="sig">— TDL Command</p></div></div>`;
}
async function mountProgress() {
  const el = $('#progChart');
  if (!el) return;
  let LW;
  try { LW = await loadLWC(); } catch { el.classList.add('fail'); return; }
  if (!el.isConnected) return;
  const W = weeksBack(8).map(weekStats).filter((w) => w.disc != null);
  const chart = LW.createChart(el, { ...chartOpts(el), timeScale: { borderColor: 'rgba(255,255,255,.1)', timeVisible: false } , localization: {} });
  autoWidth(chart, el);
  const sr = chart.addLineSeries({ color: '#e6b964', lineWidth: 2, priceLineVisible: false });
  sr.setData(W.map((w) => ({ time: w.wk, value: w.disc })));
  chart.timeScale().fitContent();
}
function estadoResHTML(wkTrades) {
  const l = t(), E = (S.trades && S.trades.estados) || {};
  const good = [], bad = [];
  for (const x of wkTrades) { const e = E[chiDate(x.openedAt || x.closedAt)]; if (!e) continue; (estLow(e) ? bad : good).push(x); }
  if (!good.length && !bad.length) return card('estado', `<p class="mute">${l.estNone}</p>`).replace(l.cards.estado, l.estRes);
  const row = (label, a) => `<li><span>${label} <span class="tag">${a.length}</span></span><span><b class="num ${cls(netOf(a))}">${money(netOf(a))}</b> <span class="small">${winOf(a)}</span></span></li>`;
  return card('estado', `<ul class="list">${row(l.estGood, good)}${row(l.estBad, bad)}</ul>`).replace(l.cards.estado, l.estRes);
}

// foto de perfil: se recorta a un cuadrado de 160 px y se guarda en tu cuenta
async function setAvatar(file) {
  if (!file) return;
  try {
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas'); c.width = c.height = 160;
    const k = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - k) / 2, (img.height - k) / 2, k, k, 0, 0, 160, 160);
    const j = await api('settings', { body: { avatar: c.toDataURL('image/jpeg', 0.8) } });
    S.data.settings = j.settings; openSettings(); render();
  } catch { toast(t().saveFail); }
}

// ---------- utilidades de UI ----------
let toastT = null;
function toast(msg) {
  const el = $('#toast');
  el.innerHTML = `<div class="row">${ic('circle-check')}<span style="flex:1">${esc(msg)}</span></div>`;
  el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { el.hidden = true; }, 3200);
}
function closeAll() {
  $('#login').hidden = true; $('#drawer').hidden = true; closeBreath();
}
function route() {
  const h = location.hash.replace('#', '');
  if (S.phase === 'landing') return;
  S.view = ['journal', 'revision'].includes(h) ? h : 'inicio';
  render();
  window.scrollTo({ top: 0, behavior: RM() ? 'auto' : 'smooth' });
}

// ---------- eventos ----------
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button,a');
  if (!b) return;
  const d = b.dataset;
  if (d.lang) { setLang(d.lang); render(); return; }
  if (d.go) { e.preventDefault(); const el = document.getElementById(d.go); if (el) el.scrollIntoView({ behavior: RM() ? 'auto' : 'smooth' }); return; }
  if (d.fside) { S.ficha.side = d.fside; render(); return; }
  if (d.fdel) { try { const j = await api('ficha-del', { body: { id: d.fdel } }); S.data.day = j.day; if (S.trades) S.trades.fichas = (S.trades.fichas || []).filter((f) => f.id !== d.fdel); render(); } catch { toast(t().saveFail); } return; }
  if (d.day) { S.selDay = d.day; S.selTrade = null; renderJournal(); return; }
  if (d.trade) { S.selTrade = d.trade; renderJournal(); const el = $('#detail'); if (el) el.scrollIntoView({ behavior: RM() ? 'auto' : 'smooth', block: 'start' }); return; }
  if (d.week) { S.week = d.week; renderRevision(); return; }
  if (d.revtab) { e.preventDefault(); S.revTab = d.revtab; renderRevision(); return; }
  if (d.cardmove) { moveCard(d.cardmove); return; }
  if (d.qmove) { quickMove(d.qmove); return; }
  if (d.qhide) { toggleCard(d.qhide, false); return; }
  if (d.shockok) { lsSet('tdlc.shock.' + d.shockok, '1'); renderHome(); return; }
  if (d.ruleoff) { setRuleOff(d.ruleoff, d.off === '1'); return; }
  if (d.cardsize) { sizeCard(d.cardsize); return; }
  if (d.mode) { if (d.mode === 'auto') lsSet('tdlc.mode.' + today(), null); else lsSet('tdlc.mode.' + today(), d.mode); renderHome(); return; }
  if (d.est) { const [k, v] = d.est.split(':'); estDraft = { ...(estDraft || S.data.day.estado || { sleep: 3, mood: 3, stake: 3 }), [k]: +v }; renderHome(); return; }
  if (d.rule) { setRule(d.rule, d.on === '1'); return; }
  if (d.q) { qPush(t().qList[+d.q], answer(+d.q)); renderHome(); const cb = $('#chatBox'); if (cb) cb.scrollTop = cb.scrollHeight; return; }
  if (d.goto) { const x = allTrades().find((y) => y.id === d.goto); if (x) { S.month = chiDate(x.closedAt).slice(0, 7); S.selDay = chiDate(x.closedAt); S.selTrade = x.id; location.hash = '#journal'; } return; }
  if (d.month) { S.month = d.month; S.selDay = null; S.selTrade = null; renderJournal(); return; }
  switch (d.act) {
    case 'login': loginErr = ''; openLogin(1); break;
    case 'loginClose': $('#login').hidden = true; break;
    case 'sendLink': doSendLink(); break;
    case 'signout': signOut(); break;
    case 'settings': openSettings(); break;
    case 'drawerClose': $('#drawer').hidden = true; break;
    case 'gateOpen': gateSet(true); break;
    case 'gateClose': gateSet(false); break;
    case 'breathe': openBreath(); break;
    case 'breathClose': closeBreath(); break;
    case 'ciCopy': copyClose(); break;
    case 'qClear': qHist = []; renderHome(); break;
    case 'fsave': saveFicha(); break;
    case 'pause': startPause({ reason: 'manual' }); break;
    case 'pauseEarly': endPause('early'); break;
    case 'pauseBack': endPause('done'); break;
    case 'pauseDay': lsSet('tdlc.dayEnd.' + today(), '1'); endPause('day'); break;
    case 'replay': playReplay(); break;
    case 'avatarDel': try { const j = await api('settings', { body: { avatar: '' } }); S.data.settings = j.settings; openSettings(); render(); } catch { toast(t().saveFail); } break;
    case 'estSave': try { const v = estDraft || S.data.day.estado || { sleep: 3, mood: 3, stake: 3 }; const j = await api('estado', { body: v }); S.data.day = j.day; estDraft = null; if (S.trades) (S.trades.estados ||= {})[today()] = j.day.estado; toast(t().estSaved); renderHome(); } catch { toast(t().saveFail); } break;
    case 'focusR': try { const j = await api('settings', { body: { focusR: !S.data.settings.focusR } }); S.data.settings = j.settings; renderHome(); } catch { toast(t().saveFail); } break;
    case 'customize': openCustomize(); break;
    case 'custReset': resetLayout(); break;
    case 'wizard': WZ = null; openWizard(); break;
    case 'wzBack': { const f = $('#wzform'); if (f) wzCollect(f); WZ.step = Math.max(0, WZ.step - 1); openWizard(); break; }
    case 'ritualOpen': openRitual(); break;
    case 'ritualClose': $('#night').hidden = true; break;
    case 'ritualDone': ritualDone(); break;
    case 'buyOpen': S.buyOpen = true; renderBuy(); break;
    case 'buyStart': buyAction('start'); break;
    case 'buyCancel': if (S.data.day.buy && !S.data.day.buy.end) buyAction('cancel'); else { S.buyOpen = false; renderBuy(); } break;
    case 'buyGo': buyAction('buy'); break;
    case 'pushToggle': togglePush(); break;
    case 'weekSave': saveWeek(); break;
    case 'refreshTrades': S.trades = null; renderJournal(); await loadTrades(); render(); break;
    default: break;
  }
});
// lo que abriste en una tarjeta que se despliega sigue abierto aunque la pantalla se refresque
document.addEventListener('toggle', (e) => { if (e.target.matches && e.target.matches('details[data-keep=lab]')) S.labOpen = e.target.open; }, true);
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-gate]')) onGateCheck(e.target);
  if (e.target.matches('[data-sym]')) { lsSet('tdlc.sym', e.target.value); renderHome(); return; }
  if (e.target.matches('[data-cardtoggle]')) toggleCard(e.target.dataset.cardtoggle, e.target.checked);
  if (e.target.matches('[data-rit]')) { const all = [...document.querySelectorAll('[data-rit]')]; const b = $('[data-act=ritualDone]'); if (b) b.disabled = !all.every((x) => x.checked); }
  if (e.target.matches('#avatarFile')) setAvatar(e.target.files && e.target.files[0]);
  if (e.target.matches('#fform select')) S.ficha.fam = e.target.value;
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#login').hidden) $('#login').hidden = true;
  else if (!$('#drawer').hidden && S.data && !S.data.firstRun) $('#drawer').hidden = true;
  else if (!$('#breath').hidden) closeBreath();
  else if (!$('#night').hidden) $('#night').hidden = true;
  else if (!$('#buy').hidden && !(S.data.day.buy && !S.data.day.buy.end)) { S.buyOpen = false; renderBuy(); }
});
addEventListener('hashchange', route);
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'qform') return;
  e.preventDefault();
  const q = new FormData(e.target).get('q');
  if (q) { qPush(String(q).slice(0, 200), askText(String(q))); renderHome(); const cb = $('#chatBox'); if (cb) cb.scrollTop = cb.scrollHeight; }
});

// ---------- arranque ----------
let timers = [];
let lastLock = false;
async function startApp() {
  S.phase = 'loading';
  const h = location.hash.replace('#', '');
  S.view = ['journal', 'revision'].includes(h) ? h : 'inicio';
  render();
  try { await loadState(); } catch (e) {
    if (e.message === 'denied' || e.message === 'no-session') return;
    S.phase = 'app'; S.offline = true;
    $('#v-inicio').innerHTML = `<div class="state">${ic('wifi-off')}<p>${t().offline}</p><button class="btn" onclick="location.reload()">${t().retry}</button></div>`;
    return;
  }
  S.phase = 'app';
  render();
  if (S.data.firstRun || !S.data.settings.onboarded) openWizard();
  await Promise.allSettled([loadPlan().then(render), loadTrades().then(render), loadNews().then(render), loadMacro().then(render), loadShock().then(repaint)]);
  timers.forEach(clearInterval);
  const visible = () => document.visibilityState === 'visible' && S.phase === 'app';
  timers = [
    setInterval(async () => { if (!visible()) return; try { await loadState(); render(); } catch { /* sigue */ } }, 60e3),
    setInterval(async () => { if (!visible()) return; await loadTrades(); render(); }, 3 * 60e3),
    setInterval(async () => { if (!visible()) return; await Promise.allSettled([loadPlan(), loadNews(), loadMacro()]); render(); }, 10 * 60e3),
    setInterval(() => { if (visible()) rotateQuote(); }, 20e3),
    setInterval(async () => { if (!visible() || S.view !== 'inicio') return; await loadPulse(curSym(), true); renderHome(); }, 5 * 60e3),
    // movimientos bruscos (cada 2 min) y lectura del mercado (cada 3 min, solo si alguna tarjeta la usa)
    setInterval(async () => { if (!visible()) return; const n = (S.shock || []).length; await loadShock(); if ((S.shock || []).length !== n) repaint(); }, 2 * 60e3),
    // cuentas atras de noticias; al entrar o salir del cierre por noticia se vuelve a pintar el inicio
    setInterval(() => {
      if (!visible()) return;
      document.querySelectorAll('[data-cd]').forEach((el) => { const ts = +el.dataset.cd; el.textContent = ts > Date.now() ? t().newsIn(cdText(ts - Date.now())) : t().newsAgo(cdText(Date.now() - ts)); });
      document.querySelectorAll('[data-cdbig]').forEach((el) => { const ts = +el.dataset.cdbig; el.textContent = ts > Date.now() ? mmss(ts - Date.now()) : t().x.nwOut; });
      document.querySelectorAll('[data-nx]').forEach((el) => { el.textContent = mmss(Math.max(0, +el.dataset.nx - Date.now())); });
      const locked = !!newsLock();
      if (locked !== lastLock) { lastLock = locked; if (S.view === 'inicio') renderHome(); }
    }, 1000)
  ];
}

function boot() {
  loadSession();
  const link = readLinkFromHash();
  if (link && link.error) { saveSession(null); S.phase = 'landing'; render(); loginErr = t().lerrLink; openLogin(1); return; }
  if (S.session) { startApp(); return; }
  if (location.hash === '#entrar') { S.phase = 'landing'; render(); openLogin(1); return; }
  S.phase = 'landing';
  render();
}
boot();
