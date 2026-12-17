/* MAS Offline-First Production Service Worker (Web PWA ONLY — bypassed in Tauri & localhost dev) */
const CACHE_NAME = 'mas-offline-shell-v1';

const PRECACHE_URLS = [
  '/',
  '/login/',
  '/invoices/',
  '/customers/',
  '/products/',
  '/ledgers/customer/',
  '/ledgers/area/',
  '/ledgers/salesperson/',
  '/settings/backups/',
  '/settings/printing/',
  '/manifest.json',
  '/icons/icon-128.png',
  '/icons/icon-256.png',
  '/icons/icon-512.png',
];

function shouldBypassRequest(rawUrl, method, swOrigin) {
  if (String(method || 'GET').toUpperCase() !== 'GET') {
    return true;
  }

  let url;
  try {
    url = new URL(String(rawUrl || ''), swOrigin || 'https://mas.mcodes.tech');
  } catch {
    return true;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return true;
  }

  const host = url.hostname.toLowerCase();
  const hrefLower = url.href.toLowerCase();

  // Never intercept Supabase Auth, REST, Storage, Realtime or Edge Functions
  if (host.includes('supabase.co') || host.endsWith('.supabase.in') || hrefLower.includes('supabase.co')) {
    return true;
  }

  // Never cache local dev server or HMR sockets
  if (host === 'localhost' || host === '127.0.0.1' || url.pathname.startsWith('/_next/webpack-hmr')) {
    return true;
  }

  if (swOrigin && url.origin !== swOrigin) {
    return true;
  }

  return false;
}

function isStaticAssetPath(pathname) {
  if (!pathname) return false;
  if (pathname.startsWith('/_next/static/')) return true;
  if (pathname.startsWith('/icons/') || pathname.startsWith('/pdfjs/')) return true;
  if (pathname === '/manifest.json' || pathname === '/favicon.ico') return true;
  return /\.(?:js|mjs|css|woff2?|ttf|eot|png|jpg|jpeg|svg|webp|ico)$/i.test(pathname);
}

function resolveNavigationCacheCandidates(pathname) {
  const clean = (pathname || '/').split('?')[0] || '/';
  const list = [clean];
  if (clean.length > 1 && clean.endsWith('/')) {
    list.push(clean.slice(0, -1));
  } else if (clean !== '/' && !clean.endsWith('/')) {
    list.push(clean + '/');
  }
  if (!list.includes('/')) list.push('/');
  if (!list.includes('/index.html')) list.push('/index.html');
  return list;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', (event) => {
    event.waitUntil(
      caches
        .open(CACHE_NAME)
        .then((cache) =>
          Promise.allSettled(
            PRECACHE_URLS.map((path) =>
              fetch(new Request(path, { cache: 'reload' }))
                .then((resp) => {
                  if (resp && resp.ok) {
                    return cache.put(path, resp.clone());
                  }
                })
                .catch(() => undefined)
            )
          )
        )
        .then(() => self.skipWaiting())
    );
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key !== CACHE_NAME)
              .map((oldKey) => caches.delete(oldKey))
          )
        )
        .then(() => self.clients.claim())
    );
  });

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    const swOrigin = self.location ? self.location.origin : '';
    if (shouldBypassRequest(req.url, req.method, swOrigin)) {
      return;
    }

    const reqUrl = new URL(req.url);

    // 1. HTML Navigations: Network-First with multi-key Cache Fallback & `/` shell fallback
    if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
      event.respondWith(
        fetch(req)
          .then((networkRes) => {
            if (networkRes && networkRes.ok) {
              const copy = networkRes.clone();
              event.waitUntil(
                caches
                  .open(CACHE_NAME)
                  .then((cache) => cache.put(reqUrl.pathname, copy).catch(() => undefined))
              );
            }
            return networkRes;
          })
          .catch(async () => {
            const cache = await caches.open(CACHE_NAME);
            const directMatch = await cache.match(req);
            if (directMatch) return directMatch;

            const candidates = resolveNavigationCacheCandidates(reqUrl.pathname);
            for (const candidate of candidates) {
              const hit = await cache.match(candidate);
              if (hit) return hit;
            }
            return Response.error();
          })
      );
      return;
    }

    // 2. Static Assets (/_next/static/*, icons, CSS, JS, fonts): Stale-While-Revalidate / Cache-First
    if (isStaticAssetPath(reqUrl.pathname)) {
      event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
          const cached = await cache.match(req);
          const revalidatePromise = fetch(req)
            .then((networkRes) => {
              if (networkRes && networkRes.ok) {
                cache.put(req, networkRes.clone()).catch(() => undefined);
              }
              return networkRes;
            })
            .catch(() => undefined);

          if (cached) {
            event.waitUntil(revalidatePromise);
            return cached;
          }

          const fresh = await revalidatePromise;
          if (fresh) return fresh;
          return (await cache.match(reqUrl.pathname)) || Response.error();
        })
      );
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CACHE_NAME,
    PRECACHE_URLS,
    shouldBypassRequest,
    isStaticAssetPath,
    resolveNavigationCacheCandidates,
  };
}
