// Offline support + multi-core engine.
// 1) Caches the whole app (engine included) so it opens with no internet.
// 2) Adds the Cross-Origin-Opener/Embedder-Policy headers that browsers require before a page may use
//    SharedArrayBuffer, which the multi-threaded Stockfish build needs. Static hosts such as
//    GitHub Pages cannot send these headers themselves, so the service worker adds them.
//
// Updates: the code lives in a folder per version (v20/...). A page therefore always gets the code it was made for,
// whatever mix of old and new files is saved on the device. For a new release, make a new folder, change VERSION here and the
// number in index.html, app.js and the register('sw.js?v=...') call.
const VERSION = 'v20', CACHE = 'sfa-' + VERSION;
const FILES = ['./index.html', './trainer.html', ...['app', 'core', 'explain', 'vision', 'pieces', 'trainer', 'trainer-data', 'themes', 'mine', 'study', 'history', 'storm-data'].map(f => `./${VERSION}/${f}.js`), './manifest.webmanifest', './openings.json', './icon-192.png', './icon-512.png',
  './lib/chess.js', './lib/chessground.js', './lib/chessground.css', './fonts/fonts.css',
  './fonts/inter-latin-400-normal.woff2', './fonts/inter-latin-500-normal.woff2', './fonts/inter-latin-600-normal.woff2',
  './fonts/barlow-condensed-latin-600-normal.woff2', './fonts/barlow-condensed-latin-700-normal.woff2',
  './engine/stockfish-19-lite-single.js', './engine/stockfish-19-lite-single.wasm',
  './engine/stockfish-19-lite.js', './engine/stockfish-19-lite.wasm'];
const url = f => new URL(f, self.registration.scope).href;

// 'reload' skips the browser's own HTTP cache, so an old file can never be saved as part of a new version.
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(url(f), { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  // Only this app's caches: other apps on the same domain have their own.
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('sfa-') && k !== CACHE && k !== 'sfa-share').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function isolate(r) {
  if (!r || r.status === 0 || r.type === 'opaque') return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
const saved = async f => (await caches.open(CACHE)).match(f);

// 'no-store': some servers answer "not changed" by file date alone, which is wrong when an upload has an older date.
// The page itself: newest from the network, or the saved one when offline or slower than 3 seconds.
async function page(req) {
  const copy = await saved(url(/\/trainer\.html$/.test(new URL(req.url).pathname) ? './trainer.html' : './index.html'));
  const net = fetch(req.url, { cache: 'no-store' }).then(r => r.ok ? r : copy || r);
  if (!copy) return net;
  return Promise.race([net.catch(() => copy), new Promise(r => setTimeout(() => r(copy), 3000))]);
}
self.addEventListener('fetch', e => {
  const req = e.request, u = new URL(req.url);
  // A screenshot shared to the installed app from Android's Share menu (see share_target in the manifest)
  if (req.method === 'POST' && u.origin === location.origin && u.pathname.endsWith('/share')) {
    e.respondWith((async () => {
      try { const f = (await req.formData()).get('image'); if (f) await (await caches.open('sfa-share')).put('picture', new Response(f, { headers: { 'Content-Type': f.type || 'image/png' } })); } catch (x) {}
      return Response.redirect(url('./?shared=1'), 303);
    })());
    return;
  }
  if (req.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((req.mode === 'navigate' ? page(req) : saved(req).then(hit => hit || fetch(req))).then(isolate));
});
