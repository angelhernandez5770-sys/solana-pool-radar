// Solana Pool Radar: plataforma de análisis para proveedores de liquidez.
//
// Tres capas, en este orden:
//   1. ¿Es seguro?        veredicto de riesgo (CoinGecko Analyst: contrato, holders)
//   2. ¿Gana dinero?      actividad real, APR y su histórico
//   3. ¿Cuánto ganaría yo? rangos sugeridos, impermanent loss y capital
//
// El universo, el riesgo y el precio salen de CoinGecko. DefiLlama solo aporta el
// APY histórico de los pools que indexa, porque CoinGecko no publica la comisión
// de los pools de Solana y sin ella el APR no se puede calcular.

import { fetchUniverse, fetchTokenInfo, fetchTopHolders, enrichWithLlama, fetchPoolByAddress, SOL } from './cg.js';
import { fetchRwaSymbols, fetchLstSymbols } from './api.js';
import { computeRisk } from './risk.js';
import { fetchSolanaFees, aprFromFee, DEX_LEGIBLES } from './solfee.js';
import { BLUE_CHIPS, stablePairKind, WRAPPED_UNDERLYING } from './config.js';
import { openDetail } from './detail.js';
import { fmtUsd, fmtPct, escapeHtml } from './format.js';
import { estFees24h } from './metrics.js';

const state = {
  pools: [], risk: new Map(),
  search: '', minLiq: 50000,
  sortKey: 'volumeUsd1d', sortDir: -1,
  page: 1, pageSize: 25,
  only: null,            // null | 'clean' | 'flagged' | 'stable' | 'blue' | 'meme' | 'rwa' | 'lst'
  rwaSyms: null, memeSyms: null, lstSyms: null, symsState: null,
};

const ageDays = iso => (iso ? (Date.now() - new Date(iso).getTime()) / 86400e3 : null);
const fmtAgeShort = iso => {
  const d = ageDays(iso);
  if (d == null) return '—';
  if (d < 1) return Math.round(d * 24) + ' h';
  if (d < 60) return Math.round(d) + ' d';
  return Math.round(d / 30) + ' m';
};
const rotation = p => (p.tvlUsd > 0 && p.volumeUsd1d != null ? p.volumeUsd1d / p.tvlUsd : null);
const riskOf = p => state.risk.get(p.pool);
const tokens = p => [p.baseToken?.symbol, p.quoteToken?.symbol].filter(Boolean);

// Comisión leída de la cuenta del pool: de aquí sale el APR propio, que manda sobre
// el APY de DefiLlama. Lo usan la carga del universo y los pools que entran por enlace.
function aplicarFee(p, f) {
  p.feePct = f.feePct;
  p.poolMeta = f.feePct + '%';
  p.protocolPct = f.protocolPct;
  p.lpShare = f.lpShare;
  p.feeConservador = !!f.conservador;
  p.aprOnchain = aprFromFee(p, f);
  if (p.aprOnchain != null) { p.apyBase = p.aprOnchain; p.apy = p.aprOnchain; }
}

// ---------- carga ----------

