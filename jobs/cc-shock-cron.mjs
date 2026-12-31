// Cron del vigilante de shock: cada 10 min. La logica esta en cc-shock.mjs (runShock).
import { runShock } from '../netlify/functions/cc-shock.mjs';

// Horario: '*/10 * * * *' (UTC), ahora en GitHub Actions (.github/workflows/crons.yml), ya no en Netlify

export default async () => {
  const r = await runShock();
  return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
};
