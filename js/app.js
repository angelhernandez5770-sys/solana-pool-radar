import { CHAINS, DEFAULT_SELECTED, chainByLlama, chainByKey, PAGE_SIZE, BLUE_CHIPS } from './config.js';
import { fetchAllPools, matchAnyPool, gtClearPending, fetchGtUniverse, fetchRwaSymbols, fetchPoolChart } from './api.js';
import { fmtUsd, fmtPct, fmtDate, prettyProject, escapeHtml, signClass } from './format.js';
import { computeReliability, apyRegularity, estFees24h, parseFeeMeta } from './metrics.js';
import { openDetail } from './detail.js';
import { openPositions, updateBadge } from './positions.js';
import { setUniverse } from './compare.js';

const state = {
  pools: [],
  filtered: [],
  selectedChains: new Set(DEFAULT_SELECTED),
  search: '',
  dex: '',
  tvlMin: 100000,
  onlyLp: true,
  noOutliers: true,
  onlyStable: false,
  onlyBlue: false,
  onlyStocks: false,
  gtComplete: false, // completar cualquier red seleccionada con GeckoTerminal
  stockSyms: null,       // Set de símbolos de acciones tokenizadas (CoinGecko)
  stockSymsState: null,  // 'loading' | 'ok' | 'error'
  adv: { aprMin: null, aprMax: null, tvlMin: null, tvlMax: null, volMin: null, volMax: null, feesMin: null, feesMax: null, mcapMin: null, mcapMax: null, scoreMin: null },
  sortKey: 'tvlUsd',
  sortDir: -1,
  page: 1,
  enrichGen: 0,
  enriched: new Map(), // llamaPoolId -> gtPool|null
  llamaPools: [],
  regularity: new Map(), // poolId -> {cv,...} | null, desde el histórico de DefiLlama
  regGen: 0,
  gtUniverse: new Map(), // chainKey -> pools normalizados desde GeckoTerminal
  gtUniverseState: new Map(), // chainKey -> 'loading' | 'ok' | 'error'
};

// ---------- universo complementario de GeckoTerminal ----------

// Nombre base del DEX sin versión ni variante, para detectar el mismo protocolo
// en ambas fuentes (ramses-v3-robinhood ~ ramses, alandale-cl ~ alandale).
function dexBase(s) {
  let x = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let prev;
  do {
    prev = x;
    x = x.replace(/-(v\d+(?:-\d+)?|cl|clmm|dlmm|slipstream|legacy|amm|dex|fairflow|infinity|core)$/, '');
  } while (x !== prev);
  return x.replace(/-/g, '');
}

const poolKey = p => {
  const syms = (p.symbol || '').toUpperCase().split('-').filter(Boolean).sort().join('-');
  return `${syms}|${parseFeeMeta(p.poolMeta) ?? '?'}|${dexBase(p.project)}`;
};

// Une DefiLlama + GeckoTerminal. Si el mismo pool aparece en ambas, gana el de
// DefiLlama: trae APY publicado por el protocolo (incentivos incluidos) e histórico.
// ¿se completa esta red desde GeckoTerminal? Robinhood y Arc siempre (DefiLlama no
// las indexa y sin esto saldrían vacías); el resto solo si se pide con la casilla.
const gtCompletes = key => !!chainByKey[key]?.gtUniverse || (state.gtComplete && state.selectedChains.has(key));

function rebuildUniverse() {
  const extra = [];
  for (const [key, pools] of state.gtUniverse) if (gtCompletes(key)) extra.push(...pools);
  if (!extra.length) { state.pools = state.llamaPools; return; }
  const known = new Set(state.llamaPools.map(poolKey));
  state.pools = state.llamaPools.concat(extra.filter(p => !known.has(poolKey(p))));
}

function ensureGtUniverse() {
  [...state.selectedChains].forEach(key => {
    const ch = chainByKey[key];
    if (!ch?.gt || !gtCompletes(key) || state.gtUniverseState.has(key)) return;
    state.gtUniverseState.set(key, 'loading');
    renderSummary();
    const absorb = pools => {
      state.gtUniverse.set(key, pools.slice());
      // el match de GT ya viene resuelto: evita volver a buscarlo en la cola
      pools.forEach(p => state.enriched.set(p.pool, p.gtMatch));
      rebuildUniverse();
      applyFilters();
      renderDexFilter();
      renderTable();
    };
    fetchGtUniverse(ch, absorb).then(pools => {
      state.gtUniverseState.set(key, 'ok');
      absorb(pools);
    }).catch(() => {
      state.gtUniverseState.set(key, state.gtUniverse.get(key)?.length ? 'ok' : 'error');
      renderSummary();
    });
  });
}