async function load() {
  setBar('<div class="vb-loading"><span class="spinner"></span>Pidiendo a CoinGecko los pools de Solana con más volumen…</div>');
  // Si se entra con un enlace a un pool, su ficha va por libre y en paralelo: el pool
  // se pide suelto. Esperar a los 500 dejaría medio minuto de lista delante, y quien
  // abre el enlace pensaría que no lleva a ningún sitio.
  abrirPoolDeLaUrl().catch(() => {});
  try {
    const pools = await fetchUniverse({
      network: SOL, pages: 25,   // 500 pools: el megafiltro pagina hondo
      onPage: list => { state.pools = list.slice(); scoreAll(); render(); },
    });
    state.pools = pools;
    scoreAll(); render();
    document.getElementById('data-status').textContent = `${pools.length} pools · ${new Date().toLocaleTimeString('es-ES')}`;
    // 1) la comisión real, leída del contrato de cada pool: es lo que permite
    // calcular el APR, porque CoinGecko no la publica en Solana
    try {
      // solo se consultan los pools cuyo DEX sabemos leer: el RPC público admite
      // 10 cuentas por llamada y no tiene sentido gastarlas en formatos desconocidos
      const fees = await fetchSolanaFees(pools.filter(p => DEX_LEGIBLES.has(p.project)));
      pools.forEach(p => {
        const f = fees.get(p.address);
        if (f) aplicarFee(p, f);
      });
      scoreAll(); render();
    } catch { /* sin comisiones on-chain seguimos con lo que haya */ }

    await fixWrappedMcaps(pools).catch(() => {});

    // 2) DefiLlama, para los que indexa: aporta el APY medio de 30 días y el
    // histórico diario de la gráfica, que la cadena no puede dar
    for (const p of pools) await enrichWithLlama(p).catch(() => {});
    scoreAll(); render();

    // El universo es 100% CoinGecko a propósito: es la API del hackathon y así el
    // listado, el riesgo y el precio salen de una sola fuente. DefiLlama NO aporta
    // pools, solo rellena el APY de los que ya están aquí, porque CoinGecko no
    // publica la comisión de los pools de Solana y sin ella el APR no existe.
  } catch (e) {
    setBar(`<div class="vb-loading"><span class="neg">⚠ No se pudieron cargar los pools (${escapeHtml(e.message)}).</span></div>`);
  }
}

const setBar = html => { document.getElementById('verdict-bar').innerHTML = html; };
const scoreAll = () => state.pools.forEach(p => {
  const r = computeRisk({ pool: p, info: p.tokenInfo || null, holders: p.holders || null });
  state.risk.set(p.pool, r);
  p.risk = r;
});

// ---------- titular ----------

function renderVerdictBar() {
  const all = state.pools;
  if (!all.length) return;
  // El titular se calcula SOLO sobre los pools que trae el megafiltro de CoinGecko
  // (los de más volumen), que son los que tienen el veredicto completo. Mezclarlos
  // con los de DefiLlama, cuyo veredicto es parcial, diluiría el dato y lo haría falso.
  const top = all.filter(p => p.source === 'coingecko');
  const base = top.length ? top : all;
  const flagged = base.filter(p => (riskOf(p)?.score ?? 100) < 75).length;
  setBar(`
    <div class="vb-main">
      <b class="${flagged / base.length > 0.5 ? 'neg' : ''}">${flagged} de los ${base.length}</b> pools de Solana
      <b>con más volumen</b> tienen alguna señal de alarma <span class="muted">(${Math.round(flagged / base.length * 100)}%)</span>
    </div>
    <div class="vb-stats">
      <span><b>${base.filter(p => (rotation(p) ?? 0) > 50).length}</b> mueven más de 50× su liquidez</span>
      <span><b>${base.filter(p => (ageDays(p.createdAt) ?? 999) < 7).length}</b> nacieron esta semana</span>
      <span><b>${base.filter(p => (p.tvlUsd ?? 0) < 50000).length}</b> no llegan a $50K de liquidez</span>
      <span><b>${all.filter(p => p.apy != null).length}</b> con APR verificable</span>
      <span class="muted">universo: ${all.length} pools, todos de la API de CoinGecko</span>
    </div>
    ${filtroNota(all.length)}`);
}

// El titular cuenta sobre los 500 del universo y la tabla viene filtrada por
// liquidez desde el primer momento, así que "345 de los 500" y "206 de 500" se leían
// seguidos y parecían contradecirse. Esto dice en una línea por qué no cuadran.
const NOMBRE_FILTRO = {
  clean: 'sin señales de alarma', flagged: 'con alguna señal', stable: 'pares de stablecoins',
  blue: 'blue chips', meme: 'memecoins', rwa: 'RWA', lst: 'SOL stakeado',
};

