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
const GATE_IDS = ['plan', 'zones', 'risk', 'news', 'state'];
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
  plan: undefined, intraday: undefined, news: undefined,
  week: null,            // lunes 'YYYY-MM-DD' de la revision
  month: null,           // 'YYYY-MM' del journal
  selDay: null, selTrade: null,
  ficha: { fam: 'NQ', side: 'long', entry: '', stop: '', target: '', riskUsd: '', setup: '' },
  offline: false
};
const t = () => T[S.lang];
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
  const [p, z] = await Promise.allSettled([get('/api/session-plan'), get('/api/intraday-plan')]);
  S.plan = p.status === 'fulfilled' ? p.value : null;
  S.intraday = z.status === 'fulfilled' ? z.value : null;
}

async function loadNews() {
  try { const r = await fetch('/api/cc-news', { cache: 'no-store' }); S.news = r.ok ? await r.json() : null; } catch { S.news = null; }
}
// Noticias fuertes de USD (las mismas que cierran la puerta en el servidor)
const bigNews = () => ((S.news && S.news.events) || []).filter((e) => e.impact === 'high' && e.currency === 'USD');
function newsLock(now = Date.now()) {
  const e = bigNews().filter((x) => Math.abs(x.ts - now) <= 10 * 60e3).sort((a, b) => a.ts - b.ts)[0];
  return e ? { title: e.title, ts: e.ts, until: e.ts + 10 * 60e3 } : null;
}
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
  const q = l.quotes[(new Date().getDate() + chiHour(Date.now())) % l.quotes.length];
  const gateOpen = !!d.day.gate.openAt;
  const lead = gateOpen ? fichaCard(true) : gateCard(true);
  $('#v-inicio').innerHTML = `<div class="home">
    <div class="greet"><div class="avatar" aria-hidden="true">${esc((name || 'T').slice(0, 1).toUpperCase())}</div>
     <div><h2>${l.hello(chiHour(Date.now()))}${name ? ', ' + esc(name) : ''}</h2>
     <p>${s.why ? `<span class="mute">${l.whyLbl}:</span> ${esc(s.why)}` : `<span class="mute">${l.noWhy}</span>`}</p>
     <p class="quote">${esc(q)}</p></div></div>
    ${S.offline ? `<div class="alarm">${ic('wifi-off')}<span>${l.offline}</span></div>` : ''}
    ${newsBanner()}
    <div class="grid">${lead}${planCard()}${dayCard()}${guardCard()}${newsCard()}${gateOpen ? gateCard(false) : fichaCard(false)}</div></div>`;
  bindFicha();
}

function gateCard(isLead) {
  const l = t(), d = S.data, s = d.settings;
  const g = d.day.gate;
  if (g.openAt) {
    return `<div class="card ${isLead ? 'lead' : ''}"><div class="ch"><h2>${ic('door-open')}${l.gateT}</h2></div>
      <div class="opened">${ic('circle-check')}<div><b>${l.gateOpened(chiHM(g.openAt))}</b><p class="small" style="margin:2px 0 0">${l.gateOpenedP}</p></div></div>
      <div class="gatefoot"><button class="btn sm ghost" data-act="gateClose">${l.gateClose}</button></div></div>`;
  }
  const done = g.checks.length;
  const paused = isPaused();
  const lock = newsLock();
  return `<div class="card ${isLead ? 'lead' : ''}"><div class="ch"><h2>${ic('door-open')}${l.gateT}</h2>${isLead ? `<span class="now">${t().nowTag}</span>` : ''}</div>
    <p class="small" style="margin:0">${l.gateP}</p>
    <div class="gate">${GATE_IDS.map((id) => {
      const [h, sub] = l.gate[id];
      const subTxt = typeof sub === 'function' ? sub(s) : sub;
      return `<label class="check"><input type="checkbox" data-gate="${id}" ${g.checks.includes(id) ? 'checked' : ''}><span>${h}<small>${esc(subTxt)}</small></span></label>`;
    }).join('')}</div>
    <div class="prog" aria-hidden="true"><i style="width:${(done / GATE_IDS.length) * 100}%"></i></div>
    ${paused ? `<p class="blocked">${l.gatePaused}</p>` : ''}
    ${lock ? `<p class="blocked">${ic('newspaper')} ${esc(l.newsLockP(lock.title, chiHM(lock.until)))}</p>` : ''}
    <div class="gatefoot"><button class="btn gold" data-act="gateOpen" ${done < GATE_IDS.length || paused || lock ? 'disabled' : ''}>${ic('door-open')}${done < GATE_IDS.length ? l.gateNeed(GATE_IDS.length - done) : l.gateOpen}</button>
     <button class="btn ghost" data-act="breathe">${ic('heart-pulse')}${l.breathe}</button></div></div>`;
}

