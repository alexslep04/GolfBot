"use strict";
/* ---------- playing with no connection ----------
   Play Solo, Play Puzzles and Pass & Play can be played when the site cannot be reached:
   on a phone with Golf on its Home Screen and no signal, or in a tab left open on a train.

   Once the page is up it keeps what that takes (keepForOffline): its own files, this
   site's game code, and Pyodide, a Python that runs in the browser. The service worker
   (sw.js) hands them back when there is no connection, so the page opens as it always
   does, and says that it is offline (offlineHomeHtml, and Start a Game's list). A table
   asked of the site is then dealt in a worker in this browser instead (offlineDeal,
   offline-worker.js), which runs the server's own table, rules and bots (offline_table.py):
   the same game, with no second copy of the rules. The page talks to that table through
   api(), as it does to one on the server (offlineRoute), and is pushed Golfbot's moves
   in place of the server's socket.

   Nothing an offline game does reaches the server: no streak, XP, puzzle level, flags or
   match history come of it. A game against Golfbot or a Pass & Play one is kept on this
   device (localStorage), and sat back down at when the page is opened again. */
const OFFLINE_CACHE = "golf-offline-v1"; // (sw.js names the same cache)
const OFFLINE_KIT = "golf-offline"; // localStorage: {version, engine, python}, once everything is kept
const OFFLINE_TABLE = "golf-offline-table"; // localStorage: the game being played with no connection
const OFFLINE_NOT_READY = "Offline play isn't set up on this device yet. Open Golf with a connection first.";
const OFFLINE_NO_START = "Offline play couldn't start on this device. Try again, or open Golf with a connection.";
/** Whether `id` is a table played in this browser (and not one on the server). */
const offlineTable = (id) => typeof id === "string" && id.startsWith("offline-");
let siteOut = false; // whether the last request made of the site never reached it
/** Whether the site is out of reach: no connection, or none that gets as far as it. */
const offlineNow = () => navigator.onLine === false || siteOut;
/** A request reached the site, or did not: the home screen says which, when that changes. */
function siteReached(reached) {
  if (siteOut === !reached) return;
  siteOut = !reached;
  offlineChanged();
}
/** The error of a request that never reached the site. */
function unreachable() {
  const error = new Error(navigator.onLine === false ? "You're offline." : "Can't reach Golf. Check your connection.");
  error.offline = true;
  return error;
}
/** What the home screen says in place of something that cannot load: `loading` while it may still come. */
const offlineNote = (loading, offline = "You're offline.") => (offlineNow() ? offline : loading);
/** The home screen with no connection: that there is none, and what can be played all the same. */
function offlineHomeHtml() {
  const sub = offlineReady() ? "Play Puzzles, Solo or Pass &amp; Play matches!" : "Open Golf with a connection once, and it can be played offline.";
  return `<div class="tab-body play-body offline-home">${tabTitle("You're Offline", sub, "offline")}</div>`;
}
/** The connection came or went: the home screen is drawn again as it now stands, and what it shows fetched once it is back. */
function offlineChanged() {
  if (typeof page === "undefined" || page !== "home" || !session) return;
  // (the site is back, and this page is the one kept for when it was not: the real one is fetched)
  if (!offlineNow() && offlineShell()) return location.reload();
  redrawPane(homeTab);
  redrawStartGame();
  if (!offlineNow()) {
    loadTab(homeTab);
    if (!navigator.connection?.saveData) keepForOffline().catch(() => {});
  }
}
if (typeof window !== "undefined" && window.addEventListener) for (const type of ["online", "offline"]) window.addEventListener(type, offlineChanged);
/** What is kept for offline play ({version, engine, python}), or null until all of it is. */
function offlineKit() {
  try {
    return JSON.parse(localStorage.getItem(OFFLINE_KIT) || "null");
  } catch {
    return null;
  }
}
/** Whether a solo game could be dealt here with no connection. */
const offlineReady = () => !!offlineKit() && typeof Worker === "function";
/** Whether this browser can keep what offline play takes at all. */
const offlineSupported = () => typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof window !== "undefined" && !!window.caches && typeof Worker === "function";

