/*
 * Service worker ERP:
 * - PWA: cangkang offline. Navigasi network-first (halaman yang pernah dibuka disimpan untuk dibuka saat offline,
 *   selain itu /offline.html); aset /_next/static ber-hash cache-first. Panggilan API & origin lain tidak di-cache,
 *   jadi data sensitif (slip gaji, dsb.) tidak tersimpan di perangkat. Di mode dev (`?dev=1`) tidak ada caching.
 * - Notifikasi push web & membuka halaman terkait saat diklik.
 */
const DEV = new URL(self.location.href).searchParams.has("dev");
const VERSION = "erp-v1";
const SHELL = `${VERSION}-shell`;
const PAGES = `${VERSION}-pages`;
const STATIC = `${VERSION}-static`;
const PRECACHE = ["/offline.html", "/icons/icon-192.png", "/icons/icon-512.png"];
const MAX_PAGES = 30;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (DEV ? Promise.resolve() : caches.open(SHELL).then((c) => c.addAll(PRECACHE))).then(() =>
      self.skipWaiting(),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => DEV || !k.startsWith(`${VERSION}-`)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
}

async function navigate(request) {
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      const copy = response.clone();
      caches
        .open(PAGES)
        .then((c) => c.put(request.url.split("#")[0], copy))
        .then(() => trim(PAGES, MAX_PAGES));
    }
    return response;
  } catch {
    const cached = await caches.match(request.url.split("#")[0], { cacheName: PAGES });
    return cached || (await caches.match("/offline.html")) || Response.error();
  }
}

async function staticAsset(request) {
  const cached = await caches.match(request, { cacheName: STATIC });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    caches.open(STATIC).then((c) => c.put(request, copy));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  if (DEV) return;
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(navigate(request));
  else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/"))
    event.respondWith(staticAsset(request));
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : "ERP" };
  }
  const title = data.title || "ERP";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      tag: data.tag || undefined,
      data: { link: data.link || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.link) || "/", self.location.origin)
    .href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin && "focus" in w) {
          w.navigate(url);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
