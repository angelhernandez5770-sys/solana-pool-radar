// Estrategia de rangos para LP concentrada.
// Entrada: velas diarias [{t, o, h, l, c}] (precio del token base en token quote)
// Salida por horizonte: { low, high, widthPct, prob, skewPct, notes }
//
// Método:
//  - Volatilidad diaria sigma de log-retornos (mezcla EWMA lambda=0.94 y desviación simple
//    sobre una ventana proporcional al horizonte).
//  - Ancho estadístico: z * sigma * sqrt(horizonte), z = 1.282 (~80% bajo GBM).
//  - Ancho empírico: percentil 80 del |movimiento log| observado en ventanas históricas
//    de la misma duración. Se toma el MAYOR de ambos (conservador: prioriza permanencia).
//  - Sesgo de tendencia: regresión lineal sobre log-precio de los últimos 30 días;
//    el rango se desplaza hasta un 25% del ancho en la dirección de la tendencia.
//  - Backtest sobre todas las ventanas históricas del horizonte (solapadas):
//    permanencia (máx/mín intradía sin tocar límites), % de tiempo en rango
//    (cierres dentro) e IL final de una posición concentrada en esas bandas.

import { RANGE_HORIZONS } from './config.js';

const Z = 1.282;

function std(arr) {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}

