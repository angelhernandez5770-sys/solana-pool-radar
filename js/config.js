// Mapeo de redes: clave interna -> nombre en DefiLlama yields, id en GeckoTerminal (gt)
// e id en DexScreener (ds, usado como fallback de datos y para enlaces externos)
export const CHAINS = [
  { key: 'ethereum',  label: 'Ethereum',  llama: 'Ethereum',       gt: 'eth',         ds: 'ethereum',  color: '#627eea' },
  { key: 'solana',    label: 'Solana',    llama: 'Solana',         gt: 'solana',      ds: 'solana',    color: '#9945ff' },
  { key: 'bsc',       label: 'BNB Chain', llama: 'BSC',            gt: 'bsc',         ds: 'bsc',       color: '#f0b90b' },
  { key: 'arbitrum',  label: 'Arbitrum',  llama: 'Arbitrum',       gt: 'arbitrum',    ds: 'arbitrum',  color: '#28a0f0' },
  { key: 'avalanche', label: 'Avalanche', llama: 'Avalanche',      gt: 'avax',        ds: 'avalanche', color: '#e84142' },
  { key: 'polygon',   label: 'Polygon',   llama: 'Polygon',        gt: 'polygon_pos', ds: 'polygon',   color: '#8247e5' },
  { key: 'optimism',  label: 'Optimism',  llama: 'OP Mainnet',     gt: 'optimism',    ds: 'optimism',  color: '#ff0420' },
  { key: 'hyperevm',  label: 'HyperEVM',  llama: 'Hyperliquid L1', gt: 'hyperevm',    ds: 'hyperevm',  color: '#50d2c1' },
  { key: 'sonic',     label: 'Sonic',     llama: 'Sonic',          gt: 'sonic',       ds: 'sonic',     color: '#fe9a4d' },
  { key: 'base',      label: 'Base',      llama: 'Base',           gt: 'base',        ds: 'base',      color: '#0052ff' },
  { key: 'sui',       label: 'Sui',       llama: 'Sui',            gt: 'sui-network', ds: 'sui',       color: '#4da2ff' },
  { key: 'aptos',     label: 'Aptos',     llama: 'Aptos',          gt: 'aptos',       ds: 'aptos',     color: '#00c2a8' },
  { key: 'berachain', label: 'Berachain', llama: 'Berachain',      gt: 'berachain',   ds: 'berachain', color: '#c8743c' },
  { key: 'linea',     label: 'Linea',     llama: 'Linea',          gt: 'linea',       ds: 'linea',     color: '#61dfff' },
  { key: 'mantle',    label: 'Mantle',    llama: 'Mantle',         gt: 'mantle',      ds: 'mantle',    color: '#65b3ae' },
  { key: 'ton',       label: 'TON',       llama: 'TON',            gt: 'ton',         ds: 'ton',       color: '#0098ea' },
  { key: 'gnosis',    label: 'Gnosis',    llama: 'Gnosis',         gt: 'xdai',                         color: '#7da985' },
  { key: 'monad',     label: 'Monad',     llama: 'Monad',          gt: 'monad',       ds: 'monad',     color: '#836ef9' },
  // gtUniverse: DefiLlama apenas indexa DEXes en estas redes (en Robinhood no da ni
  // volumen), así que el universo de pools LP se completa desde GeckoTerminal.
  { key: 'robinhood', label: 'Robinhood', llama: 'Robinhood Chain', gt: 'robinhood',  ds: 'robinhood', color: '#ccff00', gtUniverse: true },
  { key: 'arc',       label: 'Arc',       llama: 'Arc',            gt: 'arc',         ds: 'arc',       color: '#3d7bff', alwaysShow: true, gtUniverse: true },
];

// Solana por defecto: el analizador se abre desde el radar de Solana, así que
// arrancar en Ethereum obligaba a cambiar de red antes de ver nada relacionado.
// Las demás cadenas siguen a un clic.
export const DEFAULT_SELECTED = ['solana'];

