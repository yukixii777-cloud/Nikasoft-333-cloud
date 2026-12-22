"use strict";

const prefix = "class-7i:";
const cacheName = prefix + "__APP_REVISION__";
const home = new URL("./", self.registration.scope);
const assets = ["./", "./manifest.webmanifest", "./apple-touch-icon.png?v=lake",
  "./assets/lake880.webp", "./assets/lake2080.webp", "./assets/manrope.woff2", "./assets/icon-192.png", "./assets/icon-512.png", "./assets/icon-maskable.png"];
const staticURLs = new Set(assets.slice(1).map(path => new URL(path, home).href));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(assets.map(path => new Request(new URL(path, home), {cache: "reload"})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (request.mode === "navigate" && url.origin === home.origin &&
      (url.pathname === home.pathname || url.pathname === home.pathname + "index.html")) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      let response;
      try {
        response = await fetch(request, {cache: "no-cache"});
        if (response.ok && response.type === "basic") await cache.put(home, response.clone()).catch(() => {});
        if (response.ok) return response;
      } catch (_) { /* use the saved shell */ }
      return (await cache.match(home)) || response || Response.error();
    })());
  } else if (staticURLs.has(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      return (await cache.match(request)) || fetch(request);
    })());
  }
});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data && event.data.json(); } catch (_) { /* provider sent invalid data */ }
    if (!payload || typeof payload.title !== "string" || typeof payload.body !== "string") return;
    const route = /^#(?:settings|week=\d{4}-\d{2}-\d{2})$/.test(payload.route) ? payload.route : "";
    await self.registration.showNotification(payload.title.slice(0, 100), {
      body: payload.body.slice(0, 370),
      tag: typeof payload.tag === "string" ? payload.tag.slice(0, 100) : "class-7i",
      icon: new URL("assets/icon-192.png", home).href,
      data: {route}
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(home);
    const route = event.notification.data && event.notification.data.route;
    if (/^#(?:settings|week=\d{4}-\d{2}-\d{2})$/.test(route)) target.hash = route;
    const windows = await self.clients.matchAll({type: "window", includeUncontrolled: true});
    const client = windows.find(windowClient => windowClient.url.startsWith(home.href));
    if (client) {
      const focused = await client.focus();
      focused.postMessage({type: "schedule-notification", route: target.hash});
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});

self.addEventListener("pushsubscriptionchange", event => {
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: "window"});
    windows.forEach(client => client.postMessage({type: "schedule-push-change"}));
  })());
});
