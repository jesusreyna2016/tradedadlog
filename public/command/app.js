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
  plan: undefined, intraday: undefined,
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
    $('#v-inicio').hidden = false; $('#v-journal').hidden = true;
    $('#v-inicio').innerHTML = `<div class="state"><div class="orb" aria-hidden="true"></div><p>${t().loading}</p></div>`;
    return;
  }
  if (S.phase === 'denied') {
    $('#v-inicio').hidden = false; $('#v-journal').hidden = true;
    $('#v-inicio').innerHTML = `<div class="state">${ic('shield')}<h2>${t().denied}</h2><p>${t().deniedP}</p><button class="btn gold" data-act="signout">${ic('log-out')}${t().signOut}</button></div>`;
    return;
  }
  $('#v-inicio').hidden = S.view !== 'inicio';
  $('#v-journal').hidden = S.view !== 'journal';
  if (S.view === 'inicio') renderHome(); else renderJournal();
  renderPause();
}
function renderNav() {
  const n = $('#views');
  if (S.phase !== 'app') { n.innerHTML = ''; return; }
  n.setAttribute('aria-label', 'TDL Command');
  n.innerHTML = [['inicio', 'house'], ['journal', 'notebook-pen']].map(([v, i]) =>
    `<a href="#${v}" ${S.view === v ? 'aria-current="page"' : ''}>${ic(i)}${t().views[v]}</a>`).join('');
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
    <div class="grid">${lead}${planCard()}${dayCard()}${gateOpen ? gateCard(false) : fichaCard(false)}</div></div>`;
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
  return `<div class="card ${isLead ? 'lead' : ''}"><div class="ch"><h2>${ic('door-open')}${l.gateT}</h2>${isLead ? `<span class="now">${t().nowTag}</span>` : ''}</div>
    <p class="small" style="margin:0">${l.gateP}</p>
    <div class="gate">${GATE_IDS.map((id) => {
      const [h, sub] = l.gate[id];
      const subTxt = typeof sub === 'function' ? sub(s) : sub;
      return `<label class="check"><input type="checkbox" data-gate="${id}" ${g.checks.includes(id) ? 'checked' : ''}><span>${h}<small>${esc(subTxt)}</small></span></label>`;
    }).join('')}</div>
    <div class="prog" aria-hidden="true"><i style="width:${(done / GATE_IDS.length) * 100}%"></i></div>
    ${paused ? `<p class="blocked">${l.gatePaused}</p>` : ''}
    <div class="gatefoot"><button class="btn gold" data-act="gateOpen" ${done < GATE_IDS.length || paused ? 'disabled' : ''}>${ic('door-open')}${done < GATE_IDS.length ? l.gateNeed(GATE_IDS.length - done) : l.gateOpen}</button>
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
  } catch (e) { toast(t().saveFail); }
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
    </form></div>`;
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
      <button type="button" class="btn ghost" data-act="signout">${ic('log-out')}${l.signOut}</button>
    </form>`;
  d.hidden = false;
  d.querySelector('input').focus();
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
  S.view = h === 'journal' ? 'journal' : 'inicio';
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
async function startApp() {
  S.phase = 'loading';
  const h = location.hash.replace('#', '');
  S.view = h === 'journal' ? 'journal' : 'inicio';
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
  await Promise.allSettled([loadPlan().then(render), loadTrades().then(render)]);
  timers.forEach(clearInterval);
  const visible = () => document.visibilityState === 'visible' && S.phase === 'app';
  timers = [
    setInterval(async () => { if (!visible()) return; try { await loadState(); render(); } catch { /* sigue */ } }, 60e3),
    setInterval(async () => { if (!visible()) return; await loadTrades(); render(); }, 3 * 60e3),
    setInterval(async () => { if (!visible()) return; await loadPlan(); render(); }, 10 * 60e3)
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
