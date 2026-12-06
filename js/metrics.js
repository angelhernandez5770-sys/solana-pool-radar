// Métricas derivadas compartidas entre la tabla y la vista de detalle.

import { stablePairKind } from './config.js';

// Regularidad del APY: dispersión REAL de la serie histórica (coeficiente de
// variación = desviación típica / media). Se calcula a 30 y a 90 días y se queda
// con la peor: un pool estable durante 90 días pero errático el último mes no es
// un pool regular. Devuelve null si no hay histórico suficiente.
//
// No se usa el campo `sigma` de DefiLlama: al contrastarlo contra el histórico no
// coincide ni con la desviación típica ni con el coeficiente de variación, y sin
// saber qué mide no entra en una decisión de inversión.
export function apyRegularity(chart) {
  if (!chart?.length) return null;
  const cv = days => {
    const cut = Date.now() - days * 86400e3;
    const w = chart.filter(d => new Date(d.timestamp).getTime() >= cut && d.apy != null).map(d => d.apy);
    if (w.length < Math.min(days, 20)) return null;
    const mean = w.reduce((a, b) => a + b, 0) / w.length;
    if (!(mean > 0)) return null;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / (w.length - 1));
    return { cv: sd / mean, mean, sd, n: w.length };
  };
  const c30 = cv(30), c90 = cv(90);
  const worst = [c30, c90].filter(Boolean).sort((a, b) => b.cv - a.cv)[0];
  return worst ? { ...worst, cv30: c30?.cv ?? null, cv90: c90?.cv ?? null } : null;
}

// Fiabilidad del APY (0-100). Responde a UNA pregunta: ¿el rendimiento que anuncia
// este pool es real y se repite? NO mide rentabilidad: no incluye impermanent loss,
// gas ni el rango concreto de tu posición — eso está en el apartado Capital.
//
// Los pesos son criterio propio, no salen de un backtest; por eso se devuelve el
// desglose, para poder discrepar con conocimiento en vez de fiarse del número.
export function computeReliability(p, { regularity = undefined } = {}) {
  let s = 50;
  const parts = [];
  const add = (label, pts, note) => { if (pts) { s += pts; parts.push({ label, pts: Math.round(pts * 10) / 10, note }); } };

  // 1) Regularidad (±20) — el factor principal
  if (regularity?.cv != null) {
    const cv = regularity.cv;
    const pts = cv < 0.15 ? 20 : cv < 0.30 ? 12 : cv < 0.50 ? 4 : cv < 0.80 ? -6 : -20;
    add('Regularidad del APY', pts, `variación ±${Math.round(cv * 100)}% sobre su media (peor de 30d/90d)`);
  }

  // 2) Organicidad (±15)
  const apy = p.apy ?? 0, base = p.apyBase ?? 0;
  if (apy > 0) {
    const organic = Math.max(0, Math.min(1, base / apy));
    add('Comisiones reales vs incentivos', (organic - 0.5) * 30, `${Math.round(organic * 100)}% del APY son fees de trading`);
  }

  // 3) Actividad (±12). Ojo al extremo superior: en BNB Chain hay pools con $1.500 de
  // TVL y $291M de volumen diario (200.000 rotaciones). Eso no es uso real, es wash
  // trading o un TVL mal leído, y premiarlo sería justo lo contrario de lo que toca.
  if (p.volumeUsd1d != null && p.tvlUsd > 0) {
    const r = p.volumeUsd1d / p.tvlUsd;
    const pts = r > 50 ? -12 : r > 0.5 ? 10 : r > 0.1 ? 5 : r < 0.01 ? -10 : 0;
    add('Actividad real', pts, r > 50
      ? `el volumen 24h es ${Math.round(r)}× el TVL: desproporcionado, posible wash trading`
      : `el volumen 24h es el ${(r * 100).toFixed(1)}% del TVL`);
  }

  // 4) Profundidad (±10)
  add('Profundidad del pool',
    p.tvlUsd >= 10e6 ? 10 : p.tvlUsd >= 1e6 ? 5 : p.tvlUsd < 100e3 ? -10 : 0,
    `TVL ${p.tvlUsd >= 1e6 ? (p.tvlUsd / 1e6).toFixed(1) + 'M' : Math.round(p.tvlUsd / 1e3) + 'K'} USD`);

  // 5) Exposición a IL por tipo de par (±8) — aproximación gruesa, no el IL real
  const kind = p.stablePairKind ?? stablePairKind((p.symbol || '').split('-').filter(Boolean));
  add('Exposición a impermanent loss',
    kind === 'same' ? 8 : kind === 'cross' ? -2 : -8,
    kind === 'same' ? 'stables de la misma moneda' : kind === 'cross' ? 'stables de monedas distintas (riesgo FX)' : 'par volátil');

  // 6) Penalizaciones
  add('APY difícil de sostener', apy > 200 ? -15 : apy > 80 ? -8 : 0, `APY ${apy.toFixed(0)}%`);
  if (p.outlier) add('Marcado como anómalo por DefiLlama', -15);

  return {
    score: Math.round(Math.max(0, Math.min(100, s))),
    parts,
    partial: regularity === undefined || regularity?.cv == null,
  };
}

