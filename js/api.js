// Clientes de datos.
// - DefiLlama Yields (sin key): listado completo de pools + histórico APY/TVL diario.
// - CoinGecko (datos on-chain y categorías): direcciones, fee tier, mcap/FDV, fecha
//   de creación, OHLCV. Todas las llamadas pasan por una cola con espaciado y se
//   cachean en localStorage.
//
// La clave de CoinGecko NO existe en el navegador: el front llama a /cg/... y es
// serve.py quien reenvía a pro-api.coingecko.com añadiendo la cabecera con la clave,
// que vive solo en la variable de entorno CG_PRO_KEY del servidor.

import { GAS_RPC, GAS_UNITS_ROUNDTRIP, CG_RWA_CATEGORIES, CG_LST_CATEGORIES, stablePairKind } from './config.js';

const LLAMA_POOLS = 'https://yields.llama.fi/pools';
const LLAMA_CHART = 'https://yields.llama.fi/chart/';
const GT_BASE = '/cg/onchain';
const GT_HEADERS = { accept: 'application/json' };
// El plan Analyst permite muchas más peticiones por minuto que el Demo (que obligaba
// a 2,1 s). Si aparecieran 429, subir este valor.
const GT_SPACING_MS = 400;

// ---------- DefiLlama ----------

let _pools = null;
let _poolsAt = 0;

export async function fetchAllPools(force = false) {
  if (_pools && !force && Date.now() - _poolsAt < 10 * 60e3) return _pools;
  const res = await fetch(LLAMA_POOLS);
  if (!res.ok) throw new Error('DefiLlama /pools HTTP ' + res.status);
  const json = await res.json();
  _pools = json.data;
  _poolsAt = Date.now();
  return _pools;
}

export function poolsFetchedAt() { return _poolsAt; }

const _charts = new Map();
export async function fetchPoolChart(poolId) {
  if (_charts.has(poolId)) return _charts.get(poolId);
  const res = await fetch(LLAMA_CHART + poolId);
  if (!res.ok) throw new Error('DefiLlama /chart HTTP ' + res.status);
  const json = await res.json();
  _charts.set(poolId, json.data);
  return json.data;
}

// ---------- Comisión real del pool, leída del contrato ----------
// El nombre del pool en GeckoTerminal da la comisión BRUTA del swap, pero Uniswap V3
// permite activar un "protocol fee" que se queda una parte y el LP NO cobra.
// En Robinhood Chain está activado (25% en los pools de 0.05% y 0.01%), así que sin
// esto el APR se sobreestima. Solo se aplica si slot0() tiene la forma exacta de
// Uniswap V3: los forks (Ramses, Slipstream…) usan otra estructura y darían basura.
const SEL = {
  fee: '0xddca3f43', slot0: '0x3850c7bd', liquidity: '0x1a686502',
  token0: '0x0dfe1681', token1: '0xd21220a7', decimals: '0x313ce567',
};

const ethCall = (rpc, to, data) => fetch(rpc, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }),
}).then(x => x.json()).then(r => (r?.result && r.result !== '0x' ? r.result : null));

