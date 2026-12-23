/**
 * Offline support.
 *
 * A tournament is often run in a sports hall with no usable signal, so the app
 * has to survive losing the network mid-event. It is hand-written rather than
 * generated because the requirement is small and a build-time asset manifest
 * would be one more thing to keep in step: the page itself names the files it
 * needs, so the list is read from there.
 *
 * Strategy: a page and its files are kept together or not at all. The newest
 * page is used once every file it names has arrived; until then, or when the
 * network takes too long, the last complete one is.
 */

const CACHE = "bracketeer-v2";

// Cache Storage belongs to the origin, which many apps shared at the old address
// (maxgfr.github.io): this worker only ever touches caches named after this app.
const OURS = "bracketeer-";

/** How long a page may take before the kept one is shown instead. */
const PATIENCE = 3000;

const SCOPE = self.registration.scope;
const PAGE = new URL("index.html", SCOPE).href;

/**
 * What stands beside the app: the page that brings over the data of the old
 * address, and what search engines read. Always asked of the network, never kept.
 */
const BESIDE = /^(?:move\.html|about(?:\/.*)?|robots\.txt|sitemap\.xml|og\.png)$/;
const isBeside = (url) => BESIDE.test(url.slice(SCOPE.length).split(/[?#]/)[0]);

/** Files the build names after their content: the same address never changes. */
const isAsset = (url) => url.startsWith(`${SCOPE}assets/`);

/**
 * What an earlier version of this worker kept, until this one has a page of its
 * own: an update cut short in the middle must not cost the copy that works.
 */
async function earlier(...addresses) {
  for (const key of await caches.keys()) {
    if (!key.startsWith(OURS) || key === CACHE) continue;
    const cache = await caches.open(key);
    for (const address of addresses) {
      const kept = await cache.match(address);
      if (kept) return kept;
    }
  }
  return undefined;
}

/** Keep a page with every file it names. Throws, and keeps nothing of it, when one is missing. */
async function keep(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const files = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)]
    .map((match) => new URL(match[1], SCOPE).href)
    // The canonical address is the page itself, which is put below.
    .filter((url) => url.startsWith(SCOPE) && url !== SCOPE && !isBeside(url));

  await Promise.all(
    files.map(async (url) => {
      if (isAsset(url) && (await cache.match(url))) return;
      const file = await fetch(url);
      if (!file.ok) throw new Error(`${url}: ${file.status}`);
      await cache.put(url, file);
    }),
  );

  const before = await cache.match(PAGE);
  const changed = before ? (await before.text()) !== html : true;
  await cache.put(PAGE, response);
  if (changed) await drop(cache, files);
}

/** What earlier versions left behind. Only once this one is complete. */
async function drop(cache, files) {
  for (const request of await cache.keys()) {
    if (isAsset(request.url) && !files.includes(request.url)) await cache.delete(request);
  }
  for (const key of await caches.keys()) {
    if (key.startsWith(OURS) && key !== CACHE) await caches.delete(key);
  }
}

self.addEventListener("install", (event) => {
  // Take over immediately rather than waiting for every tab to close, so a
  // reload mid-tournament picks up the fix rather than the bug.
  self.skipWaiting();
  // The first visit is what makes the second one work offline.
  event.waitUntil(
    fetch(SCOPE, { cache: "no-cache" })
      .then((response) => (response.ok ? keep(response) : undefined))
      .catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

async function page(event) {
  const cache = await caches.open(CACHE);
  const kept = (await cache.match(PAGE)) ?? (await earlier(SCOPE, PAGE));

  const fresh = fetch(event.request).then(async (response) => {
    if (response.status >= 500 && kept) throw new Error(String(response.status));
    if (!response.ok) return response;
    const stored = keep(response.clone());
    // With nothing to fall back on, the page does not wait for its own files.
    if (kept) await stored;
    else event.waitUntil(stored.catch(() => undefined));
    return response;
  });
  event.waitUntil(fresh.catch(() => undefined));

  if (!kept) return fresh;
  const patience = new Promise((resolve) => setTimeout(() => resolve(kept.clone()), PATIENCE));
  return Promise.race([fresh.catch(() => kept.clone()), patience]);
}

async function file(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  if (isAsset(request.url)) {
    const kept = (await cache.match(request.url)) ?? (await earlier(request.url));
    if (kept) return kept;
  }
  try {
    const response = await fetch(request);
    if (response.ok) event.waitUntil(cache.put(request.url, response.clone()));
    return response;
  } catch {
    return (await cache.match(request.url)) ?? (await earlier(request.url)) ?? Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only GETs are cacheable, and only this app's own path is ours to cache.
  if (request.method !== "GET" || !request.url.startsWith(SCOPE)) return;
  if (isBeside(request.url)) return;

  event.respondWith(request.mode === "navigate" ? page(event) : file(event));
});