/* ---- Settings > Offline play: whether it is good to go here ---- */
/** Where offline play stands on this device: ready, being set up, not set up, or not possible here. */
function offlineStatus() {
  if (offlineReady()) return "ready";
  if (!offlineSupported()) return "unavailable";
  return offlineKeeping ? "keeping" : "missing";
}
const OFFLINE_STATUS = {
  ready: ["Ready", "Puzzles, Solo and Pass & Play can be played on this device with no connection."],
  keeping: ["Setting up", "Getting offline play ready on this device…"],
  missing: ["Not set up", "Getting offline play ready on this device…"],
  unavailable: ["Unavailable", "This browser can't keep Golf for offline play."],
};
/** Settings' row for it: its value lit once everything offline play needs is kept here. */
function offlineStatusHtml() {
  const status = offlineStatus();
  return `<button type="button" class="btn c-fw pref" data-offline-status data-offline-check aria-label="Offline play: ${OFFLINE_STATUS[status][0]}">${tilted("wifi.slash", 26)}<span class="grow">Offline play</span><b class="pref-value${status === "ready" ? " on" : ""}">${OFFLINE_STATUS[status][0]}</b></button>`;
}
/** The row drawn again, if Settings is open, as offline play now stands. */
function offlineStatusChanged() {
  const row = typeof document !== "undefined" && document.querySelector?.("[data-offline-status]");
  if (row) row.outerHTML = offlineStatusHtml();
}
/** The row tapped: what it means, and (not set up, with a connection) setting it up now. */
function offlineCheck() {
  const status = offlineStatus();
  if (status !== "missing") return toast(OFFLINE_STATUS[status][1]);
  if (offlineNow()) return toast(OFFLINE_NOT_READY);
  toast(OFFLINE_STATUS.missing[1]);
  keepForOffline()
    .then((kept) => toast(kept ? OFFLINE_STATUS.ready[1] : OFFLINE_STATUS.unavailable[1]))
    .catch(() => toast("Offline play couldn't be set up. Try again in a moment."));
}

/* ---- keeping what it takes ---- */
let offlineKeeping = null;
/**
 * Keep everything offline play needs, if it is not kept already. The server says what
 * (/api/offline): every file by an address that changes when the file does, so each is
 * fetched once, and again only when it is new. What is no longer asked for is dropped.
 */
function keepForOffline() {
  offlineKeeping ??= (async () => {
    if (!("serviceWorker" in navigator) || !window.caches || typeof Worker !== "function") return false;
    await navigator.serviceWorker.register(appPath("/sw.js"));
    const manifest = await api("/api/offline");
    const cache = await caches.open(OFFLINE_CACHE);
    const here = (path) => new URL(appPath("/" + path), location.href).href;
    const wanted = [...manifest.static.map(here), here(manifest.python), ...manifest.engine_files.map((file) => manifest.engine + file)];
    const queue = [];
    for (const url of wanted) if (!(await cache.match(url, { ignoreVary: true }))) queue.push(url);
    // a few at a time, so that the page's own requests are not kept waiting
    const fetchNext = async () => {
      while (queue.length) {
        const url = queue.shift();
        const response = await fetch(url, url.startsWith(manifest.engine) ? { mode: "cors", credentials: "omit" } : { credentials: "same-origin" });
        if (!response.ok) throw new Error(`${response.status} for ${url}`);
        await cache.put(url, response);
      }
    };
    await Promise.all([fetchNext(), fetchNext(), fetchNext()]);
    // the page itself, which the service worker keeps as it hands it over: but the first time
    // Golf is opened it is not there yet to do that, and with nothing kept the page could not
    // open at all with no connection (the same request, the same checks as sw.js makes)
    const shell = here("offline-shell");
    if (!(await cache.match(shell, { ignoreVary: true }))) {
      const response = await fetch(appPath("/"), { credentials: "same-origin" });
      if (response.ok && response.status === 200 && !response.redirected && (response.headers.get("content-type") || "").includes("text/html")) await cache.put(shell, response);
    }
    // (what an earlier version kept and this one does not ask for; the page itself is the service worker's to keep)
    const keep = new Set(wanted);
    for (const request of await cache.keys()) if (!keep.has(request.url) && !request.url.endsWith("/offline-shell")) await cache.delete(request);
    localStorage.setItem(OFFLINE_KIT, JSON.stringify({ version: manifest.version, engine: manifest.engine, python: here(manifest.python) }));
    return true;
  })().finally(() => {
    offlineKeeping = null;
    offlineStatusChanged();
  });
  offlineStatusChanged();
  return offlineKeeping;
}

