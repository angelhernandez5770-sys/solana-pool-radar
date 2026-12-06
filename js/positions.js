// Seguimiento de posiciones LP abiertas: responde a "¿me salgo, rebalanceo o aguanto?".
//
// Todo se recalcula con datos reales en cada apertura del panel:
//  - precio actual y serie diaria desde la entrada (OHLCV de GeckoTerminal)
//  - días dentro de rango desde la entrada (cierres diarios dentro de [min, max])
//  - comisiones acumuladas: suma del APR de CADA día en el que estuviste dentro,
//    no una media plana (histórico de DefiLlama, o el reconstruido desde el volumen)
//  - IL real frente a HODL con la fórmula exacta de liquidez concentrada
//
// Lo que NO sabe: tu share real del pool. Las comisiones se estiman con el APR medio
// del pool, que incluye liquidez fuera de rango; si tu rango es más estrecho que la
// media cobrarás más, y al revés. Queda dicho en el propio panel.

import { chainByKey } from './config.js';
import { gtOhlcv, fetchPoolChart, fetchUniV3FeeInfo } from './api.js';
import { concentratedIL } from './ranges.js';
import { feeAprSeries, parseFeeMeta } from './metrics.js';
import { fmtUsd, fmtPct, fmtPrice, fmtDate, escapeHtml, signClass } from './format.js';

const KEY = 'positions:v1';

export function loadPositions() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}

function savePositions(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* sin espacio */ }
  updateBadge();
}

export function addPosition(pos) {
  const list = loadPositions();
  list.push({ id: 'p' + Date.now() + Math.random().toString(36).slice(2, 6), ...pos });
  savePositions(list);
}

export function removePosition(id) {
  savePositions(loadPositions().filter(p => p.id !== id));
}

export function updateBadge() {
  const b = document.getElementById('positions-btn');
  if (!b) return;
  const n = loadPositions().length;
  b.textContent = n ? `📌 Posiciones (${n})` : '📌 Posiciones';
}

// ---------- cálculo ----------

const dayStart = ts => Math.floor(ts / 86400) * 86400;

async function evaluate(pos) {
  const ch = chainByKey[pos.chainKey];
  if (!ch?.gt) throw new Error('red sin datos de precio');

  // precio diario en el token quote: la misma serie con la que se definió el rango
  const res = await gtOhlcv(ch.gt, pos.address, { days: 180, currency: 'token' }, { priority: true });
  const candles = (res.data?.attributes?.ohlcv_list || [])
    .map(r => ({ t: r[0], h: r[2], l: r[3], c: r[4] })).filter(c => c.c > 0).sort((a, b) => a.t - b.t);
  if (!candles.length) throw new Error('sin precio histórico');

  const now = candles[candles.length - 1].c;
  const entryTs = dayStart(Math.floor(new Date(pos.entryDate).getTime() / 1000));
  const since = candles.filter(c => c.t >= entryTs);
  const days = Math.max(1, since.length);

  // días con el cierre dentro del rango (lo que determina si cobras o no)
  const inDays = since.filter(c => c.c >= pos.low && c.c <= pos.high).length;
  const timeInPct = (inDays / days) * 100;

  // ¿tocó los límites en algún momento intradía?
  const touched = since.some(c => (c.l > 0 ? c.l : c.c) < pos.low || (c.h > 0 ? c.h : c.c) > pos.high);

  // APR diario del pool desde la entrada
  let aprByDay = new Map(), aprNote = '';
  if (pos.aprSource === 'gt-fees24h') {
    const chainFee = await fetchUniV3FeeInfo(pos.chainKey, pos.address).catch(() => null);
    const feePct = chainFee?.feePct ?? pos.feePct ?? null;
    const lpShare = chainFee?.layout === 'univ3' ? chainFee.lpShare : 1;
    if (feePct != null && pos.tvlUsd > 0) {
      const usd = await gtOhlcv(ch.gt, pos.address, { days: 180, currency: 'usd' }, { priority: true });
      const vc = (usd.data?.attributes?.ohlcv_list || []).map(r => ({ t: r[0], v: r[5] })).sort((a, b) => a.t - b.t);
      const series = feeAprSeries(vc, feePct, pos.tvlUsd, lpShare);
      series?.daily.forEach(d => aprByDay.set(dayStart(d.t), d.apr));
      aprNote = `APR reconstruido del volumen diario × comisión ${feePct}%${lpShare < 1 ? ` (neta ${(feePct * lpShare).toFixed(4)}% tras el protocol fee)` : ''}, sobre el TVL actual.`;
    }
  } else if (pos.poolId) {
    try {
      const chart = await fetchPoolChart(pos.poolId);
      chart.forEach(d => { if (d.apy != null) aprByDay.set(dayStart(Math.floor(new Date(d.timestamp).getTime() / 1000)), d.apy); });
      aprNote = 'APR diario publicado por DefiLlama (incluye incentivos si los hay).';
    } catch { /* sin histórico */ }
  }

  // comisiones acumuladas: solo los días dentro de rango, con el APR de ESE día
  let feesPct = null, feeDays = 0;
  if (aprByDay.size) {
    feesPct = 0;
    since.forEach(c => {
      if (c.c < pos.low || c.c > pos.high) return;
      const apr = aprByDay.get(dayStart(c.t));
      if (apr != null) { feesPct += apr / 365; feeDays++; }
    });
  }

  // IL exacto frente a mantener los mismos tokens
  const ilPct = concentratedIL(pos.low / pos.entryPrice, pos.high / pos.entryPrice, now / pos.entryPrice) * 100;

  const inRange = now >= pos.low && now <= pos.high;
  const toLow = (now / pos.low - 1) * 100;    // cuánto puede caer antes de salirse
  const toHigh = (pos.high / now - 1) * 100;  // cuánto puede subir

  const netPct = feesPct != null ? feesPct + ilPct : null;
  const gas = pos.gasUsd || 0;
  const netUsd = netPct != null && pos.capitalUsd ? pos.capitalUsd * netPct / 100 - gas : null;

  return { now, days, inDays, timeInPct, touched, inRange, toLow, toHigh, feesPct, feeDays, ilPct, netPct, netUsd, aprNote, candles: since.length };
}