// ---------- filtrado ----------

function tokensFromSearch(q) {
  return q.toUpperCase().split(/[\s\-\/,]+/).filter(Boolean);
}

function applyFilters() {
  const llamaNames = new Set([...state.selectedChains].map(k => chainByKey[k]?.llama).filter(Boolean));
  const terms = tokensFromSearch(state.search);
  // pools que coinciden con la búsqueda pero quedan ocultos por otros filtros
  // (evita que un pool concreto "desaparezca" sin explicación, p.ej. outlier)
  state.hiddenBySearch = 0;
  if (terms.length) {
    state.hiddenBySearch = state.pools.filter(p => {
      if (!llamaNames.has(p.chain)) return false;
      const sym = (p.symbol || '').toUpperCase();
      if (!terms.every(t => sym.includes(t))) return false;
      return (state.onlyLp && p.exposure !== 'multi') || (state.noOutliers && p.outlier) || p.tvlUsd < state.tvlMin;
    }).length;
  }
  state.filtered = state.pools.filter(p => {
    if (!llamaNames.has(p.chain)) return false;
    if (state.onlyLp && p.exposure !== 'multi') return false;
    if (state.noOutliers && p.outlier) return false;
    if (state.onlyStable && !p.stablecoin) return false;
    if (state.onlyBlue) {
      const parts = (p.symbol || '').toUpperCase().split('-').filter(Boolean);
      if (parts.length < 2 || !parts.every(t => BLUE_CHIPS.has(t))) return false;
    }
    if (state.onlyStocks) {
      if (!state.stockSyms) return false; // lista aún no disponible
      const parts = (p.symbol || '').toUpperCase().split('-').filter(Boolean);
      if (!parts.some(t => state.stockSyms.has(t))) return false;
    }
    if (p.tvlUsd < state.tvlMin) return false;
    if (state.dex && p.project !== state.dex) return false;
    if (terms.length) {
      const sym = (p.symbol || '').toUpperCase();
      if (!terms.every(t => sym.includes(t))) return false;
    }
    // filtros avanzados (rangos de métricas)
    const a = state.adv;
    if (a.aprMin != null && !(p.apy >= a.aprMin)) return false;
    if (a.aprMax != null && !(p.apy <= a.aprMax)) return false;
    if (a.tvlMin != null && !(p.tvlUsd >= a.tvlMin)) return false;
    if (a.tvlMax != null && !(p.tvlUsd <= a.tvlMax)) return false;
    if (a.volMin != null && !(p.volumeUsd1d >= a.volMin)) return false;
    if (a.volMax != null && !(p.volumeUsd1d <= a.volMax)) return false;
    if (a.feesMin != null || a.feesMax != null) {
      const f = estFees24h(p);
      if (a.feesMin != null && !(f >= a.feesMin)) return false;
      if (a.feesMax != null && !(f <= a.feesMax)) return false;
    }
    if (a.mcapMin != null || a.mcapMax != null) {
      const e = state.enriched.get(p.pool);
      const m = e ? (e.mcap ?? e.fdv) : null;
      if (m == null) return false;
      if (a.mcapMin != null && !(m >= a.mcapMin)) return false;
      if (a.mcapMax != null && !(m <= a.mcapMax)) return false;
    }
    if (a.scoreMin != null && reliabilityOf(p).score < a.scoreMin) return false;
    return true;
  });
  sortFiltered();
}

function sortFiltered() {
  const k = state.sortKey, dir = state.sortDir;
  const val = p => {
    if (k === 'score') return reliabilityOf(p).score;
    if (k === 'fees') return estFees24h(p) ?? -Infinity;
    if (k === 'symbol') return p.symbol || '';
    if (k === 'chain') return p.chain || '';
    if (k === 'project') return p.project || '';
    if (k === 'created') return state.enriched.get(p.pool)?.createdAt || '';
    if (k === 'mcap') {
      const e = state.enriched.get(p.pool);
      return e ? (e.mcap ?? e.fdv ?? -Infinity) : -Infinity;
    }
    const v = p[k];
    return v == null ? -Infinity : v;
  };
  state.filtered.sort((a, b) => {
    const va = val(a), vb = val(b);
    if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb)) * dir;
    return (va - vb) * dir;
  });
}

