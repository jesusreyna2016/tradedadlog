// Corre las tareas programadas fuera de Netlify (GitHub Actions, gratis en repos publicos).
//
// Antes vivian en netlify/functions con `export const config = { schedule }` y gastaban
// los creditos de Netlify (sobre todo live-cron, cada minuto). Ahora el horario esta en
// .github/workflows/crons.yml y este script las ejecuta con el MISMO codigo.
//
// Los datos siguen en Netlify Blobs: se leen por la API de Netlify con
// NETLIFY_SITE_ID + NETLIFY_BLOBS_TOKEN (token personal de Netlify). Con esos dos se
// arma NETLIFY_BLOBS_CONTEXT, que @netlify/blobs lee solo, asi que getStore('x') funciona
// igual que dentro de Netlify sin tocar el resto del codigo.
//
// Uso:
//   node jobs/run.mjs sa-bus tos-bus            # corre esas tareas una vez, en orden
//   node jobs/run.mjs live --loop 5 --every 60  # 5 pasadas, una por minuto
//   node jobs/run.mjs --list                    # nombres disponibles

export const JOBS = {
  'live':           'live-cron.mjs',           // vigilante en vivo de Mi Mesa (MFP)
  'sa-bus':         'sa-bus-cron.mjs',         // live/market.json del Session Analyst
  'tos-bus':        'tos-bus-cron.mjs',        // bus de Trader OS (crudo + Contexto + Coach + Edge)
  'intraday':       'intraday-cron.mjs',       // plan intradia (zonas cada 15 min)
  'cc-decision':    'cc-decision-cron.mjs',    // registro de la tarjeta de decision
  'tos-health':     'tos-health.mjs',          // salud de los datos + avisos al telefono
  'zone-watch':     'zone-watch-cron.mjs',     // vigilante de zonas
  'cc-shock':       'cc-shock-cron.mjs',       // movimientos bruscos
  'scalp-bus':      'scalp-bus-cron.mjs',      // bus de Scalp CC
  'zones-bus':      'zones-bus-cron.mjs',      // agente de zonas
  'sa-bus-bars':    'sa-bus-bars.mjs',         // velas 5m del SA (cada hora)
  'tos-bus-bars':   'tos-bus-bars.mjs',        // velas 5m de Trader OS (cada hora)
  'journal-server': 'journal-server-cron.mjs'  // digest del journal tras el cierre de NY
};

function setupBlobs() {
  if (process.env.NETLIFY_BLOBS_CONTEXT) return;
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_BLOBS_TOKEN;
  if (!siteID || !token) {
    throw new Error('Faltan NETLIFY_SITE_ID y/o NETLIFY_BLOBS_TOKEN (secretos del repo)');
  }
  const ctx = { apiURL: 'https://api.netlify.com', siteID, token };
  process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify(ctx), 'utf8').toString('base64');
}

async function runOne(name) {
  const file = JOBS[name];
  if (!file) return { name, ok: false, error: 'tarea desconocida' };
  const t0 = Date.now();
  try {
    const mod = await import(new URL('./' + file, import.meta.url));
    const res = await mod.default(new Request('https://tradedadlog.com/.netlify/functions/' + file.replace(/\.mjs$/, ''), {
      method: 'POST',
      body: JSON.stringify({ next_run: null, runner: 'github-actions' })
    }));
    const status = res && typeof res.status === 'number' ? res.status : 200;
    let body = '';
    try { body = res ? await res.text() : ''; } catch (e) { body = ''; }
    return { name, ok: status < 500, status, ms: Date.now() - t0, body: body.slice(0, 1500) };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, error: String(e && e.stack || e) };
  }
}

function parseArgs(argv) {
  const names = [];
  let loop = 1, every = 60;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--loop') loop = Math.max(1, parseInt(argv[++i], 10) || 1);
    else if (a === '--every') every = Math.max(1, parseInt(argv[++i], 10) || 60);
    else if (a === '--list') names.push('--list');
    else names.push(...a.split(/[\s,]+/).filter(Boolean));
  }
  return { names, loop, every };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { names, loop, every } = parseArgs(process.argv.slice(2));
  if (!names.length || names.includes('--list')) {
    console.log('Tareas:', Object.keys(JOBS).join(', '));
    return;
  }
  const unknown = names.filter((n) => !JOBS[n]);
  if (unknown.length) throw new Error('Tareas desconocidas: ' + unknown.join(', '));
  setupBlobs();

  let failed = 0;
  for (let i = 0; i < loop; i++) {
    const start = Date.now();
    for (const n of names) {
      const r = await runOne(n);
      if (!r.ok) failed++;
      const head = `[${new Date().toISOString()}] ${r.ok ? 'OK ' : 'ERR'} ${n} ${r.status ?? ''} ${r.ms}ms`;
      console.log(head);
      if (r.error) console.log(r.error);
      else if (r.body) console.log(r.body);
    }
    if (i < loop - 1) {
      const wait = every * 1000 - (Date.now() - start);
      if (wait > 0) await sleep(wait);
    }
  }
  if (failed) {
    console.log(`${failed} pasada(s) con error`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