function verdictOf(sig) {
  const v = String(sig || '').toUpperCase().replace(/[^A-Z]/g, '');
  return ['GO', 'WAIT', 'NOGO', 'STOP', 'NO'].includes(v) ? v : 'WAIT';
}
function planCard() {
  const l = t(), p = S.plan;
  const head = `<div class="ch"><h2>${ic('map')}${l.planT}</h2>${p && p.session ? `<span class="tag">${esc(l.session[p.session] || p.session)}</span>` : ''}</div>`;
  if (p === undefined) return `<div class="card w2">${head}<div class="lw skel sm"></div></div>`;
  if (p === null) return `<div class="card w2">${head}<p class="mute">${l.planFail}</p></div>`;
  if (!p.focus && !p.instruments) return `<div class="card w2">${head}<p class="mute">${l.planNone}</p></div>`;
  const f = p.focus || {};
  const sym = f.sym || p.cleanest || '';
  const ins = (p.instruments && p.instruments[sym]) || {};
  const sig = verdictOf((ins.verdict && ins.verdict.signal) || f.verdict);
  const built = p.generatedAt ? l.planBuilt(l.ago(minsAgo(Date.parse(p.generatedAt)))) : '';
  const summary = L(p.summary);
  const zSym = sym === 'BTC' ? 'BTCUSDT' : sym === 'ETH' ? 'ETHUSDT' : sym;
  const zi = S.intraday && S.intraday.symbols && S.intraday.symbols[zSym];
  const zones = zi && Array.isArray(zi.zones) ? zi.zones.filter((z) => !z.status || /activ|active/i.test(z.status)).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 3) : null;
  return `<div class="card w2">${head}
    ${p.alarm ? `<div class="alarm">${ic('wifi-off')}<span>${esc(L(p.alarm))}</span></div>` : ''}
    <div class="verdictrow"><span class="small">${l.planFocus}</span><b style="font:800 22px var(--display)">${esc(sym)}</b><span class="verdict ${sig}">${sig}</span>${ins.verdict && ins.verdict.reason ? '' : ''}</div>
    <dl class="kv">
      ${f.window ? `<dt>${l.planWindow}</dt><dd>${esc(L(f.window))}</dd>` : ''}
      ${f.setup ? `<dt>${l.planSetup}</dt><dd>${esc(L(f.setup))}</dd>` : ''}
      ${f.trigger ? `<dt>${l.planTrigger}</dt><dd>${esc(L(f.trigger))}</dd>` : ''}
      ${f.invalid ? `<dt>${l.planInvalid}</dt><dd>${esc(L(f.invalid))}</dd>` : ''}
      ${f.note ? `<dt>${l.planNote}</dt><dd>${esc(L(f.note))}</dd>` : ''}
      ${p.newsRisk && p.newsRisk.note ? `<dt>${l.news}</dt><dd>${esc(L(p.newsRisk.note))}</dd>` : ''}
    </dl>
    ${zones ? `<div><p class="small" style="margin:0 0 6px">${l.zonesT(esc(sym))}</p>${zones.length ? `<div class="zones">${zones.map((z) => `<div class="zone"><div class="row"><span><span class="tag ${z.side === 'short' ? 'down' : 'up'}">${z.side === 'short' ? l.short : l.long}</span> <b>${px(z.lo)}–${px(z.hi)}</b></span><span class="tag">${l.grade} ${esc(z.grade || '—')}</span></div>
      <span class="small">${l.entry} <b class="num">${px(z.entry)}</b> · ${l.stop} <b class="num">${px(z.stop)}</b> · ${l.target} <b class="num">${px(z.tp1)}</b></span>
      ${z.trigger ? `<span class="small">${esc(L(z.trigger))}</span>` : ''}</div>`).join('')}</div>` : `<p class="mute small">${l.zonesNone}</p>`}</div>` : ''}
    ${Array.isArray(summary) && summary.length ? `<details class="more"><summary>${l.planAll}</summary><ul class="sumlist">${summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    <span class="small">${built}</span></div>`;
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
  return `<div class="card"><div class="ch"><h2>${ic('calendar-clock')}${l.todayT}</h2></div>
    ${S.trades == null ? '<div class="lw skel sm"></div>' : `
    <div class="kpis3"><div><span>${l.trades}</span><b>${tr.length}<span class="mute" style="font-size:14px">/${s.maxTrades}</span></b></div>
     <div><span>${l.net}</span><b class="${cls(net)}">${money(net)}</b></div>
     <div><span>${l.dayLeft}</span><b>${money(Math.max(0, s.dayLossUsd - lossUsed), false)}</b></div></div>
    <div class="prog" aria-hidden="true"><i style="width:${Math.min(100, (lossUsed / s.dayLossUsd) * 100)}%;background:linear-gradient(90deg,var(--warn),var(--down))"></i></div>
    ${tr.length ? `<p class="small" style="margin:0">${sinFicha ? l.noFicha(sinFicha) + ' · ' : ''}${pauses.length ? l.pausesToday(pauses.length, early) : ''}</p>` : `<p class="small" style="margin:0">${l.noTradesToday}</p>`}
    ${tr.length ? (() => { const r = rulesOf(tr); return `<p class="small" style="margin:0">${l.rulesToday(`<b class="num ${cls(r.rulesNet)}">${money(r.rulesNet)}</b>`, r.cost > 0 ? `<b class="num down">${money(r.cost, false)}</b>` : '')}</p>`; })() : ''}
    ${msg}`}
    <div class="gatefoot"><button class="btn sm" data-act="pause">${ic('pause')}${l.takePause}</button></div>
    <span class="small">${S.trades && S.trades.at ? l.updated(l.ago(minsAgo(S.trades.at))) : ''}${note ? ' · ' + note : ''}</span></div>`;
}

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
    <p class="small" style="margin:0">${l.fichaP}</p>
    <form class="fform" id="fform" novalidate>
      <label>${l.market}<select name="fam">${fams.map((x) => `<option ${x === f.fam ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <label>${l.side}<span class="seg" role="group"><button type="button" data-fside="long" aria-pressed="${f.side === 'long'}">${l.long}</button><button type="button" data-fside="short" aria-pressed="${f.side === 'short'}">${l.short}</button></span></label>
      <label>${l.entry}<input type="number" step="any" inputmode="decimal" name="entry" value="${esc(f.entry)}"></label>
      <label>${l.stop}<input type="number" step="any" inputmode="decimal" name="stop" value="${esc(f.stop)}"></label>
      <label>${l.target}<input type="number" step="any" inputmode="decimal" name="target" value="${esc(f.target)}"></label>
      <label>${l.riskUsd}<input type="number" step="any" inputmode="decimal" name="riskUsd" value="${esc(f.riskUsd)}" placeholder="${s.riskUsd}"></label>
      <label class="full">${l.setup}<input type="text" name="setup" maxlength="80" value="${esc(f.setup)}"></label>
    </form>
    <div class="calc" id="fcalc">${calcHTML(c)}</div>
    <p class="note" style="margin:0">${l.sizeNote}</p>
    <p class="err" id="ferr" hidden></p>
    <div class="gatefoot"><button class="btn gold" data-act="fsave">${ic('clipboard-check')}${l.save}</button></div>
    ${today.length ? `<div><p class="small" style="margin:0 0 6px">${l.fichasToday}</p><ul class="flist">${today.slice().reverse().map((x) => `<li><span><b class="num">${chiHM(x.at)}</b> ${esc(x.fam)} <span class="tag ${x.side === 'short' ? 'down' : 'up'}">${x.side === 'short' ? l.short : l.long}</span> <span class="num">${px(x.entry)} / ${px(x.stop)}${x.target != null ? ' / ' + px(x.target) : ''}</span>${x.rr != null ? ` · ${l.rr} ${x.rr}` : ''}</span><button class="btn ghost" data-fdel="${esc(x.id)}" aria-label="${l.del}">${ic('trash-2')}</button></li>`).join('')}</ul></div>` : ''}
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
    const c = fichaCalc(S.ficha);
    $('#fcalc').innerHTML = calcHTML(c);
    const err = $('#ferr');
    err.hidden = !c.bad; err.textContent = c.bad ? t().fichaBad : '';
  });
}
async function saveFicha() {
  const c = fichaCalc(S.ficha);
  const err = $('#ferr');
  if (!c.ok) { err.hidden = false; err.textContent = c.bad ? t().fichaBad : t().fichaNeed; return; }
  try {
    const j = await api('ficha', { body: { ...S.ficha, riskUsd: S.ficha.riskUsd || S.data.settings.riskUsd } });
    S.data.day = j.day;
    S.ficha = { fam: S.ficha.fam, side: S.ficha.side, entry: '', stop: '', target: '', riskUsd: '', setup: '' };
    toast(t().saved);
    render();
  } catch (e) { err.hidden = false; err.textContent = e.code === 'ficha-invalid' ? t().fichaBad : t().saveFail; }
}