function filtroNota(total) {
  const viendo = visible().length;
  if (viendo === total) return '';
  const motivos = [];
  if (state.minLiq) motivos.push(`liquidez ≥ ${fmtUsd(state.minLiq)}`);
  if (NOMBRE_FILTRO[state.only]) motivos.push(NOMBRE_FILTRO[state.only]);
  if (state.search) motivos.push(`búsqueda «${escapeHtml(state.search)}»`);
  return `<div class="vb-filtro muted">La tabla de abajo muestra <b>${viendo}</b> de esos ${total}${
    motivos.length ? ': el resto no pasa los filtros que tienes puestos (' + motivos.join(', ') + ')' : ''}</div>`;
}

// Sustituye el market cap de los envoltorios por el del activo que representan.
// Una sola llamada a /coins/markets, y solo para los que aparecen en el universo.
async function fixWrappedMcaps(pools) {
  const usados = new Map();   // coin id -> pools que lo usan como token base
  for (const p of pools) {
    const w = WRAPPED_UNDERLYING[p.baseToken?.address];
    if (!w) continue;
    if (!usados.has(w.coin)) usados.set(w.coin, []);
    usados.get(w.coin).push(p);
  }
  if (!usados.size) return;
  const { fetchCgMarkets } = await import('./cg.js');
  const lista = await fetchCgMarkets(null, 1, [...usados.keys()]);
  if (!Array.isArray(lista)) return;
  for (const c of lista) {
    if (!(c?.market_cap > 0)) continue;
    (usados.get(c.id) || []).forEach(p => {
      p.mcap = c.market_cap;
      p.mcapDeSubyacente = WRAPPED_UNDERLYING[p.baseToken.address].label;
    });
  }
  render();
}

// ---------- tabla ----------

const COLS = [
  { key: 'symbol', label: 'Pool', sortable: true },
  { key: 'project', label: 'DEX', sortable: true },
  { key: 'feePct', label: 'Comisión', sortable: true, tip: 'Lo que paga quien intercambia en este pool, leído de su cuenta en la cadena. Debajo, la parte que se queda el protocolo: esa el proveedor de liquidez no la cobra' },
  { key: 'apy', label: 'APR', sortable: true, tip: 'Volumen 24h × comisión × 365 / liquidez, descontada la parte que se queda el protocolo: lo que cobraría el proveedor de liquidez. La comisión se lee de la cuenta del pool en la cadena, porque CoinGecko no la publica en Solana. En blanco cuando no sabemos leer el formato de cuenta de ese DEX' },
  { key: 'apyMean30d', label: 'APR 30d', sortable: true, tip: 'APY medio de los últimos 30 días: dice si el rendimiento de hoy es estable o un pico. Viene de DefiLlama, que no indexa todos los pools de Solana, así que falta en bastantes' },
  { key: 'tvlUsd', label: 'Liquidez', sortable: true },
  { key: 'volumeUsd1d', label: 'Vol 24h', sortable: true },
  { key: 'volumeUsd7d', label: 'Vol 7d', sortable: true, tip: 'Volumen de los últimos 7 días: dice si el de hoy es sostenido o puntual. CoinGecko no lo publica en el listado (solo hasta 24 h), así que viene de DefiLlama y falta en los pools que no indexa' },
  { key: 'fees', label: 'Fees 24h', sortable: true, tip: 'Volumen × comisión, o TVL × APY base / 365' },
  { key: 'rot', label: 'Rotación', sortable: true, tip: 'Volumen 24h dividido entre la liquidez. Por encima de 50× es volumen desproporcionado' },
  { key: 'mcap', label: 'MCap', sortable: true, tip: 'Market cap del token base; si no está verificado, FDV. En los envoltorios (WSOL, WETH) se muestra la del activo subyacente: la del token envuelto solo mide cuánto hay envuelto en esta cadena y hace parecer pequeño a un activo grande' },
  { key: 'created', label: 'Edad', sortable: true },
  { key: 'risk', label: 'Veredicto', sortable: true, tip: 'Veredicto de seguridad 0-100: contrato, holders, actividad y antigüedad' },
];