// Estado del pool leído del contrato: comisión, protocol fee y — lo importante para
// la precisión — la LIQUIDEZ ACTIVA en el tick actual y el precio en crudo. Con eso
// se puede estimar cuánto cobraría un rango concreto frente a la media del pool.
export async function fetchUniV3FeeInfo(chainKey, address) {
  const cfg = GAS_RPC[chainKey];
  if (!cfg?.rpc || !/^0x[0-9a-fA-F]{40}$/.test(address || '')) return null;
  const call = d => ethCall(cfg.rpc, address, d);
  let feeHex, slot0, liqHex, t0Hex, t1Hex;
  try {
    [feeHex, slot0, liqHex, t0Hex, t1Hex] = await Promise.all(
      [SEL.fee, SEL.slot0, SEL.liquidity, SEL.token0, SEL.token1].map(call));
  } catch { return null; }
  if (!feeHex) return null;
  const feePct = parseInt(feeHex, 16) / 10000;

  const words = (slot0 || '').slice(2).match(/.{64}/g) || [];
  let out = { feePct, layout: 'unknown' };
  if (words.length === 7) {
    const fp = parseInt(words[5], 16);
    const f0 = fp & 0xf, f1 = fp >> 4;
    const valid = v => v === 0 || (v >= 4 && v <= 10); // rango permitido por Uniswap V3
    if (fp >= 0 && fp <= 255 && valid(f0) && valid(f1)) {
      const share = v => (v === 0 ? 1 : 1 - 1 / v);
      // media de ambos sentidos del swap (el protocol fee se fija por token)
      out = { feePct, layout: 'univ3', f0, f1, lpShare: (share(f0) + share(f1)) / 2 };
    }
  }
  if (out.layout !== 'univ3' || !liqHex || !t0Hex || !t1Hex) return out;

  // liquidez activa y precio en unidades crudas (token1 por token0)
  try {
    const token0 = '0x' + t0Hex.slice(26), token1 = '0x' + t1Hex.slice(26);
    const [d0, d1] = await Promise.all([token0, token1].map(t => ethCall(cfg.rpc, t, SEL.decimals)));
    const dec0 = parseInt(d0, 16), dec1 = parseInt(d1, 16);
    const sq = Number(BigInt('0x' + words[0])) / 2 ** 96;
    const L = Number(BigInt(liqHex));
    if (!(L > 0) || !(sq > 0) || !Number.isFinite(dec0) || !Number.isFinite(dec1)) return out;
    return { ...out, L, pRaw: sq * sq, dec0, dec1, token0, token1 };
  } catch { return out; }
}

// ---------- RWA: activos del mundo real tokenizados (categorías de CoinGecko) ----------

const CG_BASE = '/cg';

// v2 en la clave: cambia al ampliar las categorías con materias primas, si no el
// caché de 24 h seguiría sirviendo la lista vieja sin oro ni plata.
export const fetchRwaSymbols = () => symbolsOfCategories('rwasyms:v2', CG_RWA_CATEGORIES);
export const fetchLstSymbols = () => symbolsOfCategories('lstsyms:v1', CG_LST_CATEGORIES);

async function symbolsOfCategories(key, cats) {
  const cached = cacheGet(key);
  if (cached) return new Set(cached);
  const syms = new Set();
  // Las categorías van en paralelo y solo sus páginas en serie: encadenarlas todas
  // costaba unos 30 s, y el usuario mira una tabla vacía mientras tanto. El plan
  // Analyst aguanta de sobra cinco peticiones a la vez.
  await Promise.all(cats.map(async cat => {
    for (let page = 1; page <= 3; page++) {
      let list;
      try {
        const res = await fetch(`${CG_BASE}/coins/markets?vs_currency=usd&category=${cat}&per_page=250&page=${page}`, { headers: GT_HEADERS });
        if (!res.ok) break;
        list = await res.json();
      } catch { break; }
      if (!Array.isArray(list) || !list.length) break;
      list.forEach(c => { if (c.symbol) syms.add(String(c.symbol).toUpperCase()); });
      if (list.length < 250) break;
      await sleep(GT_SPACING_MS);
    }
  }));
  if (!syms.size) throw new Error('sin símbolos para ' + key);
  cacheSet(key, [...syms], 24 * 3600e3);
  return syms;
}

// ---------- Gas real de la red (eth_gasPrice × gas medido × precio nativo) ----------

const _gas = new Map();
export async function fetchGasUsd(chainKey) {
  const cfg = GAS_RPC[chainKey];
  if (!cfg) return null;
  const hit = _gas.get(chainKey);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.v;
  if (cfg.fixedNative) {
    const priceRes = await fetch('https://coins.llama.fi/prices/current/' + cfg.native).then(r => r.json());
    const native = priceRes.coins?.[cfg.native];
    if (!native?.price) return null;
    const v = { usd: cfg.fixedNative * native.price, fixed: true, label: cfg.fixedLabel, nativePrice: native.price, nativeSymbol: native.symbol };
    _gas.set(chainKey, { at: Date.now(), v });
    return v;
  }
  const [rpcRes, priceRes] = await Promise.all([
    fetch(cfg.rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_gasPrice', params: [] }) }).then(r => r.json()),
    fetch('https://coins.llama.fi/prices/current/' + cfg.native).then(r => r.json()),
  ]);
  const gwei = parseInt(rpcRes.result, 16) / 1e9;
  const native = priceRes.coins?.[cfg.native];
  if (!(gwei >= 0) || !native?.price) return null;
  const v = { usd: gwei * 1e-9 * GAS_UNITS_ROUNDTRIP * native.price, gwei, nativePrice: native.price, nativeSymbol: native.symbol, units: GAS_UNITS_ROUNDTRIP };
  _gas.set(chainKey, { at: Date.now(), v });
  return v;
}

// ---------- Cache localStorage con TTL ----------

function cacheGet(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { exp, v } = JSON.parse(raw);
    if (Date.now() > exp) { localStorage.removeItem(key); return null; }
    return v;
  } catch { return null; }
}

