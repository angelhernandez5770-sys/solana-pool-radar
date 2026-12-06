// Veredicto de riesgo de un pool, con los motivos a la vista.
//
// Principio: cada punto que resta sale de un dato comprobable de la API, no de una
// opinión. Lo que no se puede comprobar se dice, no se rellena. El veredicto sirve
// para DESCARTAR rápido; que un pool pase no significa que sea una buena inversión.
//
// No incluye el gt_score de CoinGecko dentro del cálculo: su fórmula no es pública y
// no se puede auditar. Se muestra aparte, como contraste.

// ---------- suplantación de nombre (homóglifos) ----------
// Caso real encontrado en Solana: un pool "ՍЅᎠТ / ՍЅᎠТ" con $424M declarados que
// imita a USDT con letras armenias, cirílicas y cherokee. A simple vista es idéntico.
const CONFUSABLES = {
  'А':'A','Α':'A','Ꭺ':'A','А':'A','Ａ':'A','4':'A',
  'В':'B','Β':'B','Ᏼ':'B','Ｂ':'B',
  'С':'C','Ϲ':'C','Ꮯ':'C','Ｃ':'C','Ⅽ':'C',
  'Ꭰ':'D','Ⅾ':'D','Ｄ':'D','Đ':'D',
  'Е':'E','Ε':'E','Ꭼ':'E','Ｅ':'E','Ε':'E',
  'Ϝ':'F','Ｆ':'F',
  'Ԍ':'G','Ꮐ':'G','Ｇ':'G',
  'Н':'H','Η':'H','Ꮋ':'H','Ｈ':'H',
  'І':'I','Ι':'I','Ⅰ':'I','Ｉ':'I','l':'I','１':'I',
  'Ј':'J','Ꭻ':'J','Ｊ':'J',
  'К':'K','Κ':'K','Ꮶ':'K','Ｋ':'K',
  'Ꮮ':'L','Ⅼ':'L','Ｌ':'L','Լ':'L',
  'М':'M','Μ':'M','Ꮇ':'M','Ⅿ':'M','Ｍ':'M',
  'Ν':'N','Ｎ':'N','Ꮑ':'N',
  'О':'O','Ο':'O','Ꭴ':'O','Ｏ':'O','0':'O','Օ':'O',
  'Р':'P','Ρ':'P','Ꮲ':'P','Ｐ':'P',
  'Ԛ':'Q','Ｑ':'Q',
  'Ꭱ':'R','Ꮢ':'R','Ｒ':'R',
  'Ѕ':'S','Տ':'S','Ꮪ':'S','Ｓ':'S','５':'S',
  'Т':'T','Τ':'T','Ꭲ':'T','Ｔ':'T','Ꮏ':'T',
  'Ս':'U','Ｕ':'U','Ս':'U','υ':'U',
  'Ѵ':'V','Ⅴ':'V','Ꮙ':'V','Ｖ':'V','ν':'V',
  'Ԝ':'W','Ꮃ':'W','Ｗ':'W',
  'Х':'X','Χ':'X','Ⅹ':'X','Ｘ':'X',
  'Υ':'Y','Ү':'Y','Ꭹ':'Y','Ｙ':'Y','у':'Y','У':'Y',
  'Ζ':'Z','Ꮓ':'Z','Ｚ':'Z',
};

// Símbolos a los que merece la pena suplantar.
const IMPERSONATED = new Set([
  'USDT','USDC','SOL','WSOL','BTC','WBTC','ETH','WETH','DAI','USDS','PYUSD','USDG',
  'JUP','JTO','BONK','RAY','ORCA','MSOL','JITOSOL','WIF','PUMP','FDUSD','USDE',
]);

const hasNonAscii = s => /[^\x00-\x7F]/.test(String(s || ''));

