// Proxy a la API de CoinGecko para el despliegue en Vercel.
//
// Hace lo mismo que el bloque _proxy de serve.py (que sigue valiendo en local):
// el navegador llama a /cg/..., vercel.json reescribe eso a /api/cg?p=<ruta>, y
// aquí se reenvía a pro-api.coingecko.com añadiendo la cabecera con la clave, que
// vive solo en la variable de entorno CG_PRO_KEY del proyecto. Nunca llega al cliente.
//
// Se lee la ruta de un parámetro en vez de usar rutas con corchetes ([...path]):
// el enrutado dinámico no funcionó en este proyecto sin framework (403 y 404).
//
// No es un proxy abierto: solo GET y solo las rutas de la lista permitida.

const UPSTREAM = (process.env.CG_UPSTREAM || 'https://pro-api.coingecko.com/api/v3').replace(/\/+$/, '');
const ALLOWED = /^\/(onchain\/[A-Za-z0-9_\-./]+|coins\/markets|ping)$/;
const CACHE_SECONDS = Number(process.env.CG_CACHE_SECONDS || 30);

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'método no permitido' });
    return;
  }

  const raw = [].concat(req.query.p || [])[0] || '';
  const path = '/' + String(raw).replace(/^\/+/, '');
  if (path.includes('..') || !ALLOWED.test(path)) {
    res.status(403).json({ error: 'ruta no permitida', path });
    return;
  }

  const key = (process.env.CG_PRO_KEY || '').trim();
  if (!key) {
    res.status(500).json({ error: 'Falta CG_PRO_KEY en las variables de entorno del despliegue' });
    return;
  }

  // reconstruye la query original sin el parámetro interno `p`
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query)) {
    if (k === 'p') continue;
    for (const one of [].concat(v)) qs.append(k, one);
  }
  const url = UPSTREAM + path + (qs.toString() ? '?' + qs : '');

  try {
    const r = await fetch(url, {
      headers: {
        accept: 'application/json',
        'x-cg-pro-api-key': key,
        'User-Agent': 'solana-pool-radar',
      },
    });
    const body = await r.text();
    if (r.status === 200) {
      // caché en el borde: alivia el límite de la API y acelera la demo
      res.setHeader('Cache-Control', `public, s-maxage=${CACHE_SECONDS}, stale-while-revalidate=120`);
    }
    res.status(r.status);
    res.setHeader('Content-Type', r.headers.get('content-type') || 'application/json');
    res.send(body);
  } catch {
    res.status(502).json({ error: 'no se pudo contactar con CoinGecko' });
  }
}