// ---------- panel ----------

const overlay = () => document.getElementById('positions-overlay');

export function openPositions() {
  const ov = overlay();
  const list = loadPositions();
  ov.classList.remove('hidden');
  ov.innerHTML = `<div class="detail-panel">
    <div class="detail-head">
      <div><div class="detail-title">Mis posiciones LP</div>
      <div class="detail-sub">Resultado real frente a haber mantenido los mismos tokens, recalculado con el precio de hoy</div></div>
      <button class="close-btn" id="pos-close" title="Cerrar (Esc)">✕</button>
    </div>
    <div id="pos-body">${list.length ? '<div class="gt-pending"><span class="spinner"></span>Recalculando con los precios actuales…</div>' : emptyMsg()}</div>
  </div>`;
  ov.querySelector('#pos-close').onclick = closePositions;
  ov.onclick = e => { if (e.target === ov) closePositions(); };
  if (list.length) renderAll(list);
}

function emptyMsg() {
  return `<div class="gt-pending">Todavía no has guardado ninguna posición.<br><br>
    Abre un pool, baja a <b>Estrategia de rango</b>, escribe tu capital y pulsa <b>Guardar como posición</b>.
    A partir de ahí esta pantalla te dirá si sigues dentro de rango, cuánto llevas ganado o perdido frente a no haber hecho nada, y cuándo conviene rebalancear.</div>`;
}

export function closePositions() {
  overlay().classList.add('hidden');
  overlay().innerHTML = '';
}

async function renderAll(list) {
  const cards = [];
  for (const pos of list) {
    let r = null, err = null;
    try { r = await evaluate(pos); } catch (e) { err = e.message; }
    cards.push(cardHtml(pos, r, err));
  }
  const body = document.getElementById('pos-body');
  if (!body) return;
  body.innerHTML = cards.join('') +
    `<div class="range-notes">Las comisiones se estiman con el APR medio del pool, que reparte entre toda la liquidez, también la que está fuera de rango. Si tu rango es más estrecho que la media cobrarás más que esto, y si es más ancho, menos. El IL sí es exacto: fórmula de liquidez concentrada sobre el precio real.</div>`;
  body.querySelectorAll('[data-del]').forEach(b => {
    b.onclick = () => {
      if (!confirm('¿Borrar esta posición del seguimiento? No afecta a tu posición real en el DEX.')) return;
      removePosition(b.dataset.del);
      openPositions();
    };
  });
}

