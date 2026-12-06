// Universo de pools desde CoinGecko (plan Analyst), que sustituye a DefiLlama como
// fuente principal: megafiltro para el listado, info de token y top holders para el
// veredicto de riesgo.
//
// Todo pasa por gtFetch (api.js), que ya tiene cola, espaciado y caché, y que apunta
// al proxy local /cg — la clave vive solo en el servidor.

import { gtFetch, fetchAllPools } from './api.js';
import { stablePairKind } from './config.js';

export const SOL = 'solana';

// ---------- APR histórico: emparejar con DefiLlama ----------
// CoinGecko NO publica la comisión de los pools de Solana (comprobado: 0 de 20, ni
// en el nombre ni en el detalle), así que el APR no se puede calcular con su dato.
// DefiLlama sí publica APY y su histórico diario para ~3.700 pools LP de Solana.
// Se usa SOLO para eso; el universo, el riesgo y el precio siguen siendo CoinGecko.

const normSym = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const symKey = parts => parts.map(normSym).filter(Boolean).sort().join('-');
const dexBase = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '')
  .replace(/(dex|amm|clmm|dlmm|v\d+|cl|pools|solana)/g, '');

let _llamaIndex = null;
async function llamaIndex() {
  if (_llamaIndex) return _llamaIndex;
  const all = await fetchAllPools();
  const idx = new Map();
  all.forEach(p => {
    if (p.chain !== 'Solana' || p.exposure !== 'multi') return;
    const k = symKey((p.symbol || '').split('-'));
    if (!idx.has(k)) idx.set(k, []);
    idx.get(k).push(p);
  });
  _llamaIndex = idx;
  return idx;
}

// Empareja por símbolos y afina con el DEX y la cercanía de TVL: sin esto, tres
// pools distintos de SOL/USDC se llevarían todos el APY del mismo pool de Orca.
export async function matchLlama(pool) {
  let idx;
  try { idx = await llamaIndex(); } catch { return null; }
  const cands = idx.get(symKey([pool.baseToken?.symbol, pool.quoteToken?.symbol])) || [];
  if (!cands.length) return null;
  const wantDex = dexBase(pool.project);
  let best = null, bestScore = -1;
  for (const c of cands) {
    let s = 0;
    const cDex = dexBase(c.project);
    if (wantDex && cDex && (cDex.includes(wantDex) || wantDex.includes(cDex))) s += 4;
    if (pool.tvlUsd > 0 && c.tvlUsd > 0) {
      const r = c.tvlUsd / pool.tvlUsd;
      if (r > 0.7 && r < 1.4) s += 4;
      else if (r > 0.4 && r < 2.5) s += 2;
      else if (r > 0.1 && r < 10) s += 1;
    }
    if (s > bestScore) { bestScore = s; best = c; }
  }
  // sin coincidencia de DEX ni de tamaño, el emparejamiento no es fiable
  return bestScore >= 4 ? best : null;
}