// ---------- puerta ----------
let gateTimer = null;
function onGateCheck(input) {
  const g = S.data.day.gate;
  const set = new Set(g.checks);
  input.checked ? set.add(input.dataset.gate) : set.delete(input.dataset.gate);
  g.checks = GATE_IDS.filter((x) => set.has(x));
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
    if (e.code === 'news') { await loadNews(); toast(t().newsRule); } else toast(t().saveFail);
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
  if (!S.data || !S.data.settings.autoPause || isPaused()) return;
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
      inner.innerHTML = `<div class="orb" aria-hidden="true"></div><h3 id="pzT">${l.pauseT}</h3><p>${p.reason === 'loss' ? l.pauseLoss : l.pauseManual}</p>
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
function closeBreath() { clearInterval(brTick); $('#breath').hidden = true; }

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
    <p class="small" style="margin:0">${l.jP} ${S.trades && S.trades.at ? '· ' + l.updated(l.ago(minsAgo(S.trades.at))) : ''}${note ? ' · ' + note : ''}</p>
    ${S.trades == null ? '<div class="lw skel" style="margin-top:14px"></div>' : `
    <div class="stats4" style="margin-top:14px">
      <div><span>${l.sNet}</span><b class="${cls(net)}">${money(net)}</b></div>
      <div><span>${l.sTrades}</span><b>${inMonth.length}</b></div>
      <div><span>${l.sWin}</span><b>${pct(W.length, inMonth.length)}</b></div>
      <div><span>${l.sAvg}</span><b><span class="up">${money(avg(W))}</span> / <span class="down">${money(avg(Lo))}</span></b></div>
      <div><span>${l.sFicha}</span><b>${pct(withF, inMonth.length)}</b></div>
      <div><span>${l.sReview}</span><b>${pct(rev, inMonth.length)}</b></div>
    </div>
    <div class="jgrid">
      <div class="card"><div class="cal">${l.wd.map((w) => `<span class="hd">${w}</span>`).join('')}<span class="hd hdw">${l.week}</span>${cells.join('')}</div>
        ${!inMonth.length ? `<p class="mute">${l.noData}</p>` : ''}</div>
      <div class="card"><div class="ch"><h2>${ic('notebook-pen')}${S.selDay ? l.dayTrades(esc(dayLabel(S.selDay))) : l.pickDay}</h2></div>
        ${S.selDay ? (dayList.length ? dayList.map((x) => tradeRow(x, fichas, reviews)).join('') : `<p class="mute">${l.noTradesDay}</p>`) : ''}</div>
    </div>
    <div class="card" style="margin-top:18px" id="detail">${sel ? detailHTML(sel, fichas, reviews) : `<div class="ch"><h2>${ic('notebook-pen')}${l.detailT}</h2></div><p class="mute">${l.pickTrade}</p>`}</div>`}`;
  bindReview(sel);
  if (sel) mountReplay(sel, matchFicha(sel, fichas));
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
      <div class="gatefoot"><button type="submit" class="btn gold">${ic('circle-check')}${l.saveReview}</button></div>
    </form></div>
   <div style="margin-top:14px"><div class="row"><span class="small">${l.replayT}</span><button type="button" class="btn sm" data-act="replay" disabled>${ic('play')}${l.replay}</button></div>
    <div class="lw" id="replay" style="margin-top:8px"><span class="lg">${l.replayLoading}</span></div>
    <p class="note" style="margin:6px 0 0">${l.replayNote}</p></div>`;
}
const draft = { emotion: '', kept: null };
function bindReview(sel) {
  const form = $('#rform');
  if (!form || !sel) return;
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
      renderJournal();
    } catch { toast(t().saveFail); }
  });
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
function guardCard() {
  const l = t(), s = S.data.settings;
  const accts = (S.data.accounts || []).filter((a) => a.status === 'active');
  const read = S.data.accountsAt ? l.guardRead(l.ago(minsAgo(S.data.accountsAt))) : '';
  const tone = (room) => (room == null ? '' : room < s.riskUsd ? 'down' : room < 2 * s.riskUsd ? 'warn' : 'up');
  const row = (label, room) => room == null ? '' : `<div class="row"><span class="small">${label}</span><span><b class="num ${tone(room)}">${money(room, false)}</b> <span class="small">${l.guardTrades(Math.floor(room / s.riskUsd))}</span></span></div>`;
  return `<div class="card"><div class="ch"><h2>${ic('shield')}${l.guardT}</h2></div>
    ${accts.length ? accts.map((a) => {
      const r = a.risk || {};
      const open = a.open || [];
      const pnl = a.balance != null && a.startingBalance ? a.balance - a.startingBalance : null;
      return `<div class="zone"><div class="row"><b>${esc(String(a.name || '').replace(/ Challenge$/, ''))} · ${esc(a.number || '')}</b><span class="tag">${a.stage === 'funded' ? l.funded : l.evaluation}</span></div>
        ${pnl != null ? `<div class="row"><span class="small">${money(a.balance, false)}</span><b class="num ${cls(pnl)}">${money(pnl)}</b></div>` : ''}
        ${row(l.guardDay, r.daily_loss_room)}${row(l.guardMax, r.max_drawdown_room)}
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
  const list = ((S.news.events || []).filter((e) => e.currency === 'USD' && e.ts > now - 30 * 60e3 && e.ts < now + 24 * 3600e3)).slice(0, 6);
  const lock = newsLock();
  return `<div class="card ${lock ? 'hot' : ''}">${head}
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
  $('#v-revision').innerHTML = `<div class="jhead"><h1>${l.revT}</h1>
    <div class="monthnav"><button class="btn ghost iconbtn" data-week="${addDays(wk, -7)}" ${addDays(wk, -7) < minWk ? 'disabled' : ''} aria-label="‹">${ic('chevron-left')}</button><b>${esc(l.revP(dayLabel(wk), dayLabel(end)))}</b><button class="btn ghost iconbtn" data-week="${addDays(wk, 7)}" ${addDays(wk, 7) > nowWk ? 'disabled' : ''} aria-label="›">${ic('chevron-right')}</button></div></div>
    <p class="small" style="margin:0">${l.rulesNote}</p>
    ${!r ? '<div class="lw skel" style="margin-top:14px"></div>' : `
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
    </div>`}
    <div class="card" style="margin-top:18px"><div class="ch"><h2>${ic('notebook-pen')}${l.revWrite}</h2></div>
      <form class="fform" id="wform" style="grid-template-columns:minmax(0,1fr)" novalidate>
        <label>${l.revGood}<textarea name="good" maxlength="500">${esc(refl.good || '')}</textarea></label>
        <label>${l.revChange}<textarea name="change" maxlength="500">${esc(refl.change || '')}</textarea></label>
        <label>${l.revRule}<input type="text" name="rule" maxlength="200" value="${esc(refl.rule || '')}"></label>
        <div class="gatefoot"><button type="button" class="btn gold" data-act="weekSave">${ic('circle-check')}${l.revSave}</button></div>
      </form></div>`;
  if (r && tr.length) mountCurve(r);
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
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8a929f', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 },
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
  const st = $('#pushState'), btn = $('#pushBtn');
  if (!st || !btn) return;
  const l = t();
  if (!pushOK()) { st.textContent = l.pushNo; btn.disabled = true; return; }
  let sub = null;
  try { sub = await pushSub(); } catch { sub = null; }
  btn.disabled = false;
  btn.dataset.on = sub ? '1' : '';
  btn.textContent = sub ? l.pushOff : l.pushOn;
  st.textContent = msg || (sub ? l.pushIsOnShort : Notification.permission === 'denied' ? l.pushDenied : '');
}
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function togglePush() {
  const l = t(), btn = $('#pushBtn');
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
    case 'fsave': saveFicha(); break;
    case 'pause': startPause({ reason: 'manual' }); break;
    case 'pauseEarly': endPause('early'); break;
    case 'pauseBack': endPause('done'); break;
    case 'pauseDay': endPause('day'); break;
    case 'replay': playReplay(); break;
    case 'pushToggle': togglePush(); break;
    case 'weekSave': saveWeek(); break;
    case 'refreshTrades': S.trades = null; renderJournal(); await loadTrades(); render(); break;
    default: break;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-gate]')) onGateCheck(e.target);
  if (e.target.matches('#fform select')) S.ficha.fam = e.target.value;
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#login').hidden) $('#login').hidden = true;
  else if (!$('#drawer').hidden && S.data && !S.data.firstRun) $('#drawer').hidden = true;
  else if (!$('#breath').hidden) closeBreath();
});
addEventListener('hashchange', route);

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
  if (S.data.firstRun) openSettings(true);
  await Promise.allSettled([loadPlan().then(render), loadTrades().then(render), loadNews().then(render)]);
  timers.forEach(clearInterval);
  const visible = () => document.visibilityState === 'visible' && S.phase === 'app';
  timers = [
    setInterval(async () => { if (!visible()) return; try { await loadState(); render(); } catch { /* sigue */ } }, 60e3),
    setInterval(async () => { if (!visible()) return; await loadTrades(); render(); }, 3 * 60e3),
    setInterval(async () => { if (!visible()) return; await Promise.allSettled([loadPlan(), loadNews()]); render(); }, 10 * 60e3),
    // cuentas atras de noticias; al entrar o salir del cierre por noticia se vuelve a pintar el inicio
    setInterval(() => {
      if (!visible()) return;
      document.querySelectorAll('[data-cd]').forEach((el) => { const ts = +el.dataset.cd; el.textContent = ts > Date.now() ? t().newsIn(cdText(ts - Date.now())) : t().newsAgo(cdText(Date.now() - ts)); });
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
