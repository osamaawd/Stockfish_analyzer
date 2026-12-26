// Offline support + multi-core engine.
// 1) Caches the whole app (engine included) so it opens with no internet.
// 2) Adds the Cross-Origin-Opener/Embedder-Policy headers that browsers require before a page may use
//    SharedArrayBuffer, which the multi-threaded Stockfish build needs. Static hosts such as
//    GitHub Pages cannot send these headers themselves, so the service worker adds them.
const CACHE = 'sfa-v6';
const FILES = ['./', './index.html', './app.js', './core.js', './explain.js', './manifest.webmanifest', './openings.json', './icon-192.png', './icon-512.png',
  './lib/chess.js', './lib/chessground.js', './lib/chessground.css', './fonts/fonts.css',
  './fonts/inter-latin-400-normal.woff2', './fonts/inter-latin-500-normal.woff2', './fonts/inter-latin-600-normal.woff2',
  './fonts/barlow-condensed-latin-600-normal.woff2', './fonts/barlow-condensed-latin-700-normal.woff2',
  './engine/stockfish-19-lite-single.js', './engine/stockfish-19-lite-single.wasm',
  './engine/stockfish-19-lite.js', './engine/stockfish-19-lite.wasm'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function isolate(r) {
  if (!r || r.status === 0 || r.type === 'opaque') return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Cache first (works offline); refresh the cached copy in the background.
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => {
    const net = fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return r;
    }).catch(() => hit);
    return (hit ? Promise.resolve(hit) : net).then(isolate);
  }));
});
