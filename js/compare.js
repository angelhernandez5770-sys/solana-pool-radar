// Comparador del mismo par entre pools: responde a "¿dónde pongo la liquidez de
// este par?". Un mismo par suele estar en varios DEX y varios tramos de comisión,
// y hasta ahora había que abrirlos de uno en uno y recordar las cifras.
//
// No hace ninguna petición: usa el universo ya cargado en memoria.

import { chainByLlama, VE33_PREFIXES } from './config.js';
import { computeReliability, estFees24h, parseFeeMeta } from './metrics.js';
import { fmtUsd, fmtPct, prettyProject, escapeHtml, signClass } from './format.js';

// Envoltorios del nativo y su token: un WETH-USDC y un ETH-USDC son el mismo par.
// No se igualan variantes de BTC (WBTC, cbBTC, BTCB…) ni de USDC puenteado, que
// son activos de emisores distintos aunque sigan el mismo precio.
const WRAPPED = {
  WETH: 'ETH', WBNB: 'BNB', WSOL: 'SOL', WPOL: 'POL', WMATIC: 'POL', MATIC: 'POL',
  WAVAX: 'AVAX', WHYPE: 'HYPE', WTON: 'TON', WS: 'S', WXDAI: 'XDAI', WMNT: 'MNT', WBERA: 'BERA',
};
const canon = s => { const u = String(s || '').toUpperCase(); return WRAPPED[u] || u; };
export const pairKey = sym => (sym || '').toUpperCase().split('-').filter(Boolean).map(canon).sort().join('-');

let universeProvider = () => ({ pools: [], regularity: new Map() });
export function setUniverse(fn) { universeProvider = fn; }

const overlay = () => document.getElementById('compare-overlay');

export function closeCompare() {
  overlay().classList.add('hidden');
  overlay().innerHTML = '';
}

export function openCompare(target) {
  const { pools, regularity } = universeProvider();
  const key = pairKey(target.symbol);
  const rows = pools.filter(p => pairKey(p.symbol) === key && p.exposure === 'multi');
  const ov = overlay();
  ov.classList.remove('hidden');
  ov.innerHTML = `<div class="detail-panel">
    <div class="detail-head">
      <div>
        <div class="detail-title">Comparar ${escapeHtml(target.symbol)}</div>
        <div class="detail-sub">${rows.length} pool${rows.length === 1 ? '' : 's'} del mismo par en todas las redes, estén o no seleccionadas en la tabla</div>
      </div>
      <button class="close-btn" id="cmp-close" title="Cerrar (Esc)">✕</button>
    </div>
    ${body(rows, target, regularity)}
  </div>`;
  ov.querySelector('#cmp-close').onclick = closeCompare;
  ov.onclick = e => { if (e.target === ov) closeCompare(); };
}