// Hueco de un dato que solo tiene DefiLlama. Antes que un guión mudo, que parece un
// fallo nuestro, el guión explica de qué depende y que falta, no que sea cero.
const SIN_LLAMA = {
  vol7d: 'DefiLlama no indexa este pool, y es la única fuente del volumen de 7 días: el listado de CoinGecko no pasa de 24 h. El dato falta, no es cero.',
  apr30d: 'DefiLlama no indexa este pool, y es la única fuente de la media de 30 días: hace falta histórico diario, que el listado de CoinGecko no da. El dato falta, no es cero.',
};
const sinLlama = clave => `<span class="muted" title="${SIN_LLAMA[clave]}">—</span>`;

// Comisión del pool: lo que paga quien intercambia, y qué parte se queda el
// protocolo. Ese recorte es la diferencia entre el APR que publica cualquier
// ranking y lo que de verdad cobra el proveedor de liquidez, así que se enseña
// junto al número en vez de esconderlo en la ficha.
function feeCell(p) {
  if (p.feePct == null) {
    return '<span class="muted" title="No sabemos leer el formato de cuenta de este DEX: antes que inventar una comisión, no la damos">—</span>';
  }
  const pct = p.feePct < 0.01 ? p.feePct.toFixed(4) : p.feePct.toFixed(2).replace(/0$/, '');
  const recorte = p.protocolPct != null && p.protocolPct > 0
    ? `<span class="fee-cut" title="El protocolo se queda este ${p.protocolPct.toFixed(0)}% de las comisiones: el proveedor de liquidez cobra el resto">−${p.protocolPct.toFixed(0)}% protocolo</span>`
    : '';
  const aviso = p.feeConservador ? ' <span class="muted" title="Meteora DLMM añade una comisión variable por volatilidad que no se puede leer de una foto de la cuenta: la real es algo mayor">+var</span>' : '';
  return `<span class="fee-main">${pct}%${aviso}</span>${recorte}`;
}

const sortVal = (p, k) => {
  switch (k) {
    case 'symbol': return p.displayName || p.symbol || '';
    case 'project': return p.project || '';
    case 'fees': return estFees24h(p) ?? -Infinity;
    case 'rot': return rotation(p) ?? -Infinity;
    case 'mcap': return p.mcap ?? p.fdv ?? -Infinity;
    case 'created': return ageDays(p.createdAt) ?? Infinity;
    case 'risk': return riskOf(p)?.score ?? -Infinity;
    default: return p[k] ?? -Infinity;
  }
};

function visible() {
  // La búsqueda se parte en palabras y se exigen todas, en cualquier orden, igual
  // que en el analizador: así valen "SOL-USDC", "sol usdc", "USDC/SOL" y "SOL / USDC"
  // sin tener que acertar el separador ni cuál de los dos tokens va primero.
  const terms = state.search.toUpperCase().split(/[\s\-\/,]+/).filter(Boolean);
  return state.pools.filter(p => {
    const r = riskOf(p);
    if (state.minLiq && (p.tvlUsd ?? 0) < state.minLiq) return false;
    if (terms.length) {
      const hay = ((p.displayName || '') + ' ' + p.symbol).toUpperCase();
      if (!terms.every(t => hay.includes(t))) return false;
    }
    switch (state.only) {
      case 'clean':   if ((r?.score ?? 0) < 75) return false; break;
      case 'flagged': if ((r?.score ?? 100) >= 75) return false; break;
      case 'stable':  if (stablePairKind(tokens(p)) == null) return false; break;
      case 'blue': {
        const t = tokens(p).map(s => String(s).toUpperCase());
        if (t.length < 2 || !t.every(s => BLUE_CHIPS.has(s))) return false;
        break;
      }
      case 'meme':  if (!state.memeSyms || !tokens(p).some(s => state.memeSyms.has(String(s).toUpperCase()))) return false; break;
      case 'rwa':   if (!state.rwaSyms  || !tokens(p).some(s => state.rwaSyms.has(String(s).toUpperCase()))) return false; break;
      case 'lst':   if (!state.lstSyms  || !tokens(p).some(s => state.lstSyms.has(String(s).toUpperCase()))) return false; break;
    }
    return true;
  }).sort((a, b) => {
    const va = sortVal(a, state.sortKey), vb = sortVal(b, state.sortKey);
    if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb)) * state.sortDir;
    return (va - vb) * state.sortDir;
  });
}

