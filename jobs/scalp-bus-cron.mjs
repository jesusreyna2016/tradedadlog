// Cron del bus de Scalp CC: cada 30 min espeja los logs de eventos de Netlify
// Blobs al repo scalp-cc-bus. La logica esta en scalp-bus-snapshot.mjs
// (runSnapshot); aqui solo va el schedule.
import { runSnapshot } from '../netlify/functions/scalp-bus-snapshot.mjs';

// Horario: '*/30 * * * *' (UTC), ahora en GitHub Actions (.github/workflows/crons.yml), ya no en Netlify

export default async () => {
  const r = await runSnapshot();
  return new Response(JSON.stringify(r), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
