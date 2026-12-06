// Comisión real de cada pool de Solana, leída del contrato.
//
// POR QUÉ: CoinGecko no publica `pool_fee_percentage` en Solana (comprobado: 0 de 20,
// ni en el nombre ni en el detalle del pool), y sin comisión no hay APR. Tampoco sirve
// una constante por DEX: dentro de Orca las comisiones implícitas van del 0,0095% al
// 0,32%, porque cada pool tiene su propio tramo.
//
// Así que se lee de la cuenta del pool en la cadena. De paso se obtiene algo que
// ninguna API da: el porcentaje de las comisiones que se queda el protocolo y que el
// proveedor de liquidez NO cobra (13% en Orca, 12% en Raydium).
//
// Validado contra DefiLlama en el SOL/USDC de Orca: 182,34% calculado aquí frente a
// 180,69% que publica DefiLlama, menos de un 1% de diferencia.

const RPC = 'https://solana-rpc.publicnode.com';   // los otros RPC públicos dan 403 desde el navegador
const BATCH = 10;                                   // el RPC público rechaza más de 10 por llamada
const PARALELO = 5;

// DEX cuyo formato de cuenta sabemos leer. El resto se queda sin APR a propósito:
// antes de inventar una comisión, preferimos decir que no la tenemos.
export const DEX_LEGIBLES = new Set(['orca', 'raydium-clmm', 'pumpswap', 'meteora']);

// Programas cuyo formato de cuenta sabemos leer. Lo que no está aquí queda sin
// comisión y se dice, en vez de inventarla.
const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const PUMPSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const METEORA_DLMM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';

// PumpSwap no guarda la comisión en el pool: está en una única cuenta global, así que
// una sola lectura vale para todos sus pools (que son la mayoría de Solana).
// Dirección obtenida derivando la PDA de semilla "global_config" con bump 255 y
// comprobando que la cuenta existe y pertenece al programa de PumpSwap.
const PUMPSWAP_CONFIG = 'ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function toBase58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}

const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const u16 = (a, o) => a[o] | (a[o + 1] << 8);
const u32 = (a, o) => (a[o] | (a[o + 1] << 8) | (a[o + 2] << 16)) + a[o + 3] * 0x1000000;

async function getAccounts(addrs) {
  const out = new Map();
  const lotes = [];
  for (let i = 0; i < addrs.length; i += BATCH) lotes.push(addrs.slice(i, i + BATCH));
  let siguiente = 0;
  const worker = async () => {
    while (siguiente < lotes.length) {
      const slice = lotes[siguiente++];
      let j;
      try {
        const r = await fetch(RPC, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [slice, { encoding: 'base64' }] }),
        });
        if (!r.ok) continue;
        j = await r.json();
      } catch { continue; }
      (j?.result?.value || []).forEach((v, k) => {
        if (v?.data?.[0]) out.set(slice[k], { owner: v.owner, data: b64(v.data[0]) });
      });
    }
  };
  await Promise.all(Array.from({ length: PARALELO }, worker));
  return out;
}

const u64 = (a, o) => Number(new DataView(a.buffer, a.byteOffset + o, 8).getBigUint64(0, true));

// Comisión global de PumpSwap, leída una sola vez.
// GlobalConfig: disc(8) admin(32) lpFeeBps(8) protocolFeeBps(8) ... creatorFeeBps@313
let _pump = null;
async function pumpswapFee() {
  if (_pump !== undefined && _pump !== null) return _pump;
  const acc = await getAccounts([PUMPSWAP_CONFIG]);
  const c = acc.get(PUMPSWAP_CONFIG);
  if (!c || c.data.length < 321) return null;
  const lp = u64(c.data, 40), proto = u64(c.data, 48), creator = u64(c.data, 313);
  const total = lp + proto + creator;
  if (!(lp > 0) || total > 1000) return null;          // cordura: nunca más del 10%
  _pump = { feePct: total / 100, lpShare: lp / total, protocolPct: (proto + creator) / total * 100, dex: 'pumpswap' };
  return _pump;
}