/* ---- the worker the game is played in ---- */
let offlineWorker = null,
  offlineLoaded = null,
  offlineSeq = 0,
  offlineSeated = null; // the id of the table the worker has, once it has one
const offlineAsked = new Map(); // id -> [resolve, reject] of each call still out
/** Put by the game as it stands (sent with every table), and hand on the table without it. */
function offlineKept(view) {
  if (view && typeof view === "object" && "kept" in view) {
    try {
      if (view.kept) localStorage.setItem(OFFLINE_TABLE, view.kept);
    } catch {}
    delete view.kept;
  }
  return view;
}
function offlineSend(call, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++offlineSeq;
    offlineAsked.set(id, [resolve, reject]);
    offlineWorker.postMessage({ id, call, args });
  });
}
function stopOfflineWorker(why) {
  offlineWorker?.terminate();
  offlineWorker = offlineLoaded = offlineSeated = null;
  for (const [, reject] of offlineAsked.values()) reject(Object.assign(new Error(why), { offline: true }));
  offlineAsked.clear();
}
/** Ask the game in this browser for something (starting it first, the first time): its answer, or its refusal thrown. */
async function offlineCall(call, ...args) {
  const kit = offlineKit();
  if (!kit || typeof Worker !== "function") throw Object.assign(new Error(OFFLINE_NOT_READY), { offline: true });
  if (!offlineWorker) {
    // (a module worker: Pyodide is loaded as a module, see offline-worker.js)
    offlineWorker = new Worker(appPath("/static/offline-worker.js"), { type: "module" });
    offlineWorker.onmessage = ({ data }) => {
      if (data.push) return offlinePushed(offlineKept(data.push));
      const asked = offlineAsked.get(data.id);
      if (!asked) return;
      offlineAsked.delete(data.id);
      if ("error" in data) asked[1](new Error(data.error));
      else asked[0](data.result);
    };
    offlineWorker.onerror = (event) => {
      console.error("Offline play: the worker failed", event?.message || event);
      stopOfflineWorker(OFFLINE_NO_START);
    };
    offlineLoaded = offlineSend("load", { engine: kit.engine, python: kit.python, cache: OFFLINE_CACHE });
    // (a load that fails is tried again by the next call)
    offlineLoaded.catch((error) => {
      console.error("Offline play: the game could not be started", error);
      stopOfflineWorker(OFFLINE_NO_START);
    });
  }
  try {
    await offlineLoaded;
  } catch {
    // (it is set up, but would not start: not the same as never having been set up)
    throw Object.assign(new Error(OFFLINE_NO_START), { offline: true });
  }
  const answer = offlineKept(await offlineSend(call, ...args));
  if (answer && typeof answer === "object" && "error" in answer && "status" in answer) {
    const error = new Error(answer.error);
    error.status = answer.status;
    throw error;
  }
  return answer;
}
/** Who is playing: this device's name and look, and the designs its cards wear. */
const offlineWho = () => ({ username: session?.username || "Player", avatar: session?.avatar || "", deck: typeof deckChoices === "object" ? deckChoices : {} });
/** The game kept on this device, as the text that was put by (null with none). */
function offlineSaved() {
  try {
    return localStorage.getItem(OFFLINE_TABLE);
  } catch {
    return null;
  }
}
/** The id of the game kept on this device, if there is one. */
function offlineSavedId() {
  try {
    return JSON.parse(offlineSaved() || "null")?.save?.room?.id || null;
  } catch {
    return null;
  }
}
function forgetOfflineTable() {
  offlineSeated = null;
  try {
    localStorage.removeItem(OFFLINE_TABLE);
  } catch {}
}
/** Sit down at the game kept on this device: the table, or null when there is none to pick up. */
async function resumeOfflineTable() {
  const kept = offlineSaved();
  if (!kept) return null;
  const view = await offlineCall("resume", kept, offlineWho());
  if (!view) forgetOfflineTable(); // (kept on another patch, whose rules may have changed)
  else offlineSeated = view.id;
  return view;
}
/** What kind of game is kept on this device: "solo", "passplay", or null with none. */
function offlineSavedKind() {
  try {
    const kept = JSON.parse(offlineSaved() || "null");
    return kept ? kept.kind || "solo" : null;
  } catch {
    return null;
  }
}
/** Play Solo with no connection: the run against Golfbot kept on this device is picked up, or a new one dealt. */
const offlineSolo = async () => (offlineSavedKind() === "solo" && (await resumeOfflineTable())) || offlineCall("start", offlineWho());
/**
 * A table asked of the site that can be dealt in this browser instead: Play Solo's, Pass &
 * Play's, a puzzle's. The dealing (a promise of the table), or null for any other request.
 * api() turns to it when the site cannot be reached; and the next puzzle at a table that
 * is being played here is dealt here, connection or not.
 */