// ---------- render ----------

const COLUMNS = [
  { key: 'symbol',      label: 'Pool' },
  { key: 'chain',       label: 'Red' },
  { key: 'project',     label: 'DEX' },
  { key: 'apy',         label: 'APY' },
  { key: 'apyMean30d',  label: 'APY 30d' },
  { key: 'tvlUsd',      label: 'TVL' },
  { key: 'volumeUsd1d', label: 'Vol 24h' },
  { key: 'volumeUsd7d', label: 'Vol 7d' },
  { key: 'fees',        label: 'Fees 24h' },
  { key: 'created',     label: 'Creado' },
  { key: 'mcap',        label: 'MCap' },
  { key: 'score',       label: 'Fiabilidad' },
];

function renderHeader() {
  const tr = document.createElement('tr');
  COLUMNS.forEach(c => {
    const th = document.createElement('th');
    th.textContent = c.label;
    if (c.key === state.sortKey) {
      th.classList.add('sorted');
      th.textContent += state.sortDir < 0 ? ' ↓' : ' ↑';
    }
    th.title = headerTooltip(c.key);
    th.onclick = () => {
      if (state.sortKey === c.key) state.sortDir *= -1;
      else { state.sortKey = c.key; state.sortDir = -1; }
      sortFiltered(); state.page = 1; renderTable();
    };
    tr.appendChild(th);
  });
  document.querySelector('#pools-table thead').replaceChildren(tr);
}

function headerTooltip(key) {
  const t = {
    apy: 'APY total actual (base por fees + recompensas de incentivos)',
    apyMean30d: 'APY medio de los últimos 30 días',
    fees: 'Fees 24h: volumen × comisión del pool, o TVL × APY base / 365 si no se conoce la comisión',
    created: 'Fecha de creación del pool (GeckoTerminal, se completa en segundo plano)',
    mcap: 'Market cap del token base; si no está verificado, FDV (GeckoTerminal)',
    score: 'Fiabilidad del APY 0-100: ¿el rendimiento anunciado es real y se repite? Regularidad histórica, comisiones reales vs incentivos, actividad, profundidad y tipo de par. NO mide rentabilidad: no incluye impermanent loss ni gas. Un * indica valor parcial (sin histórico, no comparable)',
  };
  return t[key] || 'Click para ordenar';
}

function scoreClass(s) { return s >= 65 ? 'score-high' : s >= 40 ? 'score-mid' : 'score-low'; }

// Fiabilidad con la regularidad ya cargada, si la hay. Mientras no esté, el número
// es parcial y se marca como tal: no es comparable con los pools que sí la tienen.
function reliabilityOf(p) {
  return computeReliability(p, { regularity: state.regularity.get(p.pool) });
}