// Normaliza un pool del megafiltro a la forma que usa el resto del dashboard.
function normalize(d, inc, network) {
  const at = d.attributes || {};
  const rel = d.relationships || {};
  const tok = r => {
    const t = inc[r?.data?.id];
    return t ? { symbol: t.attributes.symbol, address: t.attributes.address, name: t.attributes.name } : null;
  };
  const base = tok(rel.base_token), quote = tok(rel.quote_token);
  const dexId = String(rel.dex?.data?.id || 'dex');
  const feeM = /(\d+(?:\.\d+)?)\s*%/.exec(at.name || '');
  const feePct = feeM ? parseFloat(feeM[1]) : null;
  const tvlUsd = at.reserve_in_usd != null ? +at.reserve_in_usd : null;
  const vol24h = at.volume_usd?.h24 != null ? +at.volume_usd.h24 : null;
  // APR orgánico implícito: volumen × comisión × 365 / TVL. Solo si se conoce la
  // comisión; en Solana casi ningún DEX la publica, y entonces queda null hasta
  // que el emparejamiento con DefiLlama aporte el APY real.
  const apyBase = feePct != null && vol24h != null && tvlUsd > 0 ? vol24h * feePct * 365 / tvlUsd : null;
  const stableKind = base && quote ? stablePairKind([base.symbol, quote.symbol]) : null;
  return {
    pool: `cg:${network}:${at.address}`,
    network, address: at.address,
    chain: 'Solana',
    project: dexId,
    symbol: base && quote ? `${base.symbol}-${quote.symbol}` : (at.name || '?'),
    displayName: at.name,
    poolMeta: feePct != null ? feePct + '%' : null,
    feePct,
    tvlUsd, volumeUsd1d: vol24h,
    vol6h: at.volume_usd?.h6 != null ? +at.volume_usd.h6 : null,
    vol1h: at.volume_usd?.h1 != null ? +at.volume_usd.h1 : null,
    apy: apyBase, apyBase, apyReward: null, apyMean30d: null,
    createdAt: at.pool_created_at || null,
    fdv: at.fdv_usd != null ? +at.fdv_usd : null,
    mcap: at.market_cap_usd != null ? +at.market_cap_usd : null,
    priceChange: at.price_change_percentage || {},
    txns24h: at.transactions?.h24 || null,
    baseToken: base, quoteToken: quote,
    basePriceUsd: at.base_token_price_usd != null ? +at.base_token_price_usd : null,
    quotePriceUsd: at.quote_token_price_usd != null ? +at.quote_token_price_usd : null,
    priceBaseInQuote: at.base_token_price_quote_token != null ? +at.base_token_price_quote_token : null,
    exposure: 'multi',
    source: 'coingecko',
    outlier: false,
    stablecoin: stableKind != null,
    ilRisk: stableKind === 'same' ? 'no' : 'yes',
    stablePairKind: stableKind,
    predictions: null,
    volumeUsd7d: null,
    underlyingTokens: [base?.address, quote?.address].filter(Boolean),
    // la ficha de detalle espera este objeto para no volver a buscar el pool
    gtMatch: {
      source: 'coingecko', address: at.address, name: at.name,
      dexId, dexName: dexId,
      createdAt: at.pool_created_at || null,
      fdv: at.fdv_usd != null ? +at.fdv_usd : null,
      mcap: at.market_cap_usd != null ? +at.market_cap_usd : null,
      reserve: tvlUsd, vol24h,
      baseToken: base, quoteToken: quote,
      basePriceUsd: at.base_token_price_usd != null ? +at.base_token_price_usd : null,
      quotePriceUsd: at.quote_token_price_usd != null ? +at.quote_token_price_usd : null,
      priceBaseInQuote: at.base_token_price_quote_token != null ? +at.base_token_price_quote_token : null,
      feePct,
    },
  };
}

// Añade a un pool el APY real de DefiLlama cuando lo tiene indexado. Devuelve el
// mismo objeto mutado, con `llamaPool` para poder pedir su histórico diario.
export async function enrichWithLlama(p) {
  if (p.llamaChecked) return p;
  p.llamaChecked = true;
  const m = await matchLlama(p).catch(() => null);
  if (!m) return p;
  p.llamaPool = m.pool;
  p.llamaApy = m.apy ?? null;
  p.apyReward = m.apyReward ?? null;
  p.apyMean30d = m.apyMean30d ?? null;
  p.volumeUsd7d = m.volumeUsd7d ?? null;
  p.outlier = !!m.outlier;
  // El APR leído de la cadena manda: usa la comisión exacta del pool y descuenta la
  // parte del protocolo, que DefiLlama no resta. Solo se rellena desde DefiLlama
  // cuando no hemos podido leer el contrato (DEX cuyo formato no sabemos leer).
  if (p.aprOnchain == null) {
    p.apy = m.apy ?? null;
    p.apyBase = m.apyBase ?? null;
    p.project = m.project;
    p.poolMeta = m.poolMeta || p.poolMeta;
  }
  if (m.ilRisk) p.ilRisk = m.ilRisk;
  p.predictions = m.predictions ?? null;
  return p;
}