// El * marca veredicto parcial: sin ficha de token ni holders no es comparable.
const pill = (r, partial) => (r
  ? `<span class="verdict-pill v-${r.verdict.key}${partial ? ' partial' : ''}"${partial ? ' title="Parcial: faltan contrato y holders. Ábrelo para completarlo"' : ''}><b>${r.score}${partial ? '*' : ''}</b> ${escapeHtml(r.verdict.label)}</span>`
  : '<span class="muted">…</span>');

function renderPagination(total) {
  const el = document.getElementById('pagination');
  if (!el) return;
  const pages = Math.max(1, Math.ceil(total / state.pageSize));
  state.page = Math.min(state.page, pages);
  el.innerHTML = '';
  if (total <= state.pageSize) return;
  const mk = (txt, page, off) => {
    const b = document.createElement('button');
    b.textContent = txt; b.disabled = off;
    b.onclick = () => { state.page = page; render(); window.scrollTo({ top: 0 }); };
    return b;
  };
  el.appendChild(mk('‹ Anterior', state.page - 1, state.page <= 1));
  const s = document.createElement('span');
  s.textContent = `Página ${state.page} de ${pages}`;
  el.appendChild(s);
  el.appendChild(mk('Siguiente ›', state.page + 1, state.page >= pages));
}
const prettyDex = s => String(s || '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

function render() {
  renderVerdictBar();
  const all = visible();
  const table = document.getElementById('pools-table');
  const note = document.getElementById('empty-note');
  table.style.display = all.length ? '' : 'none';
  // Los filtros por categoría necesitan bajarse antes la lista de símbolos de
  // CoinGecko (varias llamadas). Sin este aviso la tabla se queda vacía sin
  // explicación y parece que no hay ningún pool de esa clase.
  note.innerHTML = all.length ? '' : (symsNote() || (state.pools.length ? '<div class="gt-pending">Ningún pool cumple esos filtros.</div>' : ''));
  document.getElementById('row-count').textContent = state.pools.length ? `${all.length} de ${state.pools.length} pools` : '';
  renderPagination(all.length);
  if (!all.length) return;
  const start = (state.page - 1) * state.pageSize;
  const rows = all.slice(start, start + state.pageSize);

  const thead = document.createElement('tr');
  COLS.forEach(c => {
    const th = document.createElement('th');
    th.textContent = c.label + (state.sortKey === c.key ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '');
    if (state.sortKey === c.key) th.classList.add('sorted');
    if (c.tip) th.title = c.tip;
    th.onclick = () => {
      if (state.sortKey === c.key) state.sortDir *= -1;
      else { state.sortKey = c.key; state.sortDir = c.key === 'symbol' || c.key === 'project' ? 1 : -1; }
      state.page = 1;
      render();
    };
    thead.appendChild(th);
  });
  table.querySelector('thead').replaceChildren(thead);

  table.querySelector('tbody').replaceChildren(...rows.map(p => {
    const r = riskOf(p), rot = rotation(p), fees = estFees24h(p);
    const tr = document.createElement('tr');
    tr.className = 'pool-row' + (r && r.score < 25 ? ' row-danger' : '');
    tr.innerHTML = `
      <td><span class="pool-name">${escapeHtml(p.displayName || p.symbol)}</span></td>
      <td>${escapeHtml(prettyDex(p.project))}</td>
      <td>${feeCell(p)}</td>
      <td>${p.apy != null ? `<span class="apy-main">${fmtPct(p.apy)}</span>` : '<span class="muted" title="DefiLlama no indexa este pool">—</span>'}</td>
      <td>${p.apyMean30d != null ? fmtPct(p.apyMean30d) : sinLlama('apr30d')}</td>
      <td class="${(p.tvlUsd ?? 0) < 50000 ? 'neg' : ''}">${fmtUsd(p.tvlUsd)}</td>
      <td>${fmtUsd(p.volumeUsd1d)}</td>
      <td>${p.volumeUsd7d != null ? fmtUsd(p.volumeUsd7d) : sinLlama('vol7d')}</td>
      <td>${fmtUsd(fees)}</td>
      <td class="${rot > 50 ? 'neg' : ''}">${rot == null ? '—' : rot > 1000 ? Math.round(rot).toLocaleString('es-ES') + '×' : rot.toFixed(1) + '×'}</td>
      <td>${fmtUsd(p.mcap ?? p.fdv)}${p.mcapDeSubyacente
        ? `<span class="muted" title="Es un envoltorio: se muestra la capitalización de ${p.mcapDeSubyacente}, no la del token envuelto, que solo mide cuánto hay envuelto en esta cadena"> de ${p.mcapDeSubyacente}</span>`
        : (p.mcap == null && p.fdv != null ? '<span class="muted"> FDV</span>' : '')}</td>
      <td class="${(ageDays(p.createdAt) ?? 999) < 7 ? 'neg' : ''}">${fmtAgeShort(p.createdAt)}</td>
      <td>${pill(r, p.riskPartial && !p.tokenInfo)}</td>`;
    tr.onclick = () => open(p);
    return tr;
  }));
}

// ---------- ficha: la del analizador original, con el veredicto encima ----------

async function open(p) {
  setUrlPool(p.address);
  openDetail(p, p.gtMatch);
  // el contrato y los holders solo se piden al abrir: son 2 llamadas por pool
  if (!p.tokenInfo && !p.infoTried) {
    p.infoTried = true;
    const [info, holders] = await Promise.all([
      fetchTokenInfo(SOL, p.baseToken?.address).catch(() => null),
      fetchTopHolders(SOL, p.baseToken?.address).catch(() => null),
    ]);
    p.tokenInfo = info; p.holders = holders;
    const r = computeRisk({ pool: p, info, holders });
    state.risk.set(p.pool, r); p.risk = r;
    const { renderRiskBox } = await import('./detail.js');
    renderRiskBox({ p });
    render();
  }
}

// ---------- enlace directo a un pool (?pool=dirección) ----------
//
// Sirve para dos cosas distintas y las dos importan: poder enseñar un hallazgo
// enlazándolo ("no me creas, míralo") en vez de contarlo, y poder guardar o pasar a
// alguien el análisis de un pool concreto. Funciona aunque ese pool ya no esté entre
// los 500 de más volumen: entonces se pide suelto a la API.

const urlPool = () => new URLSearchParams(location.search).get('pool');

function setUrlPool(address) {
  const u = new URL(location.href);
  if (address) u.searchParams.set('pool', address); else u.searchParams.delete('pool');
  history.replaceState(null, '', u);
}

document.addEventListener('detail-closed', () => setUrlPool(null));

// Aviso propio para el enlace: la barra de arriba la pisa el titular en cuanto llegan
// los pools, y un enlace que no abre nada no puede quedarse en silencio dejando al que
// lo recibe mirando la lista sin saber si ha ido a parar al sitio correcto.
function avisoEnlace(html) {
  let el = document.getElementById('link-notice');
  if (!html) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('section');
    el.id = 'link-notice';
    document.getElementById('verdict-bar').after(el);
  }
  el.innerHTML = html;
}

