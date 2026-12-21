// Salida con stop que sigue al precio (la sugerencia de "Mis reglas de trading", 20 dic):
//   1R = distancia de la entrada al primer stop que se ve puesto.
//   Hasta +1R no se toca nada. A +1R el stop va a la entrada. Despues, 1R detras del mejor precio a favor.
//   El stop solo se mueve a favor. Con tus trades reales esta salida habria dado +$1,443 contra -$18,374.
// Solo lee y avisa: mover el stop de verdad necesita una key de trading (pendiente).

// favor > 0 cuando el precio va a tu favor
const favor = (side, entry, px) => (side === 'short' ? entry - px : px - entry);

// rec: donde deberia ir el stop segun la regla; null si todavia no se toca
export function trailRec(side, entry, r0, best) {
  if (!(r0 > 0) || best == null) return null;
  const bestR = favor(side, entry, best) / r0;
  if (bestR < 1) return null;
  const trail = side === 'short' ? best + r0 : best - r0;
  // nunca peor que la entrada
  return side === 'short' ? Math.min(entry, trail) : Math.max(entry, trail);
}

// Un paso por minuto. t = estado guardado de la posicion { r0, stage, lastR } (se modifica).
// p = { side, entry, stopPx }, px = precio ahora, ex = { hi, lo } del recorrido.
// Devuelve lo que se muestra y los avisos que tocan en este paso.
export function trailStep(t, p, px, ex) {
  const out = { events: [] };
  const entry = +p.entry, side = p.side === 'short' ? 'short' : 'long';
  // 1R: el primer stop que se ve del lado de la perdida
  if (!(t.r0 > 0) && p.stopPx > 0) {
    const d = side === 'short' ? p.stopPx - entry : entry - p.stopPx;
    if (d > 0) t.r0 = d;
  }
  if (!(t.r0 > 0) || !(px > 0)) return { ...out, r0: t.r0 || null };
  const best = ex ? (side === 'short' ? Math.min(ex.lo, px) : Math.max(ex.hi, px)) : px;
  const rNow = favor(side, entry, px) / t.r0, bestR = favor(side, entry, best) / t.r0;
  const rec = trailRec(side, entry, t.r0, best);
  // el stop puesto queda atras de lo que pide la regla (con un margen de 0.1R para no avisar por centavos)
  const behind = rec != null && p.stopPx > 0 && (side === 'short' ? p.stopPx - rec : rec - p.stopPx) > 0.1 * t.r0;
  if (bestR >= 1 && !(t.stage >= 1)) { t.stage = 1; t.lastR = 1; out.events.push({ k: 'be', rec, bestR }); }
  else if (bestR >= 2 && Math.floor(bestR) > (t.lastR || 1)) { t.lastR = Math.floor(bestR); out.events.push({ k: 'move', rec, bestR: t.lastR }); }
  return { ...out, r0: t.r0, rNow: +rNow.toFixed(2), bestR: +bestR.toFixed(2), rec, behind, px };
}