function body(rows, target, regularity) {
  if (rows.length < 2) {
    return `<div class="gt-pending">Solo hay un pool de este par en las redes cargadas, así que no hay nada que comparar.
      Selecciona más redes, o marca «Completar con GeckoTerminal» para traer los pools que DefiLlama no indexa.</div>`;
  }

  // Un par popular sale en cientos de pools, casi todos irrelevantes. Ordenar por APR
  // total pondría arriba un pool de $28K al 22.000% por incentivos: ruido, no señal.
  // Se filtra por profundidad mínima y se ordena por rendimiento ORGÁNICO.
  const MIN_TVL = 100e3, MAX_ROWS = 25;
  const deepRows = rows.filter(p => p.tvlUsd >= MIN_TVL);
  const hidden = rows.length - deepRows.length;
  const shown = (deepRows.length ? deepRows : rows);

  const enriched = shown.map(p => {
    const rel = computeReliability(p, { regularity: regularity.get(p.pool) });
    return {
      p, rel,
      feePct: parseFeeMeta(p.poolMeta),
      ratio: p.volumeUsd1d != null && p.tvlUsd > 0 ? p.volumeUsd1d / p.tvlUsd : null,
      apyBase: p.apyBase ?? null,
      est: p.aprSource === 'gt-fees24h',
      ve33: VE33_PREFIXES.some(pre => String(p.project || '').startsWith(pre)),
    };
  }).sort((a, b) => (b.apyBase ?? -1) - (a.apyBase ?? -1));

  const best = enriched.find(e => e.apyBase != null && e.p.tvlUsd >= MIN_TVL);
  const visible = enriched.slice(0, MAX_ROWS);
  const cut = enriched.length - visible.length;
  // el pool desde el que se abre la comparación siempre se ve, aunque quede fuera del
  // corte: sin él se pierde la referencia de contra qué estás comparando
  let pinned = false;
  if (!visible.some(e => e.p.pool === target.pool)) {
    const self = enriched.find(e => e.p.pool === target.pool);
    if (self) { visible.push(self); pinned = true; }
  }

  const tr = e => {
    const { p } = e;
    const ch = chainByLlama[p.chain];
    const isTarget = p.pool === target.pool;
    const thin = p.tvlUsd < 100e3;
    return `<tr class="${isTarget ? 'cmp-current' : ''}">
      <td>${isTarget ? '▸ ' : ''}<span class="chain-cell"><span class="dot" style="background:${ch?.color || '#888'}"></span>${escapeHtml(ch?.label || p.chain)}</span></td>
      <td>${escapeHtml(prettyProject(p.project))}${e.ve33 ? '<span class="neg" title="DEX ve(3,3): las comisiones van a los votantes veTOKEN, el LP cobra emisiones. La columna APR fees no es dinero que cobres tú por comisiones.">ᵛᵉ</span>' : ''}</td>
      <td>${e.feePct != null ? e.feePct + '%' : '<span class="muted">—</span>'}</td>
      <td><b>${fmtPct(p.apy)}</b>${e.est ? '<span class="muted" title="Estimado con las fees de 24h, sin histórico ni incentivos">*</span>' : ''}</td>
      <td class="${e.apyBase != null && best && e.apyBase >= best.apyBase ? 'pos' : ''}">${fmtPct(e.apyBase)}</td>
      <td>${fmtPct(p.apyMean30d)}</td>
      <td class="${thin ? 'neg' : ''}">${fmtUsd(p.tvlUsd)}</td>
      <td>${fmtUsd(p.volumeUsd1d)}</td>
      <td>${e.ratio == null ? '<span class="muted">—</span>' : (e.ratio > 50 ? `<span class="neg">${Math.round(e.ratio)}×</span>` : (e.ratio * 100).toFixed(0) + '%')}</td>
      <td><span class="score-pill ${e.rel.score >= 65 ? 'score-high' : e.rel.score >= 40 ? 'score-mid' : 'score-low'}${e.rel.partial ? ' partial' : ''}">${e.rel.score}${e.rel.partial ? '*' : ''}</span></td>
    </tr>`;
  };

  const conclusion = best
    ? `<b>El mejor rendimiento por comisiones</b> con al menos $100K de TVL es <b>${escapeHtml(prettyProject(best.p.project))}</b>
       ${best.feePct != null ? `(tramo ${best.feePct}%)` : ''} en ${escapeHtml(chainByLlama[best.p.chain]?.label || best.p.chain)}:
       <b class="pos">${fmtPct(best.apyBase)}</b> con ${fmtUsd(best.p.tvlUsd)} de TVL.`
    : 'Ningún pool de este par llega a $100K de TVL: todos son poco profundos para una posición seria.';

  return `<table class="metric-table cmp-table">
    <tr>
      <th>Red</th><th>DEX</th><th>Comisión</th><th>APR total</th><th>APR fees</th>
      <th>APY 30d</th><th>TVL</th><th>Vol 24h</th><th>Vol/TVL</th><th>Fiab.</th>
    </tr>
    ${visible.map(tr).join('')}
  </table>
  <div class="range-notes">
    ${conclusion}
    <br><span class="muted">Ordenado por APR de fees. Se muestran ${visible.length} pools${cut > 0 ? `, hay ${cut} más con ≥ $100K de TVL` : ''}${hidden > 0 ? ` · ${hidden} pools con menos de $100K de TVL quedan fuera por ser demasiado pequeños para una posición seria` : ''}.</span>
    <br><b>Cómo leerlo:</b> la columna que decide es <b>APR fees</b>, porque son comisiones reales de trading; el APR total incluye incentivos, que pueden terminarse mañana. A igualdad de rendimiento, elige el de más TVL: diluye menos tu entrada y aguanta mejor una salida.
    <br>Un tramo de comisión bajo con mucho volumen puede rentar más que uno alto con poco: mira <b>Vol/TVL</b>, que es la rotación diaria del pool. En rojo, por encima de 50×, es volumen desproporcionado y probablemente lavado.
    ${pinned ? '<br><span class="muted">La fila resaltada es el pool desde el que has abierto esta comparación, aunque quede fuera del corte.</span>' : ''}
    ${visible.some(e => e.ve33) ? '<br><span class="neg">ᵛᵉ</span> DEX con modelo ve(3,3) (Aerodrome, Velodrome, Ramses…): ahí las comisiones van a los votantes y el LP cobra emisiones del token. Su «APR fees» <b>no es dinero que cobres tú por comisiones</b>, así que no es comparable con el de un Uniswap.' : ''}
    <br>Esta tabla <b>no incluye el impermanent loss</b>, que para un mismo par es parecido en todos, ni el reparto por rangos: en liquidez concentrada, tu rango pesa más que la diferencia entre dos DEX. Un <b>*</b> marca cifras estimadas o parciales.
  </div>`;
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !overlay()?.classList.contains('hidden')) closeCompare();
});