// Devuelve Map(direcciónDelPool -> { feePct, lpShare, protocolPct, dex })
export async function fetchSolanaFees(pools) {
  const res = new Map();
  const lista = (pools || []).map(p => (typeof p === 'string' ? { address: p, project: null } : p))
    .filter(p => typeof p.address === 'string' && p.address.length >= 32 && p.address.length <= 44);
  if (!lista.length) return res;

  // PumpSwap: una lectura para todos
  const pumps = lista.filter(p => p.project === 'pumpswap');
  if (pumps.length) {
    const f = await pumpswapFee().catch(() => null);
    if (f) pumps.forEach(p => res.set(p.address, f));
  }

  const unique = [...new Set(lista.filter(p => p.project !== 'pumpswap').map(p => p.address))];
  if (!unique.length) return res;
  const accounts = await getAccounts(unique);
  const needConfig = [];   // Raydium guarda la comisión en otra cuenta

  for (const [addr, acc] of accounts) {
    const d = acc.data;
    if (acc.owner === ORCA && d.length >= 49) {
      // Whirlpool: disc(8) config(32) bump(1) tickSpacing(2) seed(2) feeRate(2) protocolFeeRate(2)
      const feeRate = u16(d, 45);          // centésimas de punto básico
      const proto = u16(d, 47);            // centésimas de porcentaje de las fees
      if (feeRate > 0 && feeRate < 100000) {
        res.set(addr, { feePct: feeRate / 10000, lpShare: 1 - Math.min(proto, 10000) / 10000, protocolPct: proto / 100, dex: 'orca' });
      }
    } else if (acc.owner === RAYDIUM_CLMM && d.length >= 41) {
      needConfig.push({ addr, config: toBase58(d.slice(9, 41)) });
    } else if (acc.owner === METEORA_DLMM && d.length >= 82) {
      // LbPair: StaticParameters empieza en 8 (baseFactor u16 @8, protocolShare u16
      // @32, baseFeePowerFactor u8 @34) y binStep u16 @80.
      // comisión base = binStep × baseFactor × 10^powerFactor / 1e6 (en %)
      const baseFactor = u16(d, 8), protoShare = u16(d, 32), powerF = d[34], binStep = u16(d, 80);
      const feePct = binStep * baseFactor * Math.pow(10, Math.min(powerF, 6)) / 1e6;
      if (feePct > 0 && feePct < 50 && protoShare <= 10000) {
        res.set(addr, {
          feePct, lpShare: 1 - protoShare / 10000, protocolPct: protoShare / 100, dex: 'meteora',
          // DLMM añade una comisión variable por volatilidad que no se puede leer
          // de una foto de la cuenta: el APR sale algo por debajo del real.
          conservador: true,
        });
      }
    }
  }

  if (needConfig.length) {
    const cfgs = await getAccounts([...new Set(needConfig.map(x => x.config))]);
    for (const { addr, config } of needConfig) {
      const c = cfgs.get(config);
      if (!c || c.data.length < 53) continue;
      // AmmConfig: disc(8) bump(1) index(2) owner(32) protocolFeeRate(4) tradeFeeRate(4) tickSpacing(2)
      const proto = u32(c.data, 43);       // millonésimas
      const trade = u32(c.data, 47);       // millonésimas
      if (trade > 0 && trade < 1e6) {
        res.set(addr, { feePct: trade / 10000, lpShare: 1 - Math.min(proto, 1e6) / 1e6, protocolPct: proto / 10000, dex: 'raydium-clmm' });
      }
    }
  }
  return res;
}

// APR de comisiones que cobra el LP: volumen × comisión × 365 / TVL, descontada la
// parte que se queda el protocolo.
export function aprFromFee(pool, fee) {
  if (!fee || !(pool.tvlUsd > 0) || pool.volumeUsd1d == null) return null;
  return pool.volumeUsd1d * fee.feePct * fee.lpShare * 365 / pool.tvlUsd;
}