// Un pool suelto por su dirección, ya normalizado.
//
// POR QUÉ: el universo son los 500 de más volumen, y un enlace directo tiene que
// seguir funcionando aunque ese pool haya salido del corte — que es justo lo que le
// pasará al pool del USDT falso en cuanto le baje el volumen.
export async function fetchPoolByAddress(address, network = SOL) {
  const res = await gtFetch(`/networks/${network}/pools/${address}?include=base_token,quote_token,dex`,
    { ttl: 5 * 60e3, priority: 'keep' });
  if (!res?.data) return null;
  const inc = {};
  (res.included || []).forEach(i => { inc[i.id] = i; });
  const p = normalize(res.data, inc, network);
  return p.address ? p : null;
}

// Megafiltro: el listado completo. onPage permite pintar según llegan las páginas.
export async function fetchUniverse({ network = SOL, pages = 25, sort = 'h24_volume_usd_desc', onPage } = {}) {
  const out = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page++) {
    let res;
    try {
      res = await gtFetch(
        `/pools/megafilter?networks=${network}&sort=${sort}&include=base_token,quote_token,dex&page=${page}`,
        { ttl: 5 * 60e3, priority: 'keep' });
    } catch (e) {
      if (e.message === 'cancelled') throw e;
      break;
    }
    const data = res.data || [];
    if (!data.length) break;
    const inc = {};
    (res.included || []).forEach(i => { inc[i.id] = i; });
    data.forEach(d => {
      const p = normalize(d, inc, network);
      if (p.address && !seen.has(p.address)) { seen.add(p.address); out.push(p); }
    });
    if (onPage) { try { onPage(out, page); } catch { /* el render no corta la carga */ } }
    if (data.length < 20) break;
  }
  return out;
}

// Ficha del token: autoridades de minteo y congelación, honeypot, % del desarrollador,
// gt_score. Es la base del veredicto de riesgo.
export async function fetchTokenInfo(network, address) {
  if (!address) return null;
  const res = await gtFetch(`/networks/${network}/tokens/${address}/info`, { ttl: 6 * 3600e3, priority: true });
  return res?.data?.attributes || null;
}

// Reparto entre los mayores holders, para medir concentración.
export async function fetchTopHolders(network, address) {
  if (!address) return null;
  const res = await gtFetch(`/networks/${network}/tokens/${address}/top_holders`, { ttl: 3600e3, priority: true });
  const h = res?.data?.attributes?.holders;
  return Array.isArray(h) ? h : null;
}

// Pools LP de Solana que DefiLlama indexa y CoinGecko no ha traído en el megafiltro
// (suelen tener menos volumen pero APR real). `usados` son los ids ya emparejados.
export async function llamaOnlyPools(usados) {
  const all = await fetchAllPools();
  return all
    .filter(p => p.chain === 'Solana' && p.exposure === 'multi' && !usados.has(p.pool))
    .map(p => {
      const parts = (p.symbol || '').split('-').filter(Boolean);
      const kind = stablePairKind(parts);
      return {
        ...p,
        network: SOL,
        displayName: p.symbol,
        createdAt: null,
        source: 'defillama',
        riskPartial: true,          // sin ficha de token ni holders: veredicto incompleto
        stablePairKind: kind,
        baseToken: parts[0] ? { symbol: parts[0], address: p.underlyingTokens?.[0] || null } : null,
        quoteToken: parts[1] ? { symbol: parts[1], address: p.underlyingTokens?.[1] || null } : null,
      };
    });
}

// Símbolos de una categoría de CoinGecko (memecoins, acciones tokenizadas…).
export async function fetchCgMarkets(category, page = 1, ids = null) {
  const filtro = ids?.length
    ? `ids=${encodeURIComponent(ids.join(','))}`
    : `category=${encodeURIComponent(category)}`;
  const r = await fetch(`/cg/coins/markets?vs_currency=usd&${filtro}&per_page=250&page=${page}`,
    { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

export function fetchPoolTrades(network, address) {
  return gtFetch(`/networks/${network}/pools/${address}/trades`, { ttl: 60e3, priority: true });
}