// La clave de CoinGecko NO vive aqui ni en ningun archivo del navegador: la pone
// serve.py desde la variable de entorno CG_PRO_KEY al reenviar a /cg/... (ver README).

export const chainByLlama = Object.fromEntries(CHAINS.map(c => [c.llama, c]));
export const chainByKey   = Object.fromEntries(CHAINS.map(c => [c.key, c]));

export const PAGE_SIZE = 25;

// Tokens "blue chip": majors, derivados líquidos de staking y stablecoins consolidadas.
// Un pool es blue chip si TODOS sus tokens están en esta lista.
export const BLUE_CHIPS = new Set([
  // BTC
  'BTC', 'WBTC', 'CBBTC', 'TBTC', 'BTCB', 'BTC.B', 'LBTC',
  // ETH y LSDs
  'ETH', 'WETH', 'WETH.E', 'STETH', 'WSTETH', 'RETH', 'CBETH', 'WEETH', 'EZETH', 'METH', 'WBETH', 'FRXETH', 'SFRXETH',
  // SOL y LSDs
  'SOL', 'WSOL', 'MSOL', 'JITOSOL', 'BNSOL', 'JUPSOL',
  // natives de las principales redes
  'BNB', 'WBNB', 'AVAX', 'WAVAX', 'MATIC', 'WMATIC', 'POL', 'WPOL',
  'S', 'WS', 'HYPE', 'WHYPE', 'SUI', 'APT', 'TON', 'WTON',
  // gobernanza / DeFi de gran capitalización
  'ARB', 'OP', 'LINK', 'UNI', 'AAVE', 'LDO', 'CRV', 'MKR',
  // stablecoins consolidadas
  'USDC', 'USDC.E', 'USDT', 'USDT.E', 'DAI', 'DAI.E', 'USDBC', 'USDS', 'SUSDS',
  'USDE', 'SUSDE', 'FRAX', 'LUSD', 'PYUSD', 'TUSD', 'FDUSD', 'GHO', 'CRVUSD', 'GUSD', 'USDP', 'EURC',
]);

// DEXes con modelo ve(3,3): las fees de swap van a los votantes veTOKEN y el LP
// cobra emisiones. Se detecta por prefijo del slug de project en DefiLlama.
export const VE33_PREFIXES = ['aerodrome', 'velodrome', 'thena', 'ramses', 'pharaoh', 'shadow', 'equalizer', 'aequinox'];

// Gas de abrir + cerrar una posición LP concentrada, medido en txs reales (sep-2026,
// medianas vía Blockscout): mint 393k (Uniswap v3, Ethereum) / 412k (Aerodrome, Base),
// cierre multicall decrease+collect+burn 212k / 202k, 2 approvals ERC20 ~50k c/u.
export const GAS_UNITS_ROUNDTRIP = 710_000;

