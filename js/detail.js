// Vista de detalle de un pool: información general, métricas por periodo,
// gráfica APY/TVL, gráfica de precio con bandas de rango y estrategia LP.

import { chainByLlama, VE33_PREFIXES, stableCcy, stablePairKind, FULL_RANGE_DEX } from './config.js';
import { fetchPoolChart, gtPool, gtOhlcv, matchAnyPool, dsPair, fetchGasUsd, fetchUniV3FeeInfo } from './api.js';
import { computeRanges, backtestBand, backtestFullRange } from './ranges.js';
import { computeReliability, apyRegularity, estFees24h, parseFeeMeta, feeAprSeries, rangeConcentration } from './metrics.js';
import { fmtUsd, fmtPct, fmtPrice, fmtDate, fmtAge, prettyProject, escapeHtml, signClass } from './format.js';
import { addPosition } from './positions.js';
import { openCompare } from './compare.js';

let activeCharts = [];
let detailToken = 0; // invalida cargas async al cerrar/reabrir
let capitalUsd = null; // se conserva al pasar de un pool a otro

const overlay = () => document.getElementById('detail-overlay');

function destroyCharts() {
  activeCharts.forEach(c => c.destroy());
  activeCharts = [];
}

export function closeDetail() {
  detailToken++;
  destroyCharts();
  overlay().classList.add('hidden');
  overlay().innerHTML = '';
  // quien mantenga la URL sincronizada con el pool abierto necesita enterarse
  document.dispatchEvent(new CustomEvent('detail-closed'));
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !overlay().classList.contains('hidden')) closeDetail();
});