function offlineDeal(url, method, body) {
  if (method !== "POST") return null;
  const deal = url === "/api/solo" && body?.practice ? offlineSolo : url === "/api/pass-play" ? () => offlineCall("pass_play", body) : url === "/api/rule-puzzle" ? () => offlineCall("puzzle", { ...offlineWho(), addons: body?.addons || [] }) : null;
  if (!deal) return null;
  return (async () => {
    // (the Python the game runs on takes a moment to start, the first time)
    if (offlineReady() && !offlineWorker) toast("Setting up the table on this device…");
    const view = await deal();
    offlineSeated = view.id;
    return view;
  })();
}
/** Whether a request is for the next puzzle at a table being played in this browser. */
const offlineNextPuzzle = (url) => url === "/api/rule-puzzle" && page === "room" && offlineTable(state?.id) && !!state?.puzzle;
/** Golfbot has moved (or said something): the table as it now stands. */
function offlinePushed(view) {
  if (page === "room" && state?.id === view.id) accept(view);
}
/**
 * A request for a table played in this browser, answered here and not by the server:
 * the same addresses, the same answers. Null for any other request (it goes to the site).
 */
function offlineRoute(url, method, body) {
  const at = /^\/api\/lobbies\/(offline-[\w-]+)\/(state|action|preview|emote|leave)$/.exec(url);
  if (!at) return null;
  const [, id, what] = at;
  return (async () => {
    // (the page was opened again since: the worker sits back down at what was kept)
    if (offlineSeated !== id && !(offlineSavedId() === id && (await resumeOfflineTable()))) {
      const error = new Error("That table is not being played any more.");
      error.status = 404;
      throw error;
    }
    if (what === "leave") {
      // (the table is gone, and with it the Python it was played in: that is a lot to hold on to for nothing)
      forgetOfflineTable();
      stopOfflineWorker("That table is not being played any more.");
      return { ok: true };
    }
    if (what === "state") return offlineCall("state");
    if (what === "emote") return offlineCall("emote", body?.emote);
    return offlineCall(what === "action" ? "act" : "preview", body);
  })();
}
/** Whether this page is the one kept for when the site cannot be reached (sw.js marks it so when it hands it back). */
const offlineShell = () => typeof document !== "undefined" && document.documentElement.dataset?.offlineShell !== undefined;
/**
 * As the page starts with no connection: what it was told of the session is from the last
 * time the site was reached, so the table to go back to is the one kept here (not one on
 * the server), and no queue is being waited in.
 */
function offlineBoot() {
  if (!session || (navigator.onLine !== false && !offlineShell())) return;
  siteOut = true;
  session.room_id = offlineReady() ? offlineSavedId() : null;
  presenceState.queue = { status: "off" };
}