// RPC público (CORS abierto) para leer eth_gasPrice y id del token nativo en
// DefiLlama coins para pasarlo a USD. Redes sin entrada: gas manual.
export const GAS_RPC = {
  ethereum:  { rpc: 'https://ethereum-rpc.publicnode.com',         native: 'coingecko:ethereum' },
  base:      { rpc: 'https://base-rpc.publicnode.com',             native: 'coingecko:ethereum' },
  arbitrum:  { rpc: 'https://arbitrum-one-rpc.publicnode.com',     native: 'coingecko:ethereum' },
  optimism:  { rpc: 'https://optimism-rpc.publicnode.com',         native: 'coingecko:ethereum' },
  linea:     { rpc: 'https://linea-rpc.publicnode.com',            native: 'coingecko:ethereum' },
  bsc:       { rpc: 'https://bsc-rpc.publicnode.com',              native: 'coingecko:binancecoin' },
  avalanche: { rpc: 'https://avalanche-c-chain-rpc.publicnode.com', native: 'coingecko:avalanche-2' },
  polygon:   { rpc: 'https://polygon-bor-rpc.publicnode.com',      native: 'coingecko:polygon-ecosystem-token' },
  mantle:    { rpc: 'https://mantle-rpc.publicnode.com',           native: 'coingecko:mantle' },
  sonic:     { rpc: 'https://sonic-rpc.publicnode.com',            native: 'coingecko:sonic-3' },
  gnosis:    { rpc: 'https://gnosis-rpc.publicnode.com',           native: 'coingecko:xdai' },
  berachain: { rpc: 'https://berachain-rpc.publicnode.com',        native: 'coingecko:berachain-bera' },
  hyperevm:  { rpc: 'https://rpc.hyperliquid.xyz/evm',             native: 'coingecko:hyperliquid' },
  monad:     { rpc: 'https://rpc.monad.xyz',                       native: 'coingecko:monad' },
  robinhood: { rpc: 'https://robinhood-rpc.publicnode.com',        native: 'coingecko:ethereum' },
  arc:       { rpc: 'https://rpc.mainnet.arc.io',                  native: 'coingecko:usd-coin' }, // gas en USDC
  // Solana: sin eth_gasPrice. Comisión mediana medida en 26 txs reales de apertura de
  // posición en Orca (sep-2026): 16.163 lamports (p75 ~400k por priority fee). Cierre
  // asumido igual → ×2. El rent de las cuentas de la posición se devuelve al cerrar.
  solana:    { fixedNative: 2 * 16163e-9, fixedLabel: '2 txs × 16.163 lamports (mediana real de aperturas en Orca)', native: 'coingecko:solana' },
};

// Stablecoins agrupadas por moneda de referencia. Hace falta la moneda, no solo
// saber que es "stable": un par USDC-USDT apenas tiene IL salvo depeg, pero uno
// EURC-USDC está expuesto al tipo de cambio EUR/USD y sí puede generar IL real.
const STABLES_BY_CCY = {
  USD: ['USDC', 'USDC.E', 'USDBC', 'USDT', 'USDT.E', 'USDT0', 'DAI', 'DAI.E', 'USDS', 'SUSDS',
        'USDE', 'SUSDE', 'FRAX', 'LUSD', 'PYUSD', 'TUSD', 'FDUSD', 'GHO', 'CRVUSD', 'GUSD',
        'USDP', 'USDG', 'USDB', 'RLUSD', 'USD0', 'USD0++', 'USDY', 'SUSD', 'MIM', 'DOLA',
        'USDX', 'DEUSD', 'USDA', 'USDL', 'USDN', 'USDF', 'BUIDL', 'USYC', 'SCRVUSD', 'SDAI'],
  EUR: ['EURC', 'EURS', 'EURT', 'AGEUR', 'EURE', 'EURA', 'EUROC', 'CEUR', 'EURI'],
  GBP: ['GBPT', 'GBPE', 'POUND'],
  JPY: ['JPYC', 'GYEN'],
  CHF: ['VCHF', 'CHFT'],
  BRL: ['BRZ', 'BRLA'],
  TRY: ['TRYB'],
  SGD: ['XSGD'],
  AUD: ['AUDD'],
};

const STABLE_CCY = {};
for (const [ccy, syms] of Object.entries(STABLES_BY_CCY)) syms.forEach(s => { STABLE_CCY[s] = ccy; });

// Moneda de referencia de una stablecoin, o null si el token no lo es.
export function stableCcy(symbol) {
  return STABLE_CCY[String(symbol || '').toUpperCase()] || null;
}

// Clasifica un par: 'same' (ambas stables de la misma moneda), 'cross' (stables de
// monedas distintas: riesgo de tipo de cambio) o null (no es un par de stables).
export function stablePairKind(symbols) {
  const ccys = symbols.map(stableCcy);
  if (ccys.length < 2 || ccys.some(c => !c)) return null;
  return ccys.every(c => c === ccys[0]) ? 'same' : 'cross';
}

