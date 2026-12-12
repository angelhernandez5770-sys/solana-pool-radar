"""Servidor del LP Analyzer (Long Tail hackathon).

Sirve los archivos estáticos y hace de PROXY hacia la API de CoinGecko, de modo que
la clave NUNCA llega al navegador: vive solo en la variable de entorno CG_PRO_KEY
(o en un archivo .env local, que está en .gitignore).

El navegador llama a /cg/onchain/... y este servidor reenvía a
https://pro-api.coingecko.com/api/v3/onchain/... añadiendo la cabecera x-cg-pro-api-key.
Solo reenvía GET y solo rutas de una lista permitida (no es un proxy abierto).
"""
import http.server
import json
import os
import re
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))


def load_dotenv(path):
    """Lee KEY=VALOR de .env sin dependencias; no pisa variables ya definidas."""
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    except FileNotFoundError:
        pass


load_dotenv(os.path.join(ROOT, '.env'))

PORT = int(os.environ.get('PORT', 8750))
HOST = os.environ.get('HOST', '127.0.0.1')   # en un despliegue: HOST=0.0.0.0
UPSTREAM = os.environ.get('CG_UPSTREAM', 'https://pro-api.coingecko.com/api/v3').rstrip('/')
CACHE_TTL = int(os.environ.get('CG_CACHE_SECONDS', 30))

# Solo estas rutas de CoinGecko pueden consultarse a través del proxy.
ALLOWED = re.compile(r'^/(onchain/[A-Za-z0-9_\-./]+|coins/markets|ping)$')

_cache = {}  # ruta+query -> (expira, status, content_type, body)


def api_key():
    return os.environ.get('CG_PRO_KEY', '').strip()


class Handler(http.server.SimpleHTTPRequestHandler):
    # Por defecto esta clase habla HTTP/1.0 y cierra el socket nada mas responder.
    # En Windows ese cierre llega al navegador como un RST y aborta la descarga a
    # medias: js/detail.js (72 KB) se cortaba en 2 de cada 25 peticiones y, al ser
    # un modulo ES, la pagina se quedaba colgada en "Cargando...". Medido el 12 dic
    # 2026. Es seguro: todas las respuestas llevan Content-Length correcto.
    protocol_version = 'HTTP/1.1'

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, must-revalidate')
        super().end_headers()

    def log_message(self, *args):
        pass  # silencioso (y así nunca se registra nada sensible)

    # ---- estáticos ----
    def _hidden(self):
        """¿La ruta pide un archivo o carpeta oculta?

        CRÍTICO: .env vive junto a los estáticos, así que sin esto un simple
        GET /.env devolvería la clave de CoinGecko a cualquiera que alcance el
        servidor — y con HOST=0.0.0.0 eso es una filtración pública. Cubre
        también .git/, .gitignore y cualquier otro punto-archivo.
        """
        clean = self.path.split('?', 1)[0].split('#', 1)[0]
        return any(part.startswith('.') for part in clean.replace('\\', '/').split('/') if part)

    # ---- proxy ----
    def _json(self, status, obj, extra=None):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _proxy(self):
        path, _, query = self.path[3:].partition('?')   # quita '/cg'
        if '..' in path or not ALLOWED.match(path):
            return self._json(403, {'error': 'ruta no permitida'})
        key = api_key()
        if not key:
            return self._json(500, {'error': 'Falta CG_PRO_KEY en el servidor (.env o variable de entorno)'})

        ck = path + '?' + query
        hit = _cache.get(ck)
        if hit and hit[0] > time.time():
            return self._send_raw(hit[1], hit[2], hit[3])

        url = UPSTREAM + path + ('?' + query if query else '')
        req = urllib.request.Request(url, headers={
            'accept': 'application/json',
            'x-cg-pro-api-key': key,
            'User-Agent': 'lp-analyzer-hackathon',
        })
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                body, status = r.read(), r.status
                ctype = r.headers.get('Content-Type', 'application/json')
        except urllib.error.HTTPError as e:
            extra = {'Retry-After': e.headers['Retry-After']} if e.headers.get('Retry-After') else None
            return self._json(e.code, {'error': 'CoinGecko HTTP %d' % e.code}, extra)
        except Exception:
            return self._json(502, {'error': 'no se pudo contactar con CoinGecko'})

        if status == 200:
            _cache[ck] = (time.time() + CACHE_TTL, status, ctype, body)
        self._send_raw(status, ctype, body)

    def _send_raw(self, status, ctype, body):
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith('/cg/'):
            return self._proxy()
        if self._hidden():
            return self._json(404, {'error': 'no encontrado'})
        return super().do_GET()

    def do_HEAD(self):
        if self._hidden():
            return self._json(404, {'error': 'no encontrado'})
        return super().do_HEAD()

    def do_POST(self):
        self._json(405, {'error': 'método no permitido'})


if __name__ == '__main__':
    os.chdir(ROOT)
    estado = 'clave cargada' if api_key() else 'SIN CLAVE (crea .env a partir de .env.example)'
    print(f'LP Analyzer en http://localhost:{PORT}/  ·  {estado}')
    http.server.ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