function cacheSet(key, v, ttlMs) {
  try {
    localStorage.setItem(key, JSON.stringify({ exp: Date.now() + ttlMs, v }));
  } catch {
    // cuota llena: purga claves gt: y reintenta una vez
    try {
      Object.keys(localStorage).filter(k => k.startsWith('gt:')).forEach(k => localStorage.removeItem(k));
      localStorage.setItem(key, JSON.stringify({ exp: Date.now() + ttlMs, v }));
    } catch { /* sin cache */ }
  }
}

// ---------- Cola GeckoTerminal ----------

const queue = [];
let processing = false;
let generation = 0;

export function gtClearPending() { generation++; }

export function gtQueueLength() { return queue.length; }

export function gtFetch(path, { ttl = 10 * 60e3, priority = false } = {}) {
  const key = 'gt:' + path;
  const cached = cacheGet(key);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve, reject) => {
    // priority true: no se cancela y adelanta cola (lo que el usuario está mirando).
    // priority 'keep': no se cancela pero espera su turno (cargas de fondo largas).
    const item = { path, key, ttl, resolve, reject, gen: generation, priority };
    if (priority === true) queue.unshift(item); else queue.push(item);
    processQueue();
  });
}

async function processQueue() {
  if (processing) return;
  processing = true;
  while (queue.length) {
    const item = queue.shift();
    if (item.gen !== generation && !item.priority) {
      item.reject(new Error('cancelled'));
      continue;
    }
    // otra pestaña puede haberlo cacheado mientras esperaba
    const cached = cacheGet(item.key);
    if (cached) { item.resolve(cached); continue; }
    try {
      const data = await gtRequest(item.path);
      cacheSet(item.key, data, item.ttl);
      item.resolve(data);
    } catch (e) {
      item.reject(e);
    }
    await sleep(GT_SPACING_MS);
  }
  processing = false;
}

