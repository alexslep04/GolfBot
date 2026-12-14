"use strict";
// Golf's service worker: it shows the notifications the server pushes while
// the game is in the background ("your turn", and "someone joined the Ranked
// queue"), and brings the game back to the front when one is tapped. It also
// hands the page back what it has kept when the site cannot be reached, so that
// solo games can be played with no connection.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/* ---------- with no connection ----------
   The page keeps what it needs to play solo games by itself (offline.js fills the cache
   below, once the page is up: its own files, the game's code and the Python that runs
   it). Here it is handed back when the site cannot be reached. With a connection nothing
   changes: every page and file is asked of the network first, and only what is named by
   its version (which never changes) is answered from what is kept. */
const KEPT = "golf-offline-v1"; // (offline.js names the same cache)
const SHELL = "offline-shell"; // the page itself, as the site last sent it
const PAGE_WAIT = 8000; // ms a page is waited for before the kept one is shown (a connection in name only)
const ENGINE_HOST = "cdn.jsdelivr.net", ENGINE_PATH = "/pyodide/";

/** What is kept for `request`: by its own address, or (the site out of reach, and a
 *  newer file than the one named being all there is) by its address without the version. */
async function kept(request, anyVersion = false) {
  const cache = await caches.open(KEPT);
  // (whatever way it was asked for when it was kept: Safari would otherwise miss a file sent
  // compressed, whose "Vary: Accept-Encoding" it holds against a request that names none)
  return (await cache.match(request, { ignoreVary: true })) || (anyVersion ? await cache.match(request, { ignoreSearch: true, ignoreVary: true }) : undefined);
}
/** A file that never changes (it is named by its version): what is kept, or else fetched and kept. */
async function keptFirst(request) {
  const had = await kept(request);
  if (had) return had;
  try {
    const response = await fetch(request);
    if (response.ok) (await caches.open(KEPT)).put(request, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const other = await kept(request, true);
    if (other) return other;
    throw error;
  }
}
/** Any other file of the page's: the network's, and what is kept only when that fails. */
async function networkFirst(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const had = await kept(request, true);
    if (had) return had;
    throw error;
  }
}
/** The page: the site's (kept, for the day it cannot be reached), or the one kept. */
async function page(request) {
  const cache = await caches.open(KEPT);
  const shell = await cache.match(SHELL, { ignoreVary: true });
  try {
    const waited = shell ? new Promise((_, fail) => setTimeout(() => fail(new Error("slow")), PAGE_WAIT)) : null;
    const asked = fetch(request);
    const response = await (waited ? Promise.race([asked, waited]) : asked);
    // (only the game's own page, whole: not a redirect, an error, or the privacy page)
    if (response.ok && response.status === 200 && (response.headers.get("content-type") || "").includes("text/html"))
      cache.put(SHELL, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    if (!shell) throw error;
    // (marked as the kept page, so that it knows what it was told of the session is old: see offlineBoot)
    const html = (await shell.text()).replace("<html", "<html data-offline-shell");
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) {
    // (the Python the game runs on with no connection: fetched once, from its CDN)
    if (url.hostname === ENGINE_HOST && url.pathname.startsWith(ENGINE_PATH)) event.respondWith(keptFirst(request));
    return;
  }
  const path = url.pathname.slice(scope.pathname.length);
  if (request.mode === "navigate") {
    if (path !== "privacy" && !path.startsWith("api/") && !path.startsWith("static/")) event.respondWith(page(request));
    return;
  }
  if (path.startsWith("static/") || path === "api/offline/python") event.respondWith(url.searchParams.has("v") ? keptFirst(request) : networkFirst(request));
});

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {}
  const url = new URL(message.url || "./", self.registration.scope).href;
  event.waitUntil(
    self.registration.showNotification(message.title || "Your turn in Golf", {
      body: message.body || "It's your move.",
      tag: message.tag || "golf-turn",
      renotify: true, // a new turn buzzes again, even over the last one
      vibrate: [90, 70, 90], // two knocks, like the in-game "your turn" haptic
      icon: new URL("static/assets/icon.png", self.registration.scope).href,
      badge: new URL("static/assets/icon.png", self.registration.scope).href,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // an open Golf tab comes forward (on the table) rather than opening another
      const open = windows.find((client) => client.url.startsWith(self.registration.scope));
      if (open) {
        await open.focus();
        if (!open.url.startsWith(url)) await open.navigate(url).catch(() => {});
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