// Categorías de CoinGecko que definen qué es un activo del mundo real tokenizado
// (RWA). Se usa su listado, no una lista escrita a mano, para que se mantenga solo
// al salir emisiones nuevas: acciones, pre-IPO, ETFs, los tickers propios de
// Robinhood Chain y las materias primas (oro, plata, uranio…).
//
// 'tokenized-commodities' (37 tokens) ya contiene por completo 'tokenized-gold' (23)
// y 'tokenized-silver' (7): comprobado contra la API, ninguno de los dos tiene un
// símbolo fuera de ella, así que una sola llamada basta.
//
// NO se incluye 'real-world-assets-rwa' a propósito, aunque exista y sea la
// categoría más obvia: sus 250 miembros son en su mayoría infraestructura del sector
// (LINK, XLM…), no activos reales tokenizados. Meterla convertiría el filtro en
// ruido: cualquier pool de LINK aparecería como RWA.
// DEX de producto constante: la liquidez cubre toda la curva y NO se elige rango.
//
// Verificado leyendo la cuenta del pool en la cadena, no por el nombre del DEX:
//   pumpswap    301 B · pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA · sin sqrtPrice
//               ni tickSpacing, y una sola cuenta global de comisiones
//   raydium v4  752 B · 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
// frente a los concentrados, que sí llevan ticks:
//   orca 653 B · raydium-clmm 1544 B · meteora DLMM 904 B · meteora DAMM v2 1112 B
//
// Importa porque son 309 de los 500 pools del universo: ofrecerles rangos sugeridos
// es ofrecer una decisión que en ese DEX no se puede tomar, y de paso recortaba su
// rendimiento por un "tiempo en rango" que allí siempre es del 100%.
export const FULL_RANGE_DEX = new Set(['pumpswap', 'raydium']);

// Envoltorios 1:1 cuyo market cap propio engaña, y el activo del que hay que tomarlo.
//
// El token base de "SOL / USDC" en Solana es WSOL, cuyo coingecko_coin_id es
// 'wrapped-solana' y cuyo market cap son los ~$800M de SOL envuelto en circulación,
// no los ~$35B de SOL. Como la API lo devuelve con el símbolo "SOL", en la tabla el
// activo más grande de la cadena parecía un token mediano. El WETH de Wormhole es
// peor: su market cap es literalmente 0 y salía "$0".
//
// Solo van aquí los envoltorios 1:1. cbBTC NO está: tiene capitalización propia real
// (~$4,6B) y su cifra es correcta, sustituirla por la de bitcoin sería el error
// contrario.
export const WRAPPED_UNDERLYING = {
  So11111111111111111111111111111111111111112: { coin: 'solana',   label: 'SOL' },
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': { coin: 'ethereum', label: 'ETH' },
};

// SOL líquido stakeado (jitoSOL, mSOL, JupSOL…). Para un proveedor de liquidez es
// la categoría más útil que existe en Solana: son activos que siguen al precio de
// SOL casi exactamente, así que el par apenas tiene pérdida impermanente y el rango
// estrecho sí se justifica. Comprobado: 6 de los 500 pools con más volumen.
export const CG_LST_CATEGORIES = ['liquid-staked-sol'];

export const CG_RWA_CATEGORIES = [
  'tokenized-stock',
  'tokenized-pre-ipo-stocks',
  'tokenized-exchange-traded-funds-etfs',
  'robinhood-chain-stocks-ecosystem',
  'tokenized-commodities',
];

// Horizontes de las estrategias de rango (días)
export const RANGE_HORIZONS = [
  { key: 'corto', label: 'Rango corto',  sub: '≈ 3–4 semanas', days: 25 },
  { key: 'medio', label: 'Rango medio',  sub: '≈ 1–2 meses',   days: 45 },
  { key: 'largo', label: 'Rango largo',  sub: '> 2 meses',     days: 75 },
];