function cardHtml(pos, r, err) {
  const head = `<div class="pos-head">
      <b>${escapeHtml(pos.symbol)}</b>
      <span class="badge">${escapeHtml(pos.label || '')}</span>
      <span class="muted">entrada ${fmtDate(pos.entryDate)} · ${fmtUsd(pos.capitalUsd)}</span>
      <button class="copy-btn" data-del="${pos.id}">Borrar</button>
    </div>`;
  if (err || !r) return `<div class="pos-card">${head}<div class="gt-pending">No se pudo recalcular: ${escapeHtml(err || 'sin datos')}</div></div>`;

  const estado = r.inRange
    ? `<span class="pos-pill good">DENTRO DE RANGO</span>`
    : `<span class="pos-pill bad">FUERA DE RANGO — no está cobrando comisiones</span>`;

  const accion = !r.inRange
    ? 'Fuera de rango: la posición ya no genera comisiones. Rebalancear tiene sentido si esperas que el precio siga por aquí; esperar solo compensa si crees que volverá pronto.'
    : Math.min(r.toLow, r.toHigh) < 10
      ? `Cerca del límite (${fmtPct(Math.min(r.toLow, r.toHigh), { decimals: 1 })} de margen): vigila, un movimiento normal te saca de rango.`
      : 'Con margen a ambos lados: nada que hacer por ahora.';

  return `<div class="pos-card">
    ${head}
    <div class="pos-row">${estado}
      <span class="muted">precio ahora <b>${fmtPrice(r.now)}</b> · rango ${fmtPrice(pos.low)} – ${fmtPrice(pos.high)}</span>
    </div>
    <div class="pos-row">
      <span>Margen a la baja: <b class="${r.toLow > 0 ? 'pos' : 'neg'}">${fmtPct(r.toLow, { sign: true, decimals: 1 })}</b></span>
      <span>Margen al alza: <b class="${r.toHigh > 0 ? 'pos' : 'neg'}">${fmtPct(r.toHigh, { sign: true, decimals: 1 })}</b></span>
      <span>Tiempo dentro: <b>${r.timeInPct.toFixed(0)}%</b> <span class="muted">(${r.inDays} de ${r.days} días)</span></span>
    </div>
    <table class="metric-table">
      <tr><th>Desde que entraste (${r.days} días)</th><th>%</th><th>USD</th></tr>
      <tr><td>Comisiones cobradas (est.)</td>
        <td class="pos">${r.feesPct == null ? '—' : fmtPct(r.feesPct, { decimals: 2 })}</td>
        <td class="pos">${r.feesPct == null ? '—' : '+' + fmtUsd(pos.capitalUsd * r.feesPct / 100)}</td></tr>
      <tr><td>Impermanent loss vs mantener los tokens</td>
        <td class="${signClass(r.ilPct)}">${fmtPct(r.ilPct, { sign: true, decimals: 2 })}</td>
        <td class="${signClass(r.ilPct)}">${fmtUsd(pos.capitalUsd * r.ilPct / 100)}</td></tr>
      <tr><td>Gas de entrada y salida</td><td class="neg">—</td><td class="neg">−${fmtUsd(pos.gasUsd || 0)}</td></tr>
      <tr><td><b>Resultado frente a no haber hecho nada</b></td>
        <td class="${signClass(r.netPct)}"><b>${r.netPct == null ? '—' : fmtPct(r.netPct, { sign: true, decimals: 2 })}</b></td>
        <td class="${signClass(r.netUsd)}"><b>${r.netUsd == null ? '—' : (r.netUsd >= 0 ? '+' : '−') + fmtUsd(Math.abs(r.netUsd))}</b></td></tr>
    </table>
    <div class="range-notes">${escapeHtml(accion)}
      ${r.feeDays && r.feeDays < r.inDays ? `<br><span class="neg">⚠</span> Solo hay APR histórico para ${r.feeDays} de los ${r.inDays} días en rango: las comisiones están infravaloradas.` : ''}
      ${r.aprNote ? '<br>' + escapeHtml(r.aprNote) : '<br><span class="neg">⚠</span> Sin histórico de APR para este pool: no se pueden estimar las comisiones, solo el IL.'}
      ${r.touched && r.inRange ? '<br>El precio llegó a tocar algún límite durante el periodo, aunque ahora estés dentro.' : ''}
    </div>
  </div>`;
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !overlay()?.classList.contains('hidden')) closePositions();
});