// Compatibilidad: el número suelto donde no hace falta el desglose.
export function computeScore(p, opts) { return computeReliability(p, opts).score; }

// APR orgánico diario a partir del volumen en USD de cada vela y la comisión del pool.
// fees del día = volumen × comisión; APR = fees / TVL × 365.
//
// LIMITACIÓN IMPORTANTE: GeckoTerminal no publica el histórico de TVL, así que se
// divide por el TVL ACTUAL. Si el TVL del pool ha cambiado mucho, los APR de los días
// antiguos quedan sesgados (TVL de hoy mayor que entonces ⇒ APR infravalorado).
// El volumen sí es real día a día, que es la parte más ruidosa del cálculo a 24h.
// lpShare: fracción de la comisión que se queda el LP (1 = toda; 0.75 si el protocolo
// se lleva el 25% vía protocol fee).
export function feeAprSeries(candles, feePct, tvlUsd, lpShare = 1) {
  if (feePct == null || !(tvlUsd > 0) || !candles?.length) return null;
  feePct = feePct * lpShare;
  const todayStart = Math.floor(Date.now() / 86400e3) * 86400;
  const full = candles.filter(c => c.t < todayStart && c.v != null); // sin la vela en curso
  if (!full.length) return null;
  const apr = c => c.v * feePct * 365 / tvlUsd;
  const windowApr = n => {
    const w = full.slice(-n);
    if (w.length < Math.min(n, 3)) return null;
    const vol = w.reduce((a, c) => a + c.v, 0) / w.length;
    return { apr: vol * feePct * 365 / tvlUsd, volAvg: vol, days: w.length };
  };
  return {
    daily: full.map(c => ({ t: c.t, v: c.v, apr: apr(c) })),
    d1: windowApr(1), d7: windowApr(7), d30: windowApr(30), d90: windowApr(90),
  };
}

// Multiplicador de concentración: cuántas veces el APR MEDIO del pool cobraría una
// posición en [low, high] mientras esté en rango.
//
// Idea: la liquidez activa L dice cuánto valor hay trabajando justo en el precio
// actual. Extendida sobre tu rango da el valor que "compite" contigo ahí dentro;
// el resto del TVL está en otros tramos sin cobrar. Entonces:
//     multiplicador = TVL del pool / valor de la liquidez activa sobre tu rango
// Un rango estrecho compite con poco valor y cobra mucho más que la media.
//
// Limitaciones (por eso devuelve `reliable`): supone que la densidad de liquidez del
// tick actual se mantiene en todo el rango, lo cual deja de valer en rangos anchos,
// y es una foto de ahora — si otros LP se mueven, cambia.
export function rangeConcentration(st, tvlUsd, token1PriceUsd, lowRaw, highRaw) {
  if (!st?.L || !(st.pRaw > 0) || !(tvlUsd > 0) || !(token1PriceUsd > 0)) return null;
  if (!(lowRaw > 0) || !(highRaw > lowRaw)) return null;
  const p = st.pRaw;
  const pa = Math.min(lowRaw, p), pb = Math.max(highRaw, p); // el precio debe caer dentro
  const raw1 = st.L * (2 * Math.sqrt(p) - Math.sqrt(pa) - p / Math.sqrt(pb));
  const bandUsd = raw1 / 10 ** st.dec1 * token1PriceUsd;
  if (!(bandUsd > 0)) return null;
  const multiplier = tvlUsd / bandUsd;
  return {
    bandUsd, multiplier,
    // si la banda ya supera el TVL, la extrapolación se ha ido de rango: no es fiable
    reliable: bandUsd < tvlUsd * 0.9,
  };
}

export function parseFeeMeta(meta) {
  if (!meta) return null;
  const m = String(meta).match(/([\d.]+)\s*%/);
  return m ? parseFloat(m[1]) : null;
}

// Fees 24h: volumen × comisión si se conoce el fee tier; si no, TVL × APY base / 365.
export function estFees24h(p) {
  const feePct = parseFeeMeta(p.poolMeta);
  if (feePct != null && p.volumeUsd1d != null) return p.volumeUsd1d * feePct / 100;
  if (p.apyBase != null && p.tvlUsd) return p.tvlUsd * p.apyBase / 36500;
  return null;
}
