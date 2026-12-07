const CACHE_NAME = "methub-v4";
const ASSETS = [
  "/",
  "/index.js",
  "/index.css",
  "/tailwind.css",
  "/manifest.json",
  "/favicon.ico"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        return Promise.allSettled(
          ASSETS.map((asset) => {
            return cache.add(new Request(asset, { cache: "reload" })).catch((err) => {
              console.warn(`Failed to precache ${asset}:`, err);
            });
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => {
        return Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return undefined;
          })
        );
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);

  // Skip non-GET requests or requests to APIs, SSE, or external domains
  if (
    e.request.method !== "GET" ||
    url.pathname.startsWith("/api") ||
    url.pathname.startsWith("/events") ||
    url.pathname.startsWith("/setData") ||
    url.pathname.startsWith("/data/report") ||
    url.pathname.startsWith("/setDomData") ||
    url.pathname.startsWith("/weatherstation") ||
    url.hostname !== self.location.hostname
  ) {
    return;
  }

  // Network-first strategy with cache fallback so deploys take effect immediately
  e.respondWith(
    fetch(e.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(e.request, responseClone);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(e.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (e.request.mode === "navigate") {
            return caches.match("/");
          }
          return undefined;
        }).then((resolved) => resolved || Response.error());
      })
  );
});
