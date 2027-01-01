// The build fills in the version and the list of files, see vite.config.ts.
const CACHE_NAME = "methub-__VERSION__";
const ASSETS = ["/", "/manifest.json", "/favicon.ico", ...[/* __FILES__ */]];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(ASSETS.map((asset) => cache.add(new Request(asset, { cache: "reload" })))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

const LIVE = ["/api", "/events", "/setData", "/setDomData", "/data/report", "/weatherstation"];

/** The network first, so that a new version shows at once. The cache is for when it is not there. */
async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.status === 200) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  } catch {
    const cached = (await caches.match(request)) ?? (request.mode === "navigate" ? await caches.match("/") : undefined);
    return cached ?? Response.error();
  }
}

/** Names in /assets/ contain a hash, a file under such a name never changes. */
async function cacheFirst(request) {
  return (await caches.match(request)) ?? networkFirst(request);
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.hostname !== self.location.hostname || LIVE.some((p) => url.pathname.startsWith(p))) {
    return;
  }
  e.respondWith(url.pathname.startsWith("/assets/") ? cacheFirst(e.request) : networkFirst(e.request));
});