// Histórico de APY de las filas visibles (DefiLlama, gratis y sin rate limit).
// Solo para pools indexados: los `gt:` no están en DefiLlama y quedan parciales.
async function loadRegularity(rows) {
  state.regGen++;
  const gen = state.regGen;
  const pending = rows.filter(p => !state.regularity.has(p.pool) && !String(p.pool).startsWith('gt:'));
  rows.filter(p => String(p.pool).startsWith('gt:')).forEach(p => state.regularity.set(p.pool, null));
  const worker = async () => {
    while (pending.length) {
      if (gen !== state.regGen) return;
      const p = pending.shift();
      try {
        const chart = await fetchPoolChart(p.pool);
        state.regularity.set(p.pool, apyRegularity(chart));
      } catch { state.regularity.set(p.pool, null); }
      if (gen === state.regGen) updateScoreCell(p);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function updateScoreCell(p) {
  const td = document.querySelector(`tr[data-pool="${p.pool}"] [data-col="score"]`);
  if (td) td.innerHTML = scoreCellHtml(p);
}

function scoreCellHtml(p) {
  const r = reliabilityOf(p);
  const loading = !state.regularity.has(p.pool) && !String(p.pool).startsWith('gt:');
  if (loading) return '<span class="gt-pending">…</span>';
  return `<span class="score-pill ${scoreClass(r.score)}${r.partial ? ' partial' : ''}" title="${escapeHtml(
    r.parts.map(x => `${x.label}: ${x.pts > 0 ? '+' : ''}${x.pts}`).join(' · ') +
    (r.partial ? ' — PARCIAL: sin histórico de APY, no comparable' : ''))}">${r.score}${r.partial ? '*' : ''}</span>`;
}

function rowHtml(p) {
  const ch = chainByLlama[p.chain];
  const fees = estFees24h(p);
  const rewardShare = p.apy > 0 && p.apyReward ? p.apyReward / p.apy : 0;
  const e = state.enriched.get(p.pool);
  const createdCell = e === undefined ? '<span class="gt-pending">…</span>'
    : (e?.createdAt ? fmtDate(e.createdAt) : '<span class="muted">—</span>');
  const mcapCell = e === undefined ? '<span class="gt-pending">…</span>'
    : (e ? fmtUsd(e.mcap ?? e.fdv) + (e.mcap == null && e.fdv != null ? '<span class="muted"> FDV</span>' : '') : '<span class="muted">—</span>');
  return `
    <td><span class="pool-name">${escapeHtml(p.symbol)}</span>${p.poolMeta ? `<span class="fee-badge">${escapeHtml(p.poolMeta)}</span>` : ''}</td>
    <td><span class="chain-cell"><span class="dot" style="background:${ch?.color || '#888'}"></span>${escapeHtml(ch?.label || p.chain)}</span></td>
    <td>${escapeHtml(prettyProject(p.project))}</td>
    <td><span class="apy-main">${fmtPct(p.apy)}</span>${p.aprSource === 'gt-fees24h' ? '<div class="apy-sub">fees 24h anual.</div>' : rewardShare > 0 ? `<div class="apy-sub${rewardShare > 0.5 ? ' reward-flag' : ''}">${Math.round(rewardShare * 100)}% incentivos</div>` : ''}</td>
    <td>${fmtPct(p.apyMean30d)}</td>
    <td>${fmtUsd(p.tvlUsd)}</td>
    <td>${fmtUsd(p.volumeUsd1d)}</td>
    <td>${fmtUsd(p.volumeUsd7d)}</td>
    <td>${fmtUsd(fees)}</td>
    <td data-col="created">${createdCell}</td>
    <td data-col="mcap">${mcapCell}</td>
    <td data-col="score">${scoreCellHtml(p)}</td>`;
}

function renderTable() {
  renderHeader();
  const tbody = document.querySelector('#pools-table tbody');
  const start = (state.page - 1) * PAGE_SIZE;
  const rows = state.filtered.slice(start, start + PAGE_SIZE);
  tbody.replaceChildren(...rows.map(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = rowHtml(p);
    tr.onclick = () => { setUrlPool(p.pool); openDetail(p, state.enriched.get(p.pool)); };
    tr.dataset.pool = p.pool;
    return tr;
  }));
  renderPagination();
  renderSummary();
  enrichVisible(rows);
  loadRegularity(rows);
}

function renderPagination() {
  const totalPages = Math.max(1, Math.ceil(state.filtered.length / PAGE_SIZE));
  state.page = Math.min(state.page, totalPages);
  const el = document.getElementById('pagination');
  el.innerHTML = '';
  const mk = (txt, page, disabled) => {
    const b = document.createElement('button');
    b.textContent = txt; b.disabled = disabled;
    b.onclick = () => { state.page = page; renderTable(); window.scrollTo({ top: 0 }); };
    return b;
  };
  el.appendChild(mk('‹ Anterior', state.page - 1, state.page <= 1));
  const span = document.createElement('span');
  span.textContent = `Página ${state.page} de ${totalPages} · ${state.filtered.length.toLocaleString('es-ES')} pools`;
  el.appendChild(span);
  el.appendChild(mk('Siguiente ›', state.page + 1, state.page >= totalPages));
}

function renderSummary() {
  const f = state.filtered;
  const tvl = f.reduce((a, p) => a + (p.tvlUsd || 0), 0);
  const vol = f.reduce((a, p) => a + (p.volumeUsd1d || 0), 0);
  const apys = f.map(p => p.apy).filter(v => v != null).sort((a, b) => a - b);
  const med = apys.length ? apys[Math.floor(apys.length / 2)] : null;
  document.getElementById('summary-bar').innerHTML =
    `<span><b>${f.length.toLocaleString('es-ES')}</b> pools</span>` +
    `<span>TVL agregado <b>${fmtUsd(tvl)}</b></span>` +
    `<span>Volumen 24h <b>${fmtUsd(vol)}</b></span>` +
    `<span>APY mediano <b class="${signClass(med)}">${fmtPct(med)}</b></span>` +
    gtUniverseNote() + stockFilterNote() +
    (state.hiddenBySearch > 0
      ? `<span class="hidden-note">⚠ ${state.hiddenBySearch} pool${state.hiddenBySearch > 1 ? 's' : ''} de tu búsqueda ocultos por filtros (APY anómalo, TVL mínimo o "solo LP")</span>`
      : '');
}

function stockFilterNote() {
  if (!state.onlyStocks) return '';
  if (state.stockSymsState === 'loading') return '<span class="hidden-note"><span class="spinner"></span>Cargando la lista de RWA de CoinGecko…</span>';
  if (state.stockSymsState === 'error') return '<span class="hidden-note">⚠ No se pudo cargar la lista de RWA de CoinGecko.</span>';
  return state.stockSyms ? `<span class="hidden-note">Filtrando por ${state.stockSyms.size} tickers de RWA (CoinGecko): algún símbolo genérico puede colar un token que no lo sea</span>` : '';
}

function gtUniverseNote() {
  const sel = [...state.selectedChains].filter(gtCompletes);
  const loading = sel.filter(k => state.gtUniverseState.get(k) === 'loading').map(k => chainByKey[k].label);
  if (loading.length) return `<span class="hidden-note"><span class="spinner"></span>Cargando pools de ${escapeHtml(loading.join(', '))} desde GeckoTerminal…</span>`;
  const failed = sel.filter(k => state.gtUniverseState.get(k) === 'error').map(k => chainByKey[k].label);
  if (failed.length) return `<span class="hidden-note">⚠ No se pudieron cargar los pools de ${escapeHtml(failed.join(', '))} desde GeckoTerminal.</span>`;
  const n = sel.reduce((a, k) => a + (state.gtUniverse.get(k)?.length || 0), 0);
  return n ? `<span class="hidden-note">${n} pools vía GeckoTerminal: su APR es el de las fees de 24h anualizadas, sin incentivos ni histórico</span>` : '';
}

function renderChips() {
  const wrap = document.getElementById('chain-chips');
  wrap.innerHTML = '';
  const available = new Set(state.pools.map(p => p.chain));
  CHAINS.forEach(c => {
    if (!available.has(c.llama) && !c.alwaysShow) return;
    const chip = document.createElement('span');
    chip.className = 'chip' + (state.selectedChains.has(c.key) ? ' active' : '');
    if (!available.has(c.llama)) {
      if (c.gtUniverse) {
        chip.title = 'DefiLlama no indexa esta red: los pools se cargan desde GeckoTerminal al seleccionarla';
      } else {
        chip.style.opacity = '.5';
        chip.title = 'DefiLlama aún no indexa pools en esta red';
      }
    }
    chip.style.setProperty('--chip-color', c.color);
    chip.innerHTML = `<span class="dot"></span>${escapeHtml(c.label)}`;
    chip.onclick = () => {
      if (state.selectedChains.has(c.key)) state.selectedChains.delete(c.key);
      else state.selectedChains.add(c.key);
      chip.classList.toggle('active');
      refresh();
    };
    wrap.appendChild(chip);
  });
  const all = document.createElement('span');
  const allKeys = CHAINS.filter(c => available.has(c.llama)).map(c => c.key);
  all.className = 'chip toggle-all';
  all.textContent = state.selectedChains.size >= allKeys.length ? 'Ninguna' : 'Todas';
  all.onclick = () => {
    if (state.selectedChains.size >= allKeys.length) state.selectedChains.clear();
    else allKeys.forEach(k => state.selectedChains.add(k));
    renderChips(); refresh();
  };
  wrap.appendChild(all);
}

function renderDexFilter() {
  const sel = document.getElementById('dex-filter');
  const llamaNames = new Set([...state.selectedChains].map(k => chainByKey[k]?.llama));
  const counts = new Map();
  state.pools.forEach(p => {
    if (llamaNames.has(p.chain) && (!state.onlyLp || p.exposure === 'multi')) {
      counts.set(p.project, (counts.get(p.project) || 0) + 1);
    }
  });
  const current = state.dex;
  sel.innerHTML = '<option value="">Todos los DEX</option>';
  [...counts.entries()].sort((a, b) => b[1] - a[1]).forEach(([proj, n]) => {
    const o = document.createElement('option');
    o.value = proj;
    o.textContent = `${prettyProject(proj)} (${n})`;
    sel.appendChild(o);
  });
  sel.value = counts.has(current) ? current : '';
  state.dex = sel.value;
}

// ---------- enriquecimiento GT (fecha creación + mcap) en segundo plano ----------

async function enrichVisible(rows) {
  gtClearPending();
  state.enrichGen++;
  const gen = state.enrichGen;
  for (const p of rows) {
    if (state.enriched.has(p.pool)) continue;
    const ch = chainByLlama[p.chain];
    if ((!ch?.gt && !ch?.ds) || p.exposure !== 'multi') { state.enriched.set(p.pool, null); updateRowCells(p); continue; }
    try {
      const match = await matchAnyPool(p, ch);
      if (gen !== state.enrichGen) return; // la página cambió
      state.enriched.set(p.pool, match);
      updateRowCells(p);
    } catch (e) {
      if (e.message === 'cancelled') return;
      state.enriched.set(p.pool, null);
      updateRowCells(p);
    }
  }
}

function updateRowCells(p) {
  const tr = document.querySelector(`tr[data-pool="${p.pool}"]`);
  if (!tr) return;
  const e = state.enriched.get(p.pool);
  const created = tr.querySelector('[data-col="created"]');
  const mcap = tr.querySelector('[data-col="mcap"]');
  if (created) created.innerHTML = e?.createdAt ? fmtDate(e.createdAt) : '<span class="muted">—</span>';
  if (mcap) mcap.innerHTML = e ? fmtUsd(e.mcap ?? e.fdv) + (e && e.mcap == null && e.fdv != null ? '<span class="muted"> FDV</span>' : '') : '<span class="muted">—</span>';
}

// ---------- ciclo principal ----------

function refresh() {
  ensureGtUniverse();
  applyFilters();
  state.page = 1;
  renderDexFilter();
  renderTable();
}

function bindControls() {
  let t;
  document.getElementById('search').addEventListener('input', e => {
    clearTimeout(t);
    t = setTimeout(() => { state.search = e.target.value.trim(); refresh(); }, 250);
  });
  document.getElementById('dex-filter').addEventListener('change', e => { state.dex = e.target.value; refresh(); });
  document.getElementById('tvl-min').addEventListener('change', e => { state.tvlMin = +e.target.value; refresh(); });
  document.getElementById('only-lp').addEventListener('change', e => { state.onlyLp = e.target.checked; refresh(); });
  document.getElementById('no-outliers').addEventListener('change', e => { state.noOutliers = e.target.checked; refresh(); });
  document.getElementById('only-stable').addEventListener('change', e => { state.onlyStable = e.target.checked; refresh(); });
  document.getElementById('only-blue').addEventListener('change', e => { state.onlyBlue = e.target.checked; refresh(); });
  document.getElementById('gt-complete').addEventListener('change', e => {
    state.gtComplete = e.target.checked;
    rebuildUniverse();
    refresh();
  });
  document.getElementById('only-stocks').addEventListener('change', e => {
    state.onlyStocks = e.target.checked;
    if (state.onlyStocks && !state.stockSyms && state.stockSymsState !== 'loading') {
      state.stockSymsState = 'loading';
      fetchRwaSymbols().then(syms => {
        state.stockSyms = syms;
        state.stockSymsState = 'ok';
        refresh();
      }).catch(() => { state.stockSymsState = 'error'; renderSummary(); });
    }
    refresh();
  });
  document.getElementById('refresh-btn').addEventListener('click', () => load(true));
  document.getElementById('positions-btn').addEventListener('click', openPositions);
  updateBadge();
  bindAdvancedFilters();
}

// ---------- modal de filtros avanzados ----------

const ADV_INPUTS = [
  ['adv-apr-min', 'aprMin'], ['adv-apr-max', 'aprMax'],
  ['adv-tvl-min', 'tvlMin'], ['adv-tvl-max', 'tvlMax'],
  ['adv-vol-min', 'volMin'], ['adv-vol-max', 'volMax'],
  ['adv-fees-min', 'feesMin'], ['adv-fees-max', 'feesMax'],
  ['adv-mcap-min', 'mcapMin'], ['adv-mcap-max', 'mcapMax'],
  ['adv-score-min', 'scoreMin'],
];

function bindAdvancedFilters() {
  const overlay = document.getElementById('adv-overlay');
  const btn = document.getElementById('adv-btn');
  const open = () => {
    ADV_INPUTS.forEach(([id, key]) => {
      document.getElementById(id).value = state.adv[key] ?? '';
    });
    overlay.classList.remove('hidden');
  };
  const close = () => overlay.classList.add('hidden');
  btn.onclick = open;
  document.getElementById('adv-close').onclick = close;
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !overlay.classList.contains('hidden')) close(); });
  document.getElementById('adv-apply').onclick = () => {
    ADV_INPUTS.forEach(([id, key]) => {
      const v = document.getElementById(id).value.trim();
      state.adv[key] = v === '' ? null : +v;
    });
    updateAdvBtn();
    close();
    refresh();
  };
  document.getElementById('adv-clear').onclick = () => {
    ADV_INPUTS.forEach(([id, key]) => { document.getElementById(id).value = ''; state.adv[key] = null; });
    updateAdvBtn();
    refresh();
  };
}