async function abrirPoolDeLaUrl() {
  const addr = urlPool();
  if (!addr) return;
  avisoEnlace(`<span class="spinner"></span>Abriendo el pool del enlace…`);
  // Siempre suelto, aunque el pool esté entre los 500: así la ficha no depende de que
  // el universo haya terminado de cargar, y el enlace sigue valiendo cuando ese pool se
  // cae del corte de volumen.
  const p = await fetchPoolByAddress(addr).catch(() => null);
  if (!p) {
    avisoEnlace(`<span class="neg">⚠ Este enlace no ha abierto ningún pool.</span>
      CoinGecko no encuentra la dirección <code>${escapeHtml(addr)}</code> en Solana:
      puede que esté incompleta al copiarla, o que ese pool ya no exista.
      Abajo tienes el listado completo.`);
    setUrlPool(null);
    return;
  }
  avisoEnlace(null);
  state.risk.set(p.pool, computeRisk({ pool: p, info: null, holders: null }));
  // La comisión del contrato y DefiLlama, en paralelo: sin la primera el pool mostraría
  // el APY de DefiLlama en vez del APR que calculamos aquí, y sin la segunda no habría
  // APY medio de 30 días ni gráfico histórico.
  await Promise.all([
    DEX_LEGIBLES.has(p.project)
      ? fetchSolanaFees([p]).then(m => { const f = m.get(p.address); if (f) aplicarFee(p, f); }).catch(() => {})
      : null,
    enrichWithLlama(p).catch(() => {}),
  ]);
  open(p);
}

