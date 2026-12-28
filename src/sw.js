// Keeps the app itself on the device so it opens without internet. Shop data (/api) is never cached here.
const VERSION = "__VERSION__", FILES = __FILES__;
self.addEventListener("install", (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== VERSION && x !== "nota-ai-1" && x !== "nota-photos").map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("message", (e) => { if (e.data === "update") self.skipWaiting();
  // Taking over reloads every open window, so without a tap only do it when no other window could be in the middle of a sale.
  if (e.data === "update-if-alone") e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((w) => w.length < 2 && self.skipWaiting()));
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  // The recogniser is fetched once by the app itself; product photos are kept as they are seen, so both work offline.
  if (u.pathname.startsWith("/ai/")) return e.respondWith(caches.open("nota-ai-1").then((c) => c.match(e.request, { ignoreVary: true })).then((r) => r || fetch(e.request)));
  if (u.pathname.startsWith("/photo/")) return e.respondWith(caches.open("nota-photos").then(async (c) => { const hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }));
  const page = e.request.mode === "navigate";
  e.respondWith(caches.open(VERSION).then((c) => c.match(page ? "/" : e.request, { ignoreVary: true })).then((r) => r || fetch(e.request)));
});
