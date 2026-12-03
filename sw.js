// =====================================================================
//  Service Worker – macht das Vokabelduell installierbar ("App").
//  Er speichert NUR die Oberfläche (HTML, CSS, JS, Schriften, Bilder).
//  Anfragen an Supabase (Vokabeln, Punkte, Duelle) laufen immer direkt
//  zum Server und werden nie zwischengespeichert – die Vokabelliste
//  landet also nicht auf den Geräten.
//
//  HTML, CSS und JS werden bei jedem Start frisch geladen (wenn online).
//  Nur wenn Bilder, Icons oder Schriften geändert werden: VERSION um 1 erhöhen.
// =====================================================================
const VERSION = 1;
const CACHE = `vokabelduell-v${VERSION}`;

const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/config.js',
  'js/vendor/supabase.js',
  'fonts/fonts.css',
  'fonts/Nunito-normal-latin.woff2',
  'fonts/Nunito-normal-latin-ext.woff2',
  'fonts/PlayfairDisplay-normal-latin.woff2',
  'fonts/PlayfairDisplay-normal-latin-ext.woff2',
  'fonts/PlayfairDisplay-italic-latin.woff2',
  'fonts/PlayfairDisplay-italic-latin-ext.woff2',
  'img/header.jpg',
  'img/header-small.jpg',
  'icons/icon-192.png',
  'icons/favicon-48.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('vokabelduell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Code (HTML/JS/CSS): zuerst das Netz, damit Änderungen sofort ankommen; offline aus dem Speicher.
// Schriften, Bilder, Icons: aus dem Speicher (ändern sich praktisch nie).
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // Supabase & Co.: nicht anfassen
  const isStatic = /\.(woff2|png|jpg|jpeg|svg|webp)$/.test(url.pathname);
  e.respondWith(isStatic ? cacheFirst(req) : networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    // Seitenaufrufe (navigate) dürfen keine Zusatzoptionen bekommen
    const res = await (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' }));
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' && await cache.match('index.html'));
    if (hit) return hit;
    throw new Error('offline');
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