async function gtRequest(path, attempt = 0) {
  let res;
  try {
    res = await fetch(GT_BASE + path, { headers: GT_HEADERS });
  } catch (e) {
    // los 429 de GT a veces llegan sin cabeceras CORS y el navegador los reporta
    // como error de red ("Failed to fetch"): tratar como rate limit y reintentar
    if (attempt < 3) {
      await sleep(20000 * (attempt + 1));
      return gtRequest(path, attempt + 1);
    }
    throw e;
  }
  if (res.status === 429 && attempt < 3) {
    await sleep(15000 * (attempt + 1));
    return gtRequest(path, attempt + 1);
  }
  if (!res.ok) throw new Error('GeckoTerminal HTTP ' + res.status + ' ' + path);
  return res.json();
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Endpoints GT ----------

export function gtSearchPools(query, network, opts = {}) {
  const q = encodeURIComponent(query);
  return gtFetch(`/search/pools?query=${q}&network=${network}&include=base_token,quote_token,dex&page=1`,
    { ttl: 24 * 3600e3, ...opts });
}

export function gtPool(network, address, opts = {}) {
  return gtFetch(`/networks/${network}/pools/${address}?include=base_token,quote_token,dex`,
    { ttl: 5 * 60e3, ...opts });
}

export function gtOhlcv(network, poolAddress, { days = 180, currency = 'token' } = {}, opts = {}) {
  return gtFetch(`/networks/${network}/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${days}&currency=${currency}`,
    { ttl: 3600e3, ...opts });
}

// ---------- Universo de pools vía GeckoTerminal ----------
// Para redes que DefiLlama no cubre (CHAINS con gtUniverse). Se construye un registro
// con la misma forma que el de DefiLlama, pero el APR NO es el que publica el protocolo:
// es el APR orgánico implícito de las fees de las últimas 24h anualizadas
// (volumen24h × comisión / TVL × 365). No incluye incentivos y es muy volátil.

const GT_UNIVERSE_PAGES = 10;

function gtUniverseRecord(d, inc, network, llamaChain) {
  const at = d.attributes || {};
  const rel = d.relationships || {};
  const tok = r => {
    const t = inc[r?.data?.id];
    return t ? { symbol: t.attributes.symbol, address: t.attributes.address, name: t.attributes.name } : null;
  };
  const base = tok(rel.base_token), quote = tok(rel.quote_token);
  if (!base || !quote) return null;
  const dexId = String(rel.dex?.data?.id || 'dex').replace(new RegExp(`-${network}$`), '');
  const feeM = /(\d+(?:\.\d+)?)\s*%/.exec(at.name || '');
  const feePct = feeM ? parseFloat(feeM[1]) : null;
  const tvlUsd = at.reserve_in_usd != null ? +at.reserve_in_usd : null;
  const vol24h = at.volume_usd?.h24 != null ? +at.volume_usd.h24 : null;
  // fees/día = vol × fee%/100 → anualizado sobre TVL en % = vol × fee% × 365 / TVL
  const apyBase = feePct != null && vol24h != null && tvlUsd > 0 ? vol24h * feePct * 365 / tvlUsd : null;
  const stableKind = stablePairKind([base.symbol, quote.symbol]);
  const match = {
    source: 'geckoterminal', address: at.address, name: at.name, dexId, dexName: dexId,
    createdAt: at.pool_created_at || null,
    fdv: at.fdv_usd != null ? +at.fdv_usd : null,
    mcap: at.market_cap_usd != null ? +at.market_cap_usd : null,
    reserve: tvlUsd, vol24h,
    vol6h: at.volume_usd?.h6 != null ? +at.volume_usd.h6 : null,
    vol1h: at.volume_usd?.h1 != null ? +at.volume_usd.h1 : null,
    priceChange: at.price_change_percentage || {},
    txns24h: at.transactions?.h24 || null,
    baseToken: base, quoteToken: quote,
    basePriceUsd: at.base_token_price_usd != null ? +at.base_token_price_usd : null,
    quotePriceUsd: at.quote_token_price_usd != null ? +at.quote_token_price_usd : null,
    priceBaseInQuote: at.base_token_price_quote_token != null ? +at.base_token_price_quote_token : null,
    feePct,
  };
  return {
    pool: `gt:${network}:${at.address}`,
    chain: llamaChain,
    project: dexId,
    symbol: `${base.symbol}-${quote.symbol}`,
    poolMeta: feePct != null ? feePct + '%' : null,
    tvlUsd, volumeUsd1d: vol24h, volumeUsd7d: null,
    apy: apyBase, apyBase, apyReward: null, apyMean30d: null,
    exposure: 'multi', outlier: false,
    // DefiLlama no cubre estos pools: la clasificación stable/IL se deduce del par
    stablecoin: stableKind != null,
    ilRisk: stableKind === 'same' ? 'no' : 'yes',
    stablePairKind: stableKind,
    predictions: null,
    underlyingTokens: [base.address, quote.address],
    aprSource: 'gt-fees24h', // marca: APR estimado, sin incentivos ni histórico
    gtMatch: match,
  };
}

// onPage(poolsAcumulados, pagina) se llama tras cada página: la tabla se puede ir
// pintando sin esperar a las 10 (el rate limit de CoinGecko puede tardar minutos).
export async function fetchGtUniverse(chain, onPage) {
  const net = chain.gt;
  const out = [];
  for (let page = 1; page <= GT_UNIVERSE_PAGES; page++) {
    let res;
    try {
      // 'keep': la cola cancela lo pendiente cada vez que se repinta la tabla
      // (gtClearPending) y esta carga no debe morir por eso, pero tampoco debe
      // adelantar a lo que pida la ficha de detalle que el usuario tenga abierta
      res = await gtFetch(`/networks/${net}/pools?page=${page}&include=base_token,quote_token,dex&sort=h24_volume_usd_desc`, { ttl: 10 * 60e3, priority: 'keep' });
    } catch (e) {
      if (e.message === 'cancelled') throw e;
      break; // sin más páginas o error puntual: se devuelve lo obtenido
    }
    const data = res.data || [];
    if (!data.length) break;
    const inc = {};
    (res.included || []).forEach(i => { inc[i.id] = i; });
    data.forEach(d => {
      const r = gtUniverseRecord(d, inc, net, chain.llama);
      if (r) out.push(r);
    });
    if (onPage) { try { onPage(out, page); } catch { /* el render no debe parar la carga */ } }
    if (data.length < 20) break;
  }
  return out;
}

// ---------- DexScreener (fallback, sin key, rate limit generoso) ----------

const DS_BASE = 'https://api.dexscreener.com';

export async function dsSearchPairs(query) {
  const key = 'ds:search:' + query.toLowerCase();
  const cached = cacheGet(key);
  if (cached) return cached;
  const res = await fetch(`${DS_BASE}/latest/dex/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error('DexScreener HTTP ' + res.status);
  const json = await res.json();
  const pairs = json.pairs || [];
  cacheSet(key, pairs, 3600e3);
  return pairs;
}

// Perfil del par: logo del token, webs y redes sociales (campo `info` del pair)
export async function dsPair(dsChain, pairAddress) {
  const key = 'ds:pair:' + dsChain + ':' + pairAddress;
  const cached = cacheGet(key);
  if (cached) return cached;
  const res = await fetch(`${DS_BASE}/latest/dex/pairs/${dsChain}/${pairAddress}`);
  if (!res.ok) throw new Error('DexScreener HTTP ' + res.status);
  const json = await res.json();
  const pair = (json.pairs || [])[0] || null;
  cacheSet(key, pair, 6 * 3600e3);
  return pair;
}

function parsePoolFromDS(pair) {
  const tok = t => t ? { symbol: t.symbol, address: t.address, name: t.name } : null;
  return {
    source: 'dexscreener',
    address: pair.pairAddress,
    name: `${pair.baseToken?.symbol || '?'} / ${pair.quoteToken?.symbol || '?'}`,
    dexId: pair.dexId || null,
    dexName: pair.dexId || null,
    createdAt: pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString() : null,
    fdv: pair.fdv ?? null,
    mcap: pair.marketCap ?? null,
    reserve: pair.liquidity?.usd ?? null,
    vol24h: pair.volume?.h24 ?? null,
    vol6h: pair.volume?.h6 ?? null,
    vol1h: pair.volume?.h1 ?? null,
    priceChange: pair.priceChange || {},
    txns24h: pair.txns?.h24 || null,
    baseToken: tok(pair.baseToken),
    quoteToken: tok(pair.quoteToken),
    basePriceUsd: pair.priceUsd != null ? +pair.priceUsd : null,
    priceBaseInQuote: pair.priceNative != null ? +pair.priceNative : null,
    feePct: null,
    url: pair.url || null,
  };
}

// ---------- Matching pool DefiLlama -> pool GeckoTerminal / DexScreener ----------

// Devuelve un objeto normalizado { source, address, name, dexId, dexName, createdAt, fdv,
// mcap, reserve, vol24h, baseToken:{symbol,address}, quoteToken:{...}, feePct, ... }
// o null si no hay match fiable. Resultado cacheado por id de pool de DefiLlama.

const normId = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const symEq = (a, b) => {
  a = normId(a); b = normId(b);
  return a === b || a === 'w' + b || b === 'w' + a; // ETH ~ WETH, SOL ~ WSOL
};

function parsePoolFromGT(d, included) {
  const inc = {};
  (included || []).forEach(i => { inc[i.id] = i; });
  const at = d.attributes;
  const rel = d.relationships || {};
  const tok = r => {
    const id = r?.data?.id;
    const t = inc[id];
    return t ? { symbol: t.attributes.symbol, address: t.attributes.address, name: t.attributes.name } : null;
  };
  const dexId = rel.dex?.data?.id || null;
  return {
    address: at.address,
    name: at.name,
    dexId,
    dexName: inc[dexId]?.attributes?.name || dexId,
    createdAt: at.pool_created_at || null,
    fdv: at.fdv_usd != null ? +at.fdv_usd : null,
    mcap: at.market_cap_usd != null ? +at.market_cap_usd : null,
    reserve: at.reserve_in_usd != null ? +at.reserve_in_usd : null,
    vol24h: at.volume_usd?.h24 != null ? +at.volume_usd.h24 : null,
    vol6h: at.volume_usd?.h6 != null ? +at.volume_usd.h6 : null,
    vol1h: at.volume_usd?.h1 != null ? +at.volume_usd.h1 : null,
    priceChange: at.price_change_percentage || {},
    txns24h: at.transactions?.h24 || null,
    baseToken: tok(rel.base_token),
    quoteToken: tok(rel.quote_token),
    basePriceUsd: at.base_token_price_usd != null ? +at.base_token_price_usd : null,
    quotePriceUsd: at.quote_token_price_usd != null ? +at.quote_token_price_usd : null,
    priceBaseInQuote: at.base_token_price_quote_token != null ? +at.base_token_price_quote_token : null,
    feePct: at.pool_fee_percentage != null ? +at.pool_fee_percentage : null,
    lockedLiqPct: at.locked_liquidity_percentage != null ? +at.locked_liquidity_percentage : null,
  };
}

function scoreCandidate(llamaPool, p, syms, under, wantProj) {
  let score = 0;
  const cSyms = [p.baseToken?.symbol, p.quoteToken?.symbol];
  const cAddrs = [p.baseToken?.address, p.quoteToken?.address].map(a => String(a || '').toLowerCase());
  // símbolos del par (en cualquier orden)
  if (syms.length === 2 && symEq(cSyms[0], syms[0]) && symEq(cSyms[1], syms[1])) score += 3;
  if (syms.length === 2 && symEq(cSyms[0], syms[1]) && symEq(cSyms[1], syms[0])) score += 3;
  // direcciones de tokens de DefiLlama
  under.forEach(a => { if (a && cAddrs.includes(a)) score += 3; });
  // DEX coincide con el project de DefiLlama
  const dex = normId(p.dexId);
  if (dex && wantProj && (dex.includes(wantProj) || wantProj.includes(dex))) score += 2;
  // TVL comparable (mismo pool, no otro fee tier con liquidez muy distinta)
  if (p.reserve && llamaPool.tvlUsd) {
    const ratio = p.reserve / llamaPool.tvlUsd;
    if (ratio > 0.5 && ratio < 2) score += 2;
    else if (ratio > 0.2 && ratio < 5) score += 1;
  }
  // fee tier del nombre coincide con poolMeta ("0.05%")
  if (llamaPool.poolMeta && p.name && p.name.includes(llamaPool.poolMeta)) score += 1;
  return score;
}

function pickBest(llamaPool, candidates) {
  const syms = (llamaPool.symbol || '').split('-').filter(Boolean).slice(0, 2);
  const under = (llamaPool.underlyingTokens || []).map(a => String(a).toLowerCase());
  const wantProj = normId(llamaPool.project);
  let best = null, bestScore = -1;
  for (const p of candidates) {
    const score = scoreCandidate(llamaPool, p, syms, under, wantProj);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best && bestScore >= 5 ? best : null;
}

// Intenta GeckoTerminal primero (tiene OHLCV y fee tier); si no hay match, DexScreener.
export async function matchAnyPool(llamaPool, chain, opts = {}) {
  const cacheKey = 'match2:' + llamaPool.pool;
  const cached = cacheGet(cacheKey);
  if (cached !== null) return cached === 'none' ? null : cached;

  // migra la caché previa al fallback de DexScreener (eran matches de GeckoTerminal)
  const legacy = cacheGet('match:' + llamaPool.pool);
  if (legacy && legacy !== 'none') {
    const migrated = { source: 'geckoterminal', ...legacy };
    cacheSet(cacheKey, migrated, 24 * 3600e3);
    return migrated;
  }

  const syms = (llamaPool.symbol || '').split('-').filter(Boolean).slice(0, 2);
  const query = syms.join(' ');
  let result = null;

  if (chain?.gt) {
    try {
      const res = await gtSearchPools(query, chain.gt, opts);
      const candidates = (res.data || []).map(d => ({ source: 'geckoterminal', ...parsePoolFromGT(d, res.included) }));
      result = pickBest(llamaPool, candidates);
    } catch (e) {
      if (e.message === 'cancelled') throw e;
    }
  }

  if (!result && chain?.ds) {
    try {
      const pairs = await dsSearchPairs(query);
      const candidates = pairs.filter(p => p.chainId === chain.ds).map(parsePoolFromDS);
      result = pickBest(llamaPool, candidates);
    } catch { /* sin fallback */ }
  }

  cacheSet(cacheKey, result || 'none', 24 * 3600e3);
  return result;
}

export { parsePoolFromGT };