function ewmaVol(rets, lambda = 0.94) {
  let v = rets.length ? rets[0] ** 2 : 0;
  for (let i = 1; i < rets.length; i++) v = lambda * v + (1 - lambda) * rets[i] ** 2;
  return Math.sqrt(v);
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Limpieza de velas: los OHLCV de pools DEX traen a veces "bad prints"
// (cierres que se desvían >25% y revierten casi por completo al día siguiente)
// y mechas absurdas. Un solo dato corrupto infla sigma y el ancho empírico
// de todos los horizontes, así que se sanea antes de calcular nada.
function cleanCandles(cs0) {
  const cs = cs0.map(c => ({ ...c }));
  let fixed = 0;
  // 1) cierres que se desvían y revierten (error de fuente, no movimiento real)
  for (let i = 1; i < cs.length - 1; i++) {
    const prev = cs[i - 1].c, cur = cs[i].c, next = cs[i + 1].c;
    if (prev <= 0 || cur <= 0 || next <= 0) continue;
    const r1 = Math.log(cur / prev), r2 = Math.log(next / cur);
    if (Math.abs(r1) > 0.25 && Math.abs(r2) > 0.25 && Math.sign(r1) !== Math.sign(r2)
        && Math.abs(Math.log(next / prev)) < Math.abs(r1) * 0.35) {
      const fix = Math.sqrt(prev * next);
      cs[i].c = fix; cs[i].h = fix; cs[i].l = fix;
      fixed++;
    }
  }
  // 2) mechas desproporcionadas frente al rango intradía típico: no fiables
  //    para el test de toque de límites (se usa solo el cierre ese día)
  const spreads = cs.filter(c => c.h > 0 && c.l > 0 && c.h >= c.l).map(c => c.h / c.l).sort((a, b) => a - b);
  if (spreads.length >= 10) {
    const medHL = spreads[Math.floor(spreads.length / 2)];
    const cap = Math.max(1 + 8 * (medHL - 1), 1.10);
    cs.forEach(c => {
      if (c.h > 0 && c.l > 0 && c.h / c.l > cap) { c.h = c.c; c.l = c.c; fixed++; }
    });
  }
  return { cs, fixed };
}

// IL de una posición concentrada en [pa, pb] (precios relativos, entrada en 1)
// cuando el precio termina en r: valor LP vs HODL (matemática Uniswap v3, sin fees).
// Tokens que contiene la posición a un precio dado (L = 1, se cancela en el ratio).
function amountsAt(pa, pb, p) {
  if (p <= pa) return { x: 1 / Math.sqrt(pa) - 1 / Math.sqrt(pb), y: 0 };          // todo token base
  if (p >= pb) return { x: 0, y: Math.sqrt(pb) - Math.sqrt(pa) };                   // todo token quote
  return { x: 1 / Math.sqrt(p) - 1 / Math.sqrt(pb), y: Math.sqrt(p) - Math.sqrt(pa) };
}

// pa, pb y r son precios relativos al de entrada (entrada = 1).
// La composición de entrada se calcula con la misma función por tramos: si el precio
// de entrada queda FUERA del rango la posición arranca con un solo token, y darlo por
// supuesto dentro producía valores absurdos (IL positivo en rangos de una sola cara).
export function concentratedIL(pa, pb, r) {
  if (!(pa > 0) || !(pb > pa) || !(r > 0)) return 0;
  const a0 = amountsAt(pa, pb, 1);
  const a1 = amountsAt(pa, pb, r);
  const hodl = a0.x * r + a0.y;
  return hodl > 0 ? (a1.x * r + a1.y) / hodl - 1 : 0;
}

// Backtest de una banda relativa concreta ([lowRel, highRel] respecto al precio de
// entrada) sobre todas las ventanas históricas de `days` días:
//  - prob: ventanas en las que el precio NUNCA tocó los límites (máx/mín intradía)
//  - timeInPct: % de días con el cierre dentro (lo que determina si cobras)
//  - ilMed / ilP10: IL al cierre del horizonte, mediana y peor decil
export function backtestBand(cs, lowRel, highRel, days) {
  const closes = cs.map(c => c.c);
  if (closes.length < days + 5) return null;
  let stay = 0, total = 0, timeInSum = 0;
  const ils = [];
  for (let i = 0; i + days < closes.length; i++) {
    const lo = closes[i] * lowRel, hi = closes[i] * highRel;
    let touched = false, daysIn = 0;
    for (let j = i + 1; j <= i + days; j++) {
      const dLo = cs[j].l > 0 ? cs[j].l : cs[j].c;
      const dHi = cs[j].h > 0 ? cs[j].h : cs[j].c;
      if (dLo < lo || dHi > hi) touched = true;
      if (closes[j] >= lo && closes[j] <= hi) daysIn++;
    }
    total++;
    if (!touched) stay++;
    timeInSum += daysIn / days;
    ils.push(concentratedIL(lowRel, highRel, closes[i + days] / closes[i]));
  }
  if (total < 5) return null;
  ils.sort((a, b) => a - b);
  return {
    prob: (stay / total) * 100, timeInPct: (timeInSum / total) * 100,
    ilMed: quantile(ils, 0.5) * 100, ilP10: quantile(ils, 0.1) * 100, windows: total,
  };
}

// IL clásico de un AMM de producto constante (Uniswap v2 y equivalentes), donde la
// liquidez cubre toda la curva: 2√r/(1+r) − 1, con r = precio final / precio inicial.
export const fullRangeIL = r => (r > 0 ? 2 * Math.sqrt(r) / (1 + r) - 1 : 0);

// El mismo backtest que backtestBand pero para una posición sin rango.
//
// POR QUÉ hace falta: en PumpSwap o Raydium v4 no eliges rango, tu liquidez está
// siempre activa. Aplicarles el backtest de banda cometía dos errores a la vez:
// recortaba el rendimiento por un "tiempo en rango" que allí es siempre del 100%, y
// calculaba el IL con la fórmula de rango concentrado en lugar de la de v2.
export function backtestFullRange(cs, days) {
  const closes = cs.map(c => c.c);
  if (closes.length < days + 5) return null;
  const ils = [];
  for (let i = 0; i + days < closes.length; i++) {
    ils.push(fullRangeIL(closes[i + days] / closes[i]));
  }
  if (ils.length < 5) return null;
  ils.sort((a, b) => a - b);
  return {
    prob: 100, timeInPct: 100,       // sin rango no hay forma de salirse
    ilMed: quantile(ils, 0.5) * 100, ilP10: quantile(ils, 0.1) * 100, windows: ils.length,
  };
}

export function computeRanges(candles) {
  if (!candles || candles.length < 15) return null;
  const { cs, fixed } = cleanCandles(candles.filter(c => c.c > 0));
  const closes = cs.map(c => c.c);
  if (closes.length < 15) return null;

  const last = closes[closes.length - 1];
  const logc = closes.map(Math.log);
  const rets = [];
  for (let i = 1; i < logc.length; i++) rets.push(logc[i] - logc[i - 1]);

  // tendencia: pendiente de regresión sobre log-precio, últimos 30 días
  const win = logc.slice(-30);
  const n = win.length;
  const xm = (n - 1) / 2;
  const ym = win.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  win.forEach((y, x) => { num += (x - xm) * (y - ym); den += (x - xm) ** 2; });
  const slope = den ? num / den : 0; // log-ret diario de tendencia

  const results = RANGE_HORIZONS.map(h => {
    // sigma: mezcla EWMA (reactiva) + simple sobre ventana ~2x horizonte (estable)
    const winRets = rets.slice(-Math.min(rets.length, Math.max(30, h.days * 2)));
    const sigma = 0.5 * ewmaVol(rets) + 0.5 * std(winRets);

    const widthStat = Z * sigma * Math.sqrt(h.days);

    // movimiento empírico máximo dentro de ventanas del horizonte
    const moves = [];
    for (let i = 0; i + h.days < logc.length; i++) {
      let maxAbs = 0;
      for (let j = i + 1; j <= i + h.days; j++) {
        maxAbs = Math.max(maxAbs, Math.abs(logc[j] - logc[i]));
      }
      moves.push(maxAbs);
    }
    moves.sort((a, b) => a - b);
    const widthEmp = quantile(moves, 0.8);

    return { h, sigma, widthStat, widthEmp };
  });

  // Monotonicidad: un horizonte más largo nunca puede tener un rango más estrecho
  // (puede ocurrir cuando el ancho empírico solo es calculable en horizontes cortos).
  let runMax = 0;
  const out = results.map(({ h, sigma, widthStat, widthEmp }) => {
    let width = Math.max(widthStat, widthEmp || 0);
    const widened = width < runMax - 1e-12;
    width = Math.max(width, runMax);
    runMax = width;

    // sesgo de tendencia, limitado al 25% del ancho
    const drift = slope * h.days;
    const skew = Math.max(-width * 0.25, Math.min(width * 0.25, drift * 0.5));

    const low = last * Math.exp(-width + skew);
    const high = last * Math.exp(width + skew);

    // backtest con estas mismas bandas relativas sobre ventanas históricas:
    //  - permanencia: el máx/mín intradía nunca toca los límites (estricto)
    //  - tiempo en rango: fracción de días con cierre dentro (∝ fees cobradas)
    //  - IL al final de la ventana (matemática exacta de LP concentrada, sin fees)
    const bt = backtestBand(cs, Math.exp(-width + skew), Math.exp(width + skew), h.days);
    const prob = bt?.prob ?? null, timeInPct = bt?.timeInPct ?? null;
    const ilMed = bt?.ilMed ?? null, ilP10 = bt?.ilP10 ?? null, total = bt?.windows ?? 0;

    const notes = [];
    if (widened) notes.push('Ancho ampliado para no ser más estrecho que el horizonte anterior.');
    if (widthEmp > widthStat * 1.15) notes.push('Ancho dictado por movimientos históricos reales (mayores que la volatilidad reciente).');
    if (Math.abs(skew) > 0.002) notes.push(`Rango desplazado ${skew > 0 ? 'al alza' : 'a la baja'} por la tendencia de los últimos 30 días.`);
    if (sigma * Math.sqrt(365) < 0.05) notes.push('Par de muy baja volatilidad (posible par estable): rango estrecho, vigilar riesgo de depeg.');
    if (total < 5 && total > 0) notes.push('Histórico insuficiente para validar la permanencia en este horizonte.');

    return {
      ...h,
      low, high,
      widthPct: (Math.exp(width) - 1) * 100,
      lowPct: (low / last - 1) * 100,
      highPct: (high / last - 1) * 100,
      prob, timeInPct, ilMed, ilP10,
      windows: total,
      annualVol: sigma * Math.sqrt(365) * 100,
      notes,
    };
  });
  out.cleanedCount = fixed;
  return out;
}