export async function openDetail(p, preMatch) {
  detailToken++;
  const token = detailToken;
  destroyCharts();
  const ov = overlay();
  const ch = chainByLlama[p.chain];
  const rewardShare = p.apy > 0 && p.apyReward ? p.apyReward / p.apy : 0;

  ov.classList.remove('hidden');
  ov.innerHTML = `
  <div class="detail-panel">
    <div class="detail-head">
      <div>
        <div class="detail-title">
          ${escapeHtml(p.symbol)}
          ${p.poolMeta ? `<span class="badge">${escapeHtml(p.poolMeta)}</span>` : ''}
          <span class="badge" style="border-color:${ch?.color || 'var(--border)'}">${escapeHtml(ch?.label || p.chain)}</span>
          <span class="badge">${escapeHtml(prettyProject(p.project))}</span>
          ${p.stablecoin ? '<span class="badge good">stable</span>' : ''}
          ${p.ilRisk === 'yes' ? '<span class="badge warn">riesgo IL</span>' : ''}
          ${isVe33(p) ? '<span class="badge warn">ve(3,3)</span>' : rewardShare > 0.5 ? '<span class="badge bad">depende de incentivos</span>' : ''}
        </div>
        <div class="detail-sub" id="reliab-sub"></div>
      </div>
      <div class="head-actions">
        ${new URLSearchParams(location.search).has('pool')
          ? `<button class="copy-btn" data-copy="${escapeHtml(location.href)}" title="Copia el enlace a esta ficha para pasárselo a alguien: quien lo abra entra directamente en este pool, sin tener que buscarlo">🔗 Copiar enlace</button>`
          : ''}
        <button class="copy-btn" id="compare-btn" title="Ver todos los pools de este mismo par, en todas las redes cargadas">⇄ Comparar este par</button>
        <button class="close-btn" id="detail-close" title="Cerrar (Esc)">✕</button>
      </div>
    </div>

    <div id="risk-box"></div>

    <div class="kpi-grid" id="kpi-grid"></div>

    <div class="section-title">Direcciones <span class="hint">click en «Copiar» para copiar al portapapeles</span></div>
    <div class="addr-list" id="addr-list"><div class="gt-pending">Buscando pool en GeckoTerminal…</div></div>

    <div class="section-title">Análisis temporal
      <span class="period-tabs" id="period-tabs">
        <button data-d="1">24h</button>
        <button data-d="7" class="active">7 días</button>
        <button data-d="30">30 días</button>
      </span>
    </div>
    <div id="period-metrics" class="detail-loading"><span class="spinner"></span>Cargando histórico…</div>

    <div class="section-title">APR histórico (línea) + TVL (barras)
      <span class="chart-tabs" id="apr-tabs">
        <button data-d="7">7d</button>
        <button data-d="30" class="active">30d</button>
        <button data-d="90">90d</button>
        <button data-d="0">Todo</button>
      </span>
    </div>
    <div class="chart-box"><div style="position:relative;height:320px"><canvas id="apr-tvl-chart"></canvas></div></div>

    <div class="section-title" id="price-title">Precio y rangos sugeridos
      <span class="chart-tabs" id="band-tabs">
        <button data-b="corto" class="active">Corto</button>
        <button data-b="medio">Medio</button>
        <button data-b="largo">Largo</button>
        <button data-b="all">Todos</button>
      </span>
    </div>
    <div class="chart-box"><div style="position:relative;height:300px"><canvas id="price-chart"></canvas></div><div id="price-pending" class="gt-pending" style="margin-top:8px">Cargando precio histórico (OHLCV)…</div></div>

    <div class="section-title" id="ranges-title">Estrategia de rango para LP concentrada <span class="hint">basada en volatilidad y comportamiento histórico — no es una predicción</span></div>
    <div class="capital-row">
      <label>Capital a aportar (USD) <input type="number" id="cap-input" min="0" step="100" placeholder="ej. 1000" value="${capitalUsd ?? ''}"></label>
      <label>Gas entrar + salir (USD) <input type="number" id="gas-input" min="0" step="any" placeholder="leyendo red…"></label>
      <span class="hint">simulación: resultado frente a guardar los mismos tokens en la wallet</span>
    </div>
    <div class="range-notes" id="gas-source" style="margin-top:0;border-top:none;padding-top:0">Leyendo el precio del gas actual de la red…</div>
    <div class="ranges-grid" id="ranges-grid"><div class="gt-pending">Pendiente del histórico de precio…</div></div>

    <div class="section-title" id="custom-title">Probar un rango a medida <span class="hint">escribe mín y máx y verás cuánto cobrarías con ese rango, antes de abrir la posición · usa el mismo capital que has puesto arriba</span></div>
    <div class="capital-row" id="save-pos-row">
      <label>Mín <input type="number" id="pos-low" step="any" placeholder="precio mínimo"></label>
      <label>Máx <input type="number" id="pos-high" step="any" placeholder="precio máximo"></label>
      <label>Entrada <input type="date" id="pos-date"></label>
      <button id="pos-save" class="copy-btn">Guardar como posición</button>
      <span class="hint" id="pos-save-msg">los precios se prerrellenan con el rango que tengas seleccionado arriba</span>
    </div>
    <div id="custom-sim"></div>

    <div class="section-title">Fiabilidad del APY <span class="hint">¿el rendimiento anunciado es real y se repite? No mide si ganarás dinero</span></div>
    <div id="reliab-box"><div class="gt-pending">Calculando…</div></div>

    <div class="section-title">Señales de inversión</div>
    <div class="signals-list" id="signals-list"><div class="gt-pending">Calculando…</div></div>
  </div>`;

  ov.querySelector('#detail-close').onclick = closeDetail;
  ov.querySelector('#compare-btn').onclick = () => openCompare(p);
  // onclick (no addEventListener) para no acumular handlers entre aperturas
  ov.onclick = e => {
    if (e.target === ov) { closeDetail(); return; }
    onCopyClick(e);
  };

  // estado de datos de esta vista
  const D = { p, gt: preMatch ?? undefined, gtExt: null, chart: null, candles: null, ranges: null, ohlcvMeta: null };

  renderKpis(D);
  renderAddresses(D, ch);
  renderReliability(D);
  renderRiskBox(D);

  // El capital y el gas alimentan DOS sitios: las tres tarjetas de rango y la
  // simulación del rango a medida. Antes solo se repintaban las tarjetas, así que
  // quien escribía el capital veía los dólares arriba y abajo seguía leyendo solo
  // porcentajes, como si el rango a medida ignorase la cifra.
  ov.querySelector('#cap-input').addEventListener('input', e => {
    const v = parseFloat(e.target.value);
    capitalUsd = v > 0 ? v : null;
    if (D.ranges) renderRanges(D);
    D.simulate?.();
  });
  const gasInput = ov.querySelector('#gas-input');
  let gasEdited = false;
  gasInput.addEventListener('input', () => { gasEdited = true; if (D.ranges) renderRanges(D); D.simulate?.(); });
  const gasSrc = ov.querySelector('#gas-source');
  const gasManual = why => {
    gasInput.placeholder = 'introdúcelo';
    gasSrc.innerHTML = `<span class="neg">⚠</span> ${why} Introduce el gas a mano; mientras esté vacío el resultado no lo incluye.`;
  };
  fetchGasUsd(ch?.key).then(g => {
    if (token !== detailToken) return;
    if (!g) { gasManual('No hay lectura automática del gas para esta red.'); return; }
    if (!gasEdited) gasInput.value = g.usd < 0.01 ? g.usd.toPrecision(2) : g.usd.toFixed(2);
    const nativeTxt = `${g.nativeSymbol} $${g.nativePrice.toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
    if (g.fixed) {
      gasSrc.textContent = `Comisión real: ${g.label} × ${nativeTxt} = $${gasInput.value}. El depósito de rent de las cuentas de la posición se recupera al cerrar; no incluye rebalanceos.`;
      if (D.ranges) renderRanges(D);
      D.simulate?.();
      return;
    }
    gasSrc.textContent = `Gas real ahora: ${g.gwei.toPrecision(3)} gwei × ${Math.round(g.units / 1000)}k gas (abrir + cerrar, medido en txs reales) × ${g.nativeSymbol} $${g.nativePrice.toLocaleString('en-US', { maximumFractionDigits: 4 })} = $${gasInput.value}. No incluye stake/unstake en gauge ni rebalanceos; en L2 no incluye la pequeña tarifa de datos en L1.`;
    if (D.ranges) renderRanges(D);
    D.simulate?.();
  }).catch(() => { if (token === detailToken) gasManual('No se pudo leer el gas de la red.'); });

  // tabs de periodo
  let periodDays = 7;
  ov.querySelector('#period-tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ov.querySelectorAll('#period-tabs button').forEach(x => x.classList.toggle('active', x === b));
    periodDays = +b.dataset.d;
    renderPeriodMetrics(D, periodDays);
  });

  // se usa tanto con el histórico de DefiLlama como con el reconstruido de GeckoTerminal
  let aprTabsWired = false;
  D.wireAprTabs = () => {
    if (aprTabsWired) return;
    aprTabsWired = true;
    ov.querySelector('#apr-tabs').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      ov.querySelectorAll('#apr-tabs button').forEach(x => x.classList.toggle('active', x === b));
      renderAprTvlChart(D, +b.dataset.d);
    });
  };
  D.periodDays = () => periodDays;

  // 1) histórico DefiLlama (rápido, sin rate limit). Los pools que vienen de
  // GeckoTerminal no están en DefiLlama: pedirlo solo da un 404 que, al llegar tarde,
  // pisaba la tabla ya reconstruida desde el volumen.
  // los pools de Solana llegan de CoinGecko y solo tienen histórico de APR si
  // DefiLlama los indexa (p.llamaPool); los de GeckoTerminal lo reconstruyen abajo
  const chartId = p.llamaPool || p.pool;
  const hasLlamaChart = !/^(gt|cg):/.test(String(chartId));
  if (p.aprSource === 'gt-fees24h') {
    document.getElementById('period-metrics').innerHTML = '<span class="muted"><span class="spinner"></span>Pool no indexado por DefiLlama: reconstruyendo el APR desde el volumen diario de GeckoTerminal…</span>';
    renderSignals(D);
  } else if (!hasLlamaChart) {
    const msg = 'Este pool no está indexado por DefiLlama, y CoinGecko no publica la comisión de los pools de Solana: <b>no se puede calcular su APR</b>. El precio, los rangos sugeridos y el impermanent loss sí se calculan más abajo, porque solo necesitan el histórico de precio.';
    document.getElementById('period-metrics').innerHTML = `<span class="muted">${msg}</span>`;
    document.querySelector('#apr-tvl-chart').closest('.chart-box').innerHTML = `<div class="gt-pending">${msg}</div>`;
    renderReliability(D);
    renderSignals(D);
  } else fetchPoolChart(chartId).then(data => {
    if (token !== detailToken) return;
    D.chart = data;
    renderPeriodMetrics(D, periodDays);
    renderAprTvlChart(D, 30);
    D.wireAprTabs();
    renderReliability(D); // ya hay histórico: la regularidad entra en la fiabilidad
    renderSignals(D);
  }).catch(() => {
    if (token !== detailToken) return;
    const msg = 'No hay histórico disponible en DefiLlama para este pool.';
    document.getElementById('period-metrics').innerHTML = `<span class="muted">${msg}</span>`;
    document.querySelector('#apr-tvl-chart').closest('.chart-box').innerHTML = `<div class="gt-pending">${msg}</div>`;
    renderSignals(D);
  });

  // 2) GeckoTerminal: match -> detalle extendido + OHLCV
  (async () => {
    try {
      if (D.gt === undefined || D.gt === null) {
        if (!ch?.gt && !ch?.ds) { D.gt = null; }
        else D.gt = await matchAnyPool(p, ch, { priority: true });
      }
      if (token !== detailToken) return;
      renderAddresses(D, ch); renderKpis(D);
      if (!D.gt) {
        document.getElementById('price-pending').textContent = 'No se encontró este pool en GeckoTerminal ni DexScreener: sin precio histórico ni rangos.';
        document.getElementById('ranges-grid').innerHTML = '<div class="gt-pending">Sin datos de precio para calcular rangos.</div>';
        renderSignals(D);
        return;
      }
      // perfil del token (logo, web, redes sociales) vía DexScreener — en paralelo al flujo GT
      if (ch?.ds) {
        dsPair(ch.ds, D.gt.address).then(pair => {
          if (token !== detailToken || !pair) return;
          D.profile = pair.info || null;
          renderProfile(D);
        }).catch(() => {});
      }

      // detalle extendido en GT (fee tier exacto, liquidez bloqueada); si el match vino
      // de DexScreener esto además confirma si el pool existe en GT (necesario para OHLCV)
      let onGt = D.gt.source !== 'dexscreener';
      if (ch?.gt) {
        try {
          const res = await gtPool(ch.gt, D.gt.address, { priority: true });
          if (token !== detailToken) return;
          const at = res.data?.attributes || {};
          D.gtExt = {
            feePct: at.pool_fee_percentage != null ? +at.pool_fee_percentage : null,
            lockedLiqPct: at.locked_liquidity_percentage != null ? +at.locked_liquidity_percentage : null,
          };
          onGt = true;
          renderKpis(D); renderSignals(D);
        } catch (e) {
          if (e.message === 'cancelled') return;
          // si era un pool de GT, sigue valiendo para OHLCV aunque falle el detalle
        }
      }
      if (!onGt) {
        document.getElementById('price-pending').textContent = 'Pool localizado vía DexScreener (sin OHLCV público): no se pueden calcular precio histórico ni rangos.';
        document.getElementById('ranges-grid').innerHTML = '<div class="gt-pending">Sin datos de precio para calcular rangos.</div>';
        renderSignals(D);
        return;
      }

      // OHLCV diario, hasta 180 días, precio base en token quote
      const res = await gtOhlcv(ch.gt, D.gt.address, { days: 180, currency: 'token' }, { priority: true });
      if (token !== detailToken) return;
      const list = res.data?.attributes?.ohlcv_list || [];
      D.ohlcvMeta = res.meta || null;
      D.candles = list.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
        .sort((a, b) => a.t - b.t);
      D.ranges = computeRanges(D.candles);
      // estado del contrato: comisión neta y liquidez activa, para saber cuánto
      // cobraría TU rango en vez del LP medio del pool
      fetchUniV3FeeInfo(ch?.key, D.gt.address).then(st => {
        if (token !== detailToken || !st) return;
        D.feeChain = st;
        D.lpShare = st.layout === 'univ3' ? st.lpShare : 1;
        if (D.ranges) renderRanges(D);
        D.simulate?.(); // el simulador puede haberse pintado antes de llegar esto
        renderKpis(D);
      }).catch(() => {});
      renderPriceChart(D, 'corto');
      ov.querySelector('#band-tabs').addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        ov.querySelectorAll('#band-tabs button').forEach(x => x.classList.toggle('active', x === b));
        renderPriceChart(D, b.dataset.b);
        wireSavePosition(D, ch, b.dataset.b); // el formulario sigue a la banda elegida
      });
      renderRanges(D);
      wireSavePosition(D, ch, 'corto');
      renderSignals(D);

      // Pools que DefiLlama no indexa: se reconstruye el APR orgánico desde el
      // volumen diario. Ojo: hace falta el OHLCV en USD — el de arriba viene en
      // token (quote) porque es el que da el precio para los rangos.
      if (p.aprSource === 'gt-fees24h') {
        const nameFee = D.gtExt?.feePct ?? D.gt?.feePct ?? parseFeeMeta(p.poolMeta);
        const chainFee = await fetchUniV3FeeInfo(ch?.key, D.gt.address).catch(() => null);
        if (token !== detailToken) return;
        D.feeChain = chainFee;
        D.feeNameVsChain = chainFee && nameFee != null && Math.abs(chainFee.feePct - nameFee) > 1e-9
          ? { name: nameFee, chain: chainFee.feePct } : null;
        const feePct = chainFee?.feePct ?? nameFee;
        D.lpShare = chainFee?.layout === 'univ3' ? chainFee.lpShare : 1;
        if (feePct == null) {
          document.getElementById('period-metrics').innerHTML =
            '<span class="muted">Sin la comisión del pool no se puede reconstruir el APR: GeckoTerminal no la publica para este DEX.</span>';
          return;
        }
        const usd = await gtOhlcv(ch.gt, D.gt.address, { days: 180, currency: 'usd' }, { priority: true });
        if (token !== detailToken) return;
        const vc = (usd.data?.attributes?.ohlcv_list || [])
          .map(r => ({ t: r[0], v: r[5] })).sort((a, b) => a.t - b.t);
        D.feeApr = feeAprSeries(vc, feePct, p.tvlUsd, D.lpShare);
        D.feePct = feePct;
        if (!D.feeApr) {
          document.getElementById('period-metrics').innerHTML = '<span class="muted">Sin volumen diario suficiente para reconstruir el APR.</span>';
          return;
        }
        // misma forma que el histórico de DefiLlama, para reutilizar la gráfica
        D.chart = D.feeApr.daily.map(d => ({
          timestamp: new Date(d.t * 1000).toISOString(),
          apy: d.apr, apyBase: d.apr, tvlUsd: null, volumeUsd: d.v,
        }));
        D.chartKind = 'gt-fees';
        renderPeriodMetrics(D, D.periodDays());
        renderAprTvlChart(D, 30);
        D.wireAprTabs();
        renderReliability(D); // la serie reconstruida ya permite medir regularidad
        renderRanges(D); // el rendimiento del rango pasa a usar el APR de 30d
        renderSignals(D);
      }
    } catch (e) {
      if (token !== detailToken || e.message === 'cancelled') return;
      document.getElementById('price-pending').textContent = 'No se pudo cargar el precio histórico (' + e.message + ').';
      document.getElementById('ranges-grid').innerHTML = '<div class="gt-pending">Sin datos de precio para calcular rangos.</div>';
    }
  })();
}

// ---------- portapapeles ----------

// navigator.clipboard falla sin avisar en bastantes sitios: sin https, sin foco en la
// página, o con el permiso denegado. Antes la promesa se rompía en silencio y el botón
// se quedaba igual, así que parecía que la herramienta no copiaba nada. Ahora hay
// respaldo con execCommand y, si tampoco va, se dice y se deja el texto seleccionado
// para copiarlo a mano con Ctrl+C.
async function copiarAlPortapapeles(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch { /* seguimos con el respaldo */ }
  const ta = document.createElement('textarea');
  ta.value = texto;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

function seleccionarTexto(nodo) {
  if (!nodo) return;
  const r = document.createRange();
  r.selectNodeContents(nodo);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function onCopyClick(e) {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const old = btn.textContent;
  copiarAlPortapapeles(btn.dataset.copy).then(ok => {
    btn.textContent = ok ? '✓ Copiado' : '✕ Cópialo con Ctrl+C';
    btn.classList.add(ok ? 'copied' : 'copy-failed');
    if (!ok) {
      // Si el texto está a la vista (las direcciones), se selecciona y basta con
      // Ctrl+C. El enlace no está en pantalla, así que hay que enseñarlo: un prompt
      // es feo, pero deja copiar a mano, y quedarse sin nada no es una opción.
      const code = btn.closest('.addr-row')?.querySelector('code');
      if (code) seleccionarTexto(code);
      else window.prompt('Copia el enlace con Ctrl+C:', btn.dataset.copy);
    }
    setTimeout(() => {
      btn.textContent = old;
      btn.classList.remove('copied', 'copy-failed');
    }, ok ? 1400 : 3500);
  });
}

// ---------- secciones ----------

const isVe33 = p => VE33_PREFIXES.some(pre => String(p.project || '').startsWith(pre));

// Si GeckoTerminal y DefiLlama discrepan en la comisión, se muestran ambas:
// elegir una en silencio ocultaría que la estimación de fees puede estar sesgada.
function feeCell(feeGt, feeLlama) {
  if (feeGt != null && feeLlama != null && Math.abs(feeGt - feeLlama) > 0.005) {
    return `<span class="neg">⚠</span> ${feeGt}% <span class="muted">(GT)</span> · ${feeLlama}% <span class="muted">(Llama)</span>`;
  }
  const fee = feeGt ?? feeLlama;
  return fee != null ? fee + '%' : '—';
}

function renderKpis(D) {
  const { p, gt, gtExt } = D;
  const fees = estFees24h(p);
  const feePct = gtExt?.feePct ?? gt?.feePct ?? parseFeeMeta(p.poolMeta);
  const feesSub = isVe33(p)
    ? 've(3,3): las fees van a votantes, el LP cobra emisiones'
    : (feePct != null ? 'volumen × comisión' : 'estimado por APY base');
  const kpi = (label, value, sub = '') =>
    `<div class="kpi"><div class="k-label">${label}</div><div class="k-value">${value}</div>${sub ? `<div class="k-sub">${sub}</div>` : ''}</div>`;
  document.getElementById('kpi-grid').innerHTML =
    kpi('TVL', fmtUsd(p.tvlUsd)) +
    kpi('APY actual', `<span class="${signClass(p.apy)}">${fmtPct(p.apy)}</span>`,
      p.apyReward ? `${fmtPct(p.apyBase)} fees + ${fmtPct(p.apyReward)} incentivos` : 'rendimiento por fees') +
    kpi('APY medio 30d', fmtPct(p.apyMean30d)) +
    kpi('Volumen 24h', fmtUsd(p.volumeUsd1d ?? gt?.vol24h)) +
    kpi('Volumen 7d', fmtUsd(p.volumeUsd7d)) +
    kpi('Fees 24h', fmtUsd(fees), feesSub) +
    kpi('Comisión', feeCell(gtExt?.feePct ?? gt?.feePct, parseFeeMeta(p.poolMeta))) +
    kpi('Market cap', gt === undefined ? '…' : fmtUsd(gt?.mcap ?? gt?.fdv), gt && gt.mcap == null && gt.fdv != null ? 'FDV (mcap no verificado)' : 'token base') +
    kpi('Creado', gt === undefined ? '…' : fmtDate(gt?.createdAt), gt?.createdAt ? 'hace ' + fmtAge(gt.createdAt) : '');
}

// Desglose de la fiabilidad: cada factor con los puntos que suma o resta, para que
// el número sea auditable y no una caja negra. La regularidad entra en cuanto hay
// histórico (el de DefiLlama, o el reconstruido desde el volumen en los pools GT).
function renderReliability(D) {
  const reg = D.chart ? apyRegularity(D.chart) : undefined;
  const r = computeReliability(D.p, { regularity: reg });
  const sub = document.getElementById('reliab-sub');
  if (sub) sub.innerHTML = `Fiabilidad del APY: <b class="${r.score >= 65 ? 'pos' : r.score < 40 ? 'neg' : ''}">${r.score}/100</b>` +
    (r.partial ? ' <span class="muted">(parcial: sin histórico de APY)</span>' : '');
  const box = document.getElementById('reliab-box');
  if (!box) return;
  box.innerHTML = `<table class="metric-table">
    <tr><th>Factor</th><th>Puntos</th><th>Dato</th></tr>
    <tr><td>Punto de partida</td><td>50</td><td class="muted">base neutra</td></tr>
    ${r.parts.map(x => `<tr><td>${escapeHtml(x.label)}</td><td class="${x.pts > 0 ? 'pos' : 'neg'}">${x.pts > 0 ? '+' : ''}${x.pts}</td><td class="muted">${escapeHtml(x.note || '')}</td></tr>`).join('')}
    <tr><td><b>Total</b></td><td><b>${r.score}</b></td><td class="muted">acotado entre 0 y 100</td></tr>
  </table>
  <div class="range-notes">${r.partial
    ? '<span class="neg">⚠</span> Falta la regularidad por no haber histórico de APY: este valor <b>no es comparable</b> con el de los pools que sí lo tienen.'
    : `Regularidad medida sobre ${reg.n} días: el APY varía ±${Math.round(reg.cv * 100)}% sobre su media de ${fmtPct(reg.mean)}.`}
    <br>Los pesos son criterio propio, no salen de un backtest: por eso tienes el desglose. <b>Esto no mide rentabilidad</b> — no incluye impermanent loss, gas ni tu rango. Para saber si te sale a cuenta, usa el capital en los rangos de abajo.</div>`;
}

// Veredicto de seguridad (lo calcula risk.js y llega pegado al pool). Va arriba del
// todo porque, si el pool es una trampa, el resto del análisis no importa.
export function renderRiskBox(D) {
  const r = D.p.risk;
  const box = document.getElementById('risk-box');
  if (!box || !r) return;
  const icon = { critical: '⛔', high: '⚠', warn: '!', ok: '✓', info: 'ℹ' };
  const shown = r.reasons.filter(x => x.points > 0);
  box.innerHTML = `
    <div class="verdict-big v-${r.verdict.key}">
      <div class="vb-score">${r.score}<span>/100</span></div>
      <div class="vb-text"><b>${escapeHtml(r.verdict.label)}</b>
        <div class="muted">Veredicto de seguridad · ${shown.length} señal(es) · sirve para descartar, no para decidir</div></div>
    </div>
    ${shown.length ? `<div class="reasons">${shown.map(x => `<div class="reason r-${x.level}">
      <span class="r-icon">${icon[x.level]}</span>
      <div><b>${escapeHtml(x.label)}</b> <span class="r-pts">−${x.points}</span>
      <div class="muted">${escapeHtml(x.detail)}</div></div></div>`).join('')}</div>` : ''}`;
}

// Enlace para entrar en el pool en su propio DEX, que es lo que falta entre analizar
// y actuar: hasta ahora había que copiar la dirección y buscarla a mano.
//
// Cada patrón está comprobado abriéndolo con un pool real de ese DEX el 6 dic 2026:
// todos caen en la pantalla de ESE pool (nombre del par y botón de depositar), no en
// la portada. Solo Solana: en EVM cada DEX tiene su esquema y no están verificados,
// así que allí se dejan GeckoTerminal y DexScreener y no se inventa nada.
// Cubre 466 de los 500 pools del universo; el resto (zerofi, manifest, hadron,
// humidifi, byreal, jup-lend-amm, pancakeswap-v3) no tiene enlace porque no lo hemos
// verificado. La clave es el id de DEX de GeckoTerminal, no el nombre del protocolo.
const DEX_DEPOSITO = {
  pumpswap: { label: 'PumpSwap', url: a => `https://swap.pump.fun/deposit?pool=${a}` },
  orca: { label: 'Orca', url: a => `https://www.orca.so/pools/${a}` },
  'raydium-clmm': { label: 'Raydium', url: a => `https://raydium.io/clmm/create-position/?pool_id=${a}` },
  raydium: { label: 'Raydium', url: a => `https://raydium.io/liquidity/increase/?mode=add&pool_id=${a}` },
  meteora: { label: 'Meteora', url: a => `https://app.meteora.ag/dlmm/${a}` },
  'meteora-damm-v2': { label: 'Meteora', url: a => `https://app.meteora.ag/dammv2/${a}` },
};

function renderAddresses(D, ch) {
  const { p, gt } = D;
  const el = document.getElementById('addr-list');
  const rows = [];
  const row = (label, addr) => addr ? `
    <div class="addr-row">
      <span class="a-label">${escapeHtml(label)}</span>
      <code>${escapeHtml(addr)}</code>
      <button class="copy-btn" data-copy="${escapeHtml(addr)}">Copiar</button>
    </div>` : '';
  if (gt) {
    const dep = p.chain === 'Solana' ? DEX_DEPOSITO[gt.dexId] : null;
    if (dep) {
      // Se enseña el dominio al lado del botón: en un sitio donde vas a conectar la
      // cartera, el usuario tiene que poder comprobar a dónde va ANTES de pulsar.
      const depUrl = dep.url(encodeURIComponent(gt.address));
      const depHost = new URL(depUrl).hostname;
      rows.push(`
      <div class="addr-row">
        <span class="a-label">Entrar</span>
        <span class="ext-links"><a class="dex-deposit" href="${escapeHtml(depUrl)}"
          target="_blank" rel="noopener"
          title="Abre este pool concreto en ${escapeHtml(dep.label)}, listo para depositar. Conectas tu cartera allí: aquí no se firma nada.">Abrir en ${escapeHtml(dep.label)} ↗</a><span class="dex-host">${escapeHtml(depHost)}</span></span>
      </div>`);
    }
    // El enlace a esta ficha no se pinta: ya está en la barra de direcciones, y quien
    // está mirando el pool no necesita que se lo repitan. Sirve para pasárselo a otro.
    rows.push(row('Pool', gt.address));
    if (gt.baseToken) rows.push(row(`Token ${escapeHtml(gt.baseToken.symbol)}`, gt.baseToken.address));
    if (gt.quoteToken) rows.push(row(`Token ${escapeHtml(gt.quoteToken.symbol)}`, gt.quoteToken.address));
    const links = [];
    if (gt.source !== 'dexscreener' && ch?.gt) {
      links.push(`<a href="https://www.geckoterminal.com/${encodeURIComponent(ch.gt)}/pools/${encodeURIComponent(gt.address)}" target="_blank" rel="noopener">GeckoTerminal ↗</a>`);
    }
    if (p.chain === 'Solana') {
      links.push(`<a href="https://solscan.io/account/${encodeURIComponent(gt.address)}" target="_blank" rel="noopener">Solscan ↗</a>`);
    }
    if (gt.url) links.push(`<a href="${escapeHtml(gt.url)}" target="_blank" rel="noopener">DexScreener ↗</a>`);
    else if (ch?.ds) links.push(`<a href="https://dexscreener.com/${encodeURIComponent(ch.ds)}/${encodeURIComponent(gt.address)}" target="_blank" rel="noopener">DexScreener ↗</a>`);
    if (links.length) rows.push(`<div class="addr-row"><span class="a-label">Ver en</span><span class="ext-links">${links.join(' · ')}</span></div>`);
  } else if (gt === null) {
    const syms = (p.symbol || '').split('-');
    (p.underlyingTokens || []).forEach((a, i) => rows.push(row(`Token ${syms[i] || i + 1}`, a)));
    rows.push('<div class="gt-pending">Dirección del pool no localizada en GeckoTerminal.</div>');
  } else {
    rows.push('<div class="gt-pending">Buscando pool en GeckoTerminal…</div>');
  }
  el.innerHTML = rows.join('') || '<div class="gt-pending">Sin direcciones disponibles.</div>';
}

// Perfil del token de DexScreener: logo junto al título + enlaces del proyecto
function renderProfile(D) {
  const info = D.profile;
  if (!info) return;
  if (info.imageUrl && !document.querySelector('.detail-title .token-logo')) {
    const img = document.createElement('img');
    img.src = info.imageUrl;
    img.className = 'token-logo';
    img.alt = '';
    document.querySelector('.detail-title')?.prepend(img);
  }
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  const links = [];
  (info.websites || []).forEach(w => { if (w.url) links.push({ label: w.label || 'Website', url: w.url }); });
  (info.socials || []).forEach(s => { if (s.url) links.push({ label: s.type || s.platform || 'Social', url: s.url }); });
  if (!links.length) return;
  document.getElementById('profile-row')?.remove();
  const div = document.createElement('div');
  div.className = 'addr-row';
  div.id = 'profile-row';
  div.innerHTML = `<span class="a-label">Proyecto</span><span class="ext-links">` +
    links.map(l => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(cap(l.label))} ↗</a>`).join(' · ') +
    '</span>';
  document.getElementById('addr-list')?.appendChild(div);
}

// métricas del periodo a partir del histórico diario de DefiLlama
function periodStats(chartData, days) {
  if (!chartData?.length) return null;
  const cutoff = Date.now() - days * 86400e3;
  const win = chartData.filter(d => new Date(d.timestamp).getTime() >= cutoff);
  if (win.length < 1) return null;
  const first = win[0], last = win[win.length - 1];
  const apys = win.map(d => d.apy).filter(v => v != null);
  const mean = apys.length ? apys.reduce((a, b) => a + b, 0) / apys.length : null;
  let fees = 0, feesOk = false;
  win.forEach(d => {
    if (d.tvlUsd != null && d.apyBase != null) { fees += d.tvlUsd * d.apyBase / 36500; feesOk = true; }
  });
  return {
    tvlDelta: first.tvlUsd ? (last.tvlUsd / first.tvlUsd - 1) * 100 : null,
    tvlNow: last.tvlUsd,
    apyNow: last.apy,
    apyMean: mean,
    apyMin: apys.length ? Math.min(...apys) : null,
    apyMax: apys.length ? Math.max(...apys) : null,
    fees: feesOk ? fees : null,
    points: win.length,
  };
}

// Tabla de periodo para pools reconstruidos desde el volumen de GeckoTerminal.
// Se muestran los tres horizontes a la vez porque la comparación 24h / 7d / 30d es
// justamente la señal: un APR de 24h muy por encima del de 30d es un pico puntual.
function renderGtPeriodMetrics(D) {
  const el = document.getElementById('period-metrics');
  const f = D.feeApr;
  // la tabla ya muestra las cuatro ventanas juntas (comparar 24h/7d/30d es la señal),
  // así que los tabs de periodo no tendrían nada que cambiar: se ocultan
  const tabs = document.getElementById('period-tabs');
  if (tabs) tabs.style.display = 'none';
  // las fees mostradas son las que cobra el LP: ya descontado el protocol fee
  const lpFee = D.feePct * (D.lpShare ?? 1);
  const row = (label, w) => w
    ? `<tr><td>${label}</td><td>${fmtPct(w.apr)}</td><td>${fmtUsd(w.volAvg)}</td><td>${fmtUsd(w.volAvg * lpFee / 100)}</td></tr>`
    : `<tr><td>${label}</td><td colspan="3" class="muted">sin datos suficientes</td></tr>`;
  el.innerHTML = `<table class="metric-table">
    <tr><th>Ventana</th><th>APR por fees</th><th>Volumen medio/día</th><th>Fees para el LP/día</th></tr>
    ${row('Último día completo', f.d1)}
    ${row('7 días', f.d7)}
    ${row('30 días', f.d30)}
    ${row('90 días', f.d90)}
  </table>
  <div class="range-notes">
    ${D.lpShare < 1
      ? `Comisión bruta del swap ${D.feePct}%, pero el contrato tiene <b>protocol fee activado</b> (leído de slot0 en la cadena: el protocolo se queda ~${Math.round((1 - D.lpShare) * 100)}%), así que al LP le llega ${(D.feePct * D.lpShare).toFixed(4)}%. Ese es el porcentaje usado arriba.`
      : `APR = volumen × comisión ${D.feePct}% × 365 / TVL.${D.feeChain?.layout === 'univ3' ? ' Sin protocol fee activado (verificado en la cadena).' : ' <b>No se ha podido verificar en la cadena si hay protocol fee</b>: si lo hubiera, el APR real del LP sería menor.'}`}
    ${D.feeNameVsChain ? `<br><span class="neg">⚠</span> El contrato declara una comisión de ${D.feeNameVsChain.chain}% y GeckoTerminal la llama ${D.feeNameVsChain.name}%. Se usa la de la cadena.` : ''}
    <br>El volumen es real día a día, pero <b>GeckoTerminal no publica el histórico de TVL</b>: se divide por el TVL actual (${fmtUsd(D.p.tvlUsd)}), así que si el pool ha crecido o encogido mucho, los APR de los días lejanos quedan sesgados.
    <br>Es el APR medio de <b>toda</b> la liquidez del pool, incluida la que está fuera de rango y no cobra nada: tu posición cobrará más o menos según lo estrecho que sea tu rango. No incluye incentivos ni descuenta el impermanent loss (lo tienes más abajo, en los rangos).
  </div>`;
}

function renderPeriodMetrics(D, days) {
  const el = document.getElementById('period-metrics');
  if (D.chartKind === 'gt-fees') { renderGtPeriodMetrics(D); return; }
  if (!D.chart) return;
  const s = periodStats(D.chart, days);
  if (!s) { el.innerHTML = '<span class="muted">Histórico insuficiente para este periodo.</span>'; return; }
  const { p } = D;
  const feePct = D.gtExt?.feePct ?? D.gt?.feePct ?? parseFeeMeta(p.poolMeta);
  let vol = null, volNote = '';
  if (days === 1) vol = p.volumeUsd1d;
  else if (days === 7) vol = p.volumeUsd7d;
  else if (feePct && s.fees != null) { vol = s.fees / (feePct / 100); volNote = ' ≈'; }
  el.innerHTML = `<table class="metric-table">
    <tr><th>Métrica</th><th>Valor</th></tr>
    <tr><td>Δ TVL</td><td class="${signClass(s.tvlDelta)}">${fmtPct(s.tvlDelta, { sign: true })}</td></tr>
    <tr><td>APY actual</td><td>${fmtPct(s.apyNow)}</td></tr>
    <tr><td>APY medio del periodo</td><td>${fmtPct(s.apyMean)}</td></tr>
    <tr><td>APY mín – máx</td><td>${fmtPct(s.apyMin)} – ${fmtPct(s.apyMax)}</td></tr>
    <tr><td>Volumen${volNote}</td><td>${fmtUsd(vol)}</td></tr>
    <tr><td>Fees generadas (est.)</td><td>${fmtUsd(s.fees)}</td></tr>
    <tr><td>Fees / TVL (anualizado)</td><td>${s.fees != null && s.tvlNow ? fmtPct(s.fees / days * 365 / s.tvlNow * 100) : '—'}</td></tr>
  </table>`;
}

// ---------- gráficas ----------

const gridColor = 'rgba(139,148,158,.12)';
const tickColor = '#8b949e';

function renderAprTvlChart(D, days) {
  const data = D.chart || [];
  const cutoff = days > 0 ? Date.now() - days * 86400e3 : 0;
  const win = data.filter(d => new Date(d.timestamp).getTime() >= cutoff);
  // etiquetas dd/mm/aa
  const labels = win.map(d => {
    const s = d.timestamp;
    return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
  });
  // media móvil 7d del APR total (suaviza el dato diario anualizado, muy ruidoso)
  const apys = win.map(d => d.apy);
  const ma7 = apys.map((v, i) => {
    const w = apys.slice(Math.max(0, i - 6), i + 1).filter(x => x != null);
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : null;
  });
  const hasBase = win.some(d => d.apyBase != null && d.apyBase !== d.apy);
  const isGt = D.chartKind === 'gt-fees';
  const barLabel = isGt ? 'Volumen' : 'TVL';
  const lineLabel = isGt ? 'APR fees (est.)' : 'APR';

  const ctx = document.getElementById('apr-tvl-chart');
  const title = ctx.closest('.chart-box')?.previousElementSibling;
  if (title?.classList.contains('section-title')) {
    title.childNodes[0].textContent = isGt
      ? 'APR por fees reconstruido (línea) + volumen diario (barras) '
      : 'APR histórico (línea) + TVL (barras) ';
  }
  activeCharts = activeCharts.filter(c => { if (c.canvas === ctx) { c.destroy(); return false; } return true; });
  const chart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line', label: lineLabel, data: apys, yAxisID: 'yApy',
          borderColor: '#2fe6a8', backgroundColor: '#2fe6a8', tension: .4, pointRadius: 0, borderWidth: 2.5,
        },
        // APR orgánico (solo fees): si diverge de la línea total, el resto son
        // incentivos — clave para ver si el rendimiento real decae bajo las emisiones
        ...(hasBase ? [{
          type: 'line', label: 'APR fees (base)', data: win.map(d => d.apyBase), yAxisID: 'yApy',
          borderColor: '#d29922', backgroundColor: '#d29922', tension: .4, pointRadius: 0,
          borderWidth: 1.5, borderDash: [6, 4],
        }] : []),
        {
          type: 'line', label: 'APR media 7d', data: ma7, yAxisID: 'yApy', hidden: true,
          borderColor: '#e6edf3', backgroundColor: '#e6edf3', tension: .4, pointRadius: 0, borderWidth: 1.2,
        },
        {
          // sin histórico de TVL en GeckoTerminal, las barras muestran el volumen
          // diario, que es el dato real del que sale el APR reconstruido
          type: 'bar', label: barLabel, data: win.map(d => isGt ? d.volumeUsd : d.tvlUsd), yAxisID: 'yTvl',
          backgroundColor: 'rgba(96,114,232,.25)', borderColor: 'rgba(143,160,255,.7)',
          borderWidth: 1, borderRadius: 6, barPercentage: .72,
        },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'center', labels: { color: tickColor, boxWidth: 14, boxHeight: 10 } },
        tooltip: {
          callbacks: {
            label: c => c.dataset.yAxisID === 'yTvl'
              ? ' ' + c.dataset.label + ': ' + fmtUsd(c.parsed.y)
              : ' ' + c.dataset.label + ': ' + fmtPct(c.parsed.y),
          },
        },
      },
      scales: {
        x: { ticks: { color: tickColor, maxTicksLimit: 12, maxRotation: 45, minRotation: 45 }, grid: { display: false } },
        yApy: {
          position: 'left', beginAtZero: true,
          ticks: { color: '#2fe6a8', callback: v => v + '%' },
          grid: { color: gridColor },
        },
        yTvl: {
          position: 'right', beginAtZero: true,
          ticks: { color: '#9aa7e8', callback: v => '$' + Math.round(v).toLocaleString('en-US') },
          grid: { display: false },
        },
      },
    },
  });
  activeCharts.push(chart);
}

const RANGE_COLORS = {
  corto: { fill: 'rgba(78,161,255,.14)', line: 'rgba(78,161,255,.8)' },
  medio: { fill: 'rgba(210,153,34,.13)', line: 'rgba(210,153,34,.8)' },
  largo: { fill: 'rgba(63,185,80,.12)', line: 'rgba(63,185,80,.8)' },
};

const bandPlugin = {
  id: 'rangeBands',
  beforeDatasetsDraw(chart, args, opts) {
    const { ctx, chartArea, scales } = chart;
    if (!opts?.bands?.length || !chartArea) return;
    ctx.save();
    opts.bands.forEach(b => {
      const yHi = scales.y.getPixelForValue(b.high);
      const yLo = scales.y.getPixelForValue(b.low);
      ctx.fillStyle = b.fill;
      ctx.fillRect(chartArea.left, yHi, chartArea.right - chartArea.left, yLo - yHi);
      ctx.strokeStyle = b.line;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, yHi); ctx.lineTo(chartArea.right, yHi);
      ctx.moveTo(chartArea.left, yLo); ctx.lineTo(chartArea.right, yLo);
      ctx.stroke();
    });
    ctx.restore();
  },
};

// Prerrellena el formulario con la banda que se esté viendo y engancha el guardado.
function wireSavePosition(D, ch, bandKey) {
  const low = document.getElementById('pos-low'), high = document.getElementById('pos-high');
  const date = document.getElementById('pos-date'), btn = document.getElementById('pos-save');
  const msg = document.getElementById('pos-save-msg');
  if (!low || !btn) return;
  const band = (D.ranges || []).find(r => r.key === bandKey) || (D.ranges || [])[0];
  if (band && !low.dataset.touched) { low.value = band.low.toPrecision(8); high.value = band.high.toPrecision(8); }
  if (!date.value) date.value = new Date().toISOString().slice(0, 10);
  [low, high].forEach(el => el.addEventListener('input', () => { el.dataset.touched = '1'; simulate(); }));
  D.simulate = simulate;
  simulate();

  // Simulación del rango escrito a mano: es donde se ve el intercambio real entre
  // concentrar (cobrar más por dólar) y salirse de rango (dejar de cobrar).
  function simulate() {
    const el = document.getElementById('custom-sim');
    if (!el) return;
    // En un DEX de rango completo no hay rango que simular: renderFullRange ya ha
    // dejado ahí la explicación y no se debe pisar con una simulación que no aplica.
    if (FULL_RANGE_DEX.has(D.p.project)) return;
    const lo = parseFloat(low.value), hi = parseFloat(high.value);
    const last = D.candles?.[D.candles.length - 1]?.c;
    if (!(lo > 0) || !(hi > lo) || !last) { el.innerHTML = ''; return; }

    const conc = D.concentrationFor ? D.concentrationFor(lo, hi) : null;
    const mult = conc?.reliable ? conc.multiplier : 1;
    const bt = backtestBand(D.candles, lo / last, hi / last, 30);
    const yAnnual = D.yieldAnnual ?? null;
    const cap = parseFloat(document.getElementById('cap-input')?.value);
    const gas = parseFloat(document.getElementById('gas-input')?.value) || 0;

    const feeEst = yAnnual != null && bt ? yAnnual * (30 / 365) * (bt.timeInPct / 100) * mult : null;
    const net = feeEst != null && bt ? feeEst + bt.ilMed : null;
    const netBad = feeEst != null && bt ? feeEst + bt.ilP10 : null;
    const w = ((hi / lo) ** 0.5 - 1) * 100; // semiancho respecto al centro geométrico

    el.innerHTML = `<div class="capital-box" style="margin-bottom:14px">
      Rango de <b>${fmtPrice(lo)}</b> a <b>${fmtPrice(hi)}</b> · ancho ±${w.toFixed(1)}% ·
      precio ahora ${fmtPrice(last)} ${lo <= last && last <= hi ? '' : '<span class="neg">(fuera de tu rango)</span>'}<br>
      ${conc ? (conc.reliable
        ? `Compiten contigo <b>${fmtUsd(conc.bandUsd)}</b> de los ${fmtUsd(D.p.tvlUsd)} del pool ⇒ cobrarías <b class="${conc.multiplier > 1.2 ? 'pos' : ''}">${conc.multiplier.toFixed(1)}×</b> el APR medio`
        : `Tu rango abarca casi toda la liquidez del pool ⇒ <b>≈1×</b> el APR medio`) : '<span class="muted">Sin liquidez activa legible en este contrato: no se puede estimar la concentración.</span>'}<br>
      ${bt ? `A 30 días, históricamente: <b>${bt.timeInPct.toFixed(0)}%</b> del tiempo dentro de rango ·
        IL mediano <span class="${signClass(bt.ilMed)}">${fmtPct(bt.ilMed, { sign: true, decimals: 1 })}</span>` : '<span class="muted">Histórico insuficiente para simular 30 días.</span>'}
      ${feeEst != null ? `<br>Rendimiento 30d estimado: <b>${fmtPct(feeEst, { decimals: 1 })}</b> ·
        Neto típico <b class="${signClass(net)}">${fmtPct(net, { sign: true, decimals: 1 })}</b> ·
        caso malo <span class="neg">${fmtPct(netBad, { sign: true, decimals: 1 })}</span>` : ''}
      ${cap > 0 && net != null ? `<br>Con ${fmtUsd(cap)}: <b class="${signClass(cap * net / 100 - gas)}">${cap * net / 100 - gas >= 0 ? '+' : '−'}$${Math.abs(cap * net / 100 - gas).toFixed(2)}</b> en 30 días frente a no hacer nada
        <span class="muted">(caso malo ${cap * netBad / 100 - gas >= 0 ? '+' : '−'}$${Math.abs(cap * netBad / 100 - gas).toFixed(2)})</span>` : ''}
      ${feeEst == null && bt && bt.timeInPct ? `<br><b>Sin APR para este pool.</b> Lo que sí se sabe: este rango costaría
        <b class="neg">${fmtPct(bt.ilMed, { sign: true, decimals: 1 })}</b> de IL en 30 días${cap > 0 ? ` (${(cap * bt.ilMed / 100).toFixed(2)} $ sobre ${fmtUsd(cap)})` : ''},
        así que necesitaría rendir <b class="pos">${fmtPct(-bt.ilMed / ((30 / 365) * (bt.timeInPct / 100) * mult), { decimals: 1 })} anual</b> solo para empatar.` : ''}
    </div>`;
  }
  btn.onclick = () => {
    const lo = parseFloat(low.value), hi = parseFloat(high.value);
    const cap = parseFloat(document.getElementById('cap-input')?.value);
    const gas = parseFloat(document.getElementById('gas-input')?.value);
    if (!(lo > 0) || !(hi > lo)) { msg.innerHTML = '<span class="neg">Revisa el rango: el máximo debe ser mayor que el mínimo.</span>'; return; }
    if (!(cap > 0)) { msg.innerHTML = '<span class="neg">Escribe arriba el capital que has aportado.</span>'; return; }
    const entry = new Date(date.value + 'T12:00:00Z');
    const atEntry = (D.candles || []).filter(c => c.t * 1000 <= entry.getTime()).pop() || (D.candles || [])[0];
    if (!atEntry) { msg.innerHTML = '<span class="neg">Sin precio histórico para esa fecha.</span>'; return; }
    addPosition({
      poolId: String(D.p.pool).startsWith('gt:') ? null : D.p.pool,
      chainKey: ch?.key, address: D.gt?.address,
      symbol: D.p.symbol, label: [ch?.label, prettyProject(D.p.project), D.p.poolMeta].filter(Boolean).join(' · '),
      aprSource: D.p.aprSource || null, feePct: D.feePct ?? null, tvlUsd: D.p.tvlUsd,
      low: lo, high: hi, capitalUsd: cap, gasUsd: gas > 0 ? gas : 0,
      entryDate: entry.toISOString(), entryPrice: atEntry.c,
    });
    msg.innerHTML = `<span class="pos">✓ Guardada</span> — precio de entrada tomado del cierre del ${fmtDate(entry)}: ${fmtPrice(atEntry.c)}. Míralas en «Posiciones», arriba a la derecha.`;
  };
}

function renderPriceChart(D, bandKey) {
  const candles = D.candles || [];
  if (!candles.length) {
    document.getElementById('price-pending').textContent = 'Este pool no tiene OHLCV en GeckoTerminal.';
    return;
  }
  document.getElementById('price-pending').style.display = 'none';
  const base = D.ohlcvMeta?.base?.symbol || D.gt?.baseToken?.symbol || 'base';
  const quote = D.ohlcvMeta?.quote?.symbol || D.gt?.quoteToken?.symbol || 'quote';
  document.querySelector('#price-title').childNodes[0].textContent = `Precio (1 ${base} en ${quote}) y rangos sugeridos `;

  const bands = (D.ranges || [])
    .filter(r => bandKey === 'all' || r.key === bandKey)
    .map(r => ({ low: r.low, high: r.high, ...RANGE_COLORS[r.key] }));

  // rango del eje Y: precios y bandas juntos, con un 4% de aire
  const prices = candles.map(c => c.c).filter(v => v > 0);
  let yMin = Math.min(...prices), yMax = Math.max(...prices);
  bands.forEach(b => { yMin = Math.min(yMin, b.low); yMax = Math.max(yMax, b.high); });
  const pad = (yMax - yMin) * 0.04 || yMax * 0.04;
  yMin = Math.max(0, yMin - pad); yMax += pad;

  const ctx = document.getElementById('price-chart');
  activeCharts = activeCharts.filter(c => { if (c.canvas === ctx) { c.destroy(); return false; } return true; });
  const chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: candles.map(c => new Date(c.t * 1000).toISOString().slice(0, 10)),
      datasets: [{
        label: `1 ${base} = X ${quote}`,
        data: candles.map(c => c.c),
        borderColor: '#e6edf3', borderWidth: 1.6, pointRadius: 0, tension: .2,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: tickColor, boxWidth: 12 } },
        rangeBands: { bands },
        tooltip: { callbacks: { label: c => ' ' + fmtPrice(c.parsed.y) + ' ' + quote } },
      },
      scales: {
        x: { ticks: { color: tickColor, maxTicksLimit: 10 }, grid: { display: false } },
        // El eje debe abarcar también las bandas: si se escala solo a los precios,
        // el límite superior del rango queda fuera del gráfico y parece que el rango
        // solo tiene una cara.
        y: { min: yMin, max: yMax, ticks: { color: tickColor, callback: v => fmtPrice(v) }, grid: { color: gridColor } },
      },
    },
    plugins: [bandPlugin],
  });
  activeCharts.push(chart);
}

// Pools sin rango (PumpSwap, Raydium v4): una tarjeta por horizonte, con el IL
// clásico de v2 y el rendimiento SIN recortar, porque la posición nunca se sale.
// Que este DEX no tiene rangos no depende de que haya histórico de precio: se sabe por
// el contrato. Así que el título y el aviso se ponen siempre, incluso cuando no hay
// datos suficientes para estimar el IL, o un pool recién creado seguiría diciendo
// «estrategia de rango para LP concentrada», que es justo lo contrario de lo que es.
function marcarSinRango(D) {
  const titulo = document.getElementById('ranges-title');
  if (titulo) {
    titulo.innerHTML = `Qué esperar de esta posición <span class="hint">este DEX es de producto constante: tu liquidez cubre todos los precios y <b>no se elige rango</b></span>`;
  }
  // El simulador de rango a medida no aplica: aquí no hay rango que simular.
  const ct = document.getElementById('custom-title');
  const cr = document.getElementById('save-pos-row');
  const cs = document.getElementById('custom-sim');
  if (ct) ct.style.display = 'none';
  if (cr) cr.style.display = 'none';
  if (cs) {
    cs.innerHTML = `<div class="range-notes">En ${prettyProject(D.p.project)} la posición es siempre de rango completo,
      así que no hay rango que probar ni tiempo fuera de rango que calcular. Si quieres concentrar liquidez en este par,
      mira si existe en un DEX que lo permita (Orca, Raydium CLMM o Meteora) con el botón «Comparar este par».</div>`;
  }
}

function renderFullRange(D, el, { yieldAnnual, yieldLabel, gas, gasKnown }) {
  marcarSinRango(D);

  const f = v => Math.abs(v) >= 1000 ? fmtUsd(Math.abs(v))
    : Math.abs(v) > 0 && Math.abs(v) < 0.01 ? '$' + Math.abs(v).toPrecision(2) : '$' + Math.abs(v).toFixed(2);

  const cards = (D.ranges || []).map(r => {
    const bt = backtestFullRange(D.candles || [], r.days);
    if (!bt) return '';
    // sin recorte por tiempo en rango ni multiplicador de concentración
    const feeEst = yieldAnnual != null ? yieldAnnual * (r.days / 365) : null;
    const net = feeEst != null ? feeEst + bt.ilMed : null;
    const netBad = feeEst != null ? feeEst + bt.ilP10 : null;

    let capHtml = '';
    if (capitalUsd && net != null) {
      const typ = capitalUsd * net / 100 - gas, bad = capitalUsd * netBad / 100 - gas;
      const cell = v => `<b class="${signClass(v)}">${v >= 0 ? '+' : '−'}${f(v)}</b>`;
      capHtml = `<div class="capital-box">
        Con ${f(capitalUsd)} en ${r.days} días, frente a guardar los tokens:<br>
        Caso típico: ${cell(typ)} · Caso malo: ${cell(bad)}<br>
        <span class="muted">comisiones +${f(capitalUsd * feeEst / 100)} · IL típico −${f(capitalUsd * Math.abs(bt.ilMed) / 100)} · ${
          gasKnown ? 'gas −' + f(gas) : '<span class="neg">gas no incluido</span>'}</span>
      </div>`;
    } else if (capitalUsd && feeEst == null) {
      const breakeven = -bt.ilMed / (r.days / 365);
      capHtml = `<div class="capital-box">
        Con ${f(capitalUsd)} en ${r.days} días. <span class="neg">No hay APR para este pool</span>, pero sí su coste:<br>
        Impermanent loss típico: <b class="neg">−${f(capitalUsd * Math.abs(bt.ilMed) / 100)}</b><br>
        <b>Tendría que rendir al menos <span class="pos">${fmtPct(breakeven, { decimals: 1 })} anual</span></b> para empatar.
      </div>`;
    }

    return `
    <div class="range-card" style="border-top:3px solid ${RANGE_COLORS[r.key].line}">
      <h4>${r.days} días</h4>
      <div class="r-sub">${r.sub} · posición de rango completo</div>
      <div class="r-line"><span>Rango</span><b>todos los precios</b></div>
      <div class="r-line"><span>Tiempo cobrando</span><b class="pos">100%</b></div>
      <div class="r-notes">
        IL vs HODL al cierre del horizonte (histórico): mediana
        <span class="${signClass(bt.ilMed)}">${fmtPct(bt.ilMed, { sign: true, decimals: 1 })}</span> ·
        peor decil <span class="neg">${fmtPct(bt.ilP10, { sign: true, decimals: 1 })}</span><br>
        <span class="muted">(${bt.windows} ventanas solapadas de ${r.days}d — orientativo, no son muestras independientes.
        Fórmula de producto constante 2√r/(1+r)−1, no la de rango concentrado)</span>
        ${feeEst != null ? `<br>Rendimiento <b>en ${r.days} días</b>: ${fmtPct(feeEst, { decimals: 1 })} =
          ${fmtPct(yieldAnnual, { decimals: 1 })} anual × ${r.days}/365 <span class="muted">(${yieldLabel}; sin recorte: nunca estás fuera de rango)</span>
          <br>Neto <b>en ${r.days} días</b>: <b class="${signClass(net)}">${fmtPct(net, { sign: true, decimals: 1 })}</b>` : ''}
      </div>
      ${capHtml}
    </div>`;
  }).join('');

  el.innerHTML = cards || '<div class="gt-pending">Histórico de precio insuficiente para estimar el impermanent loss.</div>';
}

function renderRanges(D) {
  const el = document.getElementById('ranges-grid');
  if (!D.ranges) {
    if (FULL_RANGE_DEX.has(D.p.project)) {
      marcarSinRango(D);
      el.innerHTML = '<div class="gt-pending">Histórico de precio insuficiente para estimar el impermanent loss (mínimo ~15 días).</div>';
      return;
    }
    el.innerHTML = '<div class="gt-pending">Histórico de precio insuficiente para calcular rangos (mínimo ~15 días).</div>';
    return;
  }
  const quote = D.ohlcvMeta?.quote?.symbol || D.gt?.quoteToken?.symbol || '';
  const base = D.ohlcvMeta?.base?.symbol || D.gt?.baseToken?.symbol || '';
  const { p } = D;
  // rendimiento anual de referencia: APY medio 30d (total: en CL con gauge, tanto
  // fees como emisiones solo se cobran con la posición en rango)
  // con histórico reconstruido se usa la media de 30 días, mucho menos ruidosa que 24h
  const gtW = D.feeApr ? (D.feeApr.d30 || D.feeApr.d7 || D.feeApr.d1) : null;
  const yieldAnnual = gtW ? gtW.apr : (p.apyMean30d ?? p.apy ?? null);
  const yieldLabel = gtW ? `APR medio de fees ${gtW.days}d`
    : p.apyMean30d != null ? 'APY medio 30d'
    : p.aprSource === 'gt-fees24h' ? 'APR de fees 24h (muy volátil)' : 'APY actual';
  D.yieldAnnual = yieldAnnual;
  // Pasa un rango en precio "1 base = X quote" a las unidades crudas del contrato
  // (token1 por token0) y devuelve la concentración. Ojo al orden: GT numera base y
  // quote por su cuenta, que no tiene por qué coincidir con token0/token1.
  const concentrationFor = (lowHuman, highHuman) => {
    const st = D.feeChain;
    if (!st?.L || !D.gt?.baseToken || !D.gt?.quoteToken) return null;
    const t1 = String(st.token1).toLowerCase();
    const baseIsT0 = String(D.gt.baseToken.address).toLowerCase() !== t1;
    const t1Usd = baseIsT0 ? D.gt.quotePriceUsd : D.gt.basePriceUsd;
    if (!(t1Usd > 0)) return null;
    const k = 10 ** (st.dec1 - st.dec0);
    // si el base del gráfico es token1, el precio va invertido y los límites se cruzan
    const lo = baseIsT0 ? lowHuman * k : (1 / highHuman) * k;
    const hi = baseIsT0 ? highHuman * k : (1 / lowHuman) * k;
    return rangeConcentration(st, D.p.tvlUsd, t1Usd, lo, hi);
  };
  D.concentrationFor = concentrationFor; // lo usa el simulador de rango a medida

  const gasRaw = parseFloat(document.getElementById('gas-input')?.value);
  const gasKnown = gasRaw >= 0;
  const gas = gasKnown ? gasRaw : 0;

  // En un AMM de producto constante no se elige rango: la liquidez cubre toda la
  // curva. Ofrecer tres bandas ahí sería ofrecer una decisión que no existe, y
  // además recortaba el rendimiento por un tiempo en rango que siempre es del 100%.
  if (FULL_RANGE_DEX.has(D.p.project)) {
    renderFullRange(D, el, { yieldAnnual, yieldLabel, gas, gasKnown });
    return;
  }

  el.innerHTML = D.ranges.map(r => {
    const conc = concentrationFor(r.low, r.high);
    const mult = conc?.reliable ? conc.multiplier : 1;
    const feeEst = yieldAnnual != null && r.timeInPct != null
      ? yieldAnnual * (r.days / 365) * (r.timeInPct / 100) * mult : null;
    const net = feeEst != null && r.ilMed != null ? feeEst + r.ilMed : null;
    const netBad = feeEst != null && r.ilP10 != null ? feeEst + r.ilP10 : null;
    let capHtml = '';
    // Sin APR no se puede estimar lo que cobrarías, pero el IL sí se calcula, y de
    // ahí sale el dato que de verdad decide: cuánto tendría que rendir el pool para
    // que merezca la pena. Es el listón que tiene que superar, no una promesa.
    if (capitalUsd && feeEst == null && r.ilMed != null && r.timeInPct) {
      const f = v => Math.abs(v) >= 1000 ? fmtUsd(Math.abs(v))
        : Math.abs(v) > 0 && Math.abs(v) < 0.01 ? '$' + Math.abs(v).toPrecision(2) : '$' + Math.abs(v).toFixed(2);
      const ilUsd = capitalUsd * r.ilMed / 100;
      const ilBadUsd = capitalUsd * (r.ilP10 ?? r.ilMed) / 100;
      const breakeven = -r.ilMed / ((r.days / 365) * (r.timeInPct / 100) * mult);
      const costeTotal = Math.abs(ilUsd) + gas;
      capHtml = `<div class="capital-box">
        Con ${f(capitalUsd)} en ${r.days} días. <span class="neg">No hay APR para este pool</span>, así que no se puede
        estimar lo que cobrarías — pero sí lo que te costaría:<br>
        Impermanent loss típico: <b class="neg">−${f(ilUsd)}</b> · caso malo <span class="neg">−${f(ilBadUsd)}</span>
        ${gasKnown ? `· gas −${f(gas)}` : ''}<br>
        <b>Para no perder frente a guardar los tokens, este pool tendría que rendir
        al menos <span class="pos">${fmtPct(breakeven, { decimals: 1 })} anual</span></b>
        <span class="muted">(${f(costeTotal)} en ${r.days} días, estando dentro de rango el ${r.timeInPct.toFixed(0)}% del tiempo)</span><br>
        <span class="muted">Compáralo con lo que anuncie el DEX: si promete menos que eso, el rango no compensa.</span>
      </div>`;
    } else if (capitalUsd && net != null && netBad != null) {
      const usd = pct => capitalUsd * pct / 100 - gas;
      const f = v => Math.abs(v) >= 1000 ? fmtUsd(Math.abs(v))
        : Math.abs(v) > 0 && Math.abs(v) < 0.01 ? '$' + Math.abs(v).toPrecision(2) : '$' + Math.abs(v).toFixed(2);
      const cell = v => `<b class="${signClass(v)}">${v >= 0 ? '+' : '−'}${f(v)}</b>`;
      const typ = usd(net), bad = usd(netBad);
      capHtml = `<div class="capital-box">
        Con ${f(capitalUsd)} en ${r.days} días, frente a guardar los tokens:<br>
        Caso típico: ${cell(typ)} · Caso malo: ${cell(bad)}<br>
        <span class="muted">comisiones +${f(capitalUsd * feeEst / 100)} · IL típico −${f(capitalUsd * r.ilMed / 100)} · ${gasKnown ? 'gas −' + f(gas) : '<span class="neg">gas no incluido</span>'}</span>
        ${typ <= 0 && capitalUsd * net / 100 > 0 ? '<br><span class="neg">⚠ El gas se come la ganancia: capital demasiado pequeño para esta red.</span>' : ''}
      </div>`;
    }
    return `
    <div class="range-card" style="border-top:3px solid ${RANGE_COLORS[r.key].line}">
      <h4>${r.label}</h4>
      <div class="r-sub">${r.sub} · horizonte ${r.days} días</div>
      <div class="range-bounds"><span class="muted">Mín</span><b>${fmtPrice(r.low)} ${escapeHtml(quote)}</b><span class="neg">${fmtPct(r.lowPct, { sign: true, decimals: 1 })}</span></div>
      <div class="range-bounds"><span class="muted">Máx</span><b>${fmtPrice(r.high)} ${escapeHtml(quote)}</b><span class="pos">${fmtPct(r.highPct, { sign: true, decimals: 1 })}</span></div>
      <div class="range-inv">Visto desde ${escapeHtml(quote)} (1 ${escapeHtml(quote)} en ${escapeHtml(base)}):<br><b>${fmtPrice(1 / r.high)} ↔ ${fmtPrice(1 / r.low)} ${escapeHtml(base)}</b></div>
      <div class="range-meta">
        Ancho total ±${r.widthPct.toFixed(1)}%
        · Vol. anualizada ${r.annualVol.toFixed(0)}%<br>
        Permanencia sin tocar límites: <span class="prob-pill ${r.prob == null ? 'muted' : r.prob >= 75 ? 'pos' : r.prob >= 50 ? '' : 'neg'}">${r.prob == null ? 'n/d' : r.prob.toFixed(0) + '%'}</span>
        · Tiempo en rango: <b>${r.timeInPct == null ? 'n/d' : r.timeInPct.toFixed(0) + '%'}</b><br>
        <span class="muted">(${r.windows} ventanas solapadas de ${r.days}d en ${D.candles.length} días — orientativo, no son muestras independientes)</span>
      </div>
      <div class="range-meta">
        IL vs HODL al cierre del horizonte (histórico): mediana <b class="${signClass(r.ilMed)}">${r.ilMed == null ? 'n/d' : fmtPct(r.ilMed, { sign: true, decimals: 1 })}</b>
        · peor decil <span class="neg">${r.ilP10 == null ? 'n/d' : fmtPct(r.ilP10, { sign: true, decimals: 1 })}</span><br>
        ${conc ? (conc.reliable
          ? `Liquidez que compite en tu rango: <b>${fmtUsd(conc.bandUsd)}</b> de los ${fmtUsd(D.p.tvlUsd)} del pool
             · Concentración: <b class="${conc.multiplier > 1.2 ? 'pos' : ''}">${conc.multiplier.toFixed(1)}×</b> el APR medio<br>`
          : `Tu rango abarca prácticamente toda la liquidez del pool (${fmtUsd(D.p.tvlUsd)}), así que cobrarías
             <b>en torno al APR medio (1×)</b>: no hay ventaja por concentración, pero tampoco penalización.<br>`) : ''}
        Rendimiento <b>en ${r.days} días</b>: <b>${feeEst == null ? 'n/d' : fmtPct(feeEst, { decimals: 1 })}</b>
        ${feeEst != null ? `<span class="muted">= ${fmtPct(yieldAnnual, { decimals: 1 })} anual × ${r.days}/365 × ${r.timeInPct.toFixed(0)}% en rango${mult !== 1 ? ` × ${mult.toFixed(1)}×` : ''}</span>` : ''}<br>
        Neto <b>en ${r.days} días</b> (rend. + IL mediano): <b class="${signClass(net)}">${net == null ? 'n/d' : fmtPct(net, { sign: true, decimals: 1 })}</b>
        ${net != null ? `<span class="muted">≈ ${fmtPct(net * 365 / r.days, { sign: true, decimals: 1 })} anualizado</span>` : ''}
      </div>
      ${capHtml}
      ${r.notes.length ? `<div class="range-notes">${r.notes.map(escapeHtml).join('<br>')}</div>` : ''}
    </div>`;
  }).join('') +
    (D.ranges.cleanedCount > 0 ? `<div class="range-notes" style="grid-column:1/-1">⚠ Se sanearon ${D.ranges.cleanedCount} velas con datos anómalos del OHLCV (bad prints o mechas desproporcionadas) antes de calcular los rangos.</div>` : '') +
    `<div class="range-notes" style="grid-column:1/-1">Precio de referencia: 1 ${escapeHtml(base)} en ${escapeHtml(quote)}. Un rango más estrecho concentra más fees pero sale de rango antes. El ancho se calibra para que el precio <i>termine</i> dentro ~80% de las veces (y se contrasta con el movimiento histórico real); la «permanencia sin tocar límites» medida será menor porque cuenta cualquier toque intradía — salir de rango no liquida la posición, solo deja de generar rendimiento mientras el precio esté fuera. El dato que mejor aproxima las fees que cobrarás es el «tiempo en rango».
    El IL usa la matemática exacta de liquidez concentrada (sin fees, sin rebalanceo) sobre ventanas históricas.
    ${D.feeChain?.L
      ? 'El rendimiento ya está ajustado por concentración: se compara la liquidez activa del contrato con el TVL total para estimar qué parte de las comisiones te tocaría a ti, en vez de suponer que rindes como el LP medio. Es una foto de ahora y supone que la densidad del tick actual se mantiene en todo el rango: si los demás LP se recolocan, cambia.'
      : 'El rendimiento asume que tu posición rinde como el LP medio del pool (no se ha podido leer la liquidez activa del contrato): un rango más estrecho que la media rendirá más, y uno más ancho menos.'}</div>`;
}

// ---------- señales ----------

function renderSignals(D) {
  const { p } = D;
  const el = document.getElementById('signals-list');
  const signals = [];
  const add = (cls, icon, text) => signals.push({ cls, icon, text });

  // tendencia de TVL (30d)
  const s30 = D.chart ? periodStats(D.chart, 30) : null;
  if (s30?.tvlDelta != null) {
    if (s30.tvlDelta > 10) add('good', '▲', `TVL en crecimiento: ${fmtPct(s30.tvlDelta, { sign: true })} en 30 días — entrada neta de liquidez.`);
    else if (s30.tvlDelta < -15) add('bad', '▼', `TVL en deterioro: ${fmtPct(s30.tvlDelta, { sign: true })} en 30 días — la liquidez está saliendo.`);
    else add('neutral', '◆', `TVL estable (${fmtPct(s30.tvlDelta, { sign: true })} en 30 días).`);
  }

  if (p.aprSource === 'gt-fees24h') {
    if (D.feeApr?.d30 || D.feeApr?.d7) {
      const d1 = D.feeApr.d1, d7 = D.feeApr.d7, d30 = D.feeApr.d30;
      const ref = d30 || d7;
      add('neutral', '◆', `Pool no indexado por DefiLlama: el APR se reconstruye con el volumen diario real × comisión ${D.feePct}%${D.lpShare < 1 ? ` (menos el ${Math.round((1 - D.lpShare) * 100)}% de protocol fee que se queda el protocolo ⇒ ${(D.feePct * D.lpShare).toFixed(4)}% para el LP)` : ''}, dividido entre el TVL actual (el histórico de TVL no es público). No incluye incentivos.`);
      if (d1 && ref && d1.apr > ref.apr * 2) {
        add('warn', '⚠', `El APR de las últimas 24h (${fmtPct(d1.apr)}) dobla la media de ${ref.days} días (${fmtPct(ref.apr)}): es un pico de volumen puntual, no el rendimiento normal del pool.`);
      } else if (d1 && ref && d1.apr < ref.apr * 0.5) {
        add('warn', '⚠', `El APR de las últimas 24h (${fmtPct(d1.apr)}) es menos de la mitad de la media de ${ref.days} días (${fmtPct(ref.apr)}): el volumen se ha enfriado.`);
      }
      if (d7 && d30 && d7.apr < d30.apr * 0.6) {
        add('warn', '▼', `El APR de 7 días (${fmtPct(d7.apr)}) está muy por debajo del de 30 (${fmtPct(d30.apr)}): la actividad del pool va a menos.`);
      } else if (d7 && d30 && d7.apr > d30.apr * 1.5) {
        add('good', '▲', `El APR de 7 días (${fmtPct(d7.apr)}) supera al de 30 (${fmtPct(d30.apr)}): la actividad va en aumento.`);
      }
    } else if (p.apy != null) {
      add('warn', '⚠', 'Pool tomado de GeckoTerminal porque DefiLlama no indexa este DEX. El APR mostrado son las fees de las últimas 24h anualizadas (volumen × comisión / TVL × 365): mide el rendimiento orgánico de UN solo día, así que oscila mucho. No incluye incentivos que el protocolo pueda estar repartiendo, ni hay histórico para contrastarlo.');
    } else {
      const ratio = p.volumeUsd1d != null && p.tvlUsd > 0 ? p.volumeUsd1d / p.tvlUsd : null;
      add('bad', '⚠', 'No se puede calcular el APR de este pool: GeckoTerminal no publica su comisión (Uniswap V4 y similares la fijan por hooks, y puede ser dinámica) y DefiLlama no lo indexa.'
        + (ratio != null ? ` Lo único medible es la actividad: el volumen 24h es ${ratio.toFixed(1)}× el TVL. Con una comisión del 0,05% eso serían ~${fmtPct(ratio * 0.05 * 365)} anuales, y con 0,30% ~${fmtPct(ratio * 0.30 * 365)} — confirma la comisión real en la interfaz del DEX antes de decidir.` : ''));
    }
  }

  // dependencia de incentivos
  const rewardShare = p.apy > 0 && p.apyReward ? p.apyReward / p.apy : 0;
  if (p.aprSource === 'gt-fees24h') { /* el APR ya se explica arriba */ }
  else if (isVe33(p)) {
    add('neutral', '◆', 'DEX ve(3,3): las fees de swap van a los votantes veTOKEN y el LP cobra emisiones. Es el diseño del protocolo, pero tu rendimiento depende del precio del token de emisión y de los votos que reciba el pool — vigila que las fees generadas (volumen × comisión) justifiquen las emisiones.');
  } else if (rewardShare > 0.5) add('bad', '⚠', `El ${Math.round(rewardShare * 100)}% del APY proviene de incentivos: si el programa de recompensas termina, el rendimiento cae a ${fmtPct(p.apyBase)}.`);
  else if (rewardShare > 0.2) add('warn', '⚠', `${Math.round(rewardShare * 100)}% del APY depende de incentivos.`);
  else if (p.apy > 0) add('good', '✓', 'Rendimiento mayoritariamente orgánico (fees de trading reales).');

  // estabilidad del APY
  if (D.chart) {
    const cutoff = Date.now() - 30 * 86400e3;
    const apys = D.chart.filter(d => new Date(d.timestamp).getTime() >= cutoff).map(d => d.apy).filter(v => v != null);
    if (apys.length >= 10) {
      const mean = apys.reduce((a, b) => a + b, 0) / apys.length;
      const sd = Math.sqrt(apys.reduce((a, b) => a + (b - mean) ** 2, 0) / apys.length);
      const cv = mean > 0 ? sd / mean : 0;
      if (cv < 0.25) add('good', '✓', `APY estable en 30 días (variación ±${(cv * 100).toFixed(0)}% sobre la media).`);
      else if (cv > 0.6) add('warn', '⚠', `APY muy volátil en 30 días (±${(cv * 100).toFixed(0)}% sobre la media): el rendimiento mostrado puede no ser representativo.`);
    }
  }

  // actividad orgánica
  if (p.volumeUsd1d != null && p.tvlUsd > 0) {
    const r = p.volumeUsd1d / p.tvlUsd;
    if (r > 0.3) add('good', '✓', `Alta actividad: el volumen 24h es el ${(r * 100).toFixed(0)}% del TVL — uso real del pool.`);
    else if (r < 0.02) add('warn', '⚠', `Baja actividad: volumen 24h solo el ${(r * 100).toFixed(1)}% del TVL — pocas fees orgánicas.`);
  }

  // riesgo IL / par estable
  const stableKind = p.stablePairKind ?? stablePairKind((p.symbol || '').split('-').filter(Boolean));
  if (stableKind === 'cross') {
    const ccys = [...new Set((p.symbol || '').split('-').filter(Boolean).map(stableCcy))].join('/');
    add('warn', '⚠', `Stablecoins de monedas distintas (${ccys}): no es un par 1:1. El precio se mueve con el tipo de cambio, así que hay impermanent loss real aunque ninguna stable pierda su paridad.`);
  } else if (stableKind === 'same' || p.stablecoin) {
    add('good', '✓', 'Par de stablecoins de la misma moneda: impermanent loss mínimo salvo depeg.');
  } else if (p.ilRisk === 'yes') {
    add('warn', '⚠', 'Par volátil: el impermanent loss puede superar las fees si los precios divergen.');
  }

  // antigüedad
  if (D.gt?.createdAt) {
    const ageDays = (Date.now() - new Date(D.gt.createdAt).getTime()) / 86400e3;
    if (ageDays < 30) add('warn', '⚠', `Pool muy reciente (${Math.round(ageDays)} días): histórico corto y mayor riesgo.`);
    else if (ageDays > 365) add('good', '✓', `Pool maduro (${fmtAge(D.gt.createdAt)} de histórico).`);
  }

  // liquidez bloqueada
  if (D.gtExt?.lockedLiqPct != null && D.gtExt.lockedLiqPct < 30) {
    add('warn', '⚠', `Solo el ${D.gtExt.lockedLiqPct.toFixed(0)}% de la liquidez está bloqueada.`);
  }

  // predicción ML de DefiLlama
  const pred = p.predictions;
  if (pred?.predictedClass) {
    const cls = pred.predictedClass === 'Down' ? 'warn' : 'neutral';
    add(cls, '◆', `Predicción DefiLlama (ML): APY "${pred.predictedClass}" con ${Math.round(pred.predictedProbability)}% de confianza.`);
  }

  el.innerHTML = signals.map(s => `<div class="signal ${s.cls}"><span class="s-icon">${s.icon}</span><span>${s.text}</span></div>`).join('')
    || '<div class="gt-pending">Sin señales calculables.</div>';
}