// ---------- listas de símbolos (categorías de CoinGecko) ----------

// Aviso mientras se baja (o si falla) la lista de símbolos de una categoría.
const SYMS_CAT = {
  rwa:  'activos del mundo real tokenizados',
  meme: 'memecoins',
  lst:  'SOL líquido stakeado',
};

function symsNote() {
  const qué = SYMS_CAT[state.only];
  if (!qué) return '';
  if (state.symsState === 'loading') return `<div class="gt-pending">Cargando la lista de ${qué} de CoinGecko…</div>`;
  if (state.symsState === 'error')   return `<div class="gt-pending">No se pudo cargar la lista de ${qué} de CoinGecko. Prueba otra vez.</div>`;
  return '';
}

async function ensureSyms(kind) {
  const campo = { rwa: 'rwaSyms', meme: 'memeSyms', lst: 'lstSyms' }[kind];
  if (!campo || state[campo]) return;
  state.symsState = 'loading'; render();
  try {
    state[campo] = await ({ rwa: fetchRwaSymbols, meme: fetchMemeSymbols, lst: fetchLstSymbols })[kind]();
    state.symsState = 'ok';
  } catch { state.symsState = 'error'; }
  render();
}

async function fetchMemeSymbols() {
  const { fetchCgMarkets } = await import('./cg.js');
  const syms = new Set();
  for (const cat of ['meme-token', 'solana-meme-coins']) {
    for (let page = 1; page <= 2; page++) {
      const list = await fetchCgMarkets(cat, page).catch(() => null);
      if (!Array.isArray(list) || !list.length) break;
      list.forEach(c => { if (c.symbol) syms.add(String(c.symbol).toUpperCase()); });
      if (list.length < 250) break;
    }
  }
  if (!syms.size) throw new Error('sin símbolos de memecoins');
  return syms;
}

// ---------- controles ----------

let t;
document.getElementById('search').addEventListener('input', e => {
  clearTimeout(t); t = setTimeout(() => { state.search = e.target.value.trim(); state.page = 1; render(); }, 200);
});
document.getElementById('min-liq').addEventListener('change', e => { state.minLiq = +e.target.value; state.page = 1; render(); });
document.getElementById('reload-btn').addEventListener('click', () => { state.risk.clear(); state.pools = []; load(); });

document.querySelectorAll('[data-only]').forEach(btn => {
  btn.onclick = async () => {
    const v = btn.dataset.only;
    state.only = state.only === v ? null : v;
    document.querySelectorAll('[data-only]').forEach(b => b.classList.toggle('active', b.dataset.only === state.only));
    if (state.only) await ensureSyms(state.only);
    state.page = 1;
    render();
  };
});

load();
