// Cron del agente de aprendizaje de zonas: cada 30 min copia eventos y trades al bus (ver zones-bus-snapshot.mjs).
import { runZonesSnapshot } from '../netlify/functions/zones-bus-snapshot.mjs';

// Horario: '7,37 * * * *' (UTC), ahora en GitHub Actions (.github/workflows/crons.yml), ya no en Netlify

export default async () => new Response(JSON.stringify(await runZonesSnapshot()), { headers: { 'content-type': 'application/json' } });