function updateAdvBtn() {
  const n = Object.values(state.adv).filter(v => v != null).length;
  const btn = document.getElementById('adv-btn');
  btn.classList.toggle('has-filters', n > 0);
  btn.textContent = n > 0 ? `⚙ Filtros avanzados (${n})` : '⚙ Filtros avanzados';
}

async function load(force = false) {
  const banner = document.getElementById('loading-banner');
  const table = document.getElementById('pools-table');
  banner.style.display = '';
  banner.innerHTML = '<span class="spinner"></span>Cargando universo de pools desde DefiLlama…';
  table.style.display = 'none';
  try {
    state.llamaPools = await fetchAllPools(force);
    rebuildUniverse();
    banner.style.display = 'none';
    table.style.display = '';
    document.getElementById('data-status').textContent =
      `${state.pools.length.toLocaleString('es-ES')} pools · actualizado ${new Date().toLocaleTimeString('es-ES')}`;
    renderChips();
    refresh();
    abrirPoolDeLaUrl();
  } catch (e) {
    banner.innerHTML = `⚠ Error cargando datos: ${escapeHtml(e.message)}. <a href="#" onclick="location.reload();return false">Reintentar</a>`;
  }
}

// ---------- enlace directo a un pool (?pool=…) ----------
// POR QUÉ: un análisis solo sirve si se puede señalar. Con 15.000 pools en 14 redes,
// decirle a alguien «busca XAUT0-USDT en Arbitrum y filtra por Uniswap» no es
// compartir un análisis; un enlace sí lo es. El identificador es el del propio pool
// (id de DefiLlama, o cg:red:dirección para los que vienen de GeckoTerminal).

const urlPool = () => new URLSearchParams(location.search).get('pool');

function setUrlPool(id) {
  const u = new URL(location.href);
  if (id) u.searchParams.set('pool', id); else u.searchParams.delete('pool');
  history.replaceState(null, '', u);
}

document.addEventListener('detail-closed', () => setUrlPool(null));

function abrirPoolDeLaUrl() {
  const id = urlPool();
  if (!id) return;
  const p = state.pools.find(x => x.pool === id);
  if (!p) {
    // El enlace puede apuntar a un pool de GeckoTerminal de una red que no está
    // cargada. Mejor decirlo que dejar al usuario mirando la lista sin saber por qué.
    setUrlPool(null);
    document.getElementById('data-status').textContent +=
      ' · el enlace apuntaba a un pool que no está en el universo cargado';
    return;
  }
  openDetail(p, state.enriched.get(p.pool));
}

// el comparador lee el universo ya cargado, sin pedir nada a las APIs
setUniverse(() => ({ pools: state.pools, regularity: state.regularity }));

bindControls();
load();