// Deja el símbolo en ASCII mayúsculas deshaciendo homóglifos.
export function deconfuse(sym) {
  return String(sym || '')
    .normalize('NFKC')
    .split('')
    .map(ch => CONFUSABLES[ch] || CONFUSABLES[ch.toUpperCase()] || ch)
    .join('')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

// Mezcla de alfabetos: un símbolo legítimo no combina letras latinas con cirílicas,
// griegas, armenias o cherokee. Cuando lo hace, es casi siempre para engañar al ojo.
// Esto pilla casos que la lista de suplantados no cubre.
const SCRIPTS = [
  ['latino', /[A-Za-z]/], ['cirílico', /[Ѐ-ӿ]/], ['griego', /[Ͱ-Ͽ]/],
  ['armenio', /[԰-֏]/], ['cherokee', /[Ꭰ-᏿]/], ['ancho fijo', /[＀-￯]/],
];

export function mixedScript(symbol) {
  const s = String(symbol || '');
  const found = SCRIPTS.filter(([, re]) => re.test(s)).map(([n]) => n);
  return found.length > 1 ? found : null;
}

// ¿El símbolo imita a un token conocido usando caracteres no ASCII?
export function impersonation(symbol) {
  const raw = String(symbol || '');
  if (!raw || !hasNonAscii(raw)) return null;
  const plain = deconfuse(raw);
  if (IMPERSONATED.has(plain) && plain !== raw.toUpperCase()) {
    return { looksLike: plain, raw };
  }
  return null;
}

// ---------- concentración ----------
// Suma del porcentaje de los N mayores holders. No distingue wallets de contratos
// (un pool de liquidez o un exchange aparecen como holders), así que una
// concentración alta es señal de alerta, no prueba de manipulación.
export function concentration(holders) {
  if (!Array.isArray(holders) || !holders.length) return null;
  const pct = holders
    .map(h => parseFloat(h.percentage))
    .filter(v => Number.isFinite(v) && v >= 0)
    .sort((a, b) => b - a);
  if (!pct.length) return null;
  const sum = n => pct.slice(0, n).reduce((a, b) => a + b, 0);
  return { top1: pct[0], top5: sum(5), top10: sum(10), count: pct.length };
}

const ageDays = iso => (iso ? (Date.now() - new Date(iso).getTime()) / 86400e3 : null);

// ---------- veredicto ----------
export function computeRisk({ pool, info, holders }) {
  const reasons = [];
  let score = 100;
  let cap = 100; // techo: una bandera crítica impide cualquier veredicto bueno

  const add = (level, points, label, detail) => {
    score -= points;
    reasons.push({ level, points, label, detail });
  };

  // --- banderas críticas (del contrato del token) ---
  const imp = impersonation(pool.baseToken?.symbol) || impersonation(pool.quoteToken?.symbol);
  if (imp) {
    add('critical', 60, `Suplanta a ${imp.looksLike}`,
      `El símbolo «${imp.raw}» no es ${imp.looksLike}: usa letras de otros alfabetos que se ven igual. Es un token distinto haciéndose pasar por uno conocido.`);
    cap = Math.min(cap, 10);
  } else {
    // sin coincidencia exacta, la mezcla de alfabetos ya es sospechosa de por sí
    const mix = mixedScript(pool.baseToken?.symbol) || mixedScript(pool.quoteToken?.symbol);
    if (mix) {
      add('high', 30, 'Símbolo con alfabetos mezclados',
        `Combina ${mix.join(' y ')} en el mismo nombre. Un token legítimo no hace eso; se usa para que el símbolo parezca otro a simple vista.`);
      cap = Math.min(cap, 35);
    }
  }

  if (info) {
    if (info.is_honeypot === true) {
      add('critical', 60, 'Marcado como honeypot', 'CoinGecko lo señala como honeypot: se puede comprar pero no vender.');
      cap = Math.min(cap, 5);
    }
    // CUIDADO: CoinGecko devuelve 'yes' / 'no' / vacío, NO una dirección. Tratar
    // cualquier valor no vacío como "activa" marcaba como peligrosos los tokens con
    // 'no' (la mayoría: 10 de 14 en una muestra real), que es justo lo contrario.
    const auth = v => {
      const s = String(v ?? '').trim().toLowerCase();
      if (s === 'yes' || s === 'true' || s === 'enabled') return 'activa';
      if (s === 'no' || s === 'false' || s === 'null' || s === 'disabled' || s === '') return 'revocada';
      return 'desconocida';
    };
    const mint = auth(info.mint_authority), freeze = auth(info.freeze_authority);

    // Un emisor regulado (acción tokenizada, stablecoin, bono) CONSERVA esas
    // autoridades por diseño: las necesita para emitir contra depósitos y para
    // cumplir la normativa. Penalizarlas ahí sería un falso positivo grave: NVDAx
    // tiene las dos activas y es un token legítimo de xStocks.
    const cats = [...(info.gt_category_ids || []), ...(info.categories || [])].map(c => String(c).toLowerCase());
    const reguladoPor = cats.find(c => /tokenized|stablecoin|treasur|rwa|real.world|money.market/.test(c));

    if (mint === 'activa' || freeze === 'activa') {
      if (reguladoPor) {
        add('info', 0, 'Autoridades activas, pero es un activo de emisor regulado',
          `El token está en la categoría «${reguladoPor}»: su emisor conserva el minteo y la congelación por diseño, para emitir contra depósitos y cumplir la normativa. No se penaliza, pero significa que dependes de ese emisor.`);
      } else {
        if (mint === 'activa') {
          add('critical', 25, 'Autoridad de minteo activa',
            'Alguien conserva la capacidad de emitir más tokens cuando quiera, diluyendo a los demás. En un token sin emisor regulado detrás, esto debería estar revocado.');
          cap = Math.min(cap, 45);
        }
        if (freeze === 'activa') {
          add('critical', 20, 'Autoridad de congelación activa',
            'Pueden congelar tu cuenta de ese token y dejarte sin poder venderlo.');
          cap = Math.min(cap, 50);
        }
      }
    } else if (mint === 'revocada' && freeze === 'revocada') {
      add('ok', 0, 'Autoridades del token revocadas', 'Nadie puede emitir más tokens ni congelar tu cuenta: es lo correcto.');
    }
    const dev = parseFloat(info.developer_holding_percentage);
    if (Number.isFinite(dev) && dev > 0) {
      if (dev >= 20) add('high', 20, `El desarrollador tiene el ${dev.toFixed(1)}%`, 'Una venta suya hunde el precio; es el riesgo de rug más directo.');
      else if (dev >= 5) add('warn', 8, `El desarrollador tiene el ${dev.toFixed(1)}%`, 'Participación relevante: conviene vigilar sus movimientos.');
    }
  } else {
    reasons.push({ level: 'info', points: 0, label: 'Sin ficha del token',
      detail: 'No se ha podido leer el contrato (autoridades, honeypot, desarrollador). El veredicto se basa solo en liquidez y actividad.' });
  }

  // --- concentración de holders ---
  const conc = concentration(holders);
  if (conc) {
    if (conc.top10 >= 80) add('high', 20, `El top 10 controla el ${conc.top10.toFixed(0)}%`, 'Concentración extrema: unas pocas carteras pueden mover el precio a voluntad.');
    else if (conc.top10 >= 50) add('warn', 10, `El top 10 controla el ${conc.top10.toFixed(0)}%`, 'Concentración alta. Puede incluir contratos y exchanges, pero conviene mirarlo.');
    else add('ok', 0, `Reparto razonable (top 10: ${conc.top10.toFixed(0)}%)`, 'Ninguna cartera domina el suministro.');
  }

  // --- liquidez y actividad (lo que decide si puedes entrar y salir) ---
  const tvl = pool.tvlUsd, vol = pool.volumeUsd1d;
  if (!(tvl > 0)) {
    add('critical', 40, 'Sin liquidez declarada', 'El pool no reporta reservas: no hay nada contra lo que operar.');
    cap = Math.min(cap, 20);
  } else if (tvl < 10000) {
    add('high', 25, `Liquidez mínima (${Math.round(tvl).toLocaleString('es-ES')} $)`, 'Con esta profundidad, cualquier entrada o salida mueve el precio contra ti.');
  } else if (tvl < 50000) {
    add('warn', 12, `Liquidez fina (${Math.round(tvl).toLocaleString('es-ES')} $)`, 'Suficiente para posiciones pequeñas; no para entrar con tamaño.');
  }

  if (tvl > 0 && vol != null) {
    const rot = vol / tvl;
    if (rot > 50) {
      add('high', 25, `Rotación de ${Math.round(rot)}× la liquidez`,
        'El volumen declarado es desproporcionado para el tamaño del pool. Es el patrón típico del volumen fabricado para aparecer en los rankings.');
      cap = Math.min(cap, 40);
    } else if (rot > 10) {
      add('warn', 8, `Rotación alta (${rot.toFixed(1)}× la liquidez)`, 'Mucha actividad para su tamaño: puede ser real, pero destaca.');
    } else if (rot > 0.1) {
      add('ok', 0, `Actividad coherente (${(rot * 100).toFixed(0)}% del TVL)`, 'El volumen encaja con el tamaño del pool.');
    } else if (rot < 0.01) {
      add('warn', 8, 'Pool casi inactivo', 'Apenas se opera: como LP no generarías comisiones.');
    }
  }

  // --- antigüedad ---
  const age = ageDays(pool.createdAt);
  if (age != null) {
    if (age < 1) { add('high', 20, `Creado hace ${Math.round(age * 24)} horas`, 'Sin ningún histórico. La mayoría de los pools que nacen cada día desaparecen en días.'); cap = Math.min(cap, 50); }
    else if (age < 7) add('warn', 12, `Creado hace ${Math.round(age)} días`, 'Histórico muy corto para juzgar nada.');
    else if (age > 180) add('ok', 0, `Pool con ${Math.round(age / 30)} meses de vida`, 'Ha sobrevivido lo suficiente para tener histórico.');
  }

  // --- compradores frente a vendedores ---
  const t = pool.txns24h;
  if (t && (t.buyers != null || t.sellers != null)) {
    const buyers = +t.buyers || 0, sellers = +t.sellers || 0, total = buyers + sellers;
    const txs = (+t.buys || 0) + (+t.sells || 0);
    if (total > 0 && txs / Math.max(total, 1) > 20) {
      add('warn', 10, `${Math.round(txs / total)} operaciones por cada participante`,
        'Muy pocas carteras haciendo muchísimas operaciones: señal de bots dando vueltas al mismo dinero.');
    }
  }

  score = Math.max(0, Math.min(cap, Math.round(score)));
  const verdict =
    score >= 75 ? { key: 'ok', label: 'Sin señales de alarma' } :
    score >= 50 ? { key: 'warn', label: 'Revisar antes de entrar' } :
    score >= 25 ? { key: 'high', label: 'Riesgo alto' } :
                  { key: 'critical', label: 'Evitar' };

  // ordena los motivos por gravedad, para que lo importante quede arriba
  const order = { critical: 0, high: 1, warn: 2, info: 3, ok: 4 };
  reasons.sort((a, b) => order[a.level] - order[b.level] || b.points - a.points);

  return { score, verdict, reasons, concentration: conc, gtScore: info?.gt_score ?? null };
}
