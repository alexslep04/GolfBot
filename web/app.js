"use strict";
// App shell: session, networking, menus, match setup, lobbies and the long
// read-only pages. The table itself lives in board.js.

const basePath = new URL(document.baseURI).pathname.replace(/\/$/, "");
const appPath = (path = "/") => `${basePath}${path}`;
const currentPath = () => location.pathname.slice(basePath.length) || "/";
// An emote's picture, by a versioned URL (?v=content hash, which the server puts in
// boot-data): new artwork shows at once instead of when the browser's copy runs out.
const emoteVersions = bootData().emoteVersions || {};
const emoteSrc = (id) => appPath(`/static/emotes/${id}.png${emoteVersions[id] ? `?v=${emoteVersions[id]}` : ""}`);
const root = document.getElementById("app");
const sheetRoot = document.getElementById("sheet");
let catalog = [],
  avatars = [],
  matchOptions = null,
  session = null,
  state = null,
  socket = null,
  heartbeat = null,
  retry = null,
  busy = false,
  page = "home",
  tableEpoch = 0,
  toastTimer;
// Pages that can be read without leaving (or redrawing over) an open table.
const SIDE_PAGES = ["history", "stats", "account", "patches", "notifications", "rules", "leaderboard", "cards", "spectate", "passplay", "tournament"];

const starter = {
  host: "Host first",
  guest: "Guest first",
  alternate: "Alternate each game",
  random: "Random each game",
  winner: "Previous winner first",
  loser: "Previous loser first",
};
const RULE_SHORT = {
  royal_pairs: "J-J/Q-Q",
  angel_numbers: "Angels",
  king_queen: "K-Q Colors",
  holdem: "Hold 'em",
  v10: "V10",
  tricky_straights: "Straights",
  ripped_five: "Ripped 5",
  roman_fives: "V2",
  beggars: "Beggars",
  four_kind: "Fantastic 4",
  poisoned_card: "Poison",
  suited_rows: "Suited rows",
  all_in_color: "All in",
  socialism: "Socialism",
  capitalism: "Capitalism",
  colorblind: "Colorblind",
  interlocking_tens: "Locking 10s",
  peeking_nines: "Peeking 9s",
  burn_card: "Burn",
  v3: "V3",
  royal_rows: "Royal rows",
  v_color: "V-Color",
};
const POPULAR_RULES = [
  "royal_pairs",
  "angel_numbers",
  "king_queen",
  "v10",
  "ripped_five",
  "poisoned_card",
];
// (marked NEW where rules are picked for a game: the rules added in 1.7.0)
const NEW_RULES = ["socialism", "capitalism", "colorblind", "interlocking_tens", "peeking_nines", "burn_card", "v3", "royal_rows", "v_color"];

/* ---------- emotes ---------- */
const emoteNames = {
  unamused: "Unamused",
  shocked: "Shocked",
  laughing: "Laughing",
  cackling: "Cackling",
  nervous: "Nervous",
  pogcat: "Pog cat",
  woah: "Woah",
  what: "What?",
  giveheart: "Heart",
  crocscreech: "Croc screech",
  poop: "Poop",
  thanks: "Thanks!",
  oops: "Oops!",
  wow: "Wow!",
  save: "What a save!",
  ofc: "Ofc!",
  luck: "Good luck!",
  tempo: "Not my tempo.",
  ranked: "Join Ranked!",
  wellplayed: "Well played!",
  // (each unlocked by its flag: see FLAGS)
  rushing: "Rushing.",
  dragging: "Dragging.",
  isit: "Is it in you?",
  gg: "Good game!",
  brb: "Brb!",
  goodswap: "Good swap!",
  locked: "I'm locked",
  doyouknow: "Do you know?",
  gtg: "gtg!",
  goat: "GOAT",
  shouldveknown: "I should've known",
  study: "Study",
  popcorn: "Popcorn",
  tv: "TV",
  crystalball: "Crystal ball",
  pencil: "Pencil",
  // (a debug server's only: see DEBUG_EMOTES)
  freemmr: "Free MMR!",
};
// sayings only a debug server (launch.py --debug) offers, and takes
const DEBUG_EMOTES = ["freemmr"];
// these are said in words, as a speech bubble, rather than shown as a face
const TEXT_EMOTES = ["luck", "thanks", "oops", "wow", "save", "ofc", "tempo", "ranked", "wellplayed", "rushing", "dragging", "isit", "gg", "brb", "goodswap", "locked", "gtg", ...(document.documentElement.dataset?.debug !== undefined ? DEBUG_EMOTES : [])];
// faces kept out of sight for now: not offered on the bar or in Settings (one sent
// from elsewhere still shows, by its name above)
// (Heart, Pog cat, Croc screech, Poop and Do you know? are not hidden: they are flags' to unlock)
const HIDDEN_EMOTES = ["woah", "what"];
const FACE_EMOTES = Object.keys(emoteNames).filter((id) => !TEXT_EMOTES.includes(id) && !HIDDEN_EMOTES.includes(id) && !DEBUG_EMOTES.includes(id));
// Which emotes are on a player's emote bar, and in what order, is theirs to
// choose (Settings > Emotes): any of each kind, or none. Any emote can still
// be received.
const EMOTE_KINDS = { faces: ["emoteFaces", FACE_EMOTES], words: ["emoteWords", TEXT_EMOTES] };
/** The emotes on this player's bar, in order: `kind` is "faces" or "words". */
function emoteBar(kind) {
  const [pref, all] = EMOTE_KINDS[kind];
  return String(prefs[pref] ?? "")
    .split(",")
    .filter((id, i, list) => all.includes(id) && list.indexOf(id) === i && flagUnlocked("word", id));
}
/*
 * Emote pictures are fetched and decoded before they are wanted: a face shown for the
 * first time otherwise appears a moment after its bubble (or its place on the bar) does,
 * while the picture is still on its way. Each is kept here once warmed, so the browser
 * keeps it ready. The faces on your own bar are warmed as soon as the page is up; at a
 * table, where anyone may send any of them, the rest follow a few at a time while
 * nothing else is going on (a picture's address never changes, so this is once a device).
 */
const warmedEmotes = new Map();
function warmEmotes(ids) {
  if (typeof Image !== "function") return;
  for (const id of ids) {
    if (warmedEmotes.has(id) || !emoteNames[id] || TEXT_EMOTES.includes(id)) continue;
    const picture = new Image();
    picture.decoding = "async";
    picture.src = emoteSrc(id);
    warmedEmotes.set(id, picture);
    picture.decode?.().catch(() => {});
  }
}
// (the faces on your own bar: ready by the time a bar is first opened)
if (typeof Image === "function") setTimeout(() => warmEmotes(emoteBar("faces")), 1500);
let warmingAllEmotes = false;
function warmAllEmotes() {
  if (warmingAllEmotes || typeof Image !== "function") return;
  warmingAllEmotes = true;
  warmEmotes(emoteBar("faces"));
  const rest = Object.keys(emoteNames).filter((id) => !TEXT_EMOTES.includes(id) && !warmedEmotes.has(id));
  const later = typeof requestIdleCallback === "function" ? (run) => requestIdleCallback(run, { timeout: 2500 }) : (run) => setTimeout(run, 400);
  const some = () => {
    warmEmotes(rest.splice(0, 3));
    if (rest.length) later(some);
  };
  later(some);
}
/**
 * A drawer of quick emotes under a card (the results', a finished tournament's standings):
 * opened or closed where it is, by its tab. Nothing else on the screen is drawn again for
 * it: redrawing the whole of the results, or of a tournament's page, to turn one chevron
 * made the drawer hitch, and start its drop again whenever anything else changed.
 */
function setEmoteDrawer(anchor, open) {
  const tab = anchor?.querySelector?.(".emote-tab"),
    menu = anchor?.querySelector?.(".emote-pop");
  if (!tab || !menu) return false;
  tab.setAttribute("aria-expanded", String(open));
  tab.setAttribute("aria-label", `${open ? "Hide" : "Show"} quick emotes`);
  tab.innerHTML = `${icon("text.bubble.fill", 22, { idle: false })}${glyph(open ? "chevron.up" : "chevron.down", 14)}`;
  menu.classList.toggle("tucked", !open);
  menu.classList.toggle("dropping", open); // (it drops down now, and is not dropped again by a redraw)
  menu.toggleAttribute("inert", !open);
  return true;
}
let activeEmotes = {},
  emoteSeen = {},
  emoteTimers = {},
  emoteTable = "",
  emoteRound = null;
let opponentEmotesMuted = false;
try {
  opponentEmotesMuted = localStorage.getItem("golf-mute-emotes") === "true";
} catch {}
function clearEmotes() {
  Object.values(emoteTimers).forEach(clearTimeout);
  activeEmotes = {};
  emoteSeen = {};
  emoteTimers = {};
}
function syncEmotes(next) {
  if (emoteTable !== next.id || emoteRound !== next.round) {
    clearEmotes();
    emoteTable = next.id;
    emoteRound = next.round;
  }
  if (!next.game) {
    // a waiting room's seats move up when someone leaves, and their emotes with them:
    // what shows there is what the table lists, by whoever is in each seat now
    for (const key of Object.keys(activeEmotes)) {
      const listed = (next.emotes || []).find((item) => String(item.player) === key);
      if (listed?.sequence === activeEmotes[key].sequence) continue;
      clearTimeout(emoteTimers[key]);
      delete activeEmotes[key];
    }
    emoteSeen = Object.fromEntries(Object.entries(activeEmotes).map(([key, item]) => [key, item.sequence]));
  }
  for (const item of next.emotes || []) {
    if (!emoteNames[item.id] || item.sequence <= (emoteSeen[item.player] || 0))
      continue;
    emoteSeen[item.player] = item.sequence;
    clearTimeout(emoteTimers[item.player]);
    if (opponentEmotesMuted && item.player !== next.viewer) {
      delete activeEmotes[item.player];
      continue;
    }
    const remaining = Math.max(0, Math.min(4000, item.remaining_ms));
    // (the table's word for the emote this player put up here a moment ago: it carries on
    // from when it went up, not from when the table heard of it)
    const sent = activeEmotes[item.player];
    const ends = sent?.local && sent.id === item.id ? sent.ends : Date.now() + remaining;
    activeEmotes[item.player] = { ...item, ends };
    emoteTimers[item.player] = setTimeout(() => {
      if (activeEmotes[item.player]?.sequence !== item.sequence) return;
      delete activeEmotes[item.player];
      document
        .querySelectorAll(`[data-emote-player='${item.player}']`)
        .forEach((element) => element.remove());
    }, Math.max(0, ends - Date.now()));
  }
}
async function sendEmote(id) {
  if (!state?.game && state?.status !== "waiting") return;
  const roomId = state.id;
  // At a table your own emote is up the moment it is sent, not once the table has answered
  // (a wait that grows with the connection): the table's word for it then takes its place,
  // picking the bubble up where it had got to. (Not for a spectator, whose place in the
  // rows the table gives; nor in a waiting room, which lists only what the table lists.)
  const mine = state.game && !state.spectator && state.viewer != null && emoteNames[id] ? state.viewer : null;
  const local = mine == null ? null : { player: mine, id, sequence: (emoteSeen[mine] || 0) + 0.5, ends: Date.now() + 4000, local: true };
  if (local) {
    clearTimeout(emoteTimers[mine]);
    activeEmotes[mine] = local;
    emoteTimers[mine] = setTimeout(() => {
      if (activeEmotes[mine] !== local) return;
      delete activeEmotes[mine];
      document.querySelectorAll(`[data-emote-player='${mine}']`).forEach((element) => element.remove());
    }, 4000);
    if (typeof renderEmotes === "function" && board.el) renderEmotes();
  }
  try {
    const next = await api(`/api/lobbies/${roomId}/emote`, "POST", {
      emote: id,
    });
    if (state?.id === roomId) accept(next);
  } catch (error) {
    // (not sent after all: it comes down again)
    if (local && activeEmotes[mine] === local) {
      clearTimeout(emoteTimers[mine]);
      delete activeEmotes[mine];
      if (typeof renderEmotes === "function" && board.el && state?.id === roomId) renderEmotes();
    }
    toast(error.message);
  }
}
/*
 * A lobby's emotes (a table's waiting room, a tournament gathering its players): the chat
 * button in your own name card opens the quick emotes, floating up from it as they do from
 * the table's; and what each player sends shows beside their name in the list of players,
 * as a spectator's bubble in their color with its tail toward the name.
 */
let lobbyEmotesOpen = false;
/** The chat button (the table's own) and, once it is pressed, the quick emotes floating
 *  from it: `buttons` are the faces and sayings. They go at the end of your own row. */
const lobbyEmoteMenu = (buttons) =>
  `<button type="button" class="icon-btn lobby-emote-btn" data-lobby-emotes aria-expanded="${lobbyEmotesOpen}" aria-label="Quick emotes">${icon("text.bubble.fill", 30)}</button>${lobbyEmotesOpen ? `<div class="emote-pop lobby-pop" role="group" aria-label="Quick emotes">${buttons}</div>` : ""}`;
/** The lobby on screen, drawn again (its emote menu opened or closed). */
function redrawLobby() {
  if (page === "tournament") return renderTournament();
  if (page === "room" && state && !state.game) renderRoom();
}
/** Away with the lobby's emote menu, where it is (nothing else on the page is redrawn:
 *  the tap that closes it may be on its way to another button). */
function closeLobbyEmotes() {
  lobbyEmotesOpen = false;
  document.querySelector(".lobby-pop")?.remove();
  document.querySelector("[data-lobby-emotes]")?.setAttribute("aria-expanded", "false");
}
/**
 * A player's emote in their row of a lobby's list: `who` is their name as the row letters
 * it and `age` how long the emote has been up, in ms. It floats over the row (which never
 * moves for it), as near the name as the row has room for: an unseen copy of the name
 * holds its place, and gives way when the row is too narrow for both.
 */
function lobbyEmoteHtml(id, who, name, color, age, key, attrs = "") {
  if (!emoteNames[id] || !(age < 4000)) return "";
  attrs = `data-say="${e(key)}"${attrs && ` ${attrs}`}`;
  const art = TEXT_EMOTES.includes(id) ? `<b class="spectator-say">${e(emoteNames[id])}</b>` : `<img src="${emoteSrc(id)}" alt="">`;
  return `<span class="lobby-say" ${attrs}><span class="lobby-say-gap" aria-hidden="true">${who}</span><span class="spectator-emote from-left cup-emote ${color}" role="status" aria-label="${e(name)}: ${e(emoteNames[id])}" style="${sayStyle(key, age)}">${art}</span></span>`;
}
/**
 * How far into its four seconds an emote's bubble starts: `age` ms, for one drawn now. One
 * already on the page (`key` names the emote: who sent it, and its sequence) keeps what it
 * was drawn with, however often the page is drawn again: a later age put on a bubble that
 * is already running would be added to the time it has run, and it would skip ahead.
 */
function sayStyle(key, age) {
  const drawn = [...(root.querySelectorAll?.("[data-say]") ?? [])].find((node) => node.dataset.say === key);
  const bubble = drawn?.matches(".spectator-emote") ? drawn : drawn?.querySelector(".spectator-emote");
  return bubble?.getAttribute("style") || `animation-delay:-${Math.max(0, Math.round(age))}ms`;
}

/* ---------- small helpers ---------- */
const matchLength = (match) =>
  match.best_of === null
    ? "Play until you leave"
    : match.best_of === 1
      ? "Single game"
      : match.series_mode === "points"
        ? `${match.best_of} games · total pts`
        : `Best of ${match.best_of}`;
const houseBadge = (match) =>
  match.house_rules
    ? `<span class="pill c-p1">${glyph("house.fill", 14)} House rules</span>`
    : "";
/** A lobby's rules chip: House rules, or how many rules are on; a tap opens the rules sheet. */
const rulesChip = (match) => {
  const count = catalog.filter((rule) => match.rules?.[rule.key]).length;
  return `<button type="button" class="pill c-p1 rules-chip" data-lobby-rules aria-label="Show the rules">${glyph(match.house_rules ? "house.fill" : "list.bullet.clipboard.fill", 14)}${match.house_rules ? "House rules" : `${count} ${count === 1 ? "rule" : "rules"}`}</button>`;
};
// the lobby whose rules the chip shows (the join page's, or the waiting room's own)
let chipMatch = null;
/** A lobby's rules, made like the table's rules sheet: the rules that will be in play. */
function lobbyRulesSheet(match) {
  const enabled = catalog.filter((rule) => match.rules?.[rule.key]);
  return `<section class="sheet rules-sheet c-p1" role="dialog" aria-modal="true" aria-label="Rules in play">
    <div class="sheet-head"><h2>${e(match.name)}</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <h3>${enabled.length} rule${enabled.length === 1 ? "" : "s"} in play${match.house_rules ? " · House rules" : ""}</h3>
    <div>${enabled.map((rule) => ruleHelpCard(rule)).join("") || "<p>Base scoring only — no optional rules.</p>"}</div>
  </section>`;
}
/** What of the lobby's rules sheet is kept when it is drawn again: where it is scrolled to, and the examples open. */
const lobbyRulesKept = (sheet) => ({ scroll: sheet?.scrollTop || 0, examples: [...sheetRoot.querySelectorAll(".rule-example:not([hidden])")].map((node) => node.id) });
/** Opens the lobby's rules sheet; `kept` redraws it as it was after a table update. */
function openLobbyRules(kept = null) {
  openSheet(lobbyRulesSheet(chipMatch));
  sheetRoot.dataset.lobbyRules = "";
  const sheet = sheetRoot.querySelector(".sheet");
  // (opened: drawn once more when it has risen, as a table update draws it)
  if (!kept) return redrawRisenSheet((risen) => chipMatch && "lobbyRules" in sheetRoot.dataset && openLobbyRules(lobbyRulesKept(risen)));
  const { scroll, examples } = kept;
  // just as it was, without sliding in again (so its stickers are not held still as for a rise)
  sheet?.classList.add("settled");
  sheet?.classList.remove("entering");
  for (const id of examples) {
    const example = document.getElementById(id);
    if (!example) continue;
    example.hidden = false;
    const eye = sheetRoot.querySelector(`[aria-controls="${id}"]`);
    eye?.setAttribute("aria-expanded", "true");
    eye?.classList.add("c-p3");
  }
  if (sheet) sheet.scrollTop = scroll;
}
const avatarIcon = (id) =>
  (avatars.find((avatar) => avatar.id === id) || avatars[0] || {}).icon ||
  "dog.fill";
/**
 * The size to draw an avatar at so it is no more than `wide` rem across (and no bigger
 * than `size`): beside a name, a wide one (a tortoise, a hare) would lie over its start.
 */
const avatarFit = (id, size, wide) => {
  const across = ICONS[avatarIcon(id)]?.b[2];
  return across ? Math.min(size, Math.floor((wide * 1000) / across)) : size;
};
const avatarBadge = (id, color = "c-fw") =>
  `<span class="avatar-badge ${color}">${icon(avatarIcon(id), 24, { idle: false })}</span>`;
function name() {
  return (
    document.getElementById("username")?.value.trim() ||
    session?.username ||
    "Player"
  );
}
function saveName(value) {
  try {
    localStorage.setItem("golf-name", value);
  } catch {}
  session.username = value;
}
/**
 * True once this device has a display name and an avatar of its own (set on
 * the Profile page, or chosen before a game): pregame screens then skip
 * asking for them again.
 */
function profileChosen() {
  try {
    return !!(localStorage.getItem("golf-name") && localStorage.getItem("golf-avatar"));
  } catch {
    return false;
  }
}
function saveAvatar(id) {
  try {
    localStorage.setItem("golf-avatar", id);
  } catch {}
  session.avatar = id;
}
function toast(text) {
  const el = document.getElementById("toast");
  el.innerHTML = `<span class="toast-text">${e(text)}</span><button type="button" class="toast-close" data-toast-close aria-label="Dismiss">${icon("xmark.circle.fill", 20, { idle: false })}</button>`;
  el.hidden = true;
  el.classList.remove("leaving");
  el.style.removeProperty("translate");
  el.style.removeProperty("opacity");
  void el.offsetWidth;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(dismissToast, 4200);
}
/**
 * Info cards leave by sliding down off the bottom of the screen (or, swiped,
 * the way they were thrown).
 */
function dismissToast(translate = "0px calc(100% + 4rem)") {
  const el = document.getElementById("toast");
  clearTimeout(toastTimer);
  if (el.hidden) return;
  el.classList.add("leaving");
  el.style.translate = translate;
  el.style.opacity = "0";
  toastTimer = setTimeout(() => {
    el.hidden = true;
    el.classList.remove("leaving");
  }, 320);
}
// A toast can be swiped away, sideways or down; a short drag springs back.
(() => {
  const el = document.getElementById("toast");
  if (!el?.addEventListener) return;
  let start = null;
  const dismiss = dismissToast;
  el.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-toast-close]")) dismiss();
  });
  const offset = (event) => {
    const dx = event.clientX - start.x,
      dy = event.clientY - start.y;
    // it follows the finger sideways and downwards, and only a little upwards
    return [dx, dy < 0 ? dy / 4 : dy];
  };
  el.addEventListener("pointerdown", (event) => {
    if (event.target.closest?.("[data-toast-close]")) return; // a tap on the ✕, not a swipe
    start = { x: event.clientX, y: event.clientY };
    el.setPointerCapture(event.pointerId);
    el.classList.add("dragging");
    clearTimeout(toastTimer);
  });
  el.addEventListener("pointermove", (event) => {
    if (!start) return;
    const [dx, dy] = offset(event);
    el.style.translate = `${dx}px ${dy}px`;
    el.style.opacity = String(Math.max(0.3, 1 - Math.hypot(dx, dy) / 260));
  });
  const release = (event) => {
    if (!start) return;
    const [dx, dy] = offset(event);
    start = null;
    el.classList.remove("dragging");
    if (Math.abs(dx) > 60 || dy > 40) {
      // off it goes, the way it was thrown
      const far = Math.max(innerWidth, 600);
      dismiss(Math.abs(dx) > dy ? `${Math.sign(dx) * far}px ${dy}px` : `${dx}px calc(100% + 4rem)`);
    } else {
      el.style.removeProperty("translate");
      el.style.removeProperty("opacity");
      toastTimer = setTimeout(dismissToast, 2500);
    }
  };
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
})();
/*
 * The server knows nothing of this page's session: it was restarted since the page was
 * opened (sessions live in its memory), or another tab of this browser started one over.
 * These are what it says then.
 */
const SESSION_LOST = /^(Open the home page to create a session|Refresh the page and try again)\./;
let reopening = null;
async function api(url, method = "GET", body, retried = false) {
  // (a table played in this browser, with no connection, answers for itself: see offline.js;
  // and with none, a table that can be dealt here is, without asking the site)
  const local = typeof offlineRoute === "function" ? offlineRoute(url, method, body) || ((navigator.onLine === false || offlineNextPuzzle(url)) && offlineDeal(url, method, body)) : null;
  if (local) return local;
  let response;
  try {
    response = await fetch(appPath(url), {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    // the site was never reached: said so in words, and marked for what can go on without it
    if (typeof unreachable !== "function") throw error;
    siteReached(false);
    // (what can be played without the site is dealt in this browser instead)
    const dealt = offlineDeal(url, method, body);
    if (dealt) return dealt;
    throw unreachable();
  }
  if (typeof siteReached === "function") siteReached(true);
  let data;
  try {
    data = await response.json();
  } catch {
    data = { detail: "The server could not complete the request." };
  }
  if (!response.ok) {
    const msg =
      typeof data.detail === "string"
        ? data.detail
        : "Check the form fields and try again.";
    // a session the server has lost is opened again, and the request made once more
    // with its new tokens (without this, nothing on the page worked again, sign-in
    // included, until it was reloaded)
    if (!retried && SESSION_LOST.test(msg)) {
      await reopenSession();
      return api(url, method, body?.csrf_token ? { ...body, csrf_token: session.csrf_token } : body, true);
    }
    const error = new Error(msg);
    error.status = response.status;
    throw error;
  }
  return data;
}
/** Open this browser's session again (see SESSION_LOST): the server's new tokens, this device's name and look. */
function reopenSession() {
  reopening ??= api("/api/session", "GET", undefined, true)
    .then((fresh) => {
      session = { ...fresh, username: fresh.account?.display_name || session?.username || fresh.username, avatar: session?.avatar ?? fresh.avatar };
      // Google's sign-in carries the session's nonce: its button is laid out again for the new one
      mountGoogleSignIn();
    })
    .finally(() => (reopening = null));
  return reopening;
}
// A debug build (launch.py --debug) keeps "DEBUG" at the front of every
// title the pages set, as the server already put it on the first one.
if (document.documentElement.dataset?.debug !== undefined) {
  const title = Object.getOwnPropertyDescriptor(Document.prototype, "title");
  Object.defineProperty(document, "title", {
    configurable: true,
    get: () => title.get.call(document),
    set: (text) => title.set.call(document, String(text).startsWith("DEBUG") ? text : `DEBUG · ${text}`),
  });
}
let shownFirstPage = false;
/**
 * Bring `from` in line with `to` while keeping every node that already matches,
 * so what has not changed is never redrawn: its animations, focus, scroll and
 * any text being typed stay as they are.
 */
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) return from.replaceWith(to);
  // (what was drawn into it later, a piece at a time, is left as it is: a match's table, see fillMatchBody)
  if (from.nodeType === 1 && from.dataset.keep && from.dataset.keep === to.dataset.keep) return;
  // (an emote's bubble is never made into another's: a new one takes its place, and comes in as new)
  if (from.nodeType === 1 && from.dataset.say !== to.dataset.say) return from.replaceWith(to);
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  if (from.isEqualNode(to)) return;
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  morphChildren(from, to);
  if (["INPUT", "TEXTAREA", "SELECT"].includes(from.tagName) && document.activeElement !== from && from.value !== to.value)
    from.value = to.value;
}
function morphChildren(from, to) {
  const before = [...from.childNodes],
    after = [...to.childNodes];
  after.forEach((node, i) => (i < before.length ? morph(before[i], node) : from.appendChild(node)));
  before.slice(after.length).forEach((node) => node.remove());
}
function show(name, html) {
  // (the first-puzzle tooltip belongs to the puzzle's table only)
  if (name !== "room") document.getElementById("puzzle-tip")?.setAttribute("hidden", "");
  // the same screen drawn again (a setting changed, a table update) is
  // patched in place; a new screen replaces the page and slides in
  const same = page === name && shownFirstPage && root.firstElementChild && !root.querySelector("[data-board]");
  const template = same && document.createElement("template");
  page = name;
  document.documentElement.classList.remove("in-game");
  // (a class rather than :has() in the CSS: that had the whole screen restyled whenever anything on it changed)
  document.documentElement.classList.toggle("home-tabbed", name === "home" || name === "history");
  closeSheet();
  if (template?.content) {
    template.innerHTML = html;
    // a page that arrived without its slide-in keeps it off
    if (root.firstElementChild.classList.contains("instant")) template.content.firstElementChild?.classList.add("instant");
    morphChildren(root, template.content);
    renderQueueBanner();
    return;
  }
  root.innerHTML = html;
  // a load or refresh lands on its page without the slide-in (it read as a flicker)
  const first = !shownFirstPage;
  if (first) {
    shownFirstPage = true;
    root.firstElementChild?.classList.add("instant");
  }
  window.scrollTo(0, 0);
  renderQueueBanner();
  if (first) booted();
}
function openSheet(html, player = "") {
  document.getElementById("puzzle-tip")?.setAttribute("hidden", "");
  rememberRulesScroll();
  // `player` marks a rules sheet, which is kept in step with the table
  sheetRoot.dataset.player = String(player);
  sheetRoot.innerHTML = html;
  sheetRoot.hidden = false;
  // its stickers hold still until it has risen into place (see .sheet.entering)
  const sheet = sheetRoot.querySelector(".sheet");
  sheetOpenedAt = performance.now();
  if (sheet) {
    sheet.classList.add("entering");
    setTimeout(() => {
      sheet.classList.remove("entering");
      repaintStickers(sheet);
    }, SHEET_RISE_MS + 50);
  }
}
/*
 * On an iPhone, a sheet's stickers were now and then left unpainted by its rise (it moves
 * as one layer, painted once; its stickers only become layers of their own as it lands),
 * and stayed unseen, most of all those scrolled out of sight below (the Friends sheet's
 * avatars and Remove marks). Drawn afresh, they always come back (see redrawRisenSheet,
 * which draws a rules sheet again whole): so once it has landed, each sticker is put
 * back as a copy of itself. (Nothing else in the sheet is touched: what is being typed stays.)
 */
function repaintStickers(sheet) {
  if (!sheet.isConnected || sheetRoot.hidden) return;
  sheet.querySelectorAll?.("svg.ico.idle").forEach((svg) => svg.replaceWith(svg.cloneNode(true)));
}
// how long a sheet takes to rise into place (sheet-in, in style.css)
const SHEET_RISE_MS = 450;
let sheetOpenedAt = 0;
/*
 * A rules sheet is drawn again, where it is, as soon as it has risen. On an iPhone some
 * of its icons were now and then left unpainted by the rise (the sheet moves as one
 * layer, painted once, and its stickers only become layers of their own when it lands),
 * and stayed unseen until the table's next update drew the sheet afresh, which always
 * brought them back. So that redraw is not left to chance: `redraw` is what a table
 * update would do. (Only if the sheet that rose is still the one open.)
 */
function redrawRisenSheet(redraw) {
  const sheet = sheetRoot.querySelector?.(".sheet");
  if (!sheet) return;
  setTimeout(() => {
    if (sheet.isConnected && !sheetRoot.hidden) redraw(sheet);
  }, SHEET_RISE_MS + 60);
}
/**
 * Put what has loaded into an open sheet without a jolt. Dropped in while the sheet
 * was still rising, its stickers were laid out mid-flight and the sheet grew under
 * the animation: choppy. So it waits for the sheet to settle, then goes in, faded up,
 * and a sheet that grows (fixed to the screen's bottom, its top edge would leap up)
 * slides up from where its top edge was. (Only transforms and opacity move: smooth.)
 * `then` runs once it is in.
 */
function fillSheet(holder, html, then = null) {
  const sheet = holder?.closest?.(".sheet");
  const put = () => {
    if (!holder.isConnected) return;
    const before = sheet?.getBoundingClientRect?.().height || 0;
    holder.innerHTML = html;
    then?.();
    if (!sheet?.animate || (typeof reducedMotion !== "undefined" && reducedMotion.matches)) return;
    const grow = (sheet.getBoundingClientRect?.().height || 0) - before;
    // (its stickers hold still while it moves, as when it rose)
    sheet.classList.add("entering");
    const done = () => sheet.classList.remove("entering");
    const fixed = getComputedStyle(sheet).position === "fixed";
    const motion = fixed && grow > 2 ? sheet.animate([{ transform: `translateY(${grow}px)` }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }) : null;
    holder.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
    if (motion) motion.onfinish = motion.oncancel = done;
    else setTimeout(done, 240);
  };
  if (!sheet) return void (holder && (holder.innerHTML = html, then?.()));
  const wait = SHEET_RISE_MS - (performance.now() - sheetOpenedAt);
  if (wait > 0) setTimeout(put, wait);
  else put();
}
/*
 * While a pop-up is up (a sheet, a dialog, a modal over the table), the page under it
 * holds still: on a touch screen the root stops scrolling (see :root:has(...) in
 * style.css), and a swipe or a mouse wheel only ever scrolls the pop-up (or a list in
 * it). What it cannot take, at its top or bottom or too short to scroll, or a swipe on
 * the dim around it, goes nowhere rather than to the page behind. Sideways swipes are
 * left alone, for what scrolls that way inside a pop-up.
 */
const POPUPS = "#sheet:not([hidden]), dialog[open], .modal-shade";
const popupOpen = () => !!document.querySelector(POPUPS);
/** Whether something under `target` (inside a pop-up) can still scroll `dy`'s way. */
function popupScrolls(target, dy) {
  const popup = target?.closest?.(POPUPS);
  if (!popup) return false;
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
    if (el === popup) break;
  }
  return false;
}
let popupTouch = null;
document.addEventListener(
  "touchstart",
  (event) => {
    const touch = event.touches[0];
    popupTouch = event.touches.length === 1 && popupOpen() ? { x: touch.clientX, y: touch.clientY } : null;
  },
  { passive: true },
);
document.addEventListener(
  "touchmove",
  (event) => {
    if (!popupTouch || event.touches.length !== 1 || !event.cancelable) return;
    const touch = event.touches[0];
    const dx = touch.clientX - popupTouch.x,
      dy = touch.clientY - popupTouch.y;
    popupTouch = { x: touch.clientX, y: touch.clientY };
    if (Math.abs(dx) > Math.abs(dy) || !dy) return;
    // (a finger moving down scrolls up)
    if (!popupScrolls(event.target, -dy)) event.preventDefault();
  },
  { passive: false },
);
document.addEventListener(
  "wheel",
  (event) => {
    if (!popupOpen() || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    if (!popupScrolls(event.target, event.deltaY)) event.preventDefault();
  },
  { passive: false },
);
function closeSheet() {
  setTimeout(() => typeof renderPuzzleTip === "function" && renderPuzzleTip(), 0);
  // (a new patch's notes, put away: seen)
  if (sheetRoot.querySelector(".patch-sheet")) {
    markPatchSeen();
    document.querySelector(".patch-chip:not(.notes-chip)")?.remove();
  }
  rememberRulesScroll();
  // (a finished split's recap, put away however it was: seen, on every device)
  if (openSplitRecap) markSplitRecapSeen(openSplitRecap);
  openSplitRecap = null;
  sheetRoot.hidden = true;
  sheetRoot.innerHTML = "";
  sheetRoot.dataset.player = "";
  delete sheetRoot.dataset.lobbyRules;
}
// A rules sheet opens again where it was left, for each player at this table.
const rulesScroll = new Map();
const rulesScrollKey = (player) => `${state?.id}|${player}`;
function rememberRulesScroll() {
  const player = sheetRoot.dataset.player;
  if (sheetRoot.hidden || player === undefined || player === "") return;
  const sheet = sheetRoot.querySelector?.(".rules-sheet");
  if (sheet) rulesScroll.set(rulesScrollKey(player), sheet.scrollTop);
}
function topbar() {
  return `<header class="topbar"><button type="button" class="icon-btn" data-settings aria-label="Settings">${icon("gear", 44)}${newBadgeHtml("gear")}${padTag("start", "under")}</button><div class="queue-slot"></div>${logoHtml()}</header>`;
}
/**
 * Every page but the home menu: Back where the home menu has Settings, the Golf
 * logo across from it, and the page's title on its own line underneath (with
 * anything that sits beside the title, like Refresh, in `extra`).
 */
function pageHead(backAttrs, title = "", extra = "", sub = "") {
  const bar = `<header class="topbar">${backSticker(backAttrs)}<div class="queue-slot"></div>${logoHtml()}</header>`;
  // the page's name on an arch, as a home tab's is (with a line under it, if it has one);
  // anything else at the head of the page (Refresh, Leave) sits to the right of it
  return `${bar}${title ? titleWith(tabTitle(title, sub, `page:${title}`), extra) : extra ? `<div class="page-extra">${extra}</div>` : ""}`;
}
function subHeader(title, back = session?.room_id ? "resume" : "home", sub = "") {
  return pageHead(`data-nav="${back}"`, title, "", sub);
}
function field(label, body, iconName, extra = "") {
  return `<label class="field ${extra}"><span class="label">${e(label)}</span>${iconName ? tilted(iconName, 24) : ""}${body}</label>`;
}
/** A field whose value reads like the design's text; the native picker sits invisibly on top. */
function selectField(label, attrs, options, iconName, extra = "") {
  const chosen = options.find((option) => option[2]) || options[0];
  return field(
    label,
    `<span class="value">${e(chosen[1])}</span><select class="cover" ${attrs}>${options.map(([value, text, selected]) => `<option value="${e(value)}" ${selected ? "selected" : ""}>${e(text)}</option>`).join("")}</select>`,
    iconName,
    extra,
  );
}
/** A field with an info sticker on the top edge of its border, opposite its
 * label; tapping it shows or hides the explanation underneath. */
const openInfo = new Set();
function infoField(key, fieldHtml, text) {
  const open = openInfo.has(key);
  const button = `<button type="button" class="field-info" data-info="${key}" aria-label="About this setting" aria-expanded="${open}">${icon("info.circle.fill", 20, { idle: false })}</button>`;
  return `<div class="stack">${fieldHtml.replace(/<\/label>$/, `${button}</label>`)}<div class="info-hint${open ? " open" : ""}" id="info-${key}"><p class="hint">${e(text)}</p></div></div>`;
}
/** Back: the stacked sticker (icon over its label), like Close, Quit and Refresh. */
function backSticker(attrs) {
  return `<button type="button" class="close-btn c-fw back-btn" ${attrs} aria-label="Back">${icon("arrowshape.backward.fill", 40)}<span>${padTag("b")}Back</span></button>`;
}
/** An empty list's message, centered in the room the page has left for it, one sentence a line. */
function emptyNote(...lines) {
  return `<div class="empty-fill"><p class="hint">${lines.map(e).join("<br>")}</p></div>`;
}
function refreshButton(target) {
  return `<button type="button" class="close-btn c-fw watch-refresh" data-nav="${target}" aria-label="Refresh">${icon("arrow.clockwise", 30)}<span>${padTag("x")}Refresh</span></button>`;
}

/* ---------- presence, invitations, quickplay queue ---------- */
let presenceState = {
    available_lobbies: 0,
    spectatable_games: 0,
    players: [],
    invitations: [],
    invited: [],
    challenges: { incoming: [], outgoing: null },
    queue_size: 0,
  },
  presenceBusy = false,
  queueMoves = 0, // the player's own comings and goings in the queues, as this page has made them (see adoptQueue)
  queueSizeSeen, // the queue's size at the last presence update (none before the first)
  casualSizesSeen = null, // the casual queues' sizes then: {quick, draft, race, and each of LTM_QUEUES} (see casualJoinedToast)
  socialMode = null,
  socialSignature = "";
const dismissedInvites = new Set();
let hiddenQueueOffer = null,
  queueEntering = false;

function closeSocial() {
  const dialog = document.getElementById("social-dialog");
  if (dialog.open) dialog.close();
  socialMode = null;
  socialSignature = "";
}
function queueLabel() {
  const queue = shownQueue();
  if (queue?.status === "waiting") return "In queue… tap to leave";
  if (queue?.status === "offer") return "Match found!";
  return ""; // how many are waiting shows as the count on the button's corner
}
// the two queues: Ranked (a rated series of five) and Quick Play (casual games, one after
// another, nothing at stake); a player waits in one at a time
const QUEUE_NAMES = { ranked: "Ranked", quick: "Quick Play", race: "Puzzle Rush", draft: "Rule Draft", ...Object.fromEntries(Object.entries(LTM_QUEUES).map(([key, ltm]) => [key, ltm.name])) };
const QUICK_PLAY_SUB = "Nothing at stake!";
const RANKED_SUB = "Play a series, gain MMR!";
/** Which queue the player is in, or has a match offered from: "Ranked" or "Quick Play". */
function queueModeName(queue = presenceState.queue) {
  return QUEUE_NAMES[queue?.mode] || "Ranked";
}
/** Whether the player is waiting in (or offered a match from) the given queue. */
function queuedIn(mode) {
  const queue = presenceState.queue;
  return ["waiting", "offer"].includes(queue?.status) && (queue.mode || "ranked") === mode;
}
/** Start a Game's sub line while in a queue: which one, and how it stands ("Quick Play · Match found!"). */
function queueStartLabel() {
  const label = queueLabel();
  return label ? `${queueModeName()} · ${label}` : "";
}
/** How many are waiting to play: in every queue together, and for a Puzzle Rush to start. */
function queueWaiting() {
  const ltm = Object.keys(LTM_QUEUES).reduce((sum, key) => sum + ltmWaiting(key), 0);
  return ltm + (presenceState.queue_size || 0) + (presenceState.quick_queue_size || 0) + (presenceState.draft_queue_size || 0) + (presenceState.race_waiting || 0);
}
/** Each queue's count, as the presence update tells it (those of LTM_QUEUES come together, in ltm_queue_sizes). */
const QUEUE_COUNTS = { ranked: "queue_size", quick: "quick_queue_size", draft: "draft_queue_size" };
/**
 * The player's own move in the queues, shown at once: where they stand now (the server's answer
 * to joining or leaving, or "off" the moment they tap to leave), and how many wait in each queue
 * (the answer's `counts`; until it comes, the one they left one fewer). A presence update asked
 * for before the move is out of date when it comes, so it keeps these (see pollPresence).
 */
function adoptQueue(view, left = null) {
  queueMoves++;
  if (left && QUEUE_COUNTS[left]) presenceState[QUEUE_COUNTS[left]] = Math.max(0, (presenceState[QUEUE_COUNTS[left]] || 0) - 1);
  if (left && LTM_QUEUES[left]) presenceState.ltm_queue_sizes = { ...presenceState.ltm_queue_sizes, [left]: Math.max(0, ltmWaiting(left) - 1) };
  const { counts, ...queue } = view || { status: "off" };
  if (counts) Object.assign(presenceState, counts);
  if (view) presenceState.queue = queue;
  renderHomeLive();
  renderQueueBanner();
}
/** Leave the queue the player is in: gone from it on screen at once, and then on the server. */
async function leaveQueue() {
  const queue = presenceState.queue;
  adoptQueue({ status: "off" }, ["waiting", "offer"].includes(queue?.status) ? queue.mode || "ranked" : null);
  try {
    adoptQueue(await api("/api/queue/leave", "POST"));
  } catch (error) {
    // (still in it after all: the server says how things stand)
    await pollPresence();
    throw error;
  }
}
/** The count on a home button's corner (hidden at zero). */
function setCount(id, count, label) {
  const badge = document.getElementById(id);
  if (!badge) return;
  showBadge(badge, count, id);
  badge.setAttribute("aria-label", label);
}
function renderHomeLive() {
  // each queue's button says when you are in its queue, and what it is until then
  const sub = document.getElementById("queue-sub");
  if (sub) {
    sub.textContent = queuedIn("ranked") ? queueLabel() : RANKED_SUB;
    sub.hidden = !sub.textContent;
  }
  const quickSub = document.getElementById("quick-sub");
  if (quickSub) quickSub.textContent = queuedIn("quick") ? queueLabel() : QUICK_PLAY_SUB;
  const draftSub = document.getElementById("draft-sub");
  if (draftSub && typeof DRAFT_SUB === "string") draftSub.textContent = queuedIn("draft") ? queueLabel() : DRAFT_SUB;
  const drafters = presenceState.draft_queue_size || 0;
  setCount("draft-count", drafters, `${drafters} ${drafters === 1 ? "player" : "players"} waiting for Rule Draft`);
  for (const [key, ltm] of Object.entries(LTM_QUEUES)) {
    const ltmSub = document.getElementById(`${key}-sub`);
    if (ltmSub) ltmSub.textContent = queuedIn(key) ? queueLabel() : ltm.sub;
    const count = ltmWaiting(key);
    setCount(`${key}-count`, count, `${count} ${count === 1 ? "player" : "players"} waiting for ${ltm.name}`);
  }
  const ranked = presenceState.queue_size || 0;
  const quick = presenceState.quick_queue_size || 0;
  const waiting = queueWaiting();
  // (each queue's count on its own button; all of them together, with those waiting for a
  // Puzzle Rush, on Start a Game while it is closed and on the Play tab's icon)
  setCount("queue-count", ranked, `${ranked} ${ranked === 1 ? "player" : "players"} in the Ranked queue`);
  setCount("quick-count", quick, `${quick} ${quick === 1 ? "player" : "players"} waiting for Quick Play`);
  for (const id of ["queue-count-start", "queue-count-tab"]) setCount(id, waiting, `${waiting} ${waiting === 1 ? "player" : "players"} in queue`);
  const open = presenceState.available_lobbies || 0;
  setCount("lobby-count", open, `${open} open ${open === 1 ? "table" : "tables"}`);
  // the same count on Spectate: games in play you could watch
  const watchable = presenceState.spectatable_games || 0;
  setCount("spectate-count", watchable, `${watchable} ${watchable === 1 ? "game" : "games"} to watch`);
  // (how many are waiting for a Puzzle Rush to start, on its button)
  const racers = presenceState.race_waiting || 0;
  setCount("race-count", racers, `${racers} ${racers === 1 ? "player" : "players"} waiting to race`);
  // (and what is new on Aces since it was last looked at, on its tab)
  if (typeof renderAcesNew === "function") renderAcesNew();
  renderStartLabel();
}
function renderQueueBanner() {
  const banner = document.getElementById("queue-banner");
  // (a match being accepted for the player shows as the queue still does: see quietOffer;
  // and the queue for a Puzzle Rush is drawn as the other two are: see tabs.js)
  const queue = typeof raceWaiting === "function" && raceWaiting() ? { status: "waiting", mode: "race" } : shownQueue();
  const onBoard = page === "room" && !!state?.game;
  const offering = queue?.status === "offer";
  // at the table the waiting pill only drops in when its sparkle is tapped (an offer always shows)
  const peeking = performance.now() < queuePeekUntil;
  const visible = !!queue && ["waiting", "offer"].includes(queue.status) && (!onBoard || offering || peeking);
  banner.classList.toggle("peek", visible && onBoard && !offering);
  const html = visible ? queuePillHtml(queue) : "";
  const ghost = visible ? queuePillHtml(queue, true) : "";
  banner.classList.toggle("offering", visible && offering);
  // Each page's top bar keeps an invisible copy, which holds the pill's room
  // between its buttons; the one real pill sits over it.
  root.querySelectorAll(".queue-slot").forEach((holder) => {
    if (holder.dataset.html !== ghost) {
      holder.dataset.html = ghost;
      holder.innerHTML = ghost;
    }
  });
  // (a peek that has already slid away is simply taken down)
  if (!visible) hideQueuePill(banner, onBoard || !!banner.classList.contains?.("peek-out"));
  else {
    const pill = banner.firstElementChild;
    const before = !banner.hidden && pill ? { w: pill.offsetWidth, h: pill.offsetHeight, open: pill.classList.contains("open") } : null;
    if (banner.dataset.html !== html) {
      banner.dataset.html = html;
      // patched in place: only what changed is redrawn, nothing plays again
      const template = document.createElement("template");
      template.innerHTML = html;
      if (pill && template.content) morphChildren(banner, template.content);
      else banner.innerHTML = html;
    }
    placeQueuePill(banner);
    const now = banner.firstElementChild;
    if (before && now && before.open !== now.classList.contains("open")) growQueuePill(now, before);
  }
  renderHomeLive();
  if (page === "room" && state?.game && board.el?.isConnected) renderChrome();
}
/*
 * The Quickplay pill is one element for the whole site, so moving between
 * pages never redraws it: it glides from its spot in the old page's top bar to
 * the new one's (or the top center, on a page without one).
 */
let queuePillAt = null; // where the pill rests, in page coordinates; null while hidden
/** An element's place in the page, as laid out (a page's slide-in transform aside). */
function layoutBox(el) {
  let left = 0,
    top = 0;
  for (let node = el; node; node = node.offsetParent) {
    left += node.offsetLeft;
    top += node.offsetTop;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight };
}
function placeQueuePill(banner, animate = true) {
  const wasHidden = banner.hidden;
  banner.hidden = false;
  const slot = root.querySelector(".queue-slot");
  const width = banner.offsetWidth,
    height = banner.offsetHeight;
  let to;
  const open = banner.classList.contains("offering");
  if (slot && open && !(page === "room" && state?.game)) {
    // opened out with an offer, hanging from the top of its spot: a pill at the
    // side of the screen grows out from that side, one near the middle from the center
    const box = layoutBox(slot);
    const screen = document.documentElement.clientWidth;
    const middle = box.left + box.width / 2;
    const left =
      middle < screen * 0.3 ? box.left + (box.width - slot.firstElementChild?.offsetWidth || 0) / 2
      : middle > screen * 0.7 ? box.left + box.width / 2 + (slot.firstElementChild?.offsetWidth || 0) / 2 - width
      : (screen - width) / 2;
    to = { left: Math.max(8, Math.min(screen - width - 8, left)), top: box.top };
  } else if (slot && !open) {
    const box = layoutBox(slot);
    to = { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2 };
  } else
    to = {
      left: (document.documentElement.clientWidth - width) / 2,
      top: Math.max(8, parseFloat(getComputedStyle(banner).getPropertyValue("--safe-top")) || 0),
    };
  // start from wherever it shows on screen now, mid-glide included
  const now = banner.getBoundingClientRect();
  const from = queuePillAt && !wasHidden ? { left: now.left, top: now.top } : null;
  queuePillAt = to;
  pinQueuePill(banner);
  // where it will rest on screen: pinned, its place is already in screen terms;
  // otherwise its page place less the scroll (comparing like with like, so a
  // pill pinned at the top while scrolled is not taken to have moved)
  const pinned = banner.classList.contains?.("pinned");
  const rest = {
    left: parseFloat(banner.style.left) - (pinned ? 0 : scrollX),
    top: parseFloat(banner.style.top) - (pinned ? 0 : scrollY),
  };
  if (!animate || reducedMotion.matches) return;
  // the first page after a load is simply there, pill included
  const instant = root.firstElementChild?.classList.contains("instant") && wasHidden && !shownQueuePill;
  shownQueuePill = true;
  if (instant) return;
  if (!from) {
    banner.getAnimations().forEach((animation) => animation.cancel());
    banner.animate(
      [{ transform: "scale(0.6)", opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: 400, easing: "cubic-bezier(0.34, 1.5, 0.64, 1)" },
    );
    return;
  }
  const dx = from.left - rest.left,
    dy = from.top - rest.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  banner.getAnimations().forEach((animation) => animation.cancel());
  banner.animate(
    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
    { duration: 450, easing: "cubic-bezier(0.3, 0.7, 0.25, 1)" },
  );
}
let shownQueuePill = false;
/*
 * At the table, tapping the Quickplay sparkle drops the pill down from the top
 * for five seconds; it can be swiped away sooner.
 */
let queuePeekUntil = 0,
  queuePeekTimer = 0;
const QUEUE_PEEK_MS = 5000;
function peekQueuePill() {
  const banner = document.getElementById("queue-banner");
  const already = performance.now() < queuePeekUntil && !banner.hidden;
  queuePeekUntil = performance.now() + QUEUE_PEEK_MS;
  clearTimeout(queuePeekTimer);
  queuePeekTimer = setTimeout(endQueuePeek, QUEUE_PEEK_MS);
  if (already) return;
  banner.classList.remove("peek-out");
  renderQueueBanner();
  if (banner.hidden || reducedMotion.matches) return;
  banner.getAnimations().forEach((animation) => animation.cancel());
  banner.animate(
    [{ transform: "translateY(calc(-100% - 2rem))" }, { transform: "none" }],
    { duration: 420, easing: "cubic-bezier(0.3, 0.8, 0.25, 1.1)" },
  );
}
/** The peek ends: the pill rises back off the top (or leaves the way it was swiped). */
function endQueuePeek(away = "translateY(calc(-100% - 2rem))") {
  clearTimeout(queuePeekTimer);
  queuePeekUntil = 0;
  const banner = document.getElementById("queue-banner");
  if (!banner.classList.contains("peek") || banner.hidden) return renderQueueBanner();
  const finish = () => {
    banner.classList.add("peek-out");
    banner.style.translate = "";
    renderQueueBanner();
    banner.classList.remove("peek-out");
  };
  if (reducedMotion.matches) return finish();
  banner.getAnimations().forEach((animation) => animation.cancel());
  // `away` adds to wherever a swipe has already dragged it (its `translate`)
  banner
    .animate([{ transform: "none" }, { transform: away, opacity: 0 }], {
      duration: 280,
      easing: "cubic-bezier(0.4, 0, 0.9, 0.6)",
      fill: "forwards",
    })
    .finished.then(finish, finish);
}
// Swiping the dropped-down pill (at the table only) sends it away early.
(() => {
  let drag = null;
  document.addEventListener("pointerdown", (event) => {
    const banner = document.getElementById("queue-banner");
    if (!banner?.classList.contains("peek") || !banner.contains(event.target)) return;
    drag = { x: event.clientX, y: event.clientY, id: event.pointerId, moved: false };
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const banner = document.getElementById("queue-banner");
    const dx = event.clientX - drag.x,
      dy = Math.min(0, event.clientY - drag.y) + Math.max(0, event.clientY - drag.y) / 4;
    if (!drag.moved && Math.hypot(dx, dy) < 8) return;
    drag.moved = true;
    drag.dx = dx;
    drag.dy = dy;
    banner.style.translate = `${dx}px ${dy}px`;
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, dx = 0, dy = 0 } = drag;
    drag = null;
    if (!moved) return;
    // a drag is not also a tap on the pill's buttons
    document.addEventListener("click", (click) => click.stopPropagation(), { capture: true, once: true });
    const banner = document.getElementById("queue-banner");
    if (Math.abs(dx) > 60 || dy < -24) {
      const away = Math.abs(dx) > 60 ? `translateX(${Math.sign(dx) * innerWidth}px)` : "translateY(calc(-100% - 4rem))";
      endQueuePeek(away);
    } else {
      banner.animate([{ translate: banner.style.translate }, { translate: "0 0" }], { duration: 300, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" });
      banner.style.translate = "";
    }
  };
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", release);
})();
/**
 * The pill rests at its spot in the page; once the page scrolls that spot out of
 * view it floats at the top of the screen instead, and settles back on the way up.
 */
function pinQueuePill(banner = document.getElementById("queue-banner")) {
  if (!queuePillAt) return;
  const edge = Math.max(8, parseFloat(getComputedStyle(banner).getPropertyValue("--safe-top")) || 0);
  const pinned = scrollY + edge > queuePillAt.top;
  banner.classList.toggle("pinned", pinned);
  banner.style.left = `${queuePillAt.left - (pinned ? scrollX : 0)}px`;
  banner.style.top = `${pinned ? edge : queuePillAt.top}px`;
}
window.addEventListener("scroll", () => pinQueuePill(), { passive: true });
/** The pill opening into an offer (or closing again) grows smoothly from its old size. */
function growQueuePill(pill, from) {
  if (reducedMotion.matches || !pill.animate) return;
  const to = { w: pill.offsetWidth, h: pill.offsetHeight };
  if (Math.abs(to.w - from.w) < 1 && Math.abs(to.h - from.h) < 1) return;
  pill.getAnimations().forEach((animation) => animation.cancel());
  pill.style.overflow = "hidden";
  const grow = pill.animate(
    [
      { width: `${from.w}px`, height: `${from.h}px` },
      { width: `${to.w}px`, height: `${to.h}px` },
    ],
    { duration: 420, easing: "cubic-bezier(0.3, 0.8, 0.25, 1.05)" },
  );
  const done = () => (pill.style.overflow = "");
  grow.finished.then(done, done);
  // what is new inside fades in as the room opens up
  const accept = pill.querySelector(":scope > .queue-accept");
  for (const child of pill.children)
    if (child !== accept)
      child.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 120, easing: "ease-out", fill: "backwards" });
  // and once it is open, Accept slides down out from under it
  accept?.animate(
    [
      { opacity: 0, transform: "translateY(-1.6rem) scale(0.92)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 380, delay: 400, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)", fill: "backwards" },
  );
}
function hideQueuePill(banner, instantly) {
  queuePillAt = null;
  if (banner.hidden) return;
  const done = () => {
    if (queuePillAt) return; // shown again meanwhile
    banner.hidden = true;
    banner.innerHTML = "";
    banner.dataset.html = "";
  };
  banner.getAnimations().forEach((animation) => animation.cancel());
  if (instantly || reducedMotion.matches) return done();
  banner
    .animate([{ opacity: 1 }, { transform: "scale(0.6)", opacity: 0 }], { duration: 180, easing: "ease-in" })
    .finished.then(done, done);
}
window.addEventListener("resize", () => {
  const banner = document.getElementById("queue-banner");
  if (queuePillAt) placeQueuePill(banner, false);
});
/** The Quickplay pill: its status (tap to see an offer) and a Leave sticker. */
/**
 * The Quickplay pill. Waiting, it says so beside a Leave sticker. With a match
 * found it opens out into the offer: who and the full match style beside Leave,
 * then a Decline sticker and Accept (declining keeps you in the queue). Both
 * states share one root element, so the pill can grow from one into the other.
 * `compact` is the top bar's invisible copy, which only keeps the closed pill's room.
 */
function queuePillHtml(queue, compact = false) {
  const offer = queue.status === "offer";
  const casual = LTM_QUEUES[queue.mode]; // (Rule Bonanza or Fog of War: Quick Play's games too, drawn as Rule Draft's are)
  const draft = queue.mode === "draft";
  // (Rule Draft is Quick Play's games, with the rules drafted; a limited-time mode, as Puzzle
  // Rush is, its pill is Puzzle Rush's, in the same dark blue)
  const quick = queue.mode === "quick" || draft || !!casual;
  const race = queue.mode === "race";
  const ltm = race || draft || !!casual;
  const name = queueModeName(queue);
  // (each queue's pill in the color of its button in Start a Game: Ranked's yellow, Quick Play's
  // orange, the limited-time modes' dark blue)
  const color = ltm ? "c-s5" : quick ? "c-s4" : "c-p3";
  const tint = ltm ? " race" : quick ? " quick" : "";
  const leave = `<button type="button" class="act side-act queue-leave" ${race ? "data-race-leave" : "data-queue-leave"} aria-label="Leave the ${name} queue"><span class="act-ico">${icon("rectangle.portrait.and.arrow.right", 24, { sw: 3.4 })}</span><span class="side-label">Leave</span></button>`;
  if (offer && !compact) {
    // (a Quick Play match: casual games for as long as you both like, rather than a series)
    const length = casual ? casual.offer : draft ? "Casual games · rules drafted" : quick ? "Casual games · nothing at stake" : matchLength(queue.lobby || { best_of: 5, series_mode: "points" });
    const style = `${e(length)}${queue.lobby?.house_rules ? " · House rules" : ""}`;
    // Decline takes Leave's place (and keeps you in the queue); Accept hangs below the pill
    const decline = `<button type="button" class="act side-act queue-leave queue-decline" data-queue-reply="decline" aria-label="Decline this match and keep looking"><span class="act-ico">${icon("xmark.circle.fill", 24, { sw: 3.4 })}</span><span class="side-label">Decline</span></button>`;
    // a sparkle either side of the words, the second one mirrored (Quick Play's are bolts)
    const sparkle = (mirror) => icon(casual ? casual.symbol : draft ? "rectangle.stack.fill" : quick ? "bolt.fill" : "sparkles", 24, { idle: false, sw: 3.4, cls: mirror ? "mirrored" : "" });
    const accept = queue.accepted
      ? `<button type="button" class="btn ${color} queue-accept" disabled>${sparkle(false)}<span>Waiting for ${e(queue.opponent)}…</span>${sparkle(true)}</button>`
      : `<button type="button" class="btn ${color} queue-accept" data-queue-reply="accept">${sparkle(false)}<span>${padTag("y")}Accept</span>${sparkle(true)}</button>`;
    return `<div class="queue-pill offer open${tint}" role="dialog" aria-label="${casual ? casual.name : draft ? "Rule Draft" : quick ? "Quick Play" : "Classic"} match found"><div class="queue-offer-row"><span class="queue-text"><b>Match found!</b><small>vs <span class="queue-who">${e(queue.opponent)}</span><br>${style}</small></span>${decline}</div>${accept}</div>`;
  }
  const status = offer ? "Match found!" : "In queue";
  return `<div class="queue-pill${offer ? " offer" : ""}${tint}"><span class="queue-info" role="status" aria-label="${name}: ${status}"><span class="queue-text"><b>${name}</b><small>${status}</small></span></span>${leave}</div>`;
}
/** Join a queue: Ranked (the default) or Quick Play. In the other one already, this one takes its place. */
async function joinQueue(mode = "ranked") {
  // (one queue at a time: out of a Puzzle Rush's, into this one)
  if (typeof raceWaiting === "function" && raceWaiting()) await leaveRace();
  saveName(name());
  const joined = await api("/api/queue/join", "POST", {
    username: session.username,
    avatar: session.avatar,
    mode,
  });
  hiddenQueueOffer = null;
  adoptQueue(joined);
  renderSocial();
}
/**
 * With "Join Ranked on open" on, opening the site's home page puts the
 * player straight in the queue — unless they already are in it, or have a
 * table of their own to get back to.
 */
async function autoJoinQueue() {
  if (!prefs.autoQueue || page !== "home" || session.room_id) return;
  if (["waiting", "offer", "matched"].includes(presenceState.queue?.status)) return;
  try {
    await joinQueue();
  } catch {}
}
/** Answer the match offered from the queue: accept it (entering the table once you both have), or decline. */
async function answerQueueOffer(accept, offer = presenceState.queue.id) {
  adoptQueue(
    await api(`/api/queue/offers/${offer}/respond`, "POST", {
      accept,
      username: name(),
      avatar: session.avatar,
    }),
  );
  if (presenceState.queue.status === "matched") await enterQueueMatch();
}
/**
 * With "Auto-accept matches" on (as it is until turned off), a match found in either
 * queue is accepted for a player in the menus with Golf in front of them. Someone at a
 * table (playing Golfbot, on a puzzle, watching a game) is asked as ever: accepting
 * would take them from it. Each offer is answered for once, so one that could not be
 * accepted is left for its Accept button.
 *
 * Such a match is never put to the player: no "Match found!", no Accept, no "Waiting for
 * …". The pill and Start a Game go on saying they are in the queue (quietOffer,
 * shownQueue), and the table opens once the other player has accepted too. Should that
 * player decline instead, they are simply still in the queue.
 */
let autoAccepted = null, // the offer last accepted this way
  autoAcceptFailed = null; // one that could not be: it is shown, for its Accept button
const inMenus = () => page !== "room";
/** Whether `queue` holds a match that is accepted for the player, and so is not shown to them. */
const quietOffer = (queue = presenceState.queue) => !!prefs.autoAccept && queue?.status === "offer" && inMenus() && queue.id !== autoAcceptFailed;
/** The queue as the player is shown it: a match being accepted for them is still "In queue". */
const shownQueue = (queue = presenceState.queue) => (quietOffer(queue) ? { ...queue, status: "waiting" } : queue);
async function autoAcceptOffer() {
  const queue = presenceState.queue;
  if (!prefs.autoAccept || queue?.status !== "offer" || queue.accepted || queue.id === autoAccepted) return;
  if (!inMenus() || document.visibilityState !== "visible") return;
  autoAccepted = queue.id;
  try {
    await answerQueueOffer(true, queue.id);
  } catch {
    autoAcceptFailed = queue.id;
  }
  socialSignature = "";
  renderQueueBanner();
  renderSocial();
}
async function enterQueueMatch() {
  if (queueEntering) return;
  queueEntering = true;
  try {
    const next = await api("/api/queue/enter", "POST");
    tableEpoch++;
    presenceState.queue = { status: "off" };
    closeSocial();
    renderQueueBanner();
    enterRoom(next);
    toast(LTM_QUEUES[next.ltm] ? LTM_QUEUES[next.ltm].toast : next.rule_draft ? "Rule Draft · draft your rules before each game." : next.quick ? "Quick Play · casual games, one after another. Leave whenever you like." : "Classic match · 5 games, lowest total score.");
  } finally {
    queueEntering = false;
  }
}
function rulesSummary(rules) {
  const names = catalog
    .filter((rule) => rules[rule.key])
    .map((rule) => (rule.key === "royal_pairs" && rules.royal_only ? `${rules.royal_only}-${rules.royal_only}` : RULE_SHORT[rule.key] || rule.name));
  return names.length ? names.join(", ") : "Base scoring only";
}
function renderSocial() {
  const dialog = document.getElementById("social-dialog");
  // a match offer opens out of the Quickplay pill (see queuePillHtml), not here
  if (socialMode === "queue") closeSocial();
  if (socialMode === "players" && state?.status !== "waiting" && !hostedLobby()) closeSocial();
  // (shown away from a table, and to someone playing Golfbot, who can leave that for it)
  const playingBot = state?.id === session.room_id && state.solo && !state.tournament;
  // (a friend's challenge is shown the same way; and with none of either, the challenge you
  // have sent, for as long as it waits on them)
  const challenge = (presenceState.challenges?.incoming || []).find((item) => !dismissedInvites.has(item.id));
  const sent = presenceState.challenges?.outgoing;
  const invitation = session.room_id && !playingBot
    ? null
    : presenceState.invitations.find((item) => !dismissedInvites.has(item.id)) ||
      (challenge ? { ...challenge, challenge: true } : sent ? { ...sent, id: `sent:${sent.id}`, sent: true } : null);
  // an invitation drops in as its own pill (see renderInvitePill), not here
  renderInvitePill(invitation);
  if (socialMode !== "players") socialMode = null;
  if (!socialMode) {
    if (dialog.open) closeSocial();
    return;
  }
  // (your friends who are not on now: a table's host can still ask them, by a push
  // notification to their phone; a tournament's invitations are for those on only)
  const online = new Set(presenceState.players.map((player) => player.unique_name).filter(Boolean));
  const away = socialMode === "players" && !hostedLobby() && state?.id
    ? (homeData.friends?.friends || []).filter((friend) => !online.has(friend.unique_name) && friend.status !== "in_game")
    : [];
  const signature = JSON.stringify([socialMode, presenceState.players, presenceState.invited, away.map((friend) => friend.unique_name), [...friendsNotified]]);
  if (signature === socialSignature) return;
  socialSignature = signature;
  dialog.innerHTML =
    socialMode === "players"
      ? `<button type="button" class="dialog-x" data-social-close aria-label="Close">${icon("xmark.circle.fill", 26)}</button><h2>Invite a player</h2><p class="hint">Players online right now who aren't at a table with someone or in a tournament.</p><div class="invite-scroll"><div class="list invite-list">${presenceState.players.map((player) => {
          const invited = presenceState.invited.includes(player.id);
          // the player's card, and beside it the invite sticker over its label
          return `<div class="invite-row"><div class="list-item c-p1 grow">${avatarBadge(player.avatar, "c-p1")}<div class="grow"><strong>${e(player.display_name)}</strong><small>${player.unique_name ? "@" + e(player.unique_name) : "Guest"}${player.solo ? " · playing Golfbot" : ""}</small></div></div><button type="button" class="close-btn c-p1" data-invite-player="${e(player.id)}" aria-label="${invited ? "Invited" : "Invite"} ${e(player.display_name)}" ${invited ? "disabled" : ""}>${icon(invited ? "checkmark.circle.fill" : "person.fill.badge.plus", 30)}<span>${invited ? "Invited" : "Invite"}</span></button></div>`;
        }).join("") || `<p>No one else is online right now. Share the invite link instead.</p>`}</div>${away.length ? `<h3 class="invite-head">Your friends</h3><p class="hint">Not on Golf right now: they get a notification on their phone to join you.</p><div class="list invite-list">${away.map((friend) => {
          const told = friendsNotified.has(friend.unique_name);
          return `<div class="invite-row"><div class="list-item c-fw grow">${avatarBadge(friend.avatar, "c-fw")}<div class="grow"><strong>${e(friend.display_name)}</strong><small>@${e(friend.unique_name)}</small></div></div><button type="button" class="close-btn c-p1" data-invite-friend="${e(friend.unique_name)}" aria-label="${told ? "Notified" : "Notify"} ${e(friend.display_name)}" ${told ? "disabled" : ""}>${icon(told ? "checkmark.circle.fill" : "bell.fill", 30)}<span>${told ? "Notified" : "Notify"}</span></button></div>`;
        }).join("")}</div>` : ""}</div>`
      : "";
  // (the invite list's x sits out on the dialog's corner)
  dialog.classList.toggle("invite-dialog", socialMode === "players");
  if (!dialog.open) dialog.showModal();
}
/**
 * A table invitation, made like the Ranked "Match found!" pill but blue: who
 * invited you to which table and its match style beside a Decline sticker, and
 * Accept hanging below. It drops in from the top, and leaves the same way.
 */
let shownInvite = null;
const friendsNotified = new Set(); // friends asked to a table by notification, this visit
let flagDemoAt = -1;
function renderInvitePill(invitation) {
  const banner = document.getElementById("invite-banner");
  if (!banner) return;
  const id = invitation?.id ?? null;
  if (id === shownInvite) return;
  const wasShowing = shownInvite !== null;
  shownInvite = id;
  const motion = !reducedMotion.matches && banner.animate;
  if (!invitation) {
    if (!wasShowing || !motion) {
      banner.hidden = true;
      banner.innerHTML = "";
      return;
    }
    banner.getAnimations().forEach((animation) => animation.cancel());
    banner
      .animate([{ transform: "none" }, { transform: "translateY(calc(-100% - 2rem))", opacity: 0 }], { duration: 260, easing: "cubic-bezier(0.4, 0, 0.9, 0.6)", fill: "forwards" })
      .finished.then(() => {
        if (shownInvite !== null) return; // another invitation came meanwhile
        banner.hidden = true;
        banner.innerHTML = "";
        banner.getAnimations().forEach((animation) => animation.cancel());
      }, () => {});
    return;
  }
  if (invitation.challenge || invitation.sent) banner.innerHTML = challengePillHtml(invitation);
  else {
  // (to a table, or to a tournament still gathering players)
  const cup = invitation.tournament;
  const lobby = cup || invitation.lobby || {};
  const style = `${cup ? `${e(cup.format_name)} · ` : ""}${e(matchLength(lobby))}${cup?.ranked ? " · Ranked" : lobby.house_rules ? " · House rules" : ""}`;
  const decline = `<button type="button" class="act side-act queue-leave queue-decline" data-invite-reply="decline" data-invitation="${e(invitation.id)}" aria-label="Decline the invitation"><span class="act-ico">${icon("xmark.circle.fill", 24, { sw: 3.4 })}</span><span class="side-label">Decline</span></button>`;
  const accept = `<button type="button" class="btn c-p1 queue-accept" data-invite-reply="accept" data-invitation="${e(invitation.id)}"><span>${padTag("y")}Accept</span></button>`;
  banner.innerHTML = `<div class="queue-pill offer open invite-pill" role="dialog" aria-label="${cup ? "Tournament" : "Table"} invitation"><div class="queue-offer-row"><span class="queue-text"><b>${cup ? "Tournament" : "Table"} invite!</b><small>${e(invitation.host)} · ${e(lobby.name || (cup ? "Tournament" : "Table"))}<br>${style}</small></span>${decline}</div>${accept}</div>`;
  }
  banner.hidden = false;
  if (!motion) return;
  banner.getAnimations().forEach((animation) => animation.cancel());
  banner.animate([{ transform: "translateY(calc(-100% - 2rem))" }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(0.3, 0.8, 0.25, 1.1)" });
}
/* ---------- challenging a friend ----------
   From a friend's profile: Challenge opens the choice of what to play, and they are asked
   (see send_challenge in server.py). Theirs to answer drops in as a table's invitation
   does; yours waits in the same place, with Cancel, until they answer or it runs out.
   Accepted, both are sat down at once, as by a match found in a queue. */
const CHALLENGE_MODES = {
  quick: { name: "Quick Play", sub: "Casual games · nothing at stake", symbol: "bolt.fill", color: "c-p1" },
  ranked: { name: "Ranked", sub: "Best of 5 · for MMR", symbol: "crown.fill", color: "c-p3" },
  race: { name: "Puzzle Rush", sub: "1 minute race at puzzles", symbol: "flag.pattern.checkered", color: "c-s5" },
};
let challengeSent = false; // a challenge of yours is waiting on a friend (its game is followed wherever you are)
/** What to play against a friend: a button for each mode on offer (Puzzle Rush only while it is out). */
function challengeSheet(uniqueName, displayName) {
  const racing = typeof raceWin !== "undefined" && raceWin?.open;
  const modes = Object.entries(CHALLENGE_MODES).filter(([mode]) => mode !== "race" || racing);
  openSheet(`<section class="sheet c-fw challenge-sheet" role="dialog" aria-modal="true" aria-label="Challenge ${e(displayName || uniqueName)}">
    <div class="sheet-head"><h2>Challenge ${e(displayName || `@${uniqueName}`)}<span class="sheet-sub">${e(displayName || `@${uniqueName}`)} will get a notification that you challenged them!</span></h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="menu-list">${modes.map(([mode, { name, sub, symbol, color }]) => `<button type="button" class="btn ${color} challenge-mode" data-challenge-send="${mode}" data-challenge-to="${e(uniqueName)}">${tilted(symbol, 26)}<span class="grow">${name}<small>${sub}</small></span></button>`).join("")}</div>
  </section>`);
}
async function sendChallenge(uniqueName, mode) {
  const result = await api("/api/challenges", "POST", { unique_name: uniqueName, mode, username: name(), avatar: session.avatar });
  presenceState.challenges = result.challenges;
  challengeSent = true;
  closeSheet();
  // (sent a notification only where a device of theirs has notifications, and challenges, on)
  toast(
    result.online
      ? `Challenge sent to ${result.name}.`
      : result.notified
        ? `${result.name} isn't on Golf right now: they've been sent a notification.`
        : `${result.name} has challenge notifications off, so they'll only see your challenge the next time they open Golf.`,
  );
  renderSocial();
}
/** A challenge's pill: a friend's to answer (Accept, Decline), or your own waiting on them (Cancel). */
function challengePillHtml(item) {
  const mode = CHALLENGE_MODES[item.mode] || CHALLENGE_MODES.quick;
  const side = (attrs, label, aria) => `<button type="button" class="act side-act queue-leave queue-decline" ${attrs} aria-label="${aria}"><span class="act-ico">${icon("xmark.circle.fill", 24, { sw: 3.4 })}</span><span class="side-label">${label}</span></button>`;
  if (item.sent)
    return `<div class="queue-pill offer open invite-pill challenge-pill" role="status"><div class="queue-offer-row"><span class="queue-text"><b>Challenge sent</b><small>Waiting for ${e(item.to)}<br>${mode.name}</small></span>${side("data-challenge-cancel", "Cancel", "Cancel your challenge")}</div></div>`;
  const accept = `<button type="button" class="btn c-p1 queue-accept" data-challenge-reply="accept" data-challenge-id="${e(item.id)}"><span>${padTag("y")}Accept</span></button>`;
  return `<div class="queue-pill offer open invite-pill challenge-pill" role="dialog" aria-label="Challenge from ${e(item.from)}"><div class="queue-offer-row"><span class="queue-text"><b>Challenge!</b><small>${e(item.from)} · ${mode.name}<br>${mode.sub}</small></span>${side(`data-challenge-reply="decline" data-challenge-id="${e(item.id)}"`, "Decline", "Decline the challenge")}</div>${accept}</div>`;
}
async function answerChallenge(id, accept) {
  // accepting from a game against Golfbot leaves that table first (and may ask, as leaving it does)
  if (accept && session.room_id && !(await abandonExisting())) return;
  let next;
  try {
    next = await api(`/api/challenges/${id}/respond`, "POST", { accept, username: name(), avatar: session.avatar });
  } finally {
    dismissedInvites.add(id);
  }
  if (accept && next.queue) {
    presenceState.queue = next.queue;
    if (next.queue.status === "matched") await enterQueueMatch();
  } else if (accept && next.race && typeof followRace === "function") await followRace(next.race);
  await pollPresence();
}
async function pollPresence() {
  if (!session || presenceBusy) return;
  presenceBusy = true;
  try {
    const queued = queueSizeSeen;
    const casualBefore = casualSizesSeen;
    const quiet = quietOffer();
    const moves = queueMoves;
    const notesAsked = notesMoves;
    const seen = await api("/api/presence", "POST", {
      username: name(),
      avatar: session.avatar,
      // a page in front shows its own note, so the server need not push one
      visible: document.visibilityState === "visible",
    });
    // (the player joined or left a queue while this was asked: what it says of the queues is from
    // before that, so the page keeps what it has, and the next update says how they stand)
    const stale = moves !== queueMoves;
    if (stale) {
      seen.queue = presenceState.queue;
      seen.race = presenceState.race;
      for (const key of [...Object.values(QUEUE_COUNTS), "race_waiting", "ltm_queue_sizes"]) seen[key] = presenceState[key];
    }
    presenceState = seen;
    queueSizeSeen = presenceState.queue_size;
    if (queued !== undefined && queueSizeSeen > queued) queueJoinedToast();
    casualSizesSeen = { quick: presenceState.quick_queue_size, draft: presenceState.draft_queue_size, race: presenceState.race_waiting, ...presenceState.ltm_queue_sizes };
    if (casualBefore) casualJoinedToast(casualBefore, casualSizesSeen);
    // a display name changed on another device follows you here
    if (session.account && presenceState.username && presenceState.username !== session.username)
      saveName(presenceState.username);
    renderQueueBanner();
    notesTold(presenceState.notifications_unread || 0, notesAsked);
    if (typeof raceWindowTold === "function") raceWindowTold(presenceState.race_window);
    if (typeof draftWindowTold === "function") draftWindowTold(presenceState.draft_window);
    if (typeof ltmWindowsTold === "function") ltmWindowsTold(presenceState.ltm_windows);
    // a tournament match that is ready takes its players to their table
    await followTournament();
    // (a Puzzle Rush waited for from before this page was opened, or one that has started)
    // (or one a friend you challenged has just accepted, wherever you are: its table is yours now)
    const challenged = challengeSent && presenceState.race?.room_id && presenceState.race.status !== "over" && state?.id !== presenceState.race.room_id;
    if (!presenceState.challenges?.outgoing) challengeSent = false;
    if (presenceState.challenges?.notice) toast(presenceState.challenges.notice);
    if (typeof followRace === "function" && !stale && (raceWaiting() || challenged || (presenceState.race?.status !== "off" && page !== "room"))) await followRace(presenceState.race);
    // (a match the player was never shown, called off or declined: they are still in the queue,
    // as far as they knew they always were, so there is nothing to tell them)
    const notice = presenceState.queue?.notice;
    if (notice && !(quiet && presenceState.queue.status === "waiting")) toast(notice);
    if (
      presenceState.queue?.status === "matched" &&
      presenceState.queue.room_id !== session.room_id
    )
      await enterQueueMatch();
    await autoAcceptOffer();
    if (
      presenceState.queue?.status === "offer" &&
      state &&
      !state.solo &&
      session.room_id === state.id &&
      state.status !== "closed"
    )
      presenceState.queue = { status: "off" };
    renderSocial();
  } catch {
  } finally {
    presenceBusy = false;
  }
}
/**
 * The casual queues' notifications (Quick Play and the limited-time modes), with Golf open:
 * a toast when one of them grows, as Ranked's has (see queueJoinedToast); the first that
 * grew, if more than one did at once.
 */
const CASUAL_TOASTS = {
  quick: "Someone joined Quick Play. Tap Quick Play to play them.",
  draft: "Someone joined Rule Draft. Tap Rule Draft to play them.",
  race: "Someone is waiting for a Puzzle Rush. Tap Puzzle Rush to race them.",
  ...Object.fromEntries(Object.entries(LTM_QUEUES).map(([key, ltm]) => [key, `Someone joined ${ltm.name}. Tap ${ltm.name} to play them.`])),
};
function casualJoinedToast(before, after) {
  if (!alertsWanted(prefs).casual || document.visibilityState !== "visible") return;
  if (presenceState.queue?.status !== "off" || (typeof raceWaiting === "function" && raceWaiting())) return;
  if (page === "room" && state && !state.solo && state.status !== "closed") return;
  // (a limited-time mode the page has no sign of is not spoken of)
  const grew = Object.keys(CASUAL_TOASTS).find((mode) => !(LTM_QUEUES[mode] && ltmWindowNow(mode).over) && (after[mode] || 0) > (before[mode] || 0));
  if (grew) toast(CASUAL_TOASTS[grew]);
}
/** Ranked queue notifications, with Golf open: a toast when someone joins the
 * queue, unless you are in it yourself or playing someone. */
function queueJoinedToast() {
  if (!alertsWanted(prefs).queue || document.visibilityState !== "visible") return;
  if (presenceState.queue?.status !== "off") return;
  if (page === "room" && state && !state.solo && state.status !== "closed") return;
  toast("Someone joined the Ranked queue. Tap Ranked to play them.");
}
document.getElementById("social-dialog").addEventListener("cancel", (event) => {
  if (socialMode === "queue") {
    event.preventDefault();
    hiddenQueueOffer = presenceState.queue.id;
    closeSocial();
    return;
  }
  closeSocial();
});

/* ---------- home ---------- */
/* ---------- "what's new" ----------
   The patch this device last played on is remembered; when the game has been
   updated since, a small chip above Play with Friends points to the notes. */
function seenPatch() {
  try {
    const seen = localStorage.getItem("golf-played-patch");
    if (seen) return seen;
    // a device that played before this chip existed: its last patch was an older one
    const returning = ["golf-name", "golf-avatar", "golf-prefs"].some((key) => localStorage.getItem(key));
    return returning ? "earlier" : null;
  } catch {
    return null;
  }
}
function markPatchSeen() {
  try {
    if (session?.patch) localStorage.setItem("golf-played-patch", session.patch);
  } catch {}
  // a signed-in player is not shown the same notes again on their other devices
  if (session?.patch && session.account && prefs.patchSeen !== session.patch) setPref("patchSeen", session.patch);
}
/** One patch's notes, as the Patch notes page and the new-patch popup both list them. */
function patchNotesHtml(patch) {
  const list = (title, items) =>
    items?.length ? `<h3 style="margin-top:1.2rem">${title}</h3>${items.map((note) => `<p>• ${e(note)}</p>`).join("")}` : "";
  // (a patch may sort its changes under headings of its own)
  const sections = (patch.sections || []).map((section) => list(e(section.title), section.notes)).join("");
  // (and may open with a line of its own, above them)
  const intro = patch.intro ? `<p class="patch-intro">${e(patch.intro)}</p>` : "";
  return `${intro}${list(patch.labels?.revisions || "Rule revisions", patch.rules?.revisions)}${list(patch.labels?.additions || "Rule additions", patch.rules?.additions)}${sections}${list(patch.labels?.changes || "Play and interface", patch.changes)}`;
}
/* The first time someone opens Golf on a new patch, its notes pop up over the
   home screen, with an x on the corner and "Start golfing!" at the foot. A
   first visit has nothing to catch up on, so it sees none. */
let patchPopupDone = false;
async function patchPopup() {
  const current = session?.patch;
  const seen = seenPatch();
  if (patchPopupDone || !current || !seen || seen === current || prefs.patchSeen === current) return;
  patchPopupDone = true;
  let patch;
  try {
    patch = (await api("/api/patch-notes")).patches.find((item) => item.version === current);
  } catch {}
  if (!patch || page !== "home") {
    patchPopupDone = false; // not shown: try again the next time the home screen is up
    return;
  }
  // (a sheet like Settings, rising from the bottom, in the fairway's green: its title
  // with the x beside it, the notes, and Start golfing! at the end of them)
  openSheet(`<section class="sheet c-fw patch-sheet" role="dialog" aria-modal="true" aria-labelledby="patch-sheet-title">
    <div class="sheet-head"><h2 id="patch-sheet-title"><span class="pill">New update</span>Patch ${e(current)}</h2><button type="button" class="close-btn" data-patch-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="patch-notes">${patchNotesHtml(patch)}</div>
    <button type="button" class="btn c-p3 patch-start" data-patch-close>${tilted("figure.golf", 28)}<span>Start golfing!</span></button>
  </section>`);
}
/** The patch's notes, closed (however they are closed): seen, on this patch. */
function closePatchPopup() {
  if (sheetRoot.querySelector(".patch-sheet")) closeSheet();
}
/*
 * The end of a Ranked split: the first time Golf is opened after one has ended, a sheet
 * looks back on it (how the board finished, and your own place, MMR and records), then on
 * to the next. Seen once per player, kept on the server: not again on another device. It
 * waits its turn behind a patch's notes or a flag's popup, and is asked for once a page.
 */
let splitRecapChecked = false;
let openSplitRecap = null; // the finished split whose recap is on screen (null for a debug preview)
async function offerSplitRecap() {
  if (splitRecapChecked || page !== "home") return;
  if (!sheetRoot.hidden || document.querySelector("dialog[open]")) {
    setTimeout(offerSplitRecap, 1500); // (another sheet first: this waits for it to be put away)
    return;
  }
  splitRecapChecked = true;
  let recap = null;
  try {
    recap = (await api("/api/split/recap")).recap;
  } catch {}
  if (!recap || recap.seen) return;
  // someone new here who sat the split out has nothing to look back on
  let newHere = !session.account && !recap.me;
  try {
    newHere &&= !["golf-name", "golf-avatar", "golf-prefs"].some((key) => localStorage.getItem(key));
  } catch {}
  if (newHere) return markSplitRecapSeen(recap.number);
  if (page !== "home" || !sheetRoot.hidden) {
    splitRecapChecked = false; // (something came up meanwhile: the next time the home screen is up)
    return;
  }
  splitRecapSheet(recap);
}
function markSplitRecapSeen(split) {
  api("/api/split/recap/seen", "POST", { split, csrf_token: session.csrf_token }).catch(() => {});
}
/** 1st, 2nd, 3rd, 4th… and 11th, 12th, 13th, then 21st. */
function ordinal(n) {
  const rest = n % 100;
  return `${statNumber(n)}${rest >= 11 && rest <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
}
/**
 * A finished split, looked back on: the headline (yours if you made the podium), the top
 * three as rows of the board in gold, silver and bronze, your own split in a card (your
 * place, final MMR, and series and games W–L–D), and On to the next split.
 * `recap`: see /api/split/recap. A debug server's `preview` is not marked seen.
 */
function splitRecapSheet(recap, preview = false) {
  const me = recap.me,
    next = recap.next,
    n = recap.number;
  const mine = myPlayerId();
  const tally = (of) => `${statNumber(of.wins)}W–${statNumber(of.losses)}L–${statNumber(of.draws)}D`;
  // gold, silver and bronze: each row in its metal, with a trophy of it for its place
  const podium = recap.top
    .map((row, i) => {
      const rank = i + 1,
        self = row.id === mine,
        look = ["c-p3", "c-silver", "c-bronze"][i];
      const place = tilted("trophy.fill", 30, { key: `split-row-trophy:${rank}` });
      return `<div class="list-item board-row ${look}${rank === 1 ? " leader-row" : ""}${self ? " mine" : ""}" style="--i:${i}" aria-label="${rank}. ${e(row.label)}, ${row.mmr} MMR, series ${tally(row)}, games ${tally(row.games)}">
        <span class="rank">${place}</span>
        <div class="grow"><strong class="lb-name"><span class="lb-ava">${icon(row.avatar ? avatarIcon(row.avatar) : "person.fill", 16, { idle: false })}</span><span class="lb-who">${nameMark(row.id, self)}${e(row.label)}</span></strong><small>Series ${tally(row)}</small><small>Games ${tally(row.games)}</small></div>
        <b class="rate lead-rate ${look}"><span class="lead-stack under"><span class="lead-num">${stickerText(String(row.mmr), { split: true, key: `split-mmr:${rank}` })}</span>${stickerText("MMR", { cls: "pts", key: `split-mmr:${rank}:unit` })}</span></b>
      </div>`;
    })
    .join("");
  const [headline, sub] = !me
    ? [`Split ${n} is over!`, "Here's how the board finished."]
    : me.rank === 1
      ? [`You won Split ${n}!`, `Top of the board, out of ${statNumber(recap.players)}. Congratulations!`]
      : me.rank <= 3
        ? ["You made the podium!", `${ordinal(me.rank)} of ${statNumber(recap.players)} in Split ${n}. Congratulations!`]
        : [`Split ${n} is over!`, `You finished ${ordinal(me.rank)} of ${statNumber(recap.players)}.`];
  const yours = me
    ? `<section class="panel c-p1 split-you"><p class="split-you-title">${youStar()}Your split</p>
        <div class="stat-rate">${stickerText(String(me.mmr), { split: true, key: "split-my-mmr" })}${stickerText("MMR", { cls: "pts", key: "split-my-mmr-unit" })}</div>
        <p class="split-place"><b>${ordinal(me.rank)}</b> of ${statNumber(recap.players)} ${recap.players === 1 ? "player" : "players"}</p>
        <div class="stat-tiles split-tiles"><div><b>${tally(me)}</b><span>series</span></div><div><b>${tally(me.games)}</b><span>games</span></div></div></section>`
    : `<section class="panel c-fw split-you split-sat-out"><p>You didn't play Ranked in Split ${n}. Split ${next.number} is on now: finish a Ranked series and you're on the board.</p></section>`;
  // how long the new split has: in weeks when it is whole ones, else days (tonight at the end)
  const days = Math.ceil((next.ends_at - Date.now() / 1000) / 86400),
    endsIn = days <= 1 ? "tonight" : days === 7 ? "in a week" : days % 7 === 0 ? `in ${days / 7} weeks` : `in ${days} days`;
  openSplitRecap = preview ? null : n;
  openSheet(`<section class="sheet c-fw split-sheet" role="dialog" aria-modal="true" aria-labelledby="split-sheet-title">
    <div class="sheet-head claim-head"><h2 id="split-sheet-title">${headline}</h2></div>
    <p class="claim-sub">${sub}</p>
    <h3 class="split-h3">Top of Split ${n}</h3>
    <div class="list leader-list split-top">${podium}</div>
    ${yours}
    <p class="hint dark split-next">Split ${next.number} has begun · ends ${endsIn}</p>
    <button type="button" class="btn c-p3 claim-btn" data-sheet-close>${tilted("figure.golf", 28)}<span>${padTag("y")}On to Split ${next.number}!</span></button>
  </section>`);
  if (me && me.rank <= 3) haptic("win");
  splitFireworks();
}
/**
 * Fireworks over the recap, while it is up: a burst every second or two somewhere over
 * the screen, often two in different places, in the game's colors. Light on purpose:
 * small sparks that fall and fade, never more than a few bursts at once. The canvas is part
 * of the sheet's markup, so it goes when the sheet is put away; none with motion reduced.
 */
function splitFireworks() {
  if (typeof requestAnimationFrame !== "function" || (typeof reducedMotion !== "undefined" && reducedMotion.matches)) return;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return;
  canvas.className = "fireworks";
  canvas.setAttribute("aria-hidden", "true");
  sheetRoot.append(canvas);
  const theme = getComputedStyle(document.documentElement);
  const palette = ["--p1", "--p2", "--p3", "--p4", "--fw"].map((name) => theme.getPropertyValue(name).trim()).filter(Boolean);
  const bursts = [];
  let nextAt = performance.now() + 500,
    dpr = 1;
  const fit = () => {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(innerWidth * dpr),
      h = Math.round(innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
  };
  const burst = (now) => {
    // somewhere across the upper part of the screen: over the shade, and the head of the sheet
    const x = innerWidth * (0.15 + Math.random() * 0.7),
      y = innerHeight * (0.08 + Math.random() * 0.5),
      size = 1.9 * Math.min(1.3, Math.max(0.7, Math.min(innerWidth, innerHeight) / 520)),
      color = palette[Math.floor(Math.random() * palette.length)] || "#fff",
      count = 22 + Math.floor(Math.random() * 12),
      sparks = [];
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.3,
        speed = (70 + Math.random() * 110) * size;
      sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, r: (1.6 + Math.random() * 1.6) * size });
    }
    bursts.push({ x, y, size, born: now, last: now, life: 1300 + Math.random() * 400, color, sparks });
  };
  const frame = (now) => {
    if (!canvas.isConnected || sheetRoot.hidden) return;
    requestAnimationFrame(frame);
    if (document.hidden) return void (nextAt = now + 800);
    fit();
    if (now >= nextAt) {
      burst(now);
      // now and then a second one, a beat later, somewhere else
      if (Math.random() < 0.55) setTimeout(() => canvas.isConnected && burst(performance.now()), 250 + Math.random() * 350);
      nextAt = now + 1100 + Math.random() * 1100;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i],
        age = now - b.born,
        t = age / b.life;
      if (t >= 1) {
        bursts.splice(i, 1);
        continue;
      }
      const dt = Math.min(now - b.last, 50) / 1000,
        drag = Math.exp(-2.2 * dt);
      b.last = now;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 1 - t * t; // bright, then gone
      for (const s of b.sparks) {
        s.vy += 170 * b.size * dt; // they fall
        s.vx *= drag;
        s.vy *= drag;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * (1 - t * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      // a flash at the heart of a burst that has just gone off
      if (age < 140) {
        ctx.globalAlpha = (1 - age / 140) * 0.7;
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(b.x, b.y, (4 + age / 10) * b.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  };
  requestAnimationFrame(frame);
}
/** Debug servers: the recap as it would look if the split under way ended this moment. */
async function previewSplitRecap() {
  try {
    const { recap } = await api("/api/split/recap?preview=1");
    if (!recap) return toast("Nobody has finished a Ranked series this split.");
    splitRecapSheet(recap, true);
  } catch (error) {
    toast(error.message);
  }
}
function patchChip() {
  const seen = seenPatch();
  // a first visit has nothing to compare with: it starts from this patch
  if (!seen) {
    markPatchSeen();
    return "";
  }
  if (!session?.patch || seen === session.patch) return "";
  return `<button type="button" class="chip patch-chip c-p4" data-nav="patches">${icon("newspaper.fill", 20, { idle: false })}<span>Updated to ${e(session.patch.replace(/\.0$/, ""))}: see what's new</span>${glyph("chevron.right", 12)}</button>`;
}
/** Back to the home screen (on `tab`; Play unless told), leaving any table or game being watched. */
function home(tab = "play") {
  leaveAfterSignIn = null;
  stopWatching();
  setDebugTool(null);
  clearEmotes();
  emoteTable = "";
  state = null;
  closeSocket();
  homePage(tab);
}
/** One setting's row: its name, and its value in a pill that lights up when on. */
// (`size`: a wide symbol, as the challenge's two flags, drawn smaller so its label lines up with the rest)
const prefRow = (key, symbol, label, value, on, lit = on, disabled = false, size = 26) =>
  `<button type="button" class="btn c-fw pref" role="switch" aria-checked="${on}" data-pref="${key}"${disabled ? " disabled" : ""}>${tilted(symbol, size)}<span class="grow">${label}</span><b class="pref-value${lit ? " on" : ""}">${value}</b></button>`;
const onOff = (on) => (on ? "On" : "Off");
/** On/off and choice rows for the settings kept on this device (and, in Settings, whether offline play is ready). */
function prefsHtml({ offline = false } = {}) {
  const row = prefRow;
  const theme = THEMES.find(([key]) => key === prefs.theme) || THEMES[0];
  const rows = [
    // (not a switch: it opens the themes' own sheet)
    `<button type="button" class="btn c-fw pref" data-theme-settings>${tilted("paintpalette.fill", 26)}<span class="grow">Theme</span><b class="pref-value on">${e(theme[1])}</b></button>`,
    row("contrastCards", "suit.diamond.fill", "High contrast cards", onOff(prefs.contrastCards), !!prefs.contrastCards),
    row("autoQueue", "sparkles", "Join Ranked on open", onOff(prefs.autoQueue), prefs.autoQueue),
    // (a match found in a queue is accepted for you while you are in the menus)
    row("autoAccept", "checkmark.seal.fill", "Auto-accept matches", onOff(prefs.autoAccept), prefs.autoAccept),
    row("confirm", "checkmark.circle.fill", "Confirm moves", onOff(prefs.confirm), prefs.confirm),
    // stored as hideTips (so existing choices carry over), shown the positive way round
    row("hideTips", "text.bubble.fill", "Show tooltips", onOff(!prefs.hideTips), !prefs.hideTips),
    row("showOdds", "dice.fill", "Show win chances", onOff(prefs.showOdds), prefs.showOdds),
    // (the stickers stop drifting, and screens change without sliding)
    row("reduceMotion", "tortoise.fill", "Reduce motion", onOff(prefs.reduceMotion), !!prefs.reduceMotion),
  ];
  if (hapticsAvailable)
    rows.push(row("haptics", "hand.tap.fill", "Haptics", onOff(prefs.haptics), prefs.haptics));
  // controller settings show on anything that is not a bare touchscreen
  if (PAD.connected || !touchDevice)
    rows.push(
      row("padDrag", "gamecontroller.fill", "Controller: trigger drag", prefs.padDrag === "toggle" ? "Toggle" : "Hold", prefs.padDrag === "toggle", true),
    );
  // (not a setting: a status, lit once what offline play takes is kept here; not in a table's menu)
  if (offline && typeof offlineStatusHtml === "function") rows.push(offlineStatusHtml());
  return `<h3>Preferences</h3><div class="menu-list" data-prefs>${rows.join("")}</div>`;
}
/* ---------- turn and queue notifications ----------
   The Notifications page has one switch for them all and one for each kind;
   a kind is sent only while both its switch and the main one are on.
   With turn notifications on, the server pushes a "your turn" notification
   (which also buzzes phones that allow it) whenever your turn comes while Golf
   is in the background. With Ranked queue notifications on, it pushes one when
   someone joins the Ranked queue while you are away (at most every ten
   minutes), and an open page shows a toast instead; the casual queues' (Quick
   Play, the limited-time modes, Puzzle Rush) have a switch of their own, and work the same. Both share this
   browser's one push subscription, which tells the server which of the two it wants. */
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
function pushKeyBytes(key) {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "="));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}
/** Subscribe this browser to notifications (asking permission first, when `ask`). */
async function subscribeAlerts(ask, wanted = alertsWanted(prefs)) {
  if (!pushSupported()) throw new Error("This browser can't show notifications. On iPhone, add Golf to your Home Screen first.");
  const permission = ask ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") throw new Error("Notifications are blocked for Golf. Allow them in your browser's settings.");
  const registration = await navigator.serviceWorker.register(appPath("/sw.js"));
  await navigator.serviceWorker.ready;
  const { key } = await api("/api/push/key");
  const subscription =
    (await registration.pushManager.getSubscription()) ||
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKeyBytes(key) }));
  await api("/api/push/subscribe", "POST", {
    subscription: subscription.toJSON(),
    turn: !!wanted.turn,
    queue: !!wanted.queue,
    casual: !!wanted.casual,
    records: !!wanted.records,
    invites: !!wanted.invites,
    challenges: !!wanted.challenges,
    drops: !!wanted.drops,
  });
}
/** No more notifications to this device: the server forgets it (by its push address too, so no
 *  entry left from an earlier sign-in here goes on being sent to), and the browser drops it. */
async function dropAlerts() {
  const registration = pushSupported() ? await navigator.serviceWorker.getRegistration(appPath("/sw.js")) : null;
  const subscription = await registration?.pushManager.getSubscription();
  await api("/api/push/unsubscribe", "POST", { endpoint: subscription?.endpoint || null });
  await subscription?.unsubscribe();
}
/**
 * On a phone, your turn also shows a short notification while Golf is open, so
 * the phone buzzes with its own alert (the only buzz some phones allow a web
 * page). Away from Golf, the server's push does the same.
 */
async function buzzTurnNotification() {
  if (!alertsWanted(prefs).turn || !touchDevice || !pushSupported() || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker.getRegistration(appPath("/sw.js"));
    if (!registration) return;
    await registration.showNotification("Your turn in Golf", {
      body: state?.name ? `${state.name}: it's your move.` : "It's your move.",
      tag: "golf-turn",
      renotify: true,
      vibrate: [90, 70, 90],
      icon: appPath("/static/assets/icon.png"),
      data: { url: location.href },
    });
    // it has done its job once it buzzed: don't leave it lying in the tray
    setTimeout(async () => {
      for (const note of await registration.getNotifications({ tag: "golf-turn" })) note.close();
    }, 4000);
  } catch {}
}
/* ---------- what is new in Settings, and notifications not yet read ----------
   Something new is marked at each step of the way to it: on the Settings gear (a red dot, with
   no number), on the Notifications button in Settings, and on that page's Preferences or
   History. A setting added lately is new until Preferences has been opened: there it has a NEW
   pill for five seconds (what has been seen is kept on this device). A notification is unread
   until History has been opened (the server keeps that, for an account on every device): the
   button and History count them, the rows are marked, and the home screen has a chip for them. */
const NEW_SETTINGS = { notifications: ["casualAlerts", "dropAlerts", "challengeAlerts"] };
const NEW_PILL_MS = 5000;
const settingsSeen = (() => {
  try {
    return new Set(JSON.parse(localStorage.getItem("golf-settings-seen") || "[]"));
  } catch {
    return new Set();
  }
})();
let freshSettings = new Set(); // the ones whose NEW pill is up now (their page just opened)
let notesUnread = 0; // notifications in History not yet read (presence says how many)
let notesList = null; // History as last fetched: {items, unread}
let notesMoves = 0; // History read here: an update asked for before then is out of date
/** The new settings not yet seen: on page `where`, or anywhere. */
const unseenSettings = (where) => (where ? NEW_SETTINGS[where] || [] : Object.values(NEW_SETTINGS).flat()).filter((key) => !settingsSeen.has(key));
/** What a badge on the way shows: {count} (unread notifications) or {dot} (something new, no number). */
function newBadgeState(spot) {
  const settings = unseenSettings(spot === "gear" ? undefined : "notifications").length;
  if (spot === "gear") return { dot: settings + notesUnread > 0 };
  if (spot === "notifications") return notesUnread ? { count: notesUnread } : { dot: settings > 0 };
  if (spot === "prefs") return { dot: settings > 0 };
  return { count: notesUnread }; // (History)
}
const newBadgeLabel = ({ count }) => (count ? `${count} unread ${count === 1 ? "notification" : "notifications"}` : "Something new");
function newBadgeHtml(spot) {
  const state = newBadgeState(spot);
  const shown = state.count || (state.dot ? 1 : 0);
  return `<span class="badge c-p2${state.count ? "" : " new-dot"}" data-new-badge="${spot}" aria-label="${newBadgeLabel(state)}"${shown ? "" : " hidden"}>${state.count || ""}</span>`;
}
function renderNewBadges() {
  document.querySelectorAll("[data-new-badge]").forEach((badge, i) => {
    const state = newBadgeState(badge.dataset.newBadge);
    badge.classList.toggle("new-dot", !state.count);
    showBadge(badge, state.count || (state.dot ? 1 : 0), `new-badge:${badge.dataset.newBadge}:${i}`);
    badge.setAttribute("aria-label", newBadgeLabel(state));
  });
}
/** A row, with its NEW pill while that is up: beside the row, not in it, so a switch greyed out
 *  (notifications off) leaves the pill bright. */
const withNewPill = (key, row) =>
  freshSettings.has(key) ? `<div class="pref-slot">${row}<span class="flag-new pref-new c-s4" data-new-pill="${key}" aria-hidden="true">NEW</span></div>` : row;
/** Page `where` is open: its new settings are seen (the dots go), and show NEW for five seconds. */
function seeNewSettings(where) {
  const keys = unseenSettings(where);
  if (!keys.length) return;
  for (const key of keys) settingsSeen.add(key), freshSettings.add(key);
  try {
    localStorage.setItem("golf-settings-seen", JSON.stringify([...settingsSeen]));
  } catch {}
  renderNewBadges();
  setTimeout(() => {
    for (const key of keys) freshSettings.delete(key);
    for (const pill of document.querySelectorAll("[data-new-pill]")) {
      if (!keys.includes(pill.dataset.newPill)) continue;
      const gone = () => pill.remove();
      if (!pill.animate || reducedMotion.matches) gone();
      else pill.animate([{ scale: "1", opacity: 1 }, { scale: "0.4", opacity: 0 }], { duration: 260, easing: "ease-in", fill: "forwards" }).finished.then(gone, gone);
    }
  }, NEW_PILL_MS);
}
/** The count of unread notifications, as a presence update has it (`asked`: notesMoves when it was asked). */
function notesTold(unread, asked) {
  if (asked !== notesMoves || unread === notesUnread) return;
  notesUnread = unread;
  renderNewBadges();
  // (History open: what has come is fetched, shown and read; otherwise the home screen's chip says how many)
  if (page === "notifications" && notesView === "history") readNotes();
  else renderNotesCard();
}
async function loadNotes() {
  try {
    notesList = await api("/api/notifications");
  } catch {
    return;
  }
  renderNotesCard();
}
/** History is open: fetch it, show it, and mark it all read (the rows read just now stay marked as they were). */
async function readNotes() {
  await loadNotes();
  const shown = document.querySelector("[data-notes-shown='history']");
  if (shown) shown.innerHTML = notesHistoryHtml();
  if (!notesList?.unread) return;
  notesMoves++;
  try {
    await api("/api/notifications/read", "POST");
  } catch {
    return;
  }
  notesUnread = 0;
  renderNewBadges();
  renderNotesCard();
}
// each kind of notification History keeps: its symbol and color (and size: the challenge's two flags are wide)
const NOTE_KINDS = {
  records: ["trophy.fill", "c-p3"],
  invites: ["person.fill.badge.plus", "c-p1"],
  challenges: ["flag.2.crossed.fill", "c-p4", 16],
  drops: ["calendar", "c-s5"],
};
function noteRowHtml(item, i) {
  const [symbol, color, size = 24] = NOTE_KINDS[item.kind] || ["bell.fill", "c-fw"];
  return `<div class="note-row${item.unread ? " unread" : ""}" style="--i:${Math.min(i, 6)}"><span class="note-ico ${color}">${tilted(symbol, size, { key: `note:${item.id}` })}</span><span class="note-text"><b>${e(item.title)}</b>${item.body ? `<span>${e(item.body)}</span>` : ""}</span><time class="note-when" datetime="${new Date(item.at * 1000).toISOString()}">${e(agoShort(item.at))}</time></div>`;
}
function notesHistoryHtml() {
  if (!notesList) return boxed("c-fw", "History", `<div class="loading">${offlineNote("Loading…")}</div>`, "notes-box");
  const rows = notesList.items.map((item, i) => `${i ? `<hr class="mh-rule">` : ""}${noteRowHtml(item, i)}`).join("");
  // (with notifications off, nothing was sent to a device: they are all here)
  const off = prefs.alerts ? "" : `<p class="hint dark notes-off">Notifications are off, so these weren't sent to your device. They're all kept here.</p>`;
  return `${off}${boxed("c-fw", "History", rows || `<p class="friends-empty">Nothing yet. Records you win or lose, friends' invites and challenges, and new splits and modes show up here.</p>`, "notes-box")}`;
}
/** The home screen's chip while there are notifications not yet read, as the patch notes' is: how many, and a way to History. */
function notesCardHtml() {
  if (!notesUnread) return "";
  const words = `${notesUnread} new ${notesUnread === 1 ? "notification" : "notifications"}`;
  return `<button type="button" class="chip patch-chip notes-chip c-p2" data-notes-open>${icon("bell.fill", 20, { idle: false })}<span>${words}</span>${glyph("chevron.right", 12)}</button>`;
}
function renderNotesCard() {
  const holder = document.querySelector("[data-notes-card]");
  if (!holder) return;
  const html = notesCardHtml();
  if (holder.dataset.drawn === html) return;
  holder.dataset.drawn = html;
  holder.innerHTML = html;
}
/** Which notifications these switches send: a kind only while the main switch is on too. */
const ALERT_KINDS = { turnAlerts: "turn", queueAlerts: "queue", casualAlerts: "casual", recordAlerts: "records", inviteAlerts: "invites", challengeAlerts: "challenges", dropAlerts: "drops" };
const alertsWanted = (choice) =>
  Object.fromEntries(Object.entries(ALERT_KINDS).map(([pref, kind]) => [kind, !!(choice.alerts && choice[pref])]));
const anyAlertWanted = (choice) => Object.values(alertsWanted(choice)).some(Boolean);
/** Flip one notification switch; the subscription goes once nothing is wanted. */
async function toggleAlerts(key) {
  const names = ["alerts", ...Object.keys(ALERT_KINDS)];
  const next = Object.fromEntries(names.map((name) => [name, prefs[name]]));
  next[key] = !next[key];
  // turning everything on with every kind off means all of them
  if (key === "alerts" && next.alerts && !Object.keys(ALERT_KINDS).some((name) => next[name]))
    for (const name of Object.keys(ALERT_KINDS)) next[name] = true;
  const wanted = alertsWanted(next);
  try {
    if (anyAlertWanted(next)) await subscribeAlerts(!!next[key], wanted);
    else await dropAlerts();
    for (const name of names) setPref(name, next[name]);
    if (key === "alerts" && next.alerts) toast("Notifications are on.");
  } catch (error) {
    setPref("alerts", false);
    toast(error.message);
  }
  const holder = document.querySelector("[data-alerts]");
  if (holder) holder.outerHTML = alertsHtml();
}
function alertsHtml() {
  const off = !prefs.alerts;
  return `<div class="menu-list" data-alerts>
    ${prefRow("alerts", "bell.fill", "Notifications", onOff(prefs.alerts), !!prefs.alerts)}
    ${prefRow("turnAlerts", "hand.tap.fill", "Your turn", onOff(prefs.turnAlerts), !!prefs.turnAlerts && !off, undefined, off)}
    ${prefRow("queueAlerts", "sparkles", "Someone joins Ranked", onOff(prefs.queueAlerts), !!prefs.queueAlerts && !off, undefined, off)}
    ${withNewPill("casualAlerts", prefRow("casualAlerts", "bolt.fill", "Someone joins Quick Play or an LTM", onOff(prefs.casualAlerts), !!prefs.casualAlerts && !off, undefined, off))}
    ${prefRow("inviteAlerts", "person.fill.badge.plus", "Friend invites", onOff(prefs.inviteAlerts), !!prefs.inviteAlerts && !off, undefined, off)}
    ${withNewPill("challengeAlerts", prefRow("challengeAlerts", "flag.2.crossed.fill", "A friend challenges you", onOff(prefs.challengeAlerts), !!prefs.challengeAlerts && !off, undefined, off, 18))}
    ${prefRow("recordAlerts", "trophy.fill", "Records won or lost", onOff(prefs.recordAlerts), !!prefs.recordAlerts && !off, undefined, off)}
    ${withNewPill("dropAlerts", prefRow("dropAlerts", "calendar", "New splits & limited-time modes", onOff(prefs.dropAlerts), !!prefs.dropAlerts && !off, undefined, off))}
  </div>`;
}
/** Golf opened from the Home Screen (as a web app) rather than in a browser tab. */
const homeScreenApp = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
/** An iPhone's three steps to put Golf on the Home Screen, each with its picture. */
function homeScreenSteps(after = "") {
  const step = (n, text, image, alt) =>
    `<li class="guide-step"><p><b>${n}.</b> ${text}</p><img class="guide-shot" src="static/assets/${image}" alt="${alt}" loading="lazy" width="540"></li>`;
  return `<ol class="guide">
        ${step(1, "In Safari, tap the <b>•••</b> button beside the address bar, then <b>Share</b>.", "home-screen-1.png", "Safari's menu, with Share near the top")}
        ${step(2, "Tap <b>Add to Home Screen</b>. If you don't see it, tap <b>View More</b> first.", "home-screen-2.png", "The share sheet, with Add to Home Screen at the bottom of its list")}
        ${step(3, `Leave <b>Open as Web App</b> on and tap <b>Add</b>.${after ? ` ${after}` : ""}`, "home-screen-3.png", "Add to Home Screen, with Open as Web App switched on and the Add button")}
      </ol>`;
}
/* ---------- Add Golf to the Home Screen (the Notifications page, "On Android") ----------
   Where the browser lets a page ask (Chrome and its kin, on Android and on a computer), the
   button brings up the browser's own "Install" prompt: one tap, then its confirmation. An
   iPhone gives a page no way to ask, or to open Safari's menu for it: it has the three
   steps, with their pictures, and no button. */
let installPrompt = null; // the browser's offer to install Golf, kept for the button
if (typeof addEventListener === "function") {
  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault(); // (no banner of the browser's own: the button asks)
    installPrompt = event;
  });
  addEventListener("appinstalled", () => (installPrompt = null));
}
async function addToHomeScreen() {
  if (homeScreenApp()) return toast("Golf is already open from your Home Screen.");
  if (installPrompt) {
    const ask = installPrompt;
    installPrompt = null; // (it can be asked the once)
    closeSheet();
    try {
      ask.prompt();
      if ((await ask.userChoice)?.outcome === "accepted") toast("Golf is on your Home Screen.");
    } catch {}
    return;
  }
  // (the browser has made no offer: not one that installs websites, or Golf is installed already)
  toast("Open your browser's menu and choose Install Golf or Add to Home Screen.");
}
/* The Notifications page: Preferences (the switches, and how to let Golf send them) and History
   (what has been kept for the player), picked on a strip at the top as You's views are. It opens
   on History while there is something unread there. */
const NOTE_VIEWS = [
  { key: "prefs", label: "Preferences", symbol: "gear" },
  { key: "history", label: "History", symbol: "clock.arrow.circlepath" },
];
let notesView = "prefs";
function notesTabsHtml() {
  const at = Math.max(0, NOTE_VIEWS.findIndex((view) => view.key === notesView));
  return `<nav class="aces-tabs top-tabs you-tabs notes-tabs c-fw" aria-label="Notifications" style="--at:${at}"><span class="aces-pointer c-p2" aria-hidden="true">${icon("chevron.up", 15, { idle: false, sw: 4.2 })}</span>${NOTE_VIEWS.map((view, i) => `<button type="button" class="aces-tab${view.key === notesView ? " on c-p2" : ""}" data-notes-view="${view.key}" aria-pressed="${view.key === notesView}">${tilted(view.symbol, 26, { key: `notes:${view.key}`, tilt: [-6, 6][i] })}<span>${view.label}</span>${newBadgeHtml(view.key)}</button>`).join("")}</nav>`;
}
function notesPrefsHtml() {
  const guide = homeScreenApp()
    ? `<section class="panel c-fw"><h2>${tilted("checkmark.circle.fill", 26)} On your Home Screen</h2><p>Golf is open from your Home Screen, so its notifications can reach you.</p></section>`
    : `<section class="panel c-p3"><h2>${tilted("house.fill", 26)} On iPhone</h2>
      <p>An iPhone only lets Golf send notifications once Golf is on your Home Screen. It takes a moment:</p>
      ${homeScreenSteps("Then open Golf from your Home Screen and turn notifications on here.")}</section>`;
  // (anywhere but an iPhone, where a page cannot ask: one tap, and the browser's own prompt)
  const android = homeScreenApp() || (safariEngine && touchDevice)
    ? ""
    : `<section class="panel c-p1"><h2>${tilted("house.fill", 26)} On Android</h2>
      <p>Put Golf on your Home Screen in one tap: it opens like an app, and its notifications reach you there.</p>
      <button type="button" class="btn small c-p1 panel-action" data-home-screen>${tilted("plus.circle.fill", 22)}<span>Add to Home Screen</span></button></section>`;
  return `${alertsHtml()}${android}${guide}`;
}
/** The view's own parts: Preferences sees what is new there first (its pills are drawn with it). */
function notesViewHtml() {
  if (notesView === "history") return notesHistoryHtml();
  seeNewSettings("notifications");
  return notesPrefsHtml();
}
function notificationsPage(view = null) {
  document.title = "Notifications · Golf";
  history.replaceState({}, "", appPath("/notifications"));
  notesView = view || (notesUnread ? "history" : "prefs");
  show(
    "notifications",
    `<div class="page scroll">${subHeader("Notifications")}<div class="stack wide">
      ${notesTabsHtml()}
      <div class="notes-view" data-notes-shown="${notesView}">${notesViewHtml()}</div>
    </div></div>`,
  );
  if (notesView === "history") readNotes();
}
/** Show the Notifications page's `view`: the arrow slides across to it, and it is drawn below. */
function setNotesView(view) {
  if (view === notesView) return;
  notesView = view;
  const strip = document.querySelector(".notes-tabs"),
    pointer = strip?.querySelector(".aces-pointer");
  if (pointer) {
    const was = pointer.getBoundingClientRect().left;
    strip.style.setProperty("--at", Math.max(0, NOTE_VIEWS.findIndex((item) => item.key === view)));
    const dx = was - pointer.getBoundingClientRect().left;
    pointer.slide?.cancel();
    if (Math.abs(dx) > 0.5 && pointer.animate && !reducedMotion.matches)
      pointer.slide = pointer.animate([{ translate: `${dx}px 0` }, { translate: "0 0" }], { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }
  strip?.querySelectorAll("[data-notes-view]").forEach((button) => {
    const on = button.dataset.notesView === view;
    button.classList.toggle("on", on);
    button.classList.toggle("c-p2", on);
    button.setAttribute("aria-pressed", String(on));
  });
  const shown = document.querySelector("[data-notes-shown]");
  if (!shown) return;
  shown.dataset.notesShown = view;
  shown.innerHTML = notesViewHtml();
  shown.animate?.([{ opacity: 0, translate: "0 0.8rem" }, { opacity: 1, translate: "0 0" }], { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  if (view === "history") readNotes();
}
function togglePref(key) {
  if (key === "alerts" || key in ALERT_KINDS) return toggleAlerts(key);
  if (key === "padDrag") setPref(key, prefs.padDrag === "toggle" ? "hold" : "toggle");
  else setPref(key, !prefs[key]);
  if (key === "confirm" && !prefs.confirm) cancelStaged();
  const holder = sheetRoot.querySelector("[data-prefs]");
  if (holder) holder.outerHTML = prefsHtml({ offline: !!holder.querySelector("[data-offline-status]") }).replace(/^<h3>.*?<\/h3>/, "");
  const help = sheetRoot.querySelector("[data-pad-help]");
  if (help) help.outerHTML = padHelpHtml();
  if (state?.game && page === "room") renderBoard();
}
/** How to play: the rules' page, or at a puzzle's table how that kind of puzzle works. */
function howToPlayButton(puzzle = false, color = "c-p1") {
  return puzzle
    ? `<button type="button" class="btn ${color}" data-puzzle-help>${tilted("puzzlepiece.fill", 26)} ${puzzle === "move" ? "How puzzles work" : "How to play the daily puzzle"}</button>`
    : `<button type="button" class="btn ${color}" data-nav="rules">${tilted("list.bullet.clipboard.fill", 26)} How to play</button>`;
}
/**
 * What Settings offers: the pages, the preferences, the controller's buttons and the note
 * at the end. A table's menu (see gameMenuSheet) has its own actions and How to play above
 * the preferences and none of the other pages (pages: false): they are a tap away from the
 * home screen, and only crowd a menu opened in the middle of a game.
 */
function settingsBodyHtml({ resume = true, pages = true } = {}) {
  return `${pages ? `<div class="menu-list">
      ${resume && session.room_id && page !== "room" ? `<button type="button" class="btn c-p1" data-nav="resume">${tilted("play.fill", 26)} Resume your table</button>` : ""}
      ${howToPlayButton()}
      <button type="button" class="btn c-p3" data-nav="history">${tilted("clock.arrow.circlepath", 26)} Match history</button>
      <button type="button" class="btn c-p2" data-nav="notifications">${tilted("bell.fill", 26)} Notifications${newBadgeHtml("notifications")}</button>
      <button type="button" class="btn c-p4" data-nav="patches">${tilted("newspaper.fill", 26)} Patch notes</button>
      <a class="btn c-fw" href="privacy">${tilted("lock.fill", 26)} Privacy</a>
    </div>` : ""}
    ${prefsHtml({ offline: pages })}
    ${padHelpHtml()}
    <p class="hint dark sheet-note">This website has been programmed by Claude Fable 5.2. Front-end design was handmade in <a href="https://www.figma.com/design/OtrBljPuG5YggsJYThYGpq/Golf?node-id=114-91&amp;t=EDkY7LXjEWflPbP6-0" target="_blank" rel="noopener">Figma${textSymbol("arrow.up.right", "out-arrow")}</a> by Spencer.</p>`;
}
/** The "Today's puzzle" card: today's theme, its face-up cards and its rules. */
function todaysPuzzleHtml(theme = {}, { card = true } = {}) {
  const body = (text) => `<p>${text}</p>`;
  const rules = (theme.rules || []).map((key) => catalog.find((rule) => rule.key === key)).filter(Boolean);
  const text = `${body(`<b>${e(theme.name || "Daily Puzzle")}</b>${theme.blurb ? `: ${e(theme.blurb)}` : ""}.`)}${body(`${theme.face_up ?? 2} of your cards start face up. Everyone plays the same deal, and a new one comes at midnight.`)}${card ? "" : body("Turning your last card face up ends the hand at once, however many moves are left.")}${rules.length ? `${body("Rules in play:")}<ul class="rules-in-play">${rules.map((rule) => `<li><b>${e(rule.name)}</b></li>`).join("")}</ul>` : body("No optional rules: base scoring only.")}`;
  // (or, for the sheet before it: a card as the limited-time modes' sheets have, in blue with the
  // puzzle's own piece, and what is different at a puzzle's table under it)
  if (!card)
    return `<section class="panel c-p1 puzzle-intro-text"><h2>${tilted("puzzlepiece.fill", 26)} Today's puzzle</h2>${text}<p class="puzzle-intro-note">Previewing point values before confirming moves is disabled... do the math and figure out the best move!</p></section>`;
  return card ? `<section class="panel c-p2"><h2>${tilted("calendar", 26)} Today's puzzle</h2>${text}</section>` : `<div class="puzzle-intro-text">${text}</div>`;
}
/** How rule puzzles are played and marked, and the rule this one is about: from its own table. */
function rulePuzzleHelpSheet() {
  if (typeof markPuzzleHelpSeen === "function") markPuzzleHelpSeen();
  const body = (text) => `<p>${text}</p>`;
  const rule = catalog.find((item) => item.key === state?.puzzle?.rule);
  openSheet(`<section class="sheet c-p4" role="dialog" aria-modal="true" aria-label="How puzzles work">
    <div class="sheet-head"><h2>How puzzles work</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="stack">
    <section class="panel c-p1"><h2>${tilted("puzzlepiece.fill", 26)} The goal</h2>${body("Make <b>one move</b>; then every card is turned up and scored. Aim for the <b>lowest margin</b>: your points minus PuzzleBot's.")}${body("PuzzleBot doesn't move, but its hand counts.")}</section>
    <section class="panel c-p3"><h2>${tilted("hand.tap.fill", 26)} Your one move</h2>${body("Any move a turn allows: swap with the discard, flip first, or go fish. <b>No score preview</b>: work it out yourself.")}${body("<b>One rule</b> is in play. It may or may not be active in the best move's final hand.")}</section>
    <section class="panel c-p2"><h2>${tilted("checkmark.seal.fill", 26)} Scores</h2>${body("Moves are judged on their <b>average</b> margin over every card that could turn up, so luck doesn't count.")}${body("You're shown the <b>best three moves</b>: the best is Correct, 2nd or 3rd is Almost, anything else is Incorrect.")}${body("Puzzles get <b>harder</b> as you level up:")}${difficultyTable()}${body("Your <b>best move score</b> is how often you made the best move; your <b>top 3 move score</b> is how often your move was one of the best three. Both are kept for all time and for the last 7 days.")}</section>
    ${rule ? `<section class="panel c-fw"><h2>This puzzle's rule</h2>${ruleHelpCard(rule)}</section>` : ""}
    </div>
  </section>`);
}
/** What each difficulty of rule puzzle earns: the best move, the 2nd best and the 3rd (rule_puzzles.DIFFICULTY_POINTS). */
const DIFFICULTY_PAYS = { easy: [3, 1, 1], medium: [3, 1, 1], hard: [4, 2, 1], expert: [5, 2, 1], impossible: [10, 3, 1] };
function difficultyTable() {
  const rows = Object.entries(DIFFICULTY_PAYS)
    .map(([name, [best, second, third]]) => `<div><span>${difficultyPill(name)}</span><b>${best}·${second}·${third}</b></div>`)
    .join("");
  return `<div class="tally pz-pays"><div class="pz-pays-head"><span>Points for the</span><b>best·2nd·3rd</b></div>${rows}</div>`;
}
/** How the Daily Puzzle is played, and today's: from the puzzle's own table. */
function puzzleHelpSheet() {
  if (state?.puzzle?.kind === "move") return rulePuzzleHelpSheet();
  // (read: the first-puzzle tooltip goes)
  if (typeof markPuzzleHelpSeen === "function") markPuzzleHelpSeen();
  const info = state?.puzzle || {};
  const theme = info.theme || {};
  const body = (text) => `<p>${text}</p>`;
  const rules = (theme.rules || []).map((key) => catalog.find((rule) => rule.key === key)).filter(Boolean);
  const moves = theme.moves ?? 5;
  openSheet(`<section class="sheet c-p1" role="dialog" aria-modal="true" aria-label="How to play the daily puzzle">
    <div class="sheet-head"><h2>How to play the daily puzzle</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="stack">
    <section class="panel c-p1"><h2>${tilted("puzzlepiece.fill", 26)} The goal</h2>${body("One hand of Golf against <b>PuzzleBot</b>. Finish with the <b>lowest margin</b>: your points minus PuzzleBot's. A margin of -5 means you won by 5 points; lower is better.")}</section>
    <section class="panel c-p3"><h2>${tilted("hand.tap.fill", 26)} How it plays</h2>${body(`You go first, then take turns as in any game. Each of you has <b>${moves} moves</b>: the hand ends with PuzzleBot's last one (or when the go-fish pile runs out), and every card is turned up and scored.`)}${body("<b>Turn your last card face up and the hand ends right there</b>, however many moves are left: PuzzleBot gets no reply. (PuzzleBot turning up its own last card ends nothing.)")}${body("The deck is the same every attempt, and is never reshuffled, so what you learn about it carries over. Try as often as you like: only your best margin counts.")}${body("You <b>can't preview point values</b> before confirming a move: working out the score is part of the puzzle.")}</section>
    ${todaysPuzzleHtml(theme)}
    <section class="panel c-p4"><h2>${tilted("trophy.fill", 26)} Best Margins</h2>${body("Your best margin today goes on the Best Margins board on the home screen, beside everyone else's. Ties go to whoever got there first.")}</section>
    ${rules.length ? `<section class="panel c-fw"><h2>Today's rules</h2>${rules.map((rule) => ruleHelpCard(rule)).join("")}</section>` : ""}
    </div>
  </section>`);
}
function settingsSheet() {
  const offer = voidOfferButton();
  openSheet(`<section class="sheet c-fw" role="dialog" aria-modal="true" aria-label="Settings">
    <div class="sheet-head"><h2>Settings</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    ${offer ? `<div class="menu-list">${offer}</div>` : ""}
    ${settingsBodyHtml()}
    ${DEBUG ? `<p class="hint dark debug-label">Debug</p><div class="menu-list"><button type="button" class="btn c-p3" data-split-recap-demo>${tilted("trophy.fill", 26)} Preview the split recap</button><button type="button" class="btn c-p1" data-welcome-demo>${tilted("figure.golf", 26)} Show the welcome screen</button></div>` : ""}
  </section>`);
}
/* ---------- Settings > Theme: every theme, drawn in its own colors ----------
   Each theme's row carries that theme's color tokens (read from the
   stylesheet), so the row and the small preview in it show the theme as it
   looks: the table, a card, and the first four players' colors. */
const themeTokenCache = {};
/** A theme's color tokens as inline CSS: whatever wears them is drawn in that theme. */
function themeTokens(key) {
  if (key in themeTokenCache) return themeTokenCache[key];
  const tokens = new Map();
  try {
    // the tokens every theme starts from, then (over them, wherever they sit in the
    // stylesheet) the ones this theme changes
    const rules = [...(document.styleSheets || [])].flatMap((sheet) => [...(sheet.cssRules || [])]);
    const base = (selector) => selector === ":root";
    const themed = (selector) => selector.split(",").map((part) => part.trim()).some((part) => /^:root(\[data-theme="[\w-]+"\]|:is\([^)]*\))$/.test(part) && part.includes(`[data-theme="${key}"]`));
    for (const pick of [base, themed])
      for (const rule of rules)
        if (rule.style && pick(rule.selectorText || "")) for (const name of rule.style) if (name.startsWith("--")) tokens.set(name, rule.style.getPropertyValue(name).trim());
  } catch {} // (a stylesheet that can't be read: the rows keep the theme in use)
  tokens.delete("--u"); // the page's own scale
  return (themeTokenCache[key] = [...tokens].map(([name, value]) => `${name}:${value}`).join(";"));
}
function themeListHtml() {
  const chosen = (THEMES.find(([key]) => key === prefs.theme && flagUnlocked("theme", key)) || THEMES[0])[0];
  // (a theme a flag holds back is there, locked and unnamed, with the flag that unlocks it)
  const flagFor = (key) => (typeof FLAGS === "undefined" ? null : FLAGS.find((flag) => flag.theme === key));
  return `<div class="theme-list" role="radiogroup" aria-label="Theme" data-themes>${THEMES.map(([key, name]) => {
    const locked = !flagUnlocked("theme", key);
    const flag = locked ? flagFor(key) : null;
    // its colors as six swatches (the four players', the text on white, the table), then
    // its name on a pill of its own
    const swatches = ["p1", "p2", "p3", "p4", "text", "bg"].map((part) => `<i class="ts-${part}"></i>`).join("");
    return `<button type="button" class="theme-choice${locked ? " locked" : ""}" role="radio" aria-checked="${key === chosen}" ${locked ? `aria-disabled="true" aria-label="A locked theme: earn the flag ${e(flag?.name || "")}"` : `data-theme-pick="${key}"`} style="${e(themeTokens(key))}"><span class="theme-swatches" aria-hidden="true">${swatches}</span><span class="theme-name"><span class="grow">${locked ? `<small class="theme-flag">Earn &quot;${e(flag?.name || "")}&quot;</small>` : e(name)}</span>${key === chosen ? icon("checkmark.circle.fill", 30, { idle: false }) : locked ? icon("lock.fill", 30, { idle: false }) : ""}</span></button>`;
  }).join("")}</div>`;
}
function themeSheet() {
  openSheet(`<section class="sheet c-fw" role="dialog" aria-modal="true" aria-label="Theme">
    <div class="sheet-head"><h2>Theme</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    ${themeListHtml()}
  </section>`);
}
function pickTheme(key) {
  if (!THEMES.some(([name]) => name === key) || !flagUnlocked("theme", key)) return;
  setPref("theme", key);
  const holder = sheetRoot.querySelector?.("[data-themes]");
  if (holder) holder.outerHTML = themeListHtml();
  if (state?.game && page === "room") renderBoard();
}
/* ---------- Settings > Emotes: which emotes are on the bar ----------
   Each kind (faces, sayings) has its bar and the emotes left off it. A tap on
   one left off adds it to the end of the bar. On the bar, a tap chooses an
   emote: its x then takes it off, and a tap on another trades their places.
   An emote can also be dragged: along the bar, onto it or off it. Every emote
   slides to wherever a change leaves it. */
let emotePick = null; // [kind, id] of the emote chosen on the bar
/**
 * The emote editor (on the You tab): one Emote Bar box and one Unequipped box,
 * each a row of faces over a row of sayings.
 */
function emoteEditHtml() {
  const item = (kind, id, on) => {
    const picked = on && emotePick?.[0] === kind && emotePick[1] === id;
    const name = emoteNames[id];
    const label = on ? `${name}${picked ? ", chosen" : ""}` : `Add ${name} to your bar`;
    return `<span class="emote-item" data-emote-item="${kind}:${id}"><button type="button" class="emote-choice${kind === "words" ? " emote-word" : ""}" data-emote-pick="${kind}:${id}" ${on ? `aria-pressed="${picked}"` : ""} aria-label="${e(label)}">${kind === "words" ? e(name) : `<img src="${emoteSrc(id)}" alt="" draggable="false">`}</button>${picked ? `<button type="button" class="emote-remove" data-emote-drop="${kind}:${id}" aria-label="Take ${e(name)} off your bar">${icon("xmark.circle.fill", 26, { idle: false })}</button>` : ""}</span>`;
  };
  // (an emote a flag holds back shows once that flag is earned)
  const spareOf = (kind) => EMOTE_KINDS[kind][1].filter((id) => !emoteBar(kind).includes(id) && flagUnlocked("word", id));
  // (and, after them, each one a flag still holds back: as its flag shows it, out of focus
  // or unwritten, under a lock; it can't be picked or carried)
  const lockedOf = (kind) => EMOTE_KINDS[kind][1].filter((id) => !flagUnlocked("word", id));
  const flagFor = (id) => (typeof FLAGS === "undefined" ? null : FLAGS.find((flag) => (flag.emote || flag.word) === id));
  const locked = (kind, id) => {
    const flag = flagFor(id);
    const lock = icon("lock.fill", kind === "words" ? 18 : 20, { key: `emote-lock:${id}` });
    return `<span class="emote-item emote-locked"><span class="emote-choice${kind === "words" ? " emote-word" : ""}" role="img" aria-label="A locked ${kind === "faces" ? "face" : "saying"}${flag ? `: earn the ${e(flag.name)} flag` : ""}">${kind === "words" ? "" : `<img src="${emoteSrc(id)}" alt="" draggable="false">`}${lock}</span></span>`;
  };
  const row = (kind, onBar, none) => {
    const ids = onBar ? emoteBar(kind) : spareOf(kind);
    return `<div class="emote-choices${onBar ? " bar" : ""} ${kind}" data-kind="${kind}" role="group" aria-label="${kind === "faces" ? "Face" : "Text"} emotes ${onBar ? "on your bar" : "not on your bar"}"><span class="emote-none">${none}</span>${ids.map((id) => item(kind, id, onBar)).join("")}${onBar ? "" : lockedOf(kind).map((id) => locked(kind, id)).join("")}</div>`;
  };
  const unequipped = spareOf("faces").length + spareOf("words").length + lockedOf("faces").length + lockedOf("words").length;
  return `<div data-emote-edit class="emote-compact">
    <section class="emote-box on"><span class="box-label">Emote Bar</span>${row("faces", true, "No faces on your bar")}${row("words", true, "No sayings on your bar")}</section>
    <section class="emote-box off${unequipped ? "" : " empty"}"><span class="box-label">Unequipped Emotes</span>${row("faces", false, "")}${row("words", false, "")}${unequipped ? "" : `<p class="emote-all">Every emote is on your bar.</p>`}</section>
    <p class="hint dark emote-tip">Tap to add or swap, hold and drag to reorder.</p>
  </div>`;
}
/** Change the editor; every emote but the one `held` slides from where it was to where it is now. */
/** Where the emote editor is: the page (the You tab). */
const emoteScope = () => root;
function slideEmotes(change, held = null) {
  const items = () => [...(emoteScope().querySelectorAll?.("[data-emote-item]") || [])];
  const was = new Map(items().map((el) => [el.dataset.emoteItem, el.getBoundingClientRect()]));
  change();
  for (const el of items()) {
    const from = was.get(el.dataset.emoteItem);
    if (!from || el === held || !el.animate) continue;
    // (one still sliding starts again from where it has got to, measured against where it will rest)
    for (const running of el.getAnimations?.() || []) running.cancel();
    el.style.zIndex = "";
    const to = el.getBoundingClientRect();
    const dx = from.left - to.left,
      dy = from.top - to.top;
    if ((!dx && !dy) || reducedMotion.matches) continue;
    el.style.zIndex = 2; // over the ones it passes
    el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: 420, easing: "cubic-bezier(0.3, 0.75, 0.3, 1.12)" }).onfinish = () => (el.style.zIndex = "");
  }
}
/** Draw the editor again as the saved bars have it. */
function redrawEmoteEdit() {
  slideEmotes(() => {
    const holder = emoteScope().querySelector?.("[data-emote-edit]");
    if (holder) holder.outerHTML = emoteEditHtml();
  });
}
function saveEmoteBar(kind, bar) {
  emotePick = null;
  setPref(EMOTE_KINDS[kind][0], bar.join(","));
  if (state?.game && page === "room") renderBoard(); // the bar at the table follows
}
/** A tap on an emote in Settings > Emotes. */
function pickEmote(kind, id) {
  const bar = emoteBar(kind);
  const first = emotePick?.[0] === kind ? emotePick[1] : null;
  if (!bar.includes(id)) saveEmoteBar(kind, [...bar, id]); // one left off joins the end
  else if (first && first !== id) {
    // two on the bar take each other's place
    const a = bar.indexOf(first),
      b = bar.indexOf(id);
    [bar[a], bar[b]] = [bar[b], bar[a]];
    saveEmoteBar(kind, bar);
  } else emotePick = first === id ? null : [kind, id];
  redrawEmoteEdit();
}
/** The x on a chosen emote: it comes off the bar. */
function dropEmote(kind, id) {
  saveEmoteBar(kind, emoteBar(kind).filter((other) => other !== id));
  redrawEmoteEdit();
}
/* Dragging in Settings > Emotes. A mouse carries an emote once it has moved a
   little; a finger holds it for a moment first, so a swipe that starts on an
   emote still scrolls the sheet. Carried, the emote is put down in the page
   wherever it is over (the others slide out of its way), and the bar is saved
   as it stands when the emote is let go. */
let emoteDrag = null;
let emoteDragEnded = -Infinity; // when a carried emote was last let go: the click that follows is no tap
const emoteBoxes = (kind) => {
  const edit = emoteScope().querySelector?.("[data-emote-edit]");
  return [edit?.querySelector(`.emote-choices.bar[data-kind="${kind}"]`), edit?.querySelector(`.emote-choices:not(.bar)[data-kind="${kind}"]`)];
};
function liftEmote(drag) {
  const box = drag.el.getBoundingClientRect();
  drag.active = true;
  drag.grab = { x: drag.x - box.left, y: drag.y - box.top }; // where on the emote it is held
  drag.el.classList.add("dragging");
  haptic("snap");
}
/** Put the carried emote down in the page where the pointer is: true if that moved it. */
function placeEmote(drag, x, y) {
  const [bar, spare] = emoteBoxes(drag.kind);
  if (!bar || !spare) return false;
  const over = (box) => {
    const r = box.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  // (on the You tab the rows share a box each: anywhere in the box puts it in that kind's row)
  const zone = (row) => row.closest(".emote-box") || row;
  const box = over(zone(spare)) ? spare : over(zone(bar)) ? bar : drag.el.parentElement;
  const idOf = (el) => el.dataset.emoteItem.split(":")[1];
  const others = [...box.querySelectorAll("[data-emote-item]")].filter((el) => el !== drag.el);
  let before;
  if (box === spare) {
    // off the bar, emotes keep their usual order
    const all = EMOTE_KINDS[drag.kind][1];
    before = others.find((el) => all.indexOf(idOf(el)) > all.indexOf(drag.id));
  } else
    // on the bar: ahead of the first emote the pointer comes before, reading the rows in order
    before = others.find((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top || (y <= r.bottom && x < r.left + r.width / 2);
    });
  before ||= null;
  if (drag.el.parentElement === box && drag.el.nextElementSibling === before) return false;
  slideEmotes(() => box.insertBefore(drag.el, before), drag.el);
  return true;
}
function emoteDragEnd(event) {
  const drag = emoteDrag;
  if (!drag || (event && event.pointerId !== drag.pointer)) return;
  clearTimeout(drag.timer);
  emoteDrag = null;
  if (!drag.active) return; // a tap, or a swipe: nothing was carried
  drag.el.classList.remove("dragging");
  if (!drag.moved) return; // picked up and put straight back: the click that follows is a tap
  emoteDragEnded = performance.now();
  const [bar] = emoteBoxes(drag.kind);
  const order = bar ? [...bar.querySelectorAll("[data-emote-item]")].map((el) => el.dataset.emoteItem.split(":")[1]) : [];
  if (bar && event?.type !== "pointercancel" && order.join() !== emoteBar(drag.kind).join()) saveEmoteBar(drag.kind, order);
  redrawEmoteEdit(); // it settles from where it was let go (called off, everything goes back)
}
document.addEventListener("pointerdown", (event) => {
  const el = event.target.closest?.("[data-emote-item]");
  if (!el || emoteDrag || event.button > 0 || event.target.closest(".emote-remove") || !el.closest("[data-emote-edit]")) return;
  const [kind, id] = el.dataset.emoteItem.split(":");
  const drag = (emoteDrag = { kind, id, el, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, moved: false, quiet: 0 });
  if (event.pointerType === "touch") drag.timer = setTimeout(() => emoteDrag === drag && liftEmote(drag), 220);
});
document.addEventListener("pointermove", (event) => {
  const drag = emoteDrag;
  if (!drag || event.pointerId !== drag.pointer) return;
  const far = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
  if (!drag.active) {
    if (event.pointerType === "touch") {
      if (far > 8) emoteDragEnd(); // a swipe: the sheet's to scroll
      return;
    }
    if (far < 5) return;
    liftEmote(drag);
  }
  drag.moved = true;
  // (a beat between moves, so emotes still sliding aside are not measured mid-slide)
  const now = performance.now();
  if (now >= drag.quiet && placeEmote(drag, event.clientX, event.clientY)) drag.quiet = now + 140;
  // it stays under the pointer, wherever in the page it has been put
  drag.el.style.translate = "";
  const home = drag.el.getBoundingClientRect();
  drag.el.style.translate = `${event.clientX - drag.grab.x - home.left}px ${event.clientY - drag.grab.y - home.top}px`;
});
document.addEventListener("pointerup", emoteDragEnd);
document.addEventListener("pointercancel", emoteDragEnd);
// while an emote is carried, the finger moves it and not the sheet
document.addEventListener("touchmove", (event) => emoteDrag?.active && event.preventDefault(), { passive: false });
// (holding one must not open the browser's own menu for an image, or start its own drag)
for (const type of ["contextmenu", "dragstart"])
  document.addEventListener(type, (event) => event.target.closest?.("[data-emote-edit]") && event.preventDefault());
function voidOfferButton() {
  if (!state?.rated) return "";
  const disabled = state.status !== "playing" || state.void_offer || state.void_offered?.[state.viewer];
  return `<button type="button" class="btn c-p4" data-void-offer ${disabled ? "disabled" : ""}>${tilted("eject.fill", 26)} Void game &amp; end series early</button>`;
}
/* ---------- debug: change a Practice game by hand ----------
   Debug servers only. The tools change the table on the server, which then
   never records that game's result. */
const DEBUG = document.documentElement.dataset?.debug !== undefined;
let debugTool = null; // "flip" (god mode), "edit" (suit and value), "burn" or "lock", while one is on
const DEBUG_TOOLS = {
  flip: ["God mode", "Tap a card to flip it"],
  edit: ["Change a card", "Tap a card to pick its suit and value"],
  // (Burn a card's burn and Interlocking 10s' lock, on any card, whatever the rules in play)
  burn: ["Burn a card", "Tap a card or the discard to burn it"],
  lock: ["Lock a card", "Tap a card or the discard to lock it (again to unlock)"],
};
function debugMenuHtml() {
  if (!DEBUG || !state?.game || state.spectator) return "";
  // (the card tools only where the table may be changed: Practice, pass & play, the debug table)
  const tools = state.practice || state.local || state.debug_table;
  return `<p class="hint dark debug-label">Debug</p>
      ${tools ? `<button type="button" class="btn c-p2" data-debug-end>${tilted("flag.pattern.checkered", 26)} End game: flip all cards</button>
      <button type="button" class="btn c-p1" data-debug-tool="flip">${tilted("sparkles", 26)} God mode: flip any card</button>
      <button type="button" class="btn c-p4" data-debug-tool="edit">${tilted("pencil", 26)} Change a card's suit and value</button>
      <button type="button" class="btn c-s4" data-debug-tool="burn">${tilted("flame.fill", 26)} Burn a card</button>
      <button type="button" class="btn c-s6" data-debug-tool="lock">${tilted("lock.fill", 26)} Lock or unlock a card</button>` : ""}
      <button type="button" class="btn c-p4" data-flag-demo>${tilted("flag.2.crossed.fill", 26)} Demo flag notification</button>`;
}
async function debugEdit(body) {
  accept(await api(`/api/debug/practice/${state.id}`, "POST", body));
}
function setDebugTool(tool) {
  debugTool = tool;
  document.querySelector(".debug-bar")?.remove();
  if (!tool) return;
  document.body.insertAdjacentHTML(
    "beforeend",
    // made like the Quickplay queue pill: what's on, and a sticker to stop
    `<div class="debug-bar queue-pill"><span class="queue-info" role="status"><span class="queue-text"><b>${e(DEBUG_TOOLS[tool][0])}</b><small>${e(DEBUG_TOOLS[tool][1])}</small></span></span><button type="button" class="act side-act queue-leave" data-debug-done aria-label="Done"><span class="act-ico">${icon("checkmark.circle.fill", 24, { sw: 3.4 })}</span><span class="side-label">Done</span></button></div>`,
  );
}
/** The suit and value picker, made like the Beggars guess: suits, then rank stickers. */
function debugCardPicker(ref) {
  const card = state.game.players[ref[0]]?.[ref[1]]?.card;
  let suit = card?.suit || "S";
  const shade = document.createElement("div");
  shade.className = "modal-shade debug-shade";
  const draw = () => {
    shade.innerHTML = `<section class="modal panel c-p4" role="dialog" aria-modal="true" aria-label="Change a card"><button type="button" class="dialog-x" data-debug-pick="close" aria-label="Cancel">${icon("xmark.circle.fill", 26)}</button><h2>Change this card</h2><p>${card ? `Now ${e(card.label)} of ${SUIT_NAME[card.suit]}. ` : "Face down. "}Pick a suit, then a value.</p><div class="debug-suits">${["S", "H", "D", "C"]
      .map((key) => `<button type="button" class="debug-suit${key === suit ? " on" : ""}${"HD".includes(key) ? " red" : ""}" data-debug-suit="${key}" aria-pressed="${key === suit}" aria-label="${SUIT_NAME[key]}">${icon(SUIT_ICON[key], 34, { idle: false })}</button>`)
      .join("")}</div><div class="ranks">${Array.from({ length: 13 }, (_, i) => {
      const label = { 1: "A", 11: "J", 12: "Q", 13: "K" }[i + 1] || String(i + 1);
      return `<button type="button" class="rank-sticker" data-debug-rank="${i + 1}" aria-label="${label}">${stickerText(label, { key: `rank:${i}` })}</button>`;
    }).join("")}</div></section>`;
  };
  draw();
  shade.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (event.target === shade || button?.dataset.debugPick === "close") return shade.remove();
    if (button?.dataset.debugSuit) {
      suit = button.dataset.debugSuit;
      return draw();
    }
    if (button?.dataset.debugRank) {
      shade.remove();
      try {
        await debugEdit({ op: "set", ref, rank: Number(button.dataset.debugRank), suit });
      } catch (error) {
        toast(error.message);
      }
    }
  });
  document.body.append(shade);
}
// While a tool is on, a press on a hand's card is the tool's, not the game's.
document.addEventListener(
  "pointerdown",
  (event) => {
    if (!debugTool || page !== "room" || !state?.game) return;
    const slot = event.target.closest?.("[data-board] .slot");
    if (!slot) return;
    const ref = JSON.parse(slot.dataset.ref);
    // the piles stay as they are (but for the top discard, which can be burned or locked)
    const onDiscard = ref[0] === "discard" && ["burn", "lock"].includes(debugTool);
    if (!Number.isInteger(ref[0]) && !onDiscard) return;
    event.preventDefault();
    event.stopPropagation();
    if (debugTool === "edit") debugCardPicker(ref);
    else debugEdit({ op: debugTool, ref }).catch((error) => toast(error.message));
  },
  true,
);
/**
 * A spectator's cycle button turns the whole table: the next player's hand
 * comes to the bottom, and the one that was there goes up top.
 */
function watchNextSeat() {
  if (!state?.spectator) return;
  const previous = state.viewer;
  watchSeat = (previous + 1) % state.names.length;
  state.viewer = watchSeat;
  board.viewedOpponent = previous;
  if (socket?.readyState === WebSocket.OPEN) socket.send(`seat:${watchSeat}`);
  renderRoom();
}
/** The line under the table menu's title: which game this is and where the match stands. */
function tableMenuLine() {
  const n = state.best_of;
  const line = state.puzzle?.kind === "move"
    ? `Puzzle ${state.puzzle.count} · One move, lowest margin`
    : state.puzzle
    ? `Try ${state.round} · Same deal every try`
    : n === null || n === undefined
      ? `Game ${state.round} · Play until you leave`
      : n === 1
        ? "Single game"
        : state.series_mode === "points"
          ? `Game ${Math.min(state.round, n)} of ${n} · Lowest total wins`
          : `Game ${state.round} · ${matchProgress(state.status === "finished")}`;
  return `${state.spectator ? "Spectating · " : ""}${line}${state.watchers ? ` · ${state.watchers} watching` : ""}`;
}
function gameMenuSheet() {
  const link = `${location.origin}${appPath(`/lobby/${state.id}`)}`;
  // (How to play under Rules & scores, in a color of its own)
  const help = howToPlayButton(state.puzzle?.kind === "move" ? "move" : !!state.puzzle, "c-p4");
  openSheet(`<section class="sheet c-fw" role="dialog" aria-modal="true" aria-label="Table menu">
    <div class="sheet-head"><h2>${e(state.name)}<small class="sheet-sub">${e(tableMenuLine())}</small></h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    ${state.spectator ? `<div class="menu-list">
      <button type="button" class="btn c-p1" data-rules-for="me">${tilted("checklist", 26)} Rules &amp; scores</button>
      ${help}
      <button type="button" class="btn c-p2" data-leave>${tilted("eye.fill", 26)} Stop watching</button>
    </div>` : `<div class="menu-list">
      <button type="button" class="btn c-p1" data-rules-for="me">${tilted("checklist", 26)} Rules &amp; scores</button>
      ${help}
      ${state.solo ? "" : `<button type="button" class="btn c-p3" data-copy="${e(link)}">${tilted("link", 26)} Copy invite link</button>`}
      ${voidOfferButton()}
      ${debugMenuHtml()}
      ${state.puzzle?.kind === "move"
        ? `<button type="button" class="btn c-p1" data-rule-puzzle-next>${tilted("arrow.clockwise", 26)} Skip to another puzzle</button>`
        : state.puzzle ? `<button type="button" class="btn c-p1" data-puzzle-retry>${tilted("arrow.clockwise", 26)} Restart the puzzle</button>` : ""}
      <button type="button" class="btn c-p2" data-leave>${tilted("rectangle.portrait.and.arrow.right", 26)} Leave table</button>
    </div>`}
    ${settingsBodyHtml({ pages: false })}
  </section>`);
}

/* ---------- host match setup ---------- */
const draft = {
  mode: "host",
  step: 0,
  style: "wins",
  length: 3,
  lobbyName: "Friendly Golf",
  gameType: "1v1",
  scorePreview: "on",
  showOdds: "on",
  preset: "house",
  rules: {},
  first: "random",
  rulesOpen: false,
  // Host a Tournament
  tournamentName: "Golf Tournament",
  format: "single",
  seeding: "random",
  fill: "byes",
  ranked: "off",
};
const ENTRY_STYLE = {
  tournament: { color: "c-p4", glyph: "trophy.fill" }, // Host a Tournament
  passplay: { color: "c-s7 c-passplay", glyph: "person.2.fill" }, // Pass & play (green; light green on Original)
  host: { color: "c-p1", glyph: "figure.2" }, // Play with Friends
  solo: { color: "c-p2", glyph: "dumbbell.fill" }, // Practice
};
function entryButton(attribute, label) {
  const { color, glyph: symbol } = ENTRY_STYLE[draft.mode];
  return `<button type="button" class="btn ${color} grow" ${attribute}>${tilted(symbol, 33)}<span>${padTag("y")}${label}</span></button>`;
}
function startSetup(mode) {
  Object.assign(draft, {
    mode,
    step: 0,
    style: "wins",
    length: 3,
    preset: "house",
    rules: { ...matchOptions.house_rules },
    first: "random",
    rulesOpen: false,
    gameType: "1v1",
  });
  // every match-up of a tournament is one game unless the host says otherwise
  if (mode === "tournament") draft.length = 1;
  setupPage();
}
function styleHint() {
  if (["wins", "points"].includes(draft.style) && draft.length === 1) return "One game. The lowest score wins.";
  if (draft.style === "wins")
    return `The first player to win ${Math.floor(draft.length / 2) + 1} games, is the overall winner.`;
  if (draft.style === "points")
    return `After ${draft.length} games, the player with the lowest sum of game scores is the overall winner.`;
  if (draft.style === "continuous")
    return "Play as many games as you like. The series is decided when everyone leaves.";
  return "One game. The lowest score wins.";
}
function setupPage() {
  document.title = "Host · Golf";
  const cup = draft.mode === "tournament";
  const heading = cup ? "Host a Tournament" : "Host a Table";
  // a Ranked tournament is always on House rules, so it has no rules to pick
  const ranked = cup && draft.ranked === "on";
  if (draft.step === 0) {
    const fixed = ["wins", "points"].includes(draft.style);
    // a tournament has no "Single game" style: one game is a length (and its tables never run on)
    const styles = cup
      ? [["wins", "Best of", draft.style === "wins"], ["points", "Total pts", draft.style === "points"]]
      : [["single", "Single game", draft.style === "single"], ["wins", "Best of", draft.style === "wins"], ["points", "Total pts", draft.style === "points"], ["continuous", "Play until you leave", draft.style === "continuous"]];
    const lengths = (cup ? [1, 3, 5, 9] : [3, 5, 9]).map((n) => [n, `${n} game${n === 1 ? "" : "s"}`, draft.length === n]);
    show(
      "setup",
      `<div class="page${cup ? " scroll" : ""}">${subHeader(heading, "friends")}<div class="stack wide">
      ${profileChosen() ? "" : field("Your Display Name", `<input id="username" data-max-chars="12" value="${e(session.username)}" autocomplete="nickname" aria-label="Your display name">`, "character.cursor.ibeam")}
      ${cup ? `${field("Tournament Name", `<input data-draft="tournamentName" maxlength="48" value="${e(draft.tournamentName)}" aria-label="Tournament name">`)}${tournamentFormatField()}` : ""}
      ${
        draft.mode === "host"
          ? `<div class="row">${field("Table Name", `<input data-draft="lobbyName" maxlength="48" value="${e(draft.lobbyName)}" aria-label="Table name">`, null, "grow")}${selectField("Players", `data-draft="gameType" aria-label="Game type"`, [["solo", "Solo", draft.gameType === "solo"], ["1v1", "1v1", draft.gameType === "1v1"], ["many", "3–32", draft.gameType === "many"]], null, "hug")}</div>${draft.gameType === "solo" ? `<p class="hint">Just you against Golfbot, with the match and rules you choose here.</p>` : ""}`
          : ""
      }
      <div class="stack"><div class="row">
        ${selectField("Match Style", `data-draft="style" aria-label="Match style"`, styles, "pointer.arrow.rays", fixed ? "hug" : "")}
        ${fixed ? selectField("Length", `data-draft="length" aria-label="Match length"`, lengths, null, "grow") : ""}
      </div><p class="hint">${e(cup ? `Every match-up: ${styleHint().replace(/^./, (letter) => letter.toLowerCase())}` : styleHint())}</p></div>
      ${cup ? tournamentSetupFields() : ""}
      ${
        (draft.mode === "host" && draft.gameType !== "solo") || cup
          ? `${infoField("preview", selectField("Score Preview", `data-draft="scorePreview" aria-label="Score preview"`, [["on", "Before Confirm", draft.scorePreview === "on"], ["off", "None", draft.scorePreview === "off"]], "eye.fill"), draft.scorePreview === "on" ? "Players see the score a swap or discard would leave them with before they confirm it." : "Scores change only once a move is confirmed.")}
            ${infoField("odds", selectField("Spectator Odds", `data-draft="showOdds" aria-label="Spectator odds"`, [["on", "Shown", draft.showOdds === "on"], ["off", "Hidden", draft.showOdds === "off"]], "dice.fill"), draft.showOdds === "on" ? "Spectators see each player's chance of winning." : "Spectators see no win chances.")}`
          : ""
      }
    </div><div class="row">${ranked && profileChosen() ? entryButton("data-setup-go", "Create Tournament") : entryButton("data-setup-next", "Continue")}</div></div>`,
    );
    return;
  }
  const rules = ranked ? `<p class="hint">A Ranked tournament is played on House rules.</p>` : `<div class="stack" data-rules-picker>${rulesPicker()}</div>`;
  const go = cup ? "Create Tournament" : `<span style="white-space:nowrap">Let<span style="letter-spacing:-0.55em">’</span>s Play!</span>`;
  show(
    "setup",
    `<div class="page">${pageHead("data-setup-back", heading)}<div class="stack wide">${profileChosen() ? "" : avatarPicker()}${rules}</div><div class="row">${entryButton("data-setup-go", go)}</div></div>`,
  );
  centerAvatar(false);
}
/** `seat` is where you will sit (0 = player 1): the chosen avatar wears that player's color. */
function avatarPicker(seat = 0, chosen = null) {
  const options = avatars.filter((avatar) => avatar.selectable);
  if (!chosen && options.length && !options.some((avatar) => avatar.id === session.avatar)) saveAvatar(options[0].id);
  const selected = chosen || session.avatar;
  // Each sticker's shadow is its own flat copy, so turning the wheel only ever
  // moves layers around and never has to redraw a textured sticker.
  const sticker = (avatar) => {
    const art = icon(avatar.icon, 44);
    return `<span class="avatar-shade">${art.replace('class="ico', 'class="ico flat')}</span>${art}`;
  };
  return `<div class="avatar-pick ${`c-s${seat % 8}`}"><span class="pointer">${icon("chevron.down", 30, { idle: false, style: "--fill:var(--fw3);--stroke:var(--fw)", sw: 4 })}</span><div class="avatar-strip" role="radiogroup" aria-label="Avatar"><div class="avatar-track" role="presentation" style="--stops:${options.length - 1}"><div class="avatar-stage" role="presentation">${options.map((avatar) => `<button type="button" class="avatar" role="radio" aria-checked="${avatar.id === selected}" aria-label="${e(avatar.name)}" data-avatar="${e(avatar.id)}">${sticker(avatar)}</button>`).join("")}</div><div class="avatar-stops" aria-hidden="true">${options.map(() => "<i></i>").join("")}</div></div></div><p class="avatar-name">Select Your Avatar</p></div>`;
}
/**
 * The avatar wheel. The strip is a plain horizontal scroller (so touch, wheel
 * and snapping stay native), but the avatars themselves sit on a stage that
 * does not scroll: each frame they are placed on the rim of a big wheel from
 * the scroll position alone. The one under the pointer is upright and largest;
 * the rest fall away along the arc, turning, shrinking and softening.
 */
const wheel = { strip: null, shown: 0, frame: 0, clock: 0, pitch: 0 };
const wheelPitch = (strip) =>
  strip.querySelector(".avatar-stops i")?.offsetWidth || 1;
function paintWheel(strip, position) {
  const items = strip.querySelectorAll(".avatar");
  const pitch = wheel.pitch || (wheel.pitch = wheelPitch(strip));
  const turn = 5.2; // wheel radius, in avatar spacings
  // the avatar nearest the pointer takes your color as soon as it is the
  // closest one, well before the wheel comes to rest on it
  const near = Math.round(position / pitch);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.wheelNear !== (i === near))
      item.classList.toggle("near", (item.wheelNear = i === near));
    const away = i - position / pitch;
    const steps = Math.abs(away);
    const angle = clamp(away / turn, -1.2, 1.2);
    const x = pitch * turn * Math.sin(angle);
    const y = pitch * turn * (1 - Math.cos(angle));
    const scale =
      (1 + Math.max(0, 1 - steps) * 0.35) * (1 - Math.min(0.35, steps * 0.08));
    const blur = Math.max(0, steps - 1.2) * 1.4;
    const style = item.style;
    style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${angle.toFixed(4)}rad) scale(${scale.toFixed(4)})`;
    style.opacity =
      steps > turn * 1.2 ? "0" : clamp(1 - (steps - 1.7) * 0.45, 0.25, 1).toFixed(3);
    const soft = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : "";
    if (item.wheelSoft !== soft) style.filter = item.wheelSoft = soft;
    const layer = String(50 - Math.round(steps * 10));
    if (item.wheelLayer !== layer) style.zIndex = item.wheelLayer = layer;
    // the shadow keeps falling down-right on screen as its sticker turns
    const reach = 0.3;
    item.firstElementChild.style.transform = `translate(${(reach * (Math.cos(angle) + Math.sin(angle))).toFixed(3)}rem, ${(reach * (Math.cos(angle) - Math.sin(angle))).toFixed(3)}rem)`;
  }
}
/** Ease the drawn wheel toward the scroll position, so uneven input stays fluid. */
function stepWheel(now) {
  wheel.frame = 0;
  const strip = wheel.strip;
  if (!strip?.isConnected) return;
  const elapsed = clamp(now - wheel.clock, 4, 50);
  wheel.clock = now;
  const target = strip.scrollLeft;
  const gap = target - wheel.shown;
  wheel.shown =
    Math.abs(gap) < 0.25 ? target : wheel.shown + gap * (1 - Math.exp(-elapsed / 28));
  // a tick as each avatar passes under the pointer
  const notch = Math.round(wheel.shown / (wheel.pitch || wheelPitch(strip)));
  if (notch !== wheel.notch) {
    if (wheel.notch !== undefined) haptic("snap");
    wheel.notch = notch;
  }
  paintWheel(strip, wheel.shown);
  if (wheel.shown !== target) wheel.frame = requestAnimationFrame(stepWheel);
}
function layoutWheel(strip = root.querySelector(".avatar-strip"), instant = false) {
  if (!strip) return;
  if (wheel.strip !== strip) {
    wheel.strip = strip;
    wheel.pitch = 0;
    wheel.notch = undefined;
    instant = true;
  }
  if (instant)
    // the page may have been patched under the wheel, so nothing it set is assumed
    strip.querySelectorAll(".avatar").forEach((item) => (item.wheelNear = item.wheelSoft = item.wheelLayer = undefined));
  if (instant || reducedMotion.matches) {
    wheel.shown = strip.scrollLeft;
    paintWheel(strip, wheel.shown);
  } else if (!wheel.frame) {
    wheel.clock = performance.now() - 8;
    wheel.frame = requestAnimationFrame(stepWheel);
  }
}
function centerAvatar(smooth = true) {
  const strip = root.querySelector(".avatar-strip");
  const chosen = strip?.querySelector("[aria-checked='true']");
  if (!chosen) return;
  if (wheel.strip !== strip || !smooth) wheel.pitch = 0;
  const index = [...strip.querySelectorAll(".avatar")].indexOf(chosen);
  strip.scrollTo({
    left: index * wheelPitch(strip),
    behavior: smooth ? "smooth" : "instant",
  });
  layoutWheel(strip, !smooth);
}
function pickAvatar(id, scroll = true) {
  // a pass & play player's pick is theirs, not this device's own avatar
  if (page === "passplay" && passStep > 0) passPlayers[passStep - 1].avatar = id;
  else saveAvatar(id);
  // (the Profile page and the You tab save it as it is picked)
  if (document.getElementById("account-display-name")) saveProfile();
  root.querySelectorAll(".avatar").forEach((button) => {
    button.setAttribute("aria-checked", String(button.dataset.avatar === id));
  });
  if (scroll) centerAvatar();
}
let avatarScroll;
root.addEventListener(
  "scroll",
  (event) => {
    const strip = event.target;
    if (!strip.classList?.contains("avatar-strip")) return;
    layoutWheel(strip);
    clearTimeout(avatarScroll);
    // whichever avatar rests under the pointer arrow becomes the selection
    avatarScroll = setTimeout(() => {
      if (!strip.isConnected) return;
      const items = strip.querySelectorAll(".avatar");
      const best =
        items[clamp(Math.round(strip.scrollLeft / wheelPitch(strip)), 0, items.length - 1)];
      if (best && best.getAttribute("aria-checked") !== "true")
        pickAvatar(best.dataset.avatar, false);
    }, 90);
  },
  true,
);
// A vertical scroll over the wheel turns it, one avatar a step: up goes left,
// down goes right (a sideways scroll already moves it natively).
let wheelSpin = 0,
  wheelSpinAt = 0;
root.addEventListener(
  "wheel",
  (event) => {
    const strip = event.target.closest?.(".avatar-strip");
    if (!strip || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    const now = performance.now();
    if (now - wheelSpinAt > 250) wheelSpin = 0; // a new gesture starts fresh
    wheelSpinAt = now;
    wheelSpin += event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY;
    if (Math.abs(wheelSpin) < 40) return;
    const step = Math.sign(wheelSpin);
    wheelSpin = 0;
    const items = strip.querySelectorAll(".avatar");
    const pitch = wheelPitch(strip);
    const at = clamp(Math.round(strip.scrollLeft / pitch) + step, 0, items.length - 1);
    strip.scrollTo({ left: at * pitch, behavior: reducedMotion.matches ? "instant" : "smooth" });
  },
  { passive: false },
);
// The stage never scrolls, so tabbing to an avatar has to turn the wheel to it.
root.addEventListener("focusin", (event) => {
  const button = event.target;
  if (
    button.matches?.(".avatar:focus-visible") &&
    button.getAttribute("aria-checked") !== "true"
  )
    pickAvatar(button.dataset.avatar);
});
function rulesPicker() {
  const count = catalog.filter((rule) => draft.rules[rule.key]).length;
  const locked = draft.gameType === "many" || draft.preset === "house";
  const presets = [
    ["random", "Random", "dice.fill"],
    ["house", "House", "house.fill"],
    ["vanilla", "Vanilla", "checkmark.seal.text.page.fill"],
  ];
  const row = (rule) =>
    `<button type="button" class="rule-row" role="checkbox" aria-checked="${!!draft.rules[rule.key]}" data-draft-rule="${e(rule.key)}" title="${e(ruleHoverText(rule))}">${tilted(draft.rules[rule.key] ? "checkmark.circle.fill" : "circle.fill", 24, { idle: false, sw: 2.5, cls: draft.rules[rule.key] ? "" : "bare" })}<span>${e(rule.name)}${NEW_RULES.includes(rule.key) ? ` <span class="new-tag">NEW</span>` : ""}</span></button>`;
  const group = (title, rules) =>
    rules.length
      ? `<div class="rule-group"><h4>${title}</h4>${rules.map(row).join("")}</div>`
      : "";
  const on = catalog.filter((rule) => draft.rules[rule.key]);
  const off = catalog.filter((rule) => !draft.rules[rule.key]);
  const closed = !draft.rulesOpen;
  return `<div class="rules-box ${draft.rulesOpen ? "open" : ""}"><span class="label">Rules in Play</span>
    <button type="button" class="rules-head" data-rules-toggle aria-expanded="${draft.rulesOpen}"><span>${tilted("checklist", 24)} ${count} rule${count === 1 ? "" : "s"} in play</span><span class="chev">${glyph("chevron.right", 20)}</span></button>
    <div class="collapse ${draft.rulesOpen ? "open" : ""}" data-rules-open><div ${closed ? "inert" : ""}><div class="rules-body">
      <div class="chips" style="justify-content:space-around">${presets.map(([key, label, symbol]) => `<button type="button" class="rule-row" style="flex-direction:column;gap:1.4rem;color:var(--fw-text)" data-preset="${key}" aria-pressed="${draft.preset === key}">${tilted(symbol, 52, { tilt: key === "house" ? 6 : -6, style: draft.preset === key ? "--fill:var(--p1b);--stroke:var(--p1)" : "" })}<span>${label}${key === "house" ? " Rules" : ""}</span></button>`).join("")}</div>
      ${group("In-Play", on)}${group("Popular", off.filter((rule) => POPULAR_RULES.includes(rule.key)))}${group("Others", off.filter((rule) => !POPULAR_RULES.includes(rule.key)))}
      ${selectField("Who goes first", `data-draft="first" aria-label="Who goes first?" ${locked ? "disabled" : ""}`, Object.entries(starter).filter(([key]) => draft.mode !== "tournament" || !["host", "guest"].includes(key)).map(([key, label]) => [key, ((draft.mode === "solo" || draft.gameType === "solo") && { host: "You first", guest: "Golfbot first" }[key]) || label, (locked ? "random" : draft.first) === key]), null, `compact${locked ? " locked" : ""}`)}
      ${locked ? `<p class="hint dark">${draft.gameType === "many" ? "Turn order is shuffled each game at big tables." : "House rules always pick a random first player."}</p>` : ""}
    </div></div></div></div>
    <div class="collapse ${closed ? "open" : ""}" data-rules-closed><div ${closed ? "" : "inert"}><div class="rules-closed"><div class="chips">${presets.map(([key, label, symbol]) => `<button type="button" class="chip" data-preset="${key}" aria-pressed="${draft.preset === key}">${tilted(symbol, 24)}<span>${label}</span></button>`).join("")}</div><p class="hint">${e(rulesSummary(draft.rules))}</p></div></div></div>`;
}
/** Open or close the dropdown in place so the height change can animate. */
function toggleRulesPicker() {
  draft.rulesOpen = !draft.rulesOpen;
  const holder = root.querySelector("[data-rules-picker]");
  const box = holder.querySelector(".rules-box");
  box.classList.toggle("open", draft.rulesOpen);
  box.querySelector("[data-rules-toggle]").setAttribute("aria-expanded", draft.rulesOpen);
  for (const [name, open] of [
    ["[data-rules-open]", draft.rulesOpen],
    ["[data-rules-closed]", !draft.rulesOpen],
  ]) {
    const part = holder.querySelector(name);
    part.classList.toggle("open", open);
    part.firstElementChild.toggleAttribute("inert", !open);
  }
  if (draft.rulesOpen) {
    // the rule rows cascade in as the list unfolds
    box.querySelectorAll(".rule-row").forEach((row, i) => row.style.setProperty("--i", i));
    box.classList.add("opening");
    setTimeout(() => box.classList.remove("opening"), 900);
  }
}
function refreshRulesPicker() {
  const holder = root.querySelector("[data-rules-picker]");
  if (holder) holder.innerHTML = rulesPicker();
}
function applyPreset(preset) {
  draft.preset = preset;
  if (preset === "house") draft.rules = { ...matchOptions.house_rules };
  else if (preset === "vanilla")
    // the classic game: base scoring plus the J-J / Q-Q bonus swap
    draft.rules = Object.fromEntries(
      catalog.map((rule) => [rule.key, rule.key === "royal_pairs"]),
    );
  else {
    draft.rules = Object.fromEntries(
      catalog.map((rule) => [rule.key, Math.random() < 0.45]),
    );
    if (!Object.values(draft.rules).some(Boolean))
      draft.rules[catalog[Math.floor(Math.random() * catalog.length)].key] = true;
  }
  refreshRulesPicker();
}
/**
 * Play solo has no lobby: it picks up the saved game if there is one, or else
 * starts a House rules game against Golfbot straight away.
 */
async function playSolo() {
  const epoch = tableEpoch;
  if (document.getElementById("username")) saveName(name());
  // (with no connection, the game is dealt in this browser: see offlineDeal)
  const next = await api("/api/solo", "POST", {
    practice: true,
    best_of: null,
    username: session.username,
    avatar: session.avatar,
    house_rules: true,
  });
  if (epoch === tableEpoch) enterRoom(next);
}
/* ---------- spectate ----------
   Any game in play can be watched, from its first seat, with no moves. A
   spectator can send emotes (every one shows as "Spectator"). When the table
   closes, the spectator follows its players to the next game they start. */
let watching = null, // the table being watched
  watchSeat = 0, // whose seat the spectator sees the table from (their hand at the bottom)
  followTimer = 0;
async function watchGame(id) {
  const next = await api(`/api/spectate/${id}`, "POST", {});
  enterWatch(next);
}
function enterWatch(next) {
  clearTimeout(followTimer);
  if (watching !== next.id) watchSeat = 0;
  watching = next.id;
  page = "room";
  history.replaceState({}, "", appPath("/spectate"));
  board.selected = [];
  state = null;
  accept(next);
  connectRoom(next.id);
}
/** Keep watching: the same table while it's open, else the players' next game. */
async function followWatched() {
  clearTimeout(followTimer);
  const id = watching;
  if (!id) return;
  try {
    const next = await api("/api/spectate-follow", "POST", {});
    if (watching !== id) return;
    if (next.id !== id) {
      toast(`Following ${next.names.filter((_, p) => p !== 1 || !next.solo).join(" & ")} to their next game`);
      return enterWatch(next);
    }
    accept(next);
    if (next.status !== "closed" && socket?.readyState !== WebSocket.OPEN) connectRoom(id);
    if (next.status === "closed") followTimer = setTimeout(followWatched, 4000);
  } catch {
    // nobody has sat down again yet: look again shortly
    if (watching === id) followTimer = setTimeout(followWatched, 4000);
  }
}
function stopWatching() {
  clearTimeout(followTimer);
  if (!watching) return;
  watching = null;
  closeSocket();
  state = null;
  api("/api/spectate-stop", "POST", {}).catch(() => {});
}
/* ---------- pass & play (from Settings) ----------
   Everyone takes turns on this one device: the table always shows whoever is
   up, with a "pass it on" card between turns. Nothing is saved or rated. */
// the table being set up: one entry a player, and which screen is showing
// (0 picks the player count and rules; 1..n are each player's profile)
let passPlayers = null,
  passStep = 0;
function passPlayPage(step = passStep) {
  page = "passplay";
  document.title = "Pass & Play · Golf";
  closeSheet();
  if (!passPlayers) {
    passPlayers = [
      { name: session.username || "Player 1", avatar: session.avatar },
      { name: "Player 2", avatar: null },
    ];
    Object.assign(draft, { mode: "passplay", preset: "house", rules: { ...matchOptions.house_rules }, first: "random", rulesOpen: false });
  }
  draft.mode = "passplay";
  draft.gameType = passPlayers.length > 2 ? "many" : "1v1";
  passStep = Math.max(0, Math.min(step, passPlayers.length));
  if (passStep === 0) {
    show(
      "passplay",
      `<div class="page scroll">${subHeader("Pass & Play", typeof offlineNow === "function" && offlineNow() ? "home" : "friends")}<div class="stack wide">
      ${selectField("Players", `data-pass-count aria-label="Number of players"`, [2, 3, 4, 5, 6, 7, 8].map((n) => [n, `${n} players`, n === passPlayers.length]), "person.2.fill")}
      <div class="stack" data-rules-picker>${rulesPicker()}</div>
      <div class="row">${entryButton("data-pass-next", "Choose players")}</div>
      <p class="hint dark">Take turns on this device: the table shows whoever is up. These games aren't saved and don't count toward stats, streaks or MMR.</p>
      </div></div>`,
    );
    return;
  }
  // one screen a player: their display name and avatar, in their seat's color
  const p = passStep - 1;
  const player = passPlayers[p];
  const last = passStep === passPlayers.length;
  // a player who hasn't picked starts on an avatar nobody else at the table has
  if (!player.avatar) {
    const taken = new Set(passPlayers.map((other) => other.avatar));
    player.avatar = (avatars.find((avatar) => avatar.selectable && !taken.has(avatar.id)) || avatars[0]).id;
  }
  show(
    "passplay",
    `<div class="page">${pageHead("data-pass-back")}<div class="stack wide">
    ${tabTitle(`Player ${p + 1} of ${passPlayers.length}`, "", "pass-step", `seat ${SEAT_COLORS[p % SEAT_COLORS.length]}`)}
    ${avatarPicker(p, player.avatar)}
    ${field("Display Name", `<input data-pass-name="${p}" data-max-chars="12" value="${e(player.name)}" autocomplete="off" aria-label="Player ${p + 1} display name">`, "character.cursor.ibeam", SEAT_COLORS[p % SEAT_COLORS.length])}
    </div><div class="row">${last ? entryButton("data-pass-start", "Start") : entryButton("data-pass-next", "Next player")}</div></div>`,
  );
  centerAvatar(false);
}
async function startPassPlay() {
  const names = passPlayers.map((player, p) => player.name.trim() || `Player ${p + 1}`);
  const house = draft.preset === "house";
  if (!(await abandonExisting())) return;
  const epoch = tableEpoch;
  const next = await api("/api/pass-play", "POST", {
    names,
    avatars: passPlayers.map((player) => player.avatar),
    house_rules: house,
    first: house ? "random" : draft.first,
    rules: Object.fromEntries(catalog.map((rule) => [rule.key, !!draft.rules[rule.key]])),
  });
  if (epoch === tableEpoch) enterRoom(next);
}
/** "Pass to …": hands the device to the player who is up, in their color. */
let passTimer = 0,
  passShown = null, // {table, seat}: whose hand is at the bottom of this device right now
  passPending = null; // the seat the device is about to be handed to
/**
 * When the turn moves on, the table keeps showing the player who just moved for
 * a beat, so their move is seen landing; then the board turns to the next
 * player and the "pass it on" card comes up together.
 */
function holdForPass(next) {
  if (next.status !== "playing" || !next.game) {
    passShown = passPending = null;
    clearTimeout(passTimer);
    document.querySelector(".pass-wait")?.remove();
    return;
  }
  const shown = passShown?.table === next.id ? passShown.seat : null;
  if (shown === next.viewer) return;
  if (shown === null) {
    // the first deal: straight to the first player's hand, then the card after the beat
    passShown = { table: next.id, seat: next.viewer };
    return passScreen(next.viewer);
  }
  const seat = next.viewer;
  next.viewer = shown; // still the last player's view, until the hand-over
  if (passPending !== seat) passScreen(seat);
}
function passScreen(seat) {
  document.querySelector(".pass-shade")?.remove();
  clearTimeout(passTimer);
  passPending = seat;
  // an invisible cover takes taps meanwhile, so nobody plays the next turn early
  const table = state?.id;
  document.body.insertAdjacentHTML("beforeend", `<div class="pass-shade pass-wait" aria-hidden="true"></div>`);
  passTimer = setTimeout(() => {
    document.querySelector(".pass-wait")?.remove();
    passPending = null;
    if (state?.id !== table || !state.local || state.status !== "playing") return;
    passShown = { table, seat };
    if (state.viewer !== seat) {
      state.viewer = seat;
      renderRoom();
    }
    showPassCard(seat);
  }, 750);
}
function showPassCard(seat) {
  document.querySelector(".pass-shade")?.remove();
  const name = state.names[seat];
  const color = SEAT_COLORS[seat % SEAT_COLORS.length];
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div class="modal-shade pass-shade" data-pass-ready><section class="modal panel ${color} pass-card" role="dialog" aria-modal="true" aria-label="Pass to ${e(name)}"><span class="pass-avatar">${icon(avatarIcon(state.avatars?.[seat]), 64)}</span><h2>Pass to ${e(name)}</h2><p>${state.game.phase === "setup" ? "Flip two of your cards to start." : "It's your turn."}</p><button type="button" class="btn ${color}" data-pass-ready>${padTag("y")}I'm ${e(name)}</button></section></div>`,
  );
}
async function submitSetup() {
  const epoch = tableEpoch;
  const cup = draft.mode === "tournament";
  const house = draft.preset === "house" || (cup && draft.ranked === "on");
  const requested = {
    username: session.username,
    avatar: session.avatar,
    name: draft.lobbyName.trim() || "Friendly Golf",
    best_of:
      draft.style === "continuous"
        ? null
        : draft.style === "single"
          ? 1
          : draft.length,
    series_mode: draft.style === "points" ? "points" : "wins",
    game_type: draft.gameType,
    score_preview: draft.scorePreview !== "off",
    show_odds: draft.showOdds !== "off",
    house_rules: house,
    first: house ? "random" : draft.first,
    rules: Object.fromEntries(
      catalog.map((rule) => [rule.key, !!draft.rules[rule.key]]),
    ),
  };
  if (!(await abandonExisting())) return;
  if (cup) {
    const view = await api("/api/tournaments", "POST", { ...requested, game_type: "1v1", ...tournamentSettings() });
    if (epoch !== tableEpoch) return;
    tournament = view;
    return tournamentPage(view.id);
  }
  // Solo: a table of your own against Golfbot (not the Play Solo streak run)
  const next =
    draft.gameType === "solo"
      ? await api("/api/solo", "POST", { ...requested, game_type: "1v1", practice: false })
      : await api("/api/lobbies", "POST", requested);
  if (epoch !== tableEpoch) return;
  enterRoom(next);
}

/* ---------- play with friends: browse, join, wait ---------- */
let pendingLeaveResolve = null;
let leaveAfterSignIn = null;
function resolveLeavePrompt(choice) {
  document.getElementById("leave-dialog")?.close();
  const resolve = pendingLeaveResolve;
  pendingLeaveResolve = null;
  resolve?.(choice);
}
function leavePrompt(leaving) {
  if (pendingLeaveResolve) return Promise.resolve("stay");
  let dialog = document.getElementById("leave-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "leave-dialog";
    dialog.className = "social-dialog leave-dialog";
    dialog.setAttribute("aria-labelledby", "leave-title");
    dialog.setAttribute("aria-describedby", "leave-description");
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      resolveLeavePrompt("stay");
    });
    // a tap outside the card keeps playing too (the sign-in version has no Keep playing button)
    dialog.addEventListener("click", event => {
      if (event.target === dialog) resolveLeavePrompt("stay");
    });
    document.body.append(dialog);
  }
  const guestPractice = leaving.practice && !session.account;
  const title = guestPractice ? "Sign in to keep your streak" : "Leave table?";
  const description = guestPractice
    ? "Save your streak by signing in, otherwise it will be lost."
    : leaving.rated && leaving.status === "playing"
      ? `Leaving loses this game and the series, and costs you ${leaving.forfeit_mmr_loss} MMR.`
      : leaving.rated && leaving.status === "round_over"
        ? `Leaving loses the series and costs you ${leaving.forfeit_mmr_loss} MMR. Completed games are kept.`
        : leaving.tournament
          ? "Leaving gives this tournament match to your opponent."
          : leaving.rated
            ? "This ends the series early. Completed games and their ratings are kept."
            : "Your game and streak will be saved to your account so you can resume later.";
  // Leave is always the small stacked sticker on the left; the wide button beside
  // it is Sign in (a guest leaving Practice) or Keep playing
  // (blue leaving Practice, where your streak is kept or can be; red leaving a real table)
  const leaveSticker = `<button type="button" class="close-btn ${leaving.practice ? "c-p1" : "c-p2"}" data-leave-choice="leave">${icon("rectangle.portrait.and.arrow.right", 30)}<span>${padTag("x")}Leave</span></button>`;
  const actions = guestPractice
    ? `<div class="dialog-actions signin-actions">${leaveSticker}${signInButton("c-p3 grow", `${tilted("person.crop.circle.fill", 26)}<span>${padTag("y")}Sign in</span>`, `data-leave-choice="signin"`)}</div>`
    : `<div class="dialog-actions signin-actions">${leaveSticker}<button type="button" class="btn c-fw grow" data-leave-choice="stay">${padTag("b")}Keep playing</button></div>`;
  // the sign-in version is dismissed (to keep playing) by an x in its top right corner
  const dismiss = guestPractice ? `<button type="button" class="dialog-x" data-leave-choice="stay" aria-label="Keep playing">${icon("xmark.circle.fill", 26)}</button>` : "";
  dialog.innerHTML = `${dismiss}<h2 id="leave-title">${title}</h2><p id="leave-description">${description}</p>${actions}`;
  closeSheet();
  const response = new Promise(resolve => { pendingLeaveResolve = resolve; });
  dialog.showModal();
  if (guestPractice) {
    // signing in from here leaves the table once it is done (the game is saved to the account)
    leaveAfterSignIn = leaving.id;
    mountGoogleSignIn();
  }
  return response;
}
function canSignInDuringPractice() {
  return !!(session.room_id && state?.id === session.room_id && state.practice && !session.account);
}
async function finishPracticeSignIn() {
  if (!leaveAfterSignIn || !session.account?.unique_name) return false;
  const roomId = leaveAfterSignIn, epoch = tableEpoch;
  leaveAfterSignIn = null;
  if (session.room_id !== roomId || state?.id !== roomId) return true;
  await abandonExisting({confirmed:true});
  if (epoch !== tableEpoch || session.room_id !== null || state?.id !== roomId) return true;
  state = null;
  home();
  toast("Your solo game and streak are saved.");
  return true;
}
async function abandonExisting({confirmed = false} = {}) {
  const roomId = session.room_id,
    epoch = tableEpoch;
  if (roomId) {
    const leaving = state?.id === roomId ? state : await api(`/api/lobbies/${roomId}/state`);
    // a signed-in player's Practice game is saved to their account, so it just leaves;
    // a guest is offered sign-in first, and a rated table warns about the MMR cost
    // (not a game played with no connection: that one is kept on this device, whoever plays it)
    const guestPractice = leaving.practice && !session.account && !leaving.offline;
    // a Ranked table (or a tournament match) always warns while its series is
    // undecided: leaving loses the series, and the game being played
    const ratedWarning = (leaving.rated || leaving.tournament) && ["playing", "round_over"].includes(leaving.status);
    if (!confirmed && (ratedWarning || guestPractice)) {
      const choice = await leavePrompt(leaving);
      if (choice === "signin") {
        // (our own button, not Google's over it: it says why, or asks Google to prompt)
        leaveAfterSignIn = roomId;
        signIn();
        return false;
      }
      if (choice === "signedin") return false; // Google signed them in: what follows leaves the table
      if (choice !== "leave") {
        leaveAfterSignIn = null;
        return false;
      }
      leaveAfterSignIn = null;
    }
    await api(`/api/lobbies/${roomId}/leave`, "POST");
    if (epoch === tableEpoch && session.room_id === roomId)
      session.room_id = null;
  }
  if (epoch === tableEpoch) closeSocket();
  return true;
}
async function friendsPage() {
  document.title = "Play with Friends · Golf";
  stopTournament();
  // (coming from a tournament or table that is gone: its address goes too)
  if (/\/(tournament|lobby)\//.test(location.pathname)) history.replaceState({}, "", appPath());
  const [lobbies, cups] = await Promise.all([api("/api/lobbies"), loadTournaments()]);
  // tournaments still gathering players sit above the tables
  const joinable = tournamentRows(cups.filter((cup) => cup.status === "open" || (cup.mine && cup.status === "live")));
  const twin = [tilted("house.fill", 34), tilted("house.fill", 34, { mirror: true })];
  show(
    "friends",
    `<div class="page">${pageHead(`data-nav="home"`, "Open Tables", refreshButton("friends"))}${
      lobbies.length || joinable
        ? `<div class="stack wide"><div class="stack"><div class="list">${joinable}${lobbies
        .map((lobby) => {
          const open = lobby.status === "waiting" && lobby.players < lobby.capacity;
          return `<button type="button" class="list-item ${open ? "c-p1" : "c-fw"}" data-lobby="${e(lobby.id)}">${avatarBadge(lobby.avatars?.[0], open ? "c-p1" : "c-fw")}<div class="grow"><strong>${e(lobby.name)}</strong><small>${e(lobby.names[0])} · ${lobby.players}/${lobby.capacity} players · ${e(matchLength(lobby))}${open ? "" : " · " + e(lobby.status.replace("_", " "))}</small></div>${glyph("chevron.right", 20)}</button>`;
        })
        .join("")}</div></div></div>`
        : emptyNote("No open tables yet.", "Host one and invite a friend!")
    }
    <div class="stack"><button type="button" class="btn c-p1" data-nav="host">${twin[0]}<span>${padTag("y")}Host a Table</span></button>
    <button type="button" class="btn c-p4" data-nav="tournament">${tilted("trophy.fill", 33)}<span>Host a Tournament</span></button>
    <button type="button" class="btn c-s7 c-passplay" data-nav="passplay">${tilted("person.2.fill", 33)}<span>Pass &amp; Play</span></button></div></div>`,
  );
}
async function publicLobby(id) {
  const info = await api(`/api/lobbies/${id}`);
  if (session.room_id === id) {
    await resume(id);
    return;
  }
  history.replaceState({}, "", appPath(`/lobby/${id}`));
  document.title = `${info.name} · Golf`;
  chipMatch = info;
  const full = info.players >= info.capacity || info.status !== "waiting";
  const twin = [tilted("figure.2", 33), tilted("figure.2", 33, { mirror: true })];
  show(
    "public",
    `<div class="page">${pageHead(`data-nav="friends"`)}<div class="stack wide">
    <div class="stack">${tabTitle(info.name, "", "table")}<div class="meta center"><span class="pill">Hosted by ${e(info.names[0])}</span><span class="pill">${e(matchLength(info))}</span><span class="pill">${info.players}/${info.capacity} players</span>${rulesChip(info)}</div></div>
    ${profileChosen() ? "" : `${avatarPicker(info.players)}
    ${field("Your Display Name", `<input id="username" data-max-chars="12" value="${e(session.username)}" autocomplete="nickname" aria-label="Your display name">`, "character.cursor.ibeam")}`}
    ${full ? `<p class="hint dark">This table is full or already playing.</p>` : ""}
    </div><div class="row"><button type="button" class="btn c-p1 grow" data-join="${e(id)}" ${full ? "disabled" : ""}>${twin[0]}<span>${padTag("y")}Join Table</span>${twin[1]}</button></div></div>`,
  );
  centerAvatar(false);
}
function waitingRoom() {
  const many = state.game_type === "many";
  const url = `${location.origin}${appPath(`/lobby/${state.id}`)}`;
  const seatColor = (seat) => `c-s${seat % 8}`;
  // what each player is saying, beside their name (it goes when its time is up: see syncEmotes)
  const said = (seat, seatName) => {
    const item = activeEmotes[seat];
    return item ? lobbyEmoteHtml(item.id, `${seat === state.viewer ? youStar() : ""}${e(seatName)}`, seatName, seatColor(seat), 4000 - (item.ends - Date.now()), `${seat}:${item.sequence}`, `data-emote-player="${seat}"`) : "";
  };
  chipMatch = state;
  // a table update redraws the room, which closes sheets: the rules stay open
  const rulesOpen = !sheetRoot.hidden && "lobbyRules" in sheetRoot.dataset;
  const kept = rulesOpen && lobbyRulesKept(sheetRoot.querySelector(".sheet"));
  show(
    "room",
    `<div class="page">${pageHead("data-leave")}<div class="stack wide">
    <div class="stack">${tabTitle(state.name, "", "table")}<div class="meta center"><span class="pill">${e(matchLength(state))}</span><span class="pill">${state.players}/${state.capacity} players</span><span class="pill">${e(starter[state.first])}</span>${rulesChip(state)}</div></div>
    <div class="share">${field("Invite Link", `<input readonly aria-label="Lobby invite link" value="${e(url)}">`, "link")}<button type="button" class="close-btn c-fw share-copy" data-copy="${e(url)}" aria-label="Copy the invite link">${icon("doc.on.doc.fill", 30)}<span>Copy</span></button></div>
    <div class="list">${state.names.map((seatName, seat) => `<div class="list-item ${seatColor(seat)}${seat === state.viewer ? " lobby-me" : ""}">${!many && seat === 1 && state.players < 2 ? `<span class="avatar-badge ${seatColor(seat)}">${icon("person.fill", 24, { idle: false })}</span>` : avatarBadge(state.avatars?.[seat], seatColor(seat))}<div class="grow lobby-who"><strong>${seat === state.viewer ? youStar() : ""}${e(seatName)}</strong><small>${seat === 0 ? "Host" : "Player " + (seat + 1)} · ${state.connected[seat] ? "connected" : !many && seat === 1 ? "seat open" : "offline"}</small>${said(seat, seatName)}</div>${seat === state.viewer ? lobbyEmoteMenu(emoteButtons()) : ""}</div>`).join("")}</div>
    <p class="hint dark">${many ? "The host starts once at least three players have joined." : "The game starts automatically when a friend joins."}</p>
    </div><div class="stack">${state.viewer === 0 ? `<button type="button" class="btn c-p3" data-invite-open>${tilted("person.fill.badge.plus", 32)}<span>${padTag("x")}Invite a Player</span></button>` : ""}${!many ? "" /* a 2-player table starts by itself: the hint above says so */ : `<div class="row">${state.viewer === 0 ? `<button type="button" class="btn c-p1 grow" data-action="start" ${state.players < 3 ? "disabled" : ""}>${tilted("play.fill", 32)}<span>${padTag("y")}Start Game</span></button>` : `<div class="btn c-fw grow" style="font-size:1.8rem" role="status">Waiting for players…</div>`}</div>`}</div></div>`,
  );
  if (rulesOpen) openLobbyRules(kept);
}

/* ---------- live table connection ---------- */
function closeSocket() {
  clearInterval(heartbeat);
  clearTimeout(retry);
  const previous = socket;
  socket = null;
  if (previous) previous.close();
}
function connectRoom(id) {
  closeSocket();
  // (a table played in this browser has no socket: its worker tells the page of Golfbot's moves)
  if (typeof offlineTable === "function" && offlineTable(id)) return;
  const ws = new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${appPath(`/ws/${id}`)}`,
  );
  socket = ws;
  let opened = false;
  ws.onopen = () => {
    if (socket !== ws) return;
    opened = true;
    // the server only sends a turn notification when no page of yours is in front
    ws.send(pageAway() ? "hidden" : "visible");
    // a spectator says whose seat they watch from (that player's name tag counts them)
    if (watching === id) ws.send(`seat:${watchSeat}`);
    heartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 20000);
  };
  ws.onmessage = (event) => {
    if (socket === ws) accept(JSON.parse(event.data));
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    clearInterval(heartbeat);
    // (dropped while in the background, it just reconnects on the way back)
    if (opened && page === "room" && document.visibilityState === "visible") toast("Reconnecting to the table…");
    retry = setTimeout(() => {
      if (watching === id) followWatched();
      else if (session.room_id === id) connectRoom(id);
    }, 1800);
  };
}
// Leaving the site and coming back: say so to the server, and if the connection
// was dropped meanwhile (phones close it in the background), reconnect at once.
// "Away" is a hidden tab or, on a desktop, a window behind another app.
const pageAway = () => document.visibilityState === "hidden" || !document.hasFocus();
function reportPresenceToTable() {
  if (socket?.readyState === WebSocket.OPEN) socket.send(pageAway() ? "hidden" : "visible");
  if (!pageAway() && session?.room_id && page === "room" && socket?.readyState !== WebSocket.OPEN && socket?.readyState !== WebSocket.CONNECTING) {
    clearTimeout(retry);
    connectRoom(session.room_id);
  }
}
document.addEventListener("visibilitychange", reportPresenceToTable);
window.addEventListener("focus", reportPresenceToTable);
window.addEventListener("blur", reportPresenceToTable);
function accept(next) {
  if (state && state.id === next.id && next.version < state.version) return;
  syncEmotes(next);
  const changed =
    state?.game?.phase !== next.game?.phase ||
    state?.game?.decision_player !== next.game?.decision_player;
  // a game just finished and saved: any flag it earned is announced (see loadMyFlags)
  // (not a puzzle of a Puzzle Rush: nothing of it is saved, and one ends every few seconds)
  const finished = state?.id === next.id && state.status === "playing" && ["round_over", "finished"].includes(next.status) && !next.spectator && !next.puzzle?.race;
  state = next;
  if (finished && typeof loadMyFlags === "function") setTimeout(loadMyFlags, 700);
  // (and any record it changed hands)
  if (finished && typeof checkRecords === "function")
    setTimeout(() => api("/api/leaderboards").then((boards) => ((leaderboardCache = boards), checkRecords(boards.records))).catch(() => {}), 900);
  renderVoidOffer();
  // pass & play: when the turn moves to someone else, the device is handed over
  if (next.local) holdForPass(next);
  else if (passShown || passPending !== null) {
    // (another table than the Pass & Play one last sat at: its "pass it on" card is not left up over this one)
    passShown = passPending = null;
    clearTimeout(passTimer);
    document.querySelector(".pass-shade")?.remove();
  }
  if (next.spectator) {
    // spectators see no hidden cards from any seat, so whose hand sits at the bottom is theirs to pick
    next.viewer = Math.min(watchSeat, next.names.length - 1);
    // the table being watched closed: look for the players' next one
    if (next.status === "closed") followWatched();
  } else session.room_id = next.id;
  if (SIDE_PAGES.includes(page)) return;
  page = "room";
  if (changed) board.selected = [];
  renderRoom();
}
function enterRoom(next) {
  page = "room";
  markPatchSeen(); // playing on this patch: its notes are no longer news
  history.pushState({}, "", appPath(`/lobby/${next.id}`));
  board.selected = [];
  accept(next);
  if (next.resume_notice) toast(next.resume_notice);
  connectRoom(next.id);
}
async function resume(id = session.room_id) {
  leaveAfterSignIn = null;
  if (!id) return home();
  const epoch = tableEpoch;
  const next = await api(`/api/lobbies/${id}/state`);
  if (epoch === tableEpoch) enterRoom(next);
}
function renderRoom() {
  if (!state) return;
  document.title = `${state.name} · Golf`;
  if (!state.game) return waitingRoom();
  lobbyEmotesOpen = false; // (the waiting is over: its emote menu is not left open for the next lobby)
  closeSheetIfStale();
  renderBoard();
}
function closeSheetIfStale() {
  // keep an open rules sheet in step with the table: redrawn where it is, at
  // the scroll it was left at, rather than sliding in from the bottom again
  const player = sheetRoot.dataset.player;
  if (sheetRoot.hidden || player === undefined || player === "") return;
  const scroll = sheetRoot.querySelector(".sheet")?.scrollTop || 0;
  // where each rule (and section heading) was, so a rule turned on or off can
  // be seen gliding to its new section, and the others close up behind it
  const before = new Map(
    [...(sheetRoot.querySelectorAll?.("[data-flip]") || [])].map((node) => [node.dataset.flip, { top: node.getBoundingClientRect().top, on: node.dataset.on, gliding: node.classList.contains("gliding") }]),
  );
  sheetRoot.innerHTML = rulesSheet(Number(player));
  const sheet = sheetRoot.querySelector(".sheet");
  if (!sheet) return;
  sheet.classList.add("settled");
  sheet.scrollTop = scroll;
  glideRules(before);
}
// like a dragged card's shadow (.slot .shadow), offset down and a little right
// and softly blurred, but fainter: in the theme's shadow color at half strength.
// It reaches at most 1.2rem past the rule's right edge and 1.6rem below it,
// inside the sheet's 1.6rem padding, so the sheet's edge never cuts it off.
const ruleShadow = (node, lifted) => {
  const color = getComputedStyle(node).getPropertyValue("--shadow").trim() || "rgb(0 0 0 / 0.25)";
  return lifted
    ? `0.2rem 0.6rem 1rem color-mix(in srgb, ${color} 50%, transparent)`
    : "0rem 0rem 0rem transparent";
};
/** Each rule that moved starts where it was and glides to where it is now; the one
 * just turned on or off rides above the rest, on the sheet's own color. */
function glideRules(before) {
  if (!before.size || reducedMotion.matches) return;
  for (const node of sheetRoot.querySelectorAll("[data-flip]")) {
    const was = before.get(node.dataset.flip);
    if (!was || !node.animate) continue;
    const dy = was.top - node.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    // (the table's update can redraw the sheet again mid-glide: the rule keeps riding on top)
    const toggled = (node.dataset.on !== undefined && was.on !== node.dataset.on) || was.gliding;
    if (toggled) node.classList.add("gliding");
    // the rule turned on or off lifts off the sheet like a dragged card (the same
    // soft, offset shadow), glides, and settles back down as it lands
    const frames = toggled
      ? [
          { transform: `translateY(${dy}px)`, boxShadow: ruleShadow(node, false) },
          { offset: 0.22, boxShadow: ruleShadow(node, true) },
          { offset: 0.7, boxShadow: ruleShadow(node, true) },
          { transform: "none", boxShadow: ruleShadow(node, false) },
        ]
      : [{ transform: `translateY(${dy}px)` }, { transform: "none" }];
    node
      .animate(frames, {
        duration: toggled ? 520 : 380,
        easing: "cubic-bezier(0.3, 1.15, 0.5, 1)",
      })
      .finished.then(() => node.classList.remove("gliding"), () => {});
  }
}
function openRulesSheet(player) {
  openSheet(rulesSheet(player), player);
  const sheet = sheetRoot.querySelector?.(".rules-sheet");
  const at = rulesScroll.get(rulesScrollKey(player));
  if (sheet && at) sheet.scrollTop = at;
  // (drawn once more when it has risen, as a table update draws it)
  redrawRisenSheet(closeSheetIfStale);
}
/** One player's points in each finished game of the series, and their sum. */
function seriesTally(player, everyone = false) {
  const games = state.history || [];
  const total = games.reduce((sum, game) => sum + game.scores[player], 0);
  // the series so far: wins always, and the points total when that decides it
  const wins = games.filter((game) => game.winner === player).length;
  const points = state.series_mode === "points";
  const single = state.best_of === 1;
  // what is being played: how it is decided, how long it runs, which game this is, and its rules
  const style = state.best_of === null ? "Play until you leave" : single ? "Single game" : points ? "Total points" : "Best of";
  const length = state.best_of === null ? "No set length" : single ? "" : points ? `${state.best_of} games` : `${state.best_of} games · first to ${Math.floor(state.best_of / 2) + 1}`;
  // which game this is, of how many (an open-ended table has no "of")
  const number = games.length + (state.status === "playing" ? 1 : 0) || 1;
  const heading = state.best_of === null ? `Game ${number}` : `Game ${Math.min(number, state.best_of)} of ${state.best_of}`;
  const on = Object.values(state.rules || {}).filter((value) => value === true).length;
  const rules = state.house_rules ? "House rules" : on ? `${on} ${on === 1 ? "rule" : "rules"} in play` : "Vanilla";
  const kind = state.puzzle?.kind === "move" ? "Puzzles" : state.puzzle ? `Daily Puzzle #${state.puzzle.number}` : state.tournament ? e(state.tournament.name || "Tournament") : state.rated ? "Ranked" : "";
  // (the rules chip is a button: it puts this sheet away and brings up that player's rules in play)
  const pills =
    [kind, style, length].filter(Boolean).map((text) => `<span class="pill">${text}</span>`).join("") +
    `<button type="button" class="pill pill-btn" data-rules-player="${player}">${rules}${glyph("chevron.right", 11)}</button>`;
  if (state.puzzle?.kind === "move") {
    // (a rule puzzle: one move of yours, and the one rule it is about)
    const rule = catalog.find((item) => item.key === state.puzzle.rule);
    const line = player === 1 ? `${e(state.names[1])} makes no move, but its score counts` : "Find the move that gives the lowest margin on average";
    return `<div class="series-info"><h3>${kind}</h3><div class="meta">${difficultyPill(state.puzzle.difficulty)}<span class="pill">1 move</span><span class="pill">${state.puzzle.face_up} face up</span><button type="button" class="pill pill-btn" data-rules-player="${player}">${e(rule?.name || rules)}${glyph("chevron.right", 11)}</button></div><div class="tally plain" data-series-tally><div><span>${line}</span></div></div></div>`;
  }
  if (state.puzzle) {
    // (the puzzle runs a set number of moves each: PuzzleBot's last one ends the hand,
    // as does your last card turned face up)
    const g = state.game || {};
    const total = g.puzzle_moves ?? 0;
    const botLeft = g.bot_moves_left ?? 0;
    const left = player === 1 ? botLeft : Math.max(botLeft - (g.current === 1 && g.phase !== "over" ? 1 : 0), 0);
    const who = player === 1 ? e(state.names[1]) : player === state.viewer ? "You" : e(state.names[player]);
    const makes = player === 1 ? `${who} makes ${total} moves, then the hand ends` : `${who} get${player === state.viewer ? "" : "s"} ${total} moves, as ${e(state.names[1])} does`;
    const theme = state.puzzle.theme;
    const faceUp = theme?.face_up === 0 ? "All face down" : theme ? `${theme.face_up} face up each` : "";
    return `<div class="series-info"><h3>${kind}</h3><div class="meta"><span class="pill">${total} moves each</span>${faceUp ? `<span class="pill">${faceUp}</span>` : ""}<button type="button" class="pill pill-btn" data-rules-player="${player}">${rules}${glyph("chevron.right", 11)}</button></div><div class="tally plain" data-series-tally>${theme?.blurb ? `<div><span>${e(theme.blurb)}</span></div>` : ""}<div><span>${makes}</span></div>${player === 1 ? "" : `<div><span>${player === state.viewer ? "Your" : "Their"} last card turned face up ends the hand at once</span></div>`}<div class="total"><span>Moves left</span><b>${left} ${left === 1 ? "move" : "moves"}</b></div></div></div>`;
  }
  const tally = single
    ? ""
    : `<div class="tally plain" data-series-tally>${
        games.map((game) => `<div><span>Game ${game.round}</span><b>${game.scores[player]} pts</b></div>`).join("") ||
        "<div><span>No games finished yet</span></div>"
      }<div class="total"><span>Wins</span><b>${wins} ${wins === 1 ? "win" : "wins"}</b></div>${
        points ? `<div class="total more"><span>Total</span><b>${total} pts</b></div>` : ""
      }</div>`;
  // (`everyone`: your own sheet, and any sheet when you are watching, has every player at the table, set out as a saved match's card is)
  return `<div class="series-info"><h3>${heading}</h3><div class="meta">${pills}</div>${everyone ? tableSoFar() : tally}</div>`;
}
/** The games of this table so far for every player, as Match history draws a saved match: a column each, points by game, totals and wins. */
function tableSoFar() {
  const games = state.history || [];
  const match = {
    id: state.id,
    names: state.names,
    avatars: state.avatars || [],
    solo: !!state.solo,
    viewer: state.spectator ? null : state.viewer,
    winner: state.champion ?? null,
    rounds: games,
    points: state.names.map((_, p) => games.reduce((sum, game) => sum + game.scores[p], 0)),
    wins: state.names.map((_, p) => games.filter((game) => game.winner === p).length),
  };
  const card = matchArticleHtml(match, true);
  // (no winner to name while it is still being played)
  return match.winner === null ? card.replace(/<p class="match-winner">[^]*?<\/p>/, "") : card;
}
/** Whether a player's sheet has the whole table's games (tableSoFar) and not their own points alone:
 *  your own does, and so does anyone's when you are watching, who is no more one player than another. */
const wholeTable = (player) => !!state.spectator || player === state.viewer;
/** A player's record, shown over the table (tap a name tag, theirs or yours). */
function playerStatsSheet(player) {
  const id = state.player_ids?.[player];
  const color = colorFor(player);
  // (the sheet is in the player's own seat color, as their rules sheet is)
  openSheet(`<section class="sheet ${color} profile-sheet" role="dialog" aria-modal="true" aria-label="Player profile">
    <div class="sheet-head"><h2>${e(state.names[player])}</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div data-profile-sheet="${e(id || "")}">${id ? `<div class="loading">Loading…</div>` : seriesTally(player, wholeTable(player))}</div>
  </section>`);
  if (!id) return;
  fetchProfile(id)
    .then(({ profile, stats }) => {
      const holder = [...(sheetRoot.querySelectorAll?.("[data-profile-sheet]") || [])].find((el) => el.dataset.profileSheet === id);
      if (!holder) return;
      // (the name at the table is the one they are playing under)
      profile.label = profile.label || state.names[player];
      profile.avatar = profile.avatar || state.avatars?.[player] || null;
      const opts = { accent: color, tone: color, heading: sectionTitle, sheet: true, extra: seriesTally(player, wholeTable(player)) };
      profileShown = { profile, stats, opts };
      fillSheet(holder, profileHtml(profile, stats, opts), () => sheetRoot.querySelector(".profile-sheet .sheet-head h2")?.replaceChildren());
    })
    .catch((error) => {
      const holder = sheetRoot.querySelector?.("[data-profile-sheet]");
      if (holder) fillSheet(holder, `${seriesTally(player, wholeTable(player))}<p class="hint dark">${e(error.message)}</p>`);
    });
}
/**
 * Anyone's record, opened from Aces (or a name tag's View stats): their card
 * (MMR, streak, records held), then their numbers, and how you've done against them.
 */
async function playerSheet(id) {
  const me = myPlayerId();
  openSheet(`<section class="sheet c-p3 player-sheet" role="dialog" aria-modal="true" aria-label="Player stats">
    <div class="sheet-head"><h2 data-player-sheet-name>Player</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="player-card" data-player-card="${e(id)}"><div class="loading">Loading…</div></div>
    <div class="stack wide" data-player-stats="${e(id)}"><div class="loading">Loading stats…</div></div>
  </section>`);
  loadPlayerCard(id);
  const query = new URLSearchParams({ player: id, opponent: id === me ? "" : me, house_rules: "false" });
  let html;
  try {
    const result = await api("/api/stats?" + query);
    const title = sheetRoot.querySelector("[data-player-sheet-name]");
    if (title && result.player) title.textContent = result.player.profile.label;
    const versus = result.comparison?.head_to_head?.rounds ? statsTable([result.player, result.comparison], "head_to_head", "Head to head with you", "c-fw") : "";
    html = result.player
      ? `${versus}${statsTable([result.player], "overall", "Every game", "c-fw")}`
      : `<p class="hint dark">No saved games yet.</p>`;
  } catch (error) {
    html = `<p class="hint dark">${e(error.message)}</p>`;
  }
  const holder = [...(sheetRoot.querySelectorAll?.("[data-player-stats]") || [])].find((el) => el.dataset.playerStats === id);
  if (holder) fillSheet(holder, html);
}
/**
 * The popup's MMR and best 1v1 streak, drawn as rows of the PVP leaderboard,
 * and the records this player holds, drawn as the Records tab's cards.
 */
async function loadPlayerCard(id) {
  let card;
  try {
    card = await api(`/api/player-card?player=${encodeURIComponent(id)}`);
  } catch {
    card = null;
  }
  const holder = [...document.querySelectorAll("[data-player-card]")].find((el) => el.dataset.playerCard === id);
  if (!holder) return;
  if (!card) return void fillSheet(holder, `<p class="hint dark">Stats aren't available right now.</p>`);
  const row = (color, symbol, label, value) =>
    `<div class="list-item board-row ${color}"><span class="rank">${tilted(symbol, 30, { key: `card:${label}` })}</span><div class="grow"><strong>${label}</strong></div><b class="rate">${value}</b></div>`;
  const mmr = card.mmr == null ? "—" : `${statNumber(card.mmr)}${card.provisional ? "?" : ""}<small>MMR</small>`;
  const streak = `${icon("flame.fill", 22, { idle: false })}<span class="streak-num">${statNumber(card.pvp_streak)}</span>`;
  // (the server sends only the records linked to this player: theirs, or a game they played in)
  const held = heldRecordCards(card.records);
  const [played, unit] = timeParts(card.seconds_played || 0);
  const time = `${statNumber(played)}<small>${unit}</small>`;
  // Golfbot has no rating, streak or clock of its own: only its records
  const rows = id.startsWith("bot:") ? "" : `<div class="list leader-list">${row("c-p3", "crown.fill", "MMR", mmr)}${row("c-s4", "flame.fill", "Best PvP win streak", streak)}${row("c-s2", "hourglass", "Time played", time)}</div>`;
  fillSheet(
    holder,
    `${rows}${held.length ? `<h3 class="player-card-head">Records held</h3>${hugColumns(held)}` : `<p class="hint dark">No records held yet.</p>`}`,
  );
}
/**
 * Send one table action. Resolves true when the server accepted it.
 * The server refuses an action aimed at a table that has since changed. With
 * opts.stillLegal, such a refusal is not the end of it: the table is read
 * again and, while that check still passes, the action is sent once more.
 */
async function move(action, extra = {}, opts = {}) {
  if (busy || !state || state.void_offer) return false;
  // (the Tutorial's lesson may be one move alone: any other is turned away, and the coach says so)
  if (typeof tutorRefuses === "function" && tutorRefuses(action, extra)) return false;
  const roomId = state.id;
  let ok = false;
  busy = true;
  try {
    for (let attempt = 0; !ok; attempt++) {
      try {
        const next = await api(`/api/lobbies/${roomId}/action`, "POST", {
          action,
          version: state.version,
          ...extra,
        });
        if (session.room_id !== roomId) return false;
        ok = true;
        board.selected = [];
        accept(next);
        // after a flip the only card that can move is the one just revealed
        if (action === "flip" && next.game?.legal.swap.length === 1)
          board.selected = [[next.viewer, next.game.legal.swap[0]]];
      } catch (error) {
        let again = false;
        if (error.status === 409 && state) {
          try {
            accept(await api(`/api/lobbies/${state.id}/state`));
            again = attempt < 2 && session.room_id === roomId && !!opts.stillLegal?.();
          } catch {}
        }
        if (again) continue;
        toast(error.message);
        break;
      }
    }
  } finally {
    busy = false;
    if (state && page === "room") renderRoom();
  }
  return ok;
}
/**
 * The results' move on (Play again, Rematch, Ready, Next game). It answers the tap at once,
 * the button pressed in and held there until the table moves on, so it is never pressed twice
 * or left looking as if nothing happened. A move still on its way (the game's last, its answer
 * slower than the results) is waited for rather than the tap being lost to it.
 */
async function resultsMove(button, action) {
  button.disabled = true;
  button.classList.add("pending");
  const table = state?.id;
  const until = performance.now() + 8000;
  while (busy && performance.now() < until) await new Promise((done) => setTimeout(done, 40));
  let ok = false;
  try {
    if (state?.id === table) ok = await move(action);
  } finally {
    // Gone through, the results are drawn again as the table now is ("Waiting…"), or go with the
    // next deal. Turned away, or the table changed under it: the button is as it was, to be
    // pressed again (as it is too should the results somehow be left just as they were).
    if (button.isConnected && !button.closest(".leaving")) {
      button.disabled = false;
      button.classList.remove("pending");
    }
  }
  return ok;
}

/* ---------- debug: card gallery ---------- */
/**
 * Every card in one big grid, for checking card designs (debug servers only).
 * Drag a card about and it springs back to its place; double-click, or
 * double-tap, turns it over either way with the table's own flip.
 */
function cardGallery() {
  document.title = "Card gallery · Golf";
  const labels = { 1: "A", 11: "J", 12: "Q", 13: "K" };
  // each card exactly as a hand card on the table: its size, and the hand's
  // own slight tilts (in the same order, six to a hand)
  const cards = ["S", "H", "D", "C"].flatMap((suit, row) =>
    Array.from({ length: 13 }, (_, i) => {
      const card = { rank: i + 1, label: labels[i + 1] || String(i + 1), suit };
      const tilt = HAND_TILT[0][(row * 13 + i) % 6];
      return `<button type="button" class="slot gallery-slot is-face" style="--rot:${tilt}deg" aria-label="${e(cardName(card))}"><span class="shadow"></span><span class="card"><span class="card-flip">${faceHtml(card)}</span></span></button>`;
    }),
  );
  show(
    "cards",
    `<div class="page scroll">${subHeader("Card Gallery", undefined, "Drag cards around. Double-click (or double-tap) a card to turn it over.")}<div class="card-gallery">${cards.join("")}</div></div>`,
  );
}
const gallery = { drag: null, lastTap: null, top: 1 };
root.addEventListener("pointerdown", (event) => {
  const slot = event.target.closest?.(".gallery-slot");
  if (!slot || event.button > 0) return;
  event.preventDefault();
  const motion = motionFor(slot);
  gallery.drag = {
    slot,
    motion,
    pointer: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    fromX: motion.values.x?.value || 0,
    fromY: motion.values.y?.value || 0,
    moved: false,
  };
  slot.style.zIndex = String(++gallery.top); // the card in hand comes to the front
  try {
    slot.setPointerCapture(event.pointerId);
  } catch {}
  motion.to({ lift: 1, scale: 1.08 });
});
root.addEventListener("pointermove", (event) => {
  const drag = gallery.drag;
  if (!drag || event.pointerId !== drag.pointer) return;
  const dx = event.clientX - drag.startX,
    dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true;
  drag.motion.to({ x: drag.fromX + dx, y: drag.fromY + dy, lean: Math.max(-12, Math.min(12, event.movementX * 0.8)) });
});
function endGalleryDrag(event) {
  const drag = gallery.drag;
  if (!drag || event.pointerId !== drag.pointer) return;
  gallery.drag = null;
  drag.motion.to({ x: 0, y: 0, lift: 0, scale: 1, lean: 0 }); // let go: back to its place
  if (drag.moved || event.type === "pointercancel") return;
  // a second tap on the same card, soon after the first: turn it over
  const now = performance.now();
  const last = gallery.lastTap;
  if (last && last.slot === drag.slot && now - last.at < 350) {
    gallery.lastTap = null;
    haptic("flip");
    flipSlot(drag.slot, !drag.slot.classList.contains("is-face"));
  } else gallery.lastTap = { slot: drag.slot, at: now };
}
root.addEventListener("pointerup", endGalleryDrag);
root.addEventListener("pointercancel", endGalleryDrag);

/* ---------- account ---------- */
let googleScript = null;
let initializedGoogleNonce = null;
/**
 * A Sign in button: ours to look at, Google's to press. Google's own button is
 * laid invisibly over it (mountGoogleSignIn), so a tap goes straight to Google's
 * sign-in. Until that has loaded (or where it cannot), ours answers instead (signIn).
 */
function signInButton(cls, inner, attrs = "data-signin") {
  return `<span class="signin-wrap ${cls}"><button type="button" class="btn ${cls}" ${attrs}>${inner}</button><span class="google-cover" data-google-cover aria-hidden="true"></span></span>`;
}
/** Whether signing in is possible just now (false with a reason toasted when `say`). */
function canSignIn(say = false) {
  const app = session.account || !session.google_client_id ? null : inAppBrowser();
  const why = session.account
    ? ""
    : !session.google_client_id
      ? "Google sign-in is not available on this server yet. You can keep playing as a guest."
      : app
        ? `Google doesn't allow signing in from inside ${app}. Open Golf in Safari or Chrome to sign in.`
        : session.room_id && !canSignInDuringPractice()
          ? "Leave your current table before signing in."
          : null;
  if (why && say) toast(why);
  return why === null;
}
/**
 * The app whose own browser this page is open in (a link opened from Instagram, Snapchat
 * or Messenger stays inside the app), or null in a browser proper. Google refuses to sign
 * anyone in from an app's embedded browser, so those players are sent to Safari or Chrome.
 */
function inAppBrowser() {
  const agent = navigator.userAgent || "";
  if (homeScreenApp()) return null; // (Golf on the Home Screen is a web app of its own, not inside another)
  const known = [
    ["Messenger", /MessengerForiOS|Orca-Android/],
    ["Facebook", /FBAN|FBAV|FB_IAB/],
    ["Instagram", /Instagram/],
    ["Snapchat", /Snapchat/],
    ["TikTok", /TikTok|musical_ly|Bytedance/],
    ["LINE", /\bLine\//],
    ["X", /Twitter/],
    ["LinkedIn", /LinkedInApp/],
    ["Pinterest", /Pinterest/],
  ];
  const [name] = known.find(([, test]) => test.test(agent)) || [];
  if (name) return name;
  // on an iPhone, a browser that is not Safari's own (nor Chrome's, Firefox's…) is some app's; Android's engine says so itself
  if (/iPhone|iPad|iPod/.test(agent) && /AppleWebKit/.test(agent) && !/Safari\//.test(agent)) return "this app";
  if (/Android/.test(agent) && /; wv\)/.test(agent)) return "this app";
  return null;
}
/** Lay Google's button over every Sign in button on the screen. */
async function mountGoogleSignIn() {
  const covers = () => [...document.querySelectorAll("[data-google-cover]")];
  if (!covers().length || !canSignIn()) return false;
  try {
    if (!window.google?.accounts?.id) {
      googleScript ??= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onload = resolve;
        script.onerror = () => reject(new Error("Google sign-in could not load. You can keep playing as a guest."));
        document.head.appendChild(script);
      });
      await googleScript;
    }
    if (!canSignIn()) return false;
    if (initializedGoogleNonce !== session.google_nonce) google.accounts.id.initialize({ client_id: session.google_client_id, nonce: session.google_nonce, callback: googleSignedIn });
    initializedGoogleNonce = session.google_nonce;
    for (const cover of covers()) {
      const host = cover.parentElement;
      if (cover.dataset.mounted === session.google_nonce || !host.offsetWidth) continue;
      cover.dataset.mounted = session.google_nonce;
      cover.textContent = "";
      // Google draws its button 44px high and up to 400px wide; it is stretched to
      // cover the whole of ours, so a tap anywhere on ours is a tap on Google's
      const width = clamp(Math.round(host.offsetWidth), 200, 400);
      cover.style.width = `${width}px`;
      cover.style.setProperty("--gx", (host.offsetWidth / width).toFixed(3));
      cover.style.setProperty("--gy", (host.offsetHeight / 44).toFixed(3));
      google.accounts.id.renderButton(cover, { theme: "outline", size: "large", text: "signin_with", shape: "pill", width });
    }
    return true;
  } catch (error) {
    googleScript = null;
    return false;
  }
}
/** Our own Sign in button was pressed (Google's was not over it): say why not, or ask Google to prompt. */
async function signIn() {
  if (!canSignIn(true)) return;
  if (!(await mountGoogleSignIn()) || !window.google?.accounts?.id) return toast("Google sign-in could not load. You can keep playing as a guest.");
  // (the tap came before Google's button lay over ours; it does now) Google is asked to
  // prompt meanwhile, and where it will not (Safari, mostly) the player is told to tap again
  google.accounts.id.prompt((moment) => {
    if (moment?.isNotDisplayed?.() || moment?.isSkippedMoment?.()) toast("Tap Sign in once more to continue with Google.");
  });
}
/** Google has signed the player in: the session becomes their account's. */
async function googleSignedIn({ credential }) {
  try {
    const keep = { username: session.username, avatar: session.avatar };
    const epoch = tableEpoch,
      roomId = session.room_id;
    const next = await api("/api/auth/google", "POST", { credential, csrf_token: session.csrf_token });
    const currentRoom = session.room_id;
    session = { ...next, ...keep };
    if (next.account?.display_name) saveName(next.account.display_name);
    syncPrefs();
    if (pendingLeaveResolve) resolveLeavePrompt("signedin"); // (the "sign in to keep your streak" card)
    if (epoch !== tableEpoch || currentRoom !== roomId) {
      session.room_id = currentRoom;
      return;
    }
    // a new account picks its unique name before anything else
    if (!session.account.unique_name) uniqueNameSheet();
    else {
      if (!(await finishPracticeSignIn())) signedIn();
      // (an account from before, signed in after opening a friend's invite link)
      if (invitedBy() && invitedBy() !== session.account.unique_name) setTimeout(() => acceptInvite(invitedBy()), 1500);
      else setInvitedBy(null);
    }
  } catch (error) {
    toast(error.message);
  }
}
/** Signed in, with a unique name: say so, and show what is on screen as theirs. */
function signedIn() {
  toast("Signed in as @" + session.account.unique_name);
  if (page === "home") {
    redrawPane(homeTab);
    loadTab(homeTab);
  }
}
/** A new account chooses the unique name its games are kept under. */
function uniqueNameSheet() {
  openSheet(`<section class="sheet c-p1" role="dialog" aria-modal="true" aria-label="Choose your unique name">
    <div class="sheet-head"><h2>Choose your unique name</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <p>This identifies you in Aces across all your display names. Pick once; your display name can change whenever you play.</p>
    <form id="account-name-form" class="stack" style="margin-top:2rem">${field("Unique Name", `<input name="unique_name" aria-label="Unique name" minlength="3" maxlength="12" pattern="[a-zA-Z0-9_]{3,12}" autocomplete="username" autocapitalize="none" spellcheck="false" required>`, "character.cursor.ibeam")}<p class="hint" style="color:var(--p1)">3–12 letters, numbers or underscores (no emoji). Names are lowercase and unique.</p><button type="submit" class="btn c-p1">Save unique name</button></form>
  </section>`);
}
/** Signed in: who as, and the way out. */
function accountSheet() {
  const account = session.account;
  if (!account) return;
  openSheet(`<section class="sheet c-p1" role="dialog" aria-modal="true" aria-label="Your account">
    <div class="sheet-head"><h2>${account.unique_name ? `@${e(account.unique_name)}` : "Your account"}</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <p>Your games are kept under this unique name in Aces, on every device you sign in on. Your display name at the table can change whenever you like.</p>
    <div class="menu-list" style="margin-top:1.6rem"><button type="button" class="btn c-p2" data-signout>${tilted("rectangle.portrait.and.arrow.right", 26)} Sign out</button></div>
  </section>`);
}
document.addEventListener("submit", async (event) => {
  if (event.target.id !== "account-name-form") return;
  event.preventDefault();
  try {
    const keep = { avatar: session.avatar };
    const epoch = tableEpoch,
      roomId = session.room_id;
    // (brought here by a friend's invite link: the server makes the two friends)
    const next = await api("/api/account/name", "POST", { unique_name: new FormData(event.target).get("unique_name"), invited_by: invitedBy() || undefined, csrf_token: session.csrf_token });
    const currentRoom = session.room_id;
    session = { ...next, ...keep };
    setInvitedBy(null);
    // a new account's display name starts as its unique name (changed whenever they like)
    if (next.account?.display_name) saveName(next.account.display_name);
    closeSheet();
    if (next.invited_by) setTimeout(() => toast(`You and @${next.invited_by.unique_name} are now friends!`), 1800);
    if (epoch !== tableEpoch || currentRoom !== roomId) {
      session.room_id = currentRoom;
      return;
    }
    if (!(await finishPracticeSignIn())) signedIn();
  } catch (error) {
    toast(error.message);
  }
});
/** One saved match: its games and who won each, as Match history lists it. */
/** A player in a saved match by name, their avatar before it in their seat's color (and the star, if it is you). */
/** A player in a saved match: their avatar and name, a button to their profile (where they have one to open). */
function matchPlayer(match, seat) {
  const id = match.participants?.[seat]?.id;
  const inner = `${matchAvatar(match, seat)}${nameMark(id, match.viewer === seat)}${e(match.names[seat])}`;
  // (Pass & Play's seats are all one device's: no one's profile)
  return id && !String(id).startsWith("local:")
    ? `<button type="button" class="mt-player c-s${seat % 8}" data-stats-player="${e(id)}" aria-label="${e(match.names[seat])}'s profile">${inner}</button>`
    : `<span class="mt-player c-s${seat % 8}">${inner}</span>`;
}
/** Points written the table's way, on one line: the number as a sticker with a small "pts" after it, in that seat's color. */
const ptsInline = (score, key, seat = 0) =>
  `<span class="pts-inline c-s${seat % 8}" aria-label="${e(String(score))} points">${stickerText(String(score), { idle: false, key })}${stickerText("pts", { cls: "pts", idle: false, key: `${key}:pts` })}</span>`;
/** A player's avatar in a saved match (yours, as it is now, where an older match saved none), in their seat's color. */
function matchAvatar(match, seat) {
  const avatar = match.avatars?.[seat] || (match.solo && seat === 1 ? "golfbot" : match.viewer === seat ? session.avatar : null);
  return `<span class="mt-ava">${avatar ? icon(avatarIcon(avatar), 17, { idle: false }) : icon("person.fill", 15, { idle: false })}</span>`;
}
/** A saved match's chips: when it ended, what kind it was, how long, how it ended, and its patch. */
function matchMetaHtml(saved) {
  const match = {
    ...saved,
    names: saved.names.map((name, seat) => (saved.solo && seat === 1 ? "Golfbot" : name)),
  };
  const status = match.voided
    ? "Voided"
    : {
        finished: "Completed",
        in_progress: "In progress",
        abandoned: "Abandoned",
        interrupted: "Interrupted by server restart",
      }[match.status] || match.status;
  const ended = match.last_game_ended_at || Math.max(...match.rounds.map((game) => game.ended_at || 0)) || match.updated_at;
  return `<div class="meta"><span class="pill">${e(dateLabel(ended))}</span>${match.solo ? `<span class="pill">Vs Golfbot</span>` : ""}<span class="pill">${e(matchLength(match))}</span><span class="pill">${e(status)}</span><span class="pill">${e(match.patch || "Earlier patches")}</span></div>`;
}
/**
 * A saved match as a card: its name and chips, who won, and its table (a row a game, then
 * the totals). `bare`: only the result and the table, for a sheet that is the card itself.
 * A match of more than `eager` games leaves its table to be drawn later, a few rows at a
 * time (see fillMatchBody): the space it will take is held meanwhile.
 */
function matchArticleHtml(saved, bare = false, eager = Infinity) {
  const match = shownMatch(saved);
  const winner = match.winner === null ? "No overall winner" : match.names[match.winner];
  let table;
  if (match.rounds.length > eager) {
    lazyMatches.set(String(match.id), saved);
    // (as tall as the table will be: its head, a row a game, the totals and the wins)
    table = `<div class="match-lazy" data-match-body="${e(match.id)}" data-keep="match:${e(match.id)}:${match.rounds.length}" style="min-height:${Math.round((match.rounds.length + 2) * matchRowHeight.row + matchRowHeight.head)}px"><p class="loading">Loading games…</p></div>`;
  } else table = matchTableHtml(match);
  return `${bare ? "" : `<article class="panel c-fw"><h2>${e(match.lobby_name)}</h2>`}${bare ? "" : matchMetaHtml(saved)}<p class="match-winner">${tilted("trophy.fill", 22, { style: "--fill:var(--p3);--stroke:var(--paper)" })}<span>Overall winner:</span>${match.winner === null ? e(winner) : matchPlayer(match, match.winner)}</p>${table}${bare ? "" : "</article>"}`;
}
/** A saved match as it is shown: Golfbot under its own name. */
const shownMatch = (saved) => ({ ...saved, names: saved.names.map((name, seat) => (saved.solo && seat === 1 ? "Golfbot" : name)) });
/** The rows of a match's table for its games from `from` up to (not including) `to`. */
const matchRowsHtml = (match, from = 0, to = Infinity) =>
  match.rounds
    .slice(from, to)
    .map((game) => `<tr><th scope="row">${game.round}</th>${game.scores.map((score, p) => `<td>${ptsInline(score, `mh:${match.id}:${game.round}:${p}`, p)}</td>`).join("")}<td>${game.winner === null ? "Draw" : matchPlayer(match, game.winner)}</td></tr>`)
    .join("");
/**
 * A match's table (`match` as shownMatch gives it): a row a game, then the totals and the
 * wins. With `to`, one part of it: the games from `from` up to (not including) `to`, under
 * the table's head if they are its first and over its totals if they are its last. Each
 * part is a table of its own in a box of its own: a later part goes under the first in
 * the same frame, with the first one's `columns` (see matchColumns), so the parts read
 * as one table; and its box (.match-rows) the browser leaves undrawn while it is off the
 * screen. (Not the first part's: its columns are the measure of the others, so it is
 * always laid out.)
 */
function matchTableHtml(match, from = 0, to = Infinity, columns = null) {
  const head = from ? "" : `<thead><tr><th scope="col">Game</th>${match.names.map((name, p) => `<th scope="col">${matchPlayer(match, p)}</th>`).join("")}<th scope="col">Winner</th></tr></thead>`;
  const foot = to < match.rounds.length ? "" : `<tfoot><tr><th scope="row">Total</th>${match.points.map((score, p) => `<td>${ptsInline(score, `mh:${match.id}:total:${p}`, p)}</td>`).join("")}<td></td></tr><tr><th scope="row">Wins</th>${match.wins.map((wins) => `<td>${wins}</td>`).join("")}<td></td></tr></tfoot>`;
  const part = from ? ` match-part"><colgroup>${columns.cols.map((width) => `<col style="width:${width}px">`).join("")}</colgroup>` : `">`;
  const table = `<table class="match-table${part}${head}<tbody>${matchRowsHtml(match, from, to)}</tbody>${foot}</table>`;
  if (to === Infinity) return `<div class="table-wrap">${table}</div>`;
  // (about as tall as it will be, for while it is off the screen and not laid out)
  const tall = Math.round((Math.min(to, match.rounds.length) - from + (foot ? 2 : 0)) * matchRowHeight.row + (from ? 0 : matchRowHeight.head));
  return from ? `<div class="match-rows" style="contain-intrinsic-block-size:auto ${tall}px;width:${columns.width}px">${table}</div>` : `<div class="table-wrap"><div>${table}</div></div>`;
}
/** How wide the first part of a match's table came out, and each of its columns: what its later parts are given. */
function matchColumns(wrap) {
  const first = wrap.querySelector("table");
  const width = first.getBoundingClientRect().width;
  // (as laid out, not as drawn: a page still coming in is drawn a little smaller than it is)
  const drawn = first.offsetWidth && Math.abs(width / first.offsetWidth - 1) > 0.002 ? width / first.offsetWidth : 1;
  return { width: width / drawn, cols: [...first.querySelectorAll("thead th")].map((cell) => cell.getBoundingClientRect().width / drawn) };
}
/** The later parts of this table, given its first part's columns as they are now. */
function alignMatchParts(wrap) {
  const parts = wrap.querySelectorAll(".match-part");
  if (!parts.length) return;
  const columns = matchColumns(wrap);
  for (const part of parts) {
    part.parentElement.style.width = `${columns.width}px`;
    [...part.querySelectorAll("col")].forEach((col, i) => (col.style.width = `${columns.cols[i]}px`));
  }
}
// (whenever the first part comes out another width: the screen turned, or it was measured
// before it had come near the screen and been laid out in full)
const matchPartsSized =
  typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const wrap = entry.target.closest(".table-wrap");
          if (wrap) alignMatchParts(wrap);
          else matchPartsSized.unobserve(entry.target);
        }
      })
    : null;
// (and when a font the tables are lettered in arrives: the first part may be off the screen
// then, where its new width goes unseen until it is next laid out)
if (typeof document !== "undefined") document.fonts?.addEventListener?.("loadingdone", () => root.querySelectorAll?.(".match-lazy > .table-wrap").forEach(alignMatchParts));
/*
 * Match tables drawn lazily. A long list of matches (Solo's can hold hundreds of games in
 * a dozen cards) took over a second to draw in one go, and the page stood still for it. So
 * a card comes with its head only and the room for its table, and the table is drawn when
 * the card nears the screen: a part at a time, a slice a frame, so nothing ever waits on
 * it. (Each part is a table of its own: rows added to a table already on the page have
 * the whole of it laid out again, every time. And each is in a box the browser skips
 * while it is off the screen: anything moving on the page, a sticker's idle sway, had
 * every row near the screen painted again with every frame.) A table once drawn stays
 * drawn when its page is drawn again (see data-keep in morph).
 */
const lazyMatches = new Map(); // a saved match's id -> the match, for the cards whose tables are still to be drawn
const matchRowHeight = { row: 38, head: 36 }; // px: a guess until the first table is in, then measured from it
const MATCH_ROWS_AT_ONCE = 20;
const MATCH_SLICE_MS = 4; // how long a slice may draw for before the frame is given back
const matchFills = new WeakMap(); // a card's table-to-be -> {id, done: the games drawn so far}
const matchFillQueue = [];
let matchFillTimer = 0;
/** Draw this card's table, in its turn. */
function fillMatchBody(el) {
  if (!el || el.dataset.filled !== undefined || matchFillQueue.includes(el)) return;
  matchFillQueue.push(el);
  if (!matchFillTimer) matchFillTimer = afterFrame(runMatchFills);
}
const afterFrame = (work) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(work) : setTimeout(work, 16)) || 1;
function runMatchFills() {
  matchFillTimer = 0;
  // (a page sliding in or out has the frame to itself)
  if (typeof pager !== "undefined" && (pager.cur || slideQueued)) return void (matchFillTimer = setTimeout(runMatchFills, 120));
  const until = performance.now() + MATCH_SLICE_MS;
  do {
    const el = matchFillQueue[0];
    if (!el || fillMatchRows(el)) matchFillQueue.shift();
  } while (matchFillQueue.length && performance.now() < until);
  if (matchFillQueue.length) matchFillTimer = afterFrame(runMatchFills);
}
/** The next part of this card's table: true once it is whole, or there is nothing to draw it into. */
function fillMatchRows(el) {
  const id = el.dataset.matchBody;
  const saved = lazyMatches.get(id);
  if (!el.isConnected || !saved) return true;
  const match = shownMatch(saved);
  const games = match.rounds.length;
  let fill = matchFills.get(el);
  const wrap = fill?.id === id ? el.querySelector(".table-wrap") : null;
  if (!wrap) {
    matchFills.set(el, (fill = { id, done: Math.min(MATCH_ROWS_AT_ONCE, games) }));
    el.innerHTML = matchTableHtml(match, 0, fill.done);
    // (its later parts keep to this one's columns)
    if (fill.done < games) matchPartsSized?.observe(el.querySelector("table"));
  } else {
    const to = Math.min(fill.done + MATCH_ROWS_AT_ONCE, games);
    wrap.insertAdjacentHTML("beforeend", matchTableHtml(match, fill.done, to, matchColumns(wrap)));
    fill.done = to;
    // (the parts before it, to the same columns: the first may have come out another width since they were made)
    alignMatchParts(wrap);
  }
  if (fill.done < games) return false;
  el.dataset.filled = "";
  el.style.minHeight = "";
  // (how tall a row really is here, and the rest of a table, for the room the next cards hold)
  const row = el.querySelector("tbody tr")?.offsetHeight;
  if (row > 0) Object.assign(matchRowHeight, { row, head: Math.max(0, el.offsetHeight - (games + 2) * row) });
  return true;
}
/** The tables still to be drawn in `scope`: each as its card nears the screen (`now`: all of them, one after another). */
const matchBodiesSeen =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            matchBodiesSeen.unobserve(entry.target);
            fillMatchBody(entry.target);
          }
        },
        { rootMargin: "700px 0px" },
      )
    : null;
function watchMatchBodies(scope, now = false) {
  const waiting = [...(scope?.querySelectorAll?.("[data-match-body]:not([data-filled])") ?? [])];
  if (now || !matchBodiesSeen) return waiting.forEach(fillMatchBody);
  matchBodiesSeen.disconnect();
  waiting.forEach((el) => matchBodiesSeen.observe(el));
}
/* ---------- match history ----------
   Split three ways: tables between players, games against Golfbot, and tournaments.
   It is laid out and moves as the home screen does, on the home screen's own parts: its
   three lists are pages side by side (tabs.js: the stage, the pager, `deck`), swiped or
   tapped between on the home screen's navigation bar at the foot of the screen. */
const LIST_TABS = [
  { key: "pvp", label: "PvP", symbol: "figure.2", color: "c-p2" },
  { key: "tournament", label: "Tournaments", symbol: "trophy.fill", color: "c-p3" },
  { key: "solo", label: "Solo", symbol: "dumbbell.fill", color: "c-s4" },
];
let historyTab = "pvp";
const historyIndex = (tab) => Math.max(0, LIST_TABS.findIndex((item) => item.key === tab));
/** Each list as last fetched: {matches, offset, cups (Tournaments), error}, by list. */
let historyLists = {};
const historyRequests = {};
const historyLoaded = (tab) => !!historyLists[tab];
const HISTORY_INTRO = { pvp: "Completed games between players, newest first.", solo: "Completed games against Golfbot, newest first.", tournament: "Finished tournaments, newest first. Tap one for its bracket." };
/** One list's page: its name on an arch like a home tab's, then its matches. */
function historyPaneHtml(tab) {
  const list = historyLists[tab];
  // (each list under its own name: PvP History, Tournament History, Solo History)
  const title = { pvp: "PvP History", tournament: "Tournament History", solo: "Solo History" }[tab];
  const head = tabTitle(title, list && !list.error ? HISTORY_INTRO[tab] : "", `history:${tab}`);
  const open = session.room_id ? `<p class="hint dark">Your table is still open — head back any time.</p>` : "";
  if (!list) return `<div class="tab-body history-body">${head}<div class="loading">Loading match history…</div></div>`;
  if (list.error) return `<div class="tab-body history-body">${head}<p class="empty">${e(list.error)}</p><button type="button" class="btn small c-fw" data-history-retry="${tab}">Try again</button></div>`;
  // (the Tournaments list opens with the finished tournaments themselves, then their matches)
  const finished = tab === "tournament" ? tournamentRows(list.cups || []) : "";
  const none = { pvp: "No games between players yet.", solo: "No games against Golfbot yet. Finish one to see it here.", tournament: finished ? "" : "No tournament has finished yet." }[tab];
  // (the first couple of cards whole when they are short; every other table is drawn as its card nears the screen)
  const matches = list.matches.map((match, i) => matchArticleHtml(match, false, i < 2 ? 10 : 0)).join("") || (none ? `<p class="hint">${none}</p>` : "");
  // (older matches load by themselves as the end of the list scrolls into view: see watchHistoryEnd)
  const more = list.offset !== null ? `<p class="loading history-end" data-history-end>Loading older matches…</p>` : "";
  return `<div class="tab-body history-body">${head}${open}<div class="stack wide">${finished ? `<div class="list">${finished}</div>${list.matches.length ? sectionTitle("Tournament Matches") : ""}` : ""}${matches}${more}</div></div>`;
}
/** Fetch a list (`more`: its next older matches), then draw it in once the screen is at rest. */
async function loadHistoryList(tab, more = false) {
  const request = (historyRequests[tab] = (historyRequests[tab] || 0) + 1);
  const was = historyLists[tab];
  try {
    const [result, cups] = await Promise.all([
      // (a dozen at a time: the next dozen as the end of the list comes into view)
      api(`/api/history?kind=${tab}&limit=12&offset=${more ? was?.offset ?? 0 : 0}`),
      tab === "tournament" && !more ? loadTournamentHistory() : null,
    ]);
    if (request !== historyRequests[tab]) return;
    historyLists[tab] = { matches: [...(more ? was?.matches || [] : []), ...result.matches], offset: result.next_offset, cups: cups || was?.cups || [] };
  } catch (error) {
    if (request !== historyRequests[tab]) return;
    if (more || !was || was.error) historyLists[tab] = { ...(more ? was : {}), error: error.message };
  }
  if (deck !== "history") return;
  whenHomeQuiet(`draw:${tab}`, () => {
    redrawPane(tab);
    watchHistoryEnd();
  });
  refreshParked([tab]);
}
/* Match history loads lazily: a list's first matches when it is first shown, and its
   older ones as the end of the list scrolls into view (as Your Matches on Play does). */
const historyEnd =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && loadOlderHistory(), { rootMargin: "400px 0px" })
    : null;
let historyLoadingMore = false;
function watchHistoryEnd() {
  const pane = page === "history" ? root.querySelector(".tab-pane:not(.leaving):not(.neighbor):not(.parked):not(.staged)") : null;
  // (and the tables of the list showing, each as its card nears the screen)
  if (pane) watchMatchBodies(pane);
  if (!historyEnd) return;
  historyEnd.disconnect();
  const end = pane?.querySelector("[data-history-end]");
  if (end) historyEnd.observe(end);
}
async function loadOlderHistory() {
  const tab = historyTab;
  const list = historyLists[tab];
  if (historyLoadingMore || page !== "history" || !list || list.offset == null || list.error) return;
  historyLoadingMore = true;
  try {
    await loadHistoryList(tab, true);
  } finally {
    historyLoadingMore = false;
  }
}
/** The Match history page, on the list last looked at. */
function historyPage() {
  document.title = "Match history · Golf";
  history.replaceState({}, "", appPath("/history"));
  if (page === "history" && deck === "history" && root.querySelector("[data-home]")) return;
  deck = "history";
  historyLists = {};
  lazyMatches.clear();
  const tab = historyTab;
  show(
    "history",
    `<div class="page home tabbed history-page" data-home data-tab="${tab}">${pageHead(`data-nav="${session?.room_id ? "resume" : "home"}"`)}<div class="tab-stage" data-tab-stage><section class="tab-pane entering" data-pane="${tab}" data-key="${tab}">${historyPaneHtml(tab)}</section></div><div class="home-dock list-dock" data-home-dock>${navBarHtml(LIST_TABS, historyIndex(tab), { kind: "list", label: "Show", noun: "list" })}</div></div>`,
  );
  placeTabArrows();
  // (the list showing first, then the others, so a swipe finds them ready)
  loadHistoryList(tab);
  // (the other lists load when they are first turned to, not now)
  warmPanes();
}
/** The bar flows to the list showing (and the screen holds still meanwhile), as the home screen's does. */
function flowHistoryBar() {
  flowNavBar(root.querySelector('[data-nav-bar="list"]'), LIST_TABS, historyIndex(historyTab), (ms) => {
    homeBusyFor(ms);
    homeMoving();
  });
}
/** A list tapped on the bar (or stepped to with its arrows): the bar goes first, then the page comes in. */
function historyGo(tab) {
  if (!LIST_TABS.some((item) => item.key === tab)) return;
  const shell = page === "history" && root.querySelector("[data-home]");
  if (!shell) return;
  if (tab !== historyTab) {
    historyTab = tab;
    flowHistoryBar();
    shell.dataset.tab = tab;
    queueSlide();
  } else window.scrollTo({ top: 0, behavior: reducedMotion.matches ? "instant" : "smooth" });
}
/** The list carried in by a swipe is now the one showing: the bar follows. */
function adoptHistoryList(p) {
  historyTab = p.tab;
  const follow = () => {
    if (!onDeck()) return;
    const holder = root.querySelector("[data-home]");
    if (holder) holder.dataset.tab = historyTab;
    if (root.querySelector('[data-nav-bar="list"] .tab-btn.on')?.dataset.listTab !== historyTab) flowHistoryBar();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(follow);
  else follow();
  haptic("snap");
  freshenPane(pager.cur?.el);
  // (the list now showing watches its own end)
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(watchHistoryEnd);
}

/* ---------- leaderboard (player stats) ---------- */
const statNumber = (value) =>
  value === null
    ? "—"
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
        value,
      );
/** A record of wins, losses and draws, each count with its letter: "12W-7L-1D". */
const recordText = (wins, losses, draws) => `${statNumber(wins ?? 0)}W-${statNumber(losses ?? 0)}L-${statNumber(draws ?? 0)}D`;
const statPercent = (value) =>
  value === null
    ? "—"
    : new Intl.NumberFormat(undefined, {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(value);
/** A length of time for the stats tables: "8.4 s", or "1 min 12 s" past a minute. */
const statSeconds = (value) =>
  value === null
    ? "—"
    : value < 60
      ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value)} s`
      : `${Math.floor(value / 60)} min ${Math.round(value % 60)} s`;
/* ---------- leaderboard & player stats ---------- */
// Filters work like the rule picker before a game: House (official stats) or
// any rules, and with House off each rule can be required or excluded.
const myPlayerId = () =>
  session.player_id || (session.account ? "account:" + session.account.id : "player:" + session.username);
/** The ranking: everyone with a matching game, best game win rate first. Guests share one row. */
/** The record cards a player holds (given only theirs), as the Records tab draws them. */
function heldRecordCards(records, { link = true } = {}) {
  return recordCards(records || {}, {}, { link })
    .filter(({ record }) => record)
    .map(({ html }) => html);
}
function ruleActivationsHtml(entry, scope, named = true) {
  const stats = entry[scope];
  if (!Array.isArray(stats.rule_activations))
    return `<p>Restart the game server to load rule activation stats.</p>`;
  // (`named`: with more than one player on the card, each table says whose it is)
  return `<div>${named ? `<h3>${e(entry.profile.label)}</h3>` : ""}${named && entry.profile.unique_name ? `<p>Display names: ${entry.profile.display_names.map(e).join(", ")}</p>` : ""}${named ? `<p>${stats.known_activation_games} games</p>` : ""}<div class="table-wrap"><table><thead><tr><th>Rule</th><th>Games activated</th><th>Win rate</th></tr></thead><tbody>${stats.rule_activations.map((rule) => `<tr${rule.subrules?.length ? ` class="has-parts"` : ""}><th>${e(rule.name)}</th><td>${statPercent(rule.rate)} <small>(${rule.games})</small></td><td>${statPercent(rule.win_rate)}</td></tr>${(rule.subrules || []).map((part, i, parts) => `<tr class="sub-rule${i === parts.length - 1 ? " sub-last" : ""}"><th>${textSymbol("arrow.turn.down.right", "sub-rule-arrow")}${e(part.name)}</th><td>${statPercent(part.rate)} <small>(${part.games})</small></td><td>${statPercent(part.win_rate)}</td></tr>`).join("")}`).join("")}</tbody></table></div></div>`;
}
function statsTable(entries, scope, title, color) {
  const rating = (entry, kind) => {
    const shown = entry.ratings?.[kind];
    return shown ? `${statNumber(shown.rating)}${shown.provisional ? "?" : ""} <small>±${statNumber(shown.rd)} · ${recordText(shown.wins, shown.losses, shown.draws)}</small>` : "—";
  };
  const first = (wins, games, rate) => (games ? `${statPercent(rate)} <small>(${statNumber(wins)} of ${statNumber(games)})</small>` : "—");
  const metrics = [
    // the two Ranked ratings belong to the player, not to the games selected below
    ...(scope === "overall" && entries.some((entry) => entry.ratings)
      ? [
          ["MMR (series rating)", (s, entry) => rating(entry, "series")],
          ["Game rating", (s, entry) => rating(entry, "game")],
        ]
      : []),
    ["Games played", (s) => statNumber(s.rounds)],
    [
      "Game record",
      (s) => recordText(s.round_wins, s.round_losses, s.round_draws),
    ],
    ["Game win rate", (s) => statPercent(s.round_win_rate)],
    [
      "Series record · win rate",
      (s) =>
        `${recordText(s.match_wins, s.match_losses, s.match_draws)} · ${statPercent(s.match_win_rate)}`,
    ],
    ["Average points per game", (s) => statNumber(s.average_points)],
    ["Average opponent points", (s) => statNumber(s.average_opponent_points)],
    ["Went first", (s) => first(s.first_games, s.known_first_games, s.first_rate)],
    ["Win rate going first", (s) => first(s.first_wins, s.first_games, s.first_win_rate)],
    ["Win rate not going first", (s) => first(s.later_wins, s.later_games, s.later_win_rate)],
    ["Average turns per game", (s) => statNumber(s.average_turns ?? null)],
    ["Average time spent on move", (s) => statSeconds(s.average_move_seconds ?? null)],
    [
      "Average rules in play per game",
      (s) => statNumber(s.average_rules_in_play ?? null),
    ],
    [
      "Average point advantage",
      (s) =>
        s.average_advantage == null ? "—" : s.average_advantage.toFixed(2),
    ],
    ["Total points", (s) => statNumber(s.total_points)],
    [
      "Best / worst game",
      (s) => `${statNumber(s.best_round)} / ${statNumber(s.worst_round)}`,
    ],
  ];
  return `<section class="panel ${color} stats-card"><h2>${title}</h2>${entries.every((entry) => entry[scope].rounds === 0) ? `<p>No games match this selection.</p>` : ""}<div class="table-wrap"><table><thead><tr><th scope="col">Statistic</th>${entries.map((entry) => `<th scope="col">${entries.length > 1 ? e(entry.profile.label) : "Value"}</th>`).join("")}</tr></thead><tbody>${metrics.map(([label, value]) => `<tr><th scope="row">${label}</th>${entries.map((entry) => `<td>${value(entry[scope], entry)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>${entries.some((entry) => entry[scope].known_turn_games < entry[scope].rounds) ? `<p>Average turns excludes older games without turn records.</p>` : ""}${entries.some((entry) => entry[scope].ambiguous_matches) ? `<p>Games where the selected player holds more than one seat are excluded because those seats cannot be told apart.</p>` : ""}</section><section class="panel ${color} rule-activations stats-card"><h2>Rule Activations${entries.length === 1 && Array.isArray(entries[0][scope].rule_activations) ? ` · ${entries[0][scope].known_activation_games} games` : ""}</h2><div class="stack wide">${entries.map((entry) => ruleActivationsHtml(entry, scope, entries.length > 1)).join("")}</div></section>`;
}
const RULE_EXAMPLES = {
  royal_pairs: [["Queen pair earns one bonus swap", ["QH",null,null,"QS",null,null]], ["Jack pair earns one bonus swap", ["JH",null,null,"JS",null,null]]],
  angel_numbers: [
    ["666: every opponent's final score times 6", ["6H","6S","6D",null,null,null]],
    ["777: your final score divided by 7", ["7H","7S","7D",null,null,null]],
    ["888: every opponent's final score times 8", ["8H","8S","8D",null,null,null]],
    ["999: your final score divided by 9", ["9H","9S","9D",null,null,null]],
  ],
  king_queen: [["Same-color King-Queen column: 5 points", ["KH",null,null,"QD",null,null]], ["Different-color column: 15 points", ["KH",null,null,"QS",null,null]]],
  holdem: [["Five-card flush: -5 points", ["AH","3H","6H","8H","JH",null]], ["Five-card straight: -5 points", ["3H","4S","5D","6C","7H",null]], ["Full house: -5 points", ["3H","3S","3D","8C","8H",null]], ["Four of a kind: -5 points", ["4H","4S","4D","4C","AH",null]]],
  v10: [["10, J, Q in a V: final score divided by 5", ["10H",null,"JS",null,"QD",null]], ["Inverted V also counts", [null,"10H",null,"JS",null,"QD"]]],
  tricky_straights: [["Ascending 3-4-5: +5 to opponent", ["3H","4S","5D",null,null,null]], ["Descending 5-4-3: -3 from your score", ["5H","4S","3D",null,null,null]]],
  ripped_five: [
    ["The 5 of diamonds and a 5 in the opposite row cancel", ["5D",null,null,null,null,"5S"]],
    ["Already in a column pair, the 5 of diamonds still rips one more 5 in the opposite row", ["5D",null,null,"5H",null,"5S"]],
  ],
  roman_fives: [["8 + 4 + (-2) = 10 base points: final score divided by 2", ["8H",null,"2S",null,"4D",null]], ["Inverted V: 5 + 4 + A = 10", [null,"4S",null,"5D",null,"AH"]], ["Both Vs at once stack: final score divided by 4", ["6H","4S","AD","5C","3H","AS"]]],
  beggars: [["Your 10 is the unique highest visible value. Guess the chosen hidden card's rank before it flips", ["10H",null,null,null,null,null], ["3H",null,null,null,null,null], "Opponent: a correct guess trades your 10 for their lowest visible card after the reveal"]],
  four_kind: [["Four visible 4s may be arranged into two columns", ["4H","4S",null,"4D","4C",null]]],
  poisoned_card: [["First player to reveal all six during play: +1 before divisions", ["AH","3S","5D","7C","9H","KC"]]],
  suited_rows: [["Red row: middle 4 adds +4 to every opponent", ["AH","4H","8H",null,null,null]], ["Black row: middle 4 subtracts 4 from you", ["AS","4S","8S",null,null,null]]],
  all_in_color: [["All six red: every opponent's final score times 2", ["AH","3D","5H","7D","9H","KD"]], ["All six black: your final score divided by 2", ["AS","3C","5S","7C","9S","KC"]]],
  socialism: [["After the opening flips your 10 and Queen show the highest score: swap one of them for one of the lowest scorer's face-up cards", ["10H","QS",null,null,null,null], ["2C","AD",null,null,null,null], "The lowest scorer: their 2 or Ace can come to you"]],
  capitalism: [["After the opening flips your 2 and Ace show the lowest score: peek at any one face-down card", ["2C","AD",null,null,null,null]]],
  colorblind: [["All four suits: -4 points", ["2S","5H","8D","KC","3S","9H"]]],
  interlocking_tens: [["A column of 10s: lock any card on the table in place", ["10H",null,null,"10S",null,null]]],
  peeking_nines: [["A column of 9s: peek at any two face-down cards", ["9H",null,null,"9S",null,null]]],
  burn_card: [["Showing 30 or more (10 + 10 + 10): burn any card in a hand, once", ["10H","JS","QD",null,null,null]]],
  v3: [["A V of 8s: each is worth 0", ["8S",null,"8D",null,"8H",null]], ["Inverted V also counts", [null,"4S",null,"4D",null,"4H"]]],
  royal_rows: [["King, Queen and Jack in a row: each red card +2 to opponents, each black card -2 from you", ["QH","JS","KD",null,null,null]]],
  v_color: [["A red V: its lowest card, the 5, is added to every opponent", ["8H",null,"5D",null,"9H",null]], ["A black V: its lowest card, the 5, comes off your score", ["8S",null,"5C",null,"9S",null]]],
};
function exampleHand(cards) {
  return `<div class="example-hand" role="img" aria-label="${e(cards.map(value => value || "face down").join(", "))}">${cards.map(value => {
    const card = value ? {suit:value.slice(-1), label:value.slice(0,-1)} : null;
    return `<span class="example-card${card ? " is-face" : ""}" aria-hidden="true"><span class="card"><span class="card-flip">${faceHtml(card, false)}</span></span></span>`;
  }).join("")}</div>`;
}
const matchRuleExampleOpen = new Set();
let matchRuleExampleRoom = null;
function matchExampleKey(player, rule) {
  if (matchRuleExampleRoom !== state.id) {
    matchRuleExampleOpen.clear();
    matchRuleExampleRoom = state.id;
  }
  return `${player}:${rule}`;
}
/** A rule in full, for a hover: its explanation, then its sub rules (which a rule's card shows as stickers). */
function ruleHoverText(rule) {
  const variants = (typeof RULE_VARIANTS !== "undefined" && RULE_VARIANTS[rule.key]) || [];
  return [rule.description, ...variants.map(([, text]) => `${text}.`)].join(" ");
}
function ruleHelpCard(rule, {player = null, on = true, editable = false, toggle = "live", locked = false, flip = ""} = {}) {
  rule = ruleAsPlayed(rule);
  const inMatch = player !== null;
  const preview = inMatch ? state.game.rule_previews?.[player]?.[rule.key] : null;
  const active = inMatch && activeRules(player).includes(rule.key);
  // (only for your own hand, and only while the host allows score previews)
  const near = !active && inMatch && player === state.viewer && (state.game.near_rules || []).includes(rule.key);
  const token = inMatch ? `match-${player}-${rule.key}` : rule.key;
  const expanded = inMatch && matchRuleExampleOpen.has(matchExampleKey(player, rule.key));
  let examples;
  if (preview) {
    const participating = new Set(preview.indices);
    const cards = state.game.players[player].map((slot,index) =>
      participating.has(index) && slot.visible && slot.card ? slot.card.label + slot.card.suit : null);
    const caption = player === state.viewer ? "Your current cards" : `${state.names[player]}'s current cards`;
    examples = `<p class="example-caption">${e(caption)}</p>${exampleHand(cards)}${preview.note ? `<p class="example-caption">${e(preview.note)}</p>` : ""}`;
  } else {
    examples = (RULE_EXAMPLES[rule.key] || []).map(([caption,cards,other,otherCaption]) => `<p class="example-caption">${e(caption)}</p>${exampleHand(cards)}${other ? `<p class="example-caption">${e(otherCaption)}</p>${exampleHand(other)}` : ""}`).join("");
  }
  // (`toggle`: what its checkbox changes, the table's rules ("live") or the rules your puzzles may be
  // about ("puzzle", see puzzleRulesHtml); `locked`: on, and staying on, a House rule in puzzles)
  const check = locked
    ? `<span class="rule-check locked" role="img" aria-label="${e(rule.name)}: always in" title="House rules are always in">${icon("lock.fill", 22, { idle: false, sw: 2.5 })}</span>`
    : `<button type="button" class="rule-check" role="checkbox" aria-checked="${on}" ${toggle === "puzzle" ? "data-puzzle-addon" : "data-live-rule"}="${e(rule.key)}" data-enable="${!on}" aria-label="${e(rule.name)}">${icon(on ? "checkmark.circle.fill" : "circle.fill", 24, { idle: false, sw: 2.5, cls: on ? "" : "bare" })}</button>`;
  const flipKey = flip || (inMatch ? `rule:${rule.key}` : "");
  return `<div class="rule-card${on ? "" : " off"}"${flipKey ? ` data-flip="${e(flipKey)}" data-on="${on}"` : ""}><span class="rule-ico">${icon(rule.icon || RULE_ICON[rule.key] || "star.fill",30,{idle:false})}</span><div class="rule-help-copy"><strong>${e(rule.name)}${active ? ` <span class="pill rule-state active">active</span>` : near ? ` <span class="pill rule-state near">one move away</span>` : ""}</strong><p>${e(rule.description)}</p>${variantsHtml(rule.key)}<div class="rule-example" id="example-${e(token)}"${expanded ? "" : " hidden"}>${examples}</div></div><div class="rule-side">${editable || locked ? check : ""}<button type="button" class="rule-eye${expanded ? " c-p3" : ""}" data-rule-example="${e(token)}"${inMatch ? ` data-rule-player="${player}" data-rule-key="${e(rule.key)}"` : ""} aria-expanded="${expanded}" aria-controls="example-${e(token)}" aria-label="Show examples for ${e(rule.name)}">${icon("eye.fill",18,{idle:false})}<span class="rule-eye-label" aria-hidden="true">View</span></button></div></div>`;
}

let voidTimer;
function renderVoidOffer() {
  clearTimeout(voidTimer);
  let dialog = document.getElementById("void-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "void-dialog";
    // laid out like the Leave dialog: a stacked sticker on the left, the wide choice beside it
    dialog.className = "social-dialog leave-dialog";
    dialog.setAttribute("aria-label", "Void game offer");
    dialog.addEventListener("cancel", event => event.preventDefault());
    document.body.append(dialog);
  }
  const offer = state?.void_offer;
  if (!offer) { if (dialog.open) dialog.close(); delete dialog.dataset.offer; return; }
  const own = offer.by === state.viewer && !state.spectator;
  const expiry = typeof offer.expires_at === "number" ? offer.expires_at * 1000 : Date.parse(offer.expires_at);
  const seconds = Math.max(0, Math.min(30, Math.ceil((expiry - Date.now()) / 1000)));
  const signature = `${state.id}|${offer.by}|${offer.expires_at}`;
  if (dialog.dataset.offer !== signature) {
    dialog.dataset.offer = signature;
    dialog.innerHTML = `<h2>Void game &amp; end series early?</h2><p>${own ? "Waiting for your opponent." : `${e(state.names[offer.by])} wants to void this game and end the series early.`}</p><p><strong>NO RATING CHANGE.</strong> This game will not count. Completed rounds are preserved.</p><p>Play is paused. Offer expires in <b data-void-seconds></b>s.</p>${own || state.spectator ? "" : `<div class="dialog-actions signin-actions"><button type="button" class="close-btn c-p2" data-void-reply="decline">${icon("xmark.circle.fill", 30)}<span>${padTag("x")}Decline</span></button><button type="button" class="btn c-p3 grow" data-void-reply="accept">${tilted("eject.fill", 26)}<span>${padTag("y")}Accept</span></button></div>`}`;
  }
  dialog.querySelector("[data-void-seconds]").textContent = Number.isFinite(seconds) ? seconds : 30;
  if (!dialog.open) dialog.showModal();
  voidTimer = setTimeout(renderVoidOffer, 1000);
}

/* A signed-in player's settings follow their account: a device takes the
   account's when it has any, and otherwise gives it this device's. Every later
   change is saved to both. */
let prefsTimer;
function pushPrefs() {
  if (!session?.account) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    const preferences = accountPrefs();
    api("/api/account/preferences", "POST", { preferences })
      .then(() => {
        if (session) session.preferences = preferences;
      })
      .catch(() => {}); // still saved on this device
  }, 400);
}
function syncPrefs() {
  if (!session?.account) return;
  if (session.preferences) adoptPrefs(session.preferences);
  else pushPrefs();
  // (Your Deck as the account keeps it, told to the tables you sit at; an account that has
  // none yet is given this device's)
  if (loadDeck() && Object.keys(deckChoices).length) syncDeck();
  if (session.preferences && prefs.deck && session.preferences.deck !== prefs.deck) pushPrefs();
}
onPrefsSaved = pushPrefs;

/**
 * Solo (Practice streaks) and PVP (MMR): the leader's card up top, then every
 * player in a green row, styled like the Advanced stats ranking.
 */
function leaderboardBody(tab, result, moves = {}) {
  const solo = tab === "solo",
    puzzles = tab === "puzzles",
    rows = result[tab] || [];
  // (you, signed in or not: your row has the star; a friend's, the friend mark; and
  // everyone's avatar by their name: a plain figure for the Guest row, which is many)
  const mine = myPlayerId();
  // what the board is ranked by: under the board, as on the Records tab
  const ranked = puzzles
    ? "Ranked by Rule Puzzle level · All time"
    : solo
      ? "Ranked by best solo streak against Golfbot · All time"
      : "Ranked by MMR, the rating from Ranked series";
  const intro = `<p class="hint dark leader-foot">${ranked}${rows.some((row) => row.id?.startsWith("account:")) ? ". Tap a player for their full record." : ""}</p>`;
  if (!rows.length) {
    const [symbol, none, how] = puzzles
      ? ["puzzlepiece.fill", "puzzle levels", "Play Puzzles and find the best moves to level up and get on the board."]
      : solo
        ? ["flame.fill", "solo streaks", "Win games in a row against Golfbot to get on the board."]
        : ["trophy.fill", "rated results", "Finish a Ranked series to get on the board."];
    return `<section class="panel c-fw leader-empty">${tilted(symbol, 52, { key: "leader-empty" })}<p>No ${none} yet.</p><p class="hint dark">${how}</p></section>${intro}`;
  }
  const value = (row) => (puzzles ? row.level : solo ? row.best_streak : row.mmr);
  const record = (row) => `${statNumber(row.wins)}–${statNumber(row.losses)}–${statNumber(row.draws)}`;
  // PVP: W–L–D counts series; the games inside them are counted apart
  // (as a row shows a record: each number with what it counts, "12W–4L–1D")
  const tally = (of) => `${statNumber(of.wins)}W–${statNumber(of.losses)}L–${statNumber(of.draws)}D`;
  const gameRecord = (row) => (row.games ? `${statNumber(row.games.wins)}–${statNumber(row.games.losses)}–${statNumber(row.games.draws)}` : "—");
  // Puzzles: how many they have played, and how often their move was the best one
  const played = (row) => `${statNumber(row.puzzles)} ${row.puzzles === 1 ? "puzzle" : "puzzles"}`;
  const share = (score) => (score == null ? "–" : `${Math.round(score)}%`);
  const who = (row) => `${nameMark(row.id, row.id === mine)}${e(row.label)}`;
  const leader = rows[0];
  // (a signed-in player opens their profile; so does a debug server's demo player)
  const opens = (row) => row.id?.startsWith("account:") || row.id?.startsWith("demo:");
  const says = (row, rank) =>
    puzzles
      ? `${rank}. ${e(row.label)}, puzzle level ${value(row)}, ${played(row)}, best move ${share(row.best_score)}`
      : `${rank}. ${e(row.label)}, ${solo ? `best streak ${value(row)}, currently ${row.current_streak ?? 0}` : `${value(row)} MMR`}, ${solo ? "" : "series "}${record(row)}${solo ? "" : `, games ${gameRecord(row)}`}`;
  // what a player's row says under their name
  const under = (row) =>
    puzzles
      ? `<small>${played(row)}</small><small>Best move ${share(row.best_score)}</small>`
      : solo
        ? `<small>${tally(row)}</small>`
        : `<small>Series ${tally(row)}</small><small>Games ${row.games ? tally(row.games) : "—"}</small>`;
  // The leader's row is a row like the rest (their place, their name, what is under it, and a
  // tap opens them), but yellow, with a trophy where the others have their place, and what they
  // lead with is big, in sticker numerals: the best streak beside its flame, the level beside its puzzle piece, or the MMR.
  // What a player's row leads with, at its right end, big, in sticker numerals: in the row's own
  // color (the leader's yellow, the others' green). A rating has its unit, "MMR", stacked under
  // it, small (side by side they took room from the names); a level is written as it is on a
  // puzzle's result ("level" over it: see puzzleLevelBadgeHtml); a best streak stands by its
  // flame, in the flame's orange whoever's it is, over the run they are on now.
  // (a rating still settling is not marked here, as it is on a profile: its "?" crowded the numbers)
  const bigNumber = (row, key) => `<span class="lead-num">${stickerText(String(value(row)), { split: true, key })}</span>`;
  const rateHtml = (row, rank, color) => {
    const key = rank === 1 ? "leader-value" : `lb-value:${rank}`;
    if (puzzles) return `<b class="rate lead-rate ${color}">${puzzleLevelBadgeHtml(value(row), { color })}</b>`;
    if (!solo) return `<b class="rate lead-rate ${color}"><span class="lead-stack under">${bigNumber(row, key)}${stickerText("MMR", { cls: "pts", key: `${key}:unit` })}</span></b>`;
    // (and under their record, small, the run they are on now, by a small flame of its own: "now: 🔥 3".
    // The flame is lit as it is at the table: out at zero, and after a draw, since a second in a row ends it)
    const lit = (row.current_streak ?? 0) > 0 && row.draws_in_row !== 1;
    return `<b class="rate lead-rate ${color} streak-rate"><span class="streak-stack"><span class="streak-best">${rank === 1 ? icon("flame.fill", 30, { key: "leader-flame" }) : icon("flame.fill", 26, { idle: false })}${bigNumber(row, key)}</span><small class="streak-current${lit ? "" : " out"}" aria-hidden="true">now: ${icon("flame.fill", 13, { idle: false })}<span>${statNumber(row.current_streak ?? 0)}</span></small></span></b>`;
  };
  // How a player has moved on the board since it was last looked at (`moves`: see acesMoves in
  // tabs.js): a small pill on the card's top right corner, over its border. "+1" up a place,
  // "−2" down two, "NEW" for one who was not on it.
  const moved = (row) => {
    const move = moves[row.id];
    if (move === "new") return [`<span class="rank-move new c-s4">NEW</span>`, ", new on the board"];
    if (!move) return ["", ""];
    const far = Math.abs(move);
    return [`<span class="rank-move ${move > 0 ? "up c-fw" : "down c-p2"}">${move > 0 ? "+" : "−"}${far}</span>`, `, ${move > 0 ? "up" : "down"} ${far} ${far === 1 ? "place" : "places"}`];
  };
  const line = (row, rank, i, rate, look = "c-fw", place = stickerText(String(rank), { key: `lb-rank:${rank}` })) => {
    const tag = opens(row) ? "button" : "div";
    const attrs = opens(row) ? ` type="button" data-stats-player="${e(row.id)}"` : "";
    const [pill, told] = moved(row);
    return `<${tag}${attrs} class="list-item board-row ${look}${row.id === mine ? " mine" : ""}" style="--i:${i}" aria-label="${says(row, rank)}${told}">
        ${pill}<span class="rank">${place}</span>
        <div class="grow"><strong class="lb-name"><span class="lb-ava">${icon(row.avatar ? avatarIcon(row.avatar) : "person.fill", 16, { idle: false })}</span><span class="lb-who">${who(row)}</span></strong>${under(row)}</div>
        ${rate}${opens(row) ? glyph("chevron.right", 16) : ""}
      </${tag}>`;
  };
  const first = line(leader, 1, 0, rateHtml(leader, 1, "c-p3"), "c-p3 leader-row", tilted("trophy.fill", 30, { key: "leader-trophy" }));
  // (your own row is blue, the leader's yellow even when it is yours, everyone else's green)
  const list = rows
    .slice(1)
    .map((row, i) => {
      const color = row.id === mine ? "c-p1" : "c-fw";
      return line(row, i + 2, i + 1, rateHtml(row, i + 2, color), color);
    })
    .join("");
  return `<div class="list leader-list">${first}${list}</div>`;
}
/** Time in games, as a number and its unit: hours once there's an hour of it, else minutes. */
function timeParts(seconds) {
  if (seconds == null) return [0, "hrs"];
  if (seconds >= 3600) {
    const hours = Math.round((seconds / 3600) * 10) / 10;
    return [hours, hours === 1 ? "hr" : "hrs"];
  }
  const minutes = Math.round(seconds / 60);
  return [minutes, minutes === 1 ? "min" : "mins"];
}
const timeLabel = (seconds) => timeParts(seconds).join(" ");
/** Records: the all-time bests, one card each. */
function recordsBody(records = {}, personal = {}, fresh = []) {
  // (two columns of cards that each keep to their own height, as the Flags tab's do)
  return hugColumns(recordCards(records, personal, { fresh }).map(({ html }) => html));
}
/**
 * Every record's card, with the record it shows (null while nobody holds it). Under
 * each record that a player can hold, the viewer's own best (their PR), when they have one.
 */
function recordCards(records = {}, personal = {}, { link = true, fresh = [] } = {}) {
  // (`fresh`: the records with a new holder since Aces was last looked at; each has a NEW pill on its corner)
  const changed = new Set(fresh.map((key) => records[key]).filter(Boolean));
  // (which record each is, for the pill: it goes a few seconds after it has been seen, see tendRecordPills)
  const keyOf = new Map(Object.entries(records).map(([key, record]) => [record, key]));
  const mine = myPlayerId();
  const who = (record) => `${nameMark(record.id, !!record.id && record.id === mine)}${e(record.label)}`;
  const when = (at) => (at ? dateLabel(at, { month: "short", day: "numeric", year: "numeric" }) : "");
  const games = (n) => `${statNumber(n)} game${n === 1 ? "" : "s"}`;
  // the viewer's own best: a small box under the record's card, or a note that the
  // record is theirs (one reached first holds it, so an equal best only ties it)
  const pr = (key, record, mineBest, value, unit, text) => (recordValue) => {
    if (!mineBest) return "";
    if (record && personal.id && (record.id === personal.id || record.ids?.includes(personal.id)))
      return `<div class="record-pr held"><span class="record-pr-text">${youStar()}You hold this record</span></div>`;
    const tied = record && String(value) === String(recordValue);
    return `<div class="record-pr"><span class="record-pr-value"><span class="rv-num">${stickerText(String(value), { split: true, key: `record-pr:${key}` })}</span>${unit ? stickerText(unit, { cls: "pts", key: `record-pu:${key}` }) : ""}</span><span class="record-pr-text">${tied ? "Ties the record" : text}</span></div>`;
  };
  // A record held by a player names them on a line of their own under the number, with their
  // avatar, and the card opens their profile; the line under that says what they did.
  const card = (key, color, symbol, title, record, value, unit, detail, empty, note = "", mine = () => "") => {
    // (`link` off: on the holder's own profile sheet, where there is nowhere further to go)
    const holder = link && record?.id && record.label ? record.id : null;
    const line = record?.id && record.label ? `<p class="record-holder">${icon(avatarIcon(record.avatar || (record.id === "bot:golfbot" ? "golfbot" : null)), 22, { idle: false })}<strong>${who(record)}</strong></p>` : "";
    const tag = holder ? "button" : "section";
    return `<div class="record-slot ${color}" style="--i:${key}"><${tag}${holder ? ` type="button" data-stats-player="${e(holder)}" aria-label="${e(title)}: ${e(record.label)}'s profile"` : ""} class="panel ${color} record-card">${changed.has(record) ? `<span class="flag-new record-new c-s4" data-record-new="${e(keyOf.get(record) || "")}">NEW</span>` : ""}<span class="record-ico">${tilted(symbol, 40, { key: `record:${key}` })}</span><h3>${title}</h3>${
      record
        ? `<div class="record-value"><span class="rv-num">${stickerText(String(value), { split: true, key: `record-v:${key}` })}</span>${unit ? stickerText(unit, { cls: "pts", key: `record-u:${key}` }) : ""}</div>${line}<p>${line ? detail.replace(/^<strong>[\s\S]*?<\/strong>\s*/, "") : detail}</p>`
        : `<p class="hint dark">${empty}</p>`
    }${note ? `<p class="record-note">${note}</p>` : ""}</${tag}>${mine(value)}</div>`;
  };
  const days = (at) => Math.max(0, Math.floor((Date.now() / 1000 - at) / 86400));
  const { ai_vs_players: ai, luck, gospel, spectacle, recruit, upset, connected, daily_streak: daily } = records;
  // lowest total wins, so whoever has fewer points is ahead
  const aiLead = ai ? ai.player_points - ai.bot_points : 0;
  const { highest_mmr: elo, comeback, most_modifier: most, least_modifier: least, comeback_modifier: clutch, pvp_streak: streak, games_today: today, modifiers_in_game: stacked, most_time: hours, yapper, longest_pvp: marathon, bogey, lowest, party } = records;
  const [played, playedUnit] = timeParts(hours?.seconds);
  const P = personal;
  const plural = (n, one, many = one + "s") => (n === 1 ? one : many);
  const [myPlayed, myPlayedUnit] = timeParts(P.most_time?.seconds);
  const myLead = P.vs_cpu ? P.vs_cpu.bot_points - P.vs_cpu.player_points : 0;
  const myDays = P.recruit ? days(P.recruit.at) : 0;
  const cards = [
    card(0, "c-p3", "crown.fill", "Highest MMR", elo, elo?.mmr, "MMR", elo && `<strong>${who(elo)}</strong>${elo.at ? ` · ${when(elo.at)}` : ""}`, "No Ranked series finished yet. MMR started with patch 1.4.0.", "", pr(0, elo, P.highest_mmr, P.highest_mmr?.mmr, "MMR", "Your highest")),
    card(1, "c-s4", "flame.fill", "Best PvP win streak", streak, streak?.streak, streak?.streak === 1 ? "win" : "wins", streak && `<strong>${who(streak)}</strong> won ${streak.streak} 1v1 game${streak.streak === 1 ? "" : "s"} in a row against other players${streak.at ? ` · ${when(streak.at)}` : ""}`, "No 1v1 games won against another player yet.", "", pr(1, streak, P.pvp_streak, P.pvp_streak?.streak, plural(P.pvp_streak?.streak, "win"), "Your best streak")),
    card(2, "c-p2", "arrow.up.right", "Biggest comeback", comeback, comeback?.points, "pts", comeback && `<strong>${who(comeback)}</strong> was ${comeback.points} pts behind${comeback.opponents?.length ? ` ${e(comeback.opponents.length === 1 ? comeback.opponents[0] : `${comeback.opponents.length} players`)}` : ""} and won${comeback.scores ? ` ${e(comeback.scores.join("–"))}` : ""}${comeback.at ? ` · ${when(comeback.at)}` : ""}`, "No comebacks yet. The winner has to have been behind at some point.", "", pr(2, comeback, P.comeback, P.comeback?.points, "pts", "Your biggest")),
    card(3, "c-s7", "clock.arrow.circlepath", "Most games today", today, today?.games, today?.games === 1 ? "game" : "games", today && `<strong>${who(today)}</strong> has finished the most games since midnight`, "No games finished today yet.", "", pr(3, today, P.games_today, P.games_today?.games, plural(P.games_today?.games, "game"), "Yours today")),
    card(4, "c-p1", "star.fill", "Most common rule", most, most && statNumber(most.activations), most?.activations === 1 ? "time" : "times", most && `<strong>${e(most.name)}</strong> has come into play ${statNumber(most.activations)} time${most.activations === 1 ? "" : "s"}, the most of any rule`, "No rules have come into play yet.", `Leaves out ${e((records.always_in_play || []).join(" and "))}, which comes into play every game it's on.`, pr(4, null, P.most_modifier, P.most_modifier && statNumber(P.most_modifier.activations), plural(P.most_modifier?.activations, "time"), `Yours: <strong>${e(P.most_modifier?.name || "")}</strong>`)),
    card(5, "c-p4", "wand.and.stars", "Least common rule", least, least && statPercent(least.rate), "", least && `<strong>${e(least.name)}</strong> came into play in ${statNumber(least.active)} of ${games(least.games)} it was on`, "Not enough games with rules yet.", "", pr(5, null, P.least_modifier, P.least_modifier && statPercent(P.least_modifier.rate), "", `Yours: <strong>${e(P.least_modifier?.name || "")}</strong>`)),
    card(6, "c-s5", "bolt.fill", "Comeback rule", clutch, clutch?.wins, clutch?.wins === 1 ? "win" : "wins", clutch && `<strong>${e(clutch.name)}</strong> was in play for the winner in the most comeback wins`, "No comeback wins with a rule yet.", records.always_in_play?.length ? `Leaves out ${e(records.always_in_play.join(" and "))}.` : "", pr(6, null, P.comeback_modifier, P.comeback_modifier?.wins, plural(P.comeback_modifier?.wins, "win"), `Yours: <strong>${e(P.comeback_modifier?.name || "")}</strong>`)),
    card(7, "c-s6", "sparkles", "Most rules in play on one hand", stacked, stacked?.count, stacked?.count === 1 ? "rule" : "rules", stacked && `<strong>${who(stacked)}</strong> had ${stacked.count} in play in one game: ${e(stacked.rules.join(", "))}${stacked.at ? ` · ${when(stacked.at)}` : ""}`, "No games with rules in play yet.", "", pr(7, stacked, P.modifiers_in_game, P.modifiers_in_game?.count, plural(P.modifiers_in_game?.count, "rule"), "Your most")),
    card(8, "c-p2", "text.bubble.fill", "Biggest yapper", yapper, yapper && statNumber(yapper.emotes), yapper?.emotes === 1 ? "emote" : "emotes", yapper && `<strong>${who(yapper)}</strong> has sent the most emotes at the table`, "No emotes counted yet. Counting started with this update.", "", pr(8, yapper, P.yapper, P.yapper && statNumber(P.yapper.emotes), plural(P.yapper?.emotes, "emote"), "Yours")),
    card(9, "c-s7", "clock.arrow.circlepath", "Longest 1v1 game", marathon, marathon && statNumber(marathon.turns), marathon?.turns === 1 ? "turn" : "turns", marathon && `<strong>${e((marathon.players || []).join(" vs "))}</strong>${marathon.scores ? ` finished ${e(marathon.scores.join(" to "))}` : ""} after ${statNumber(marathon.turns)} turns${marathon.at ? ` · ${when(marathon.at)}` : ""}`, "No 1v1 games between players yet.", "", pr(9, marathon, P.longest_pvp, P.longest_pvp && statNumber(P.longest_pvp.turns), plural(P.longest_pvp?.turns, "turn"), "Your longest")),
    card(10, "c-p1", "tortoise.fill", "Bogey monster", bogey, bogey?.points, "pts", bogey && `<strong>${who(bogey)}</strong> finished a game on ${bogey.points} pts, the most ever${bogey.scores ? ` (scores: ${e(bogey.scores.join(", "))})` : ""}${bogey.at ? ` · ${when(bogey.at)}` : ""}`, "No games finished yet.", "", pr(10, bogey, P.bogey, P.bogey?.points, "pts", "Your highest")),
    card(11, "c-s5", "bird.fill", "Lowest score", lowest, lowest?.points, "pts", lowest && `<strong>${who(lowest)}</strong> finished a game on ${lowest.points} pts, the fewest ever${lowest.scores ? ` (scores: ${e(lowest.scores.join(", "))})` : ""}${lowest.at ? ` · ${when(lowest.at)}` : ""}`, "No games finished yet.", "", pr(11, lowest, P.lowest, P.lowest?.points, "pts", "Your lowest")),
    card(12, "c-s4", "person.3.fill", "It's a party", party, party?.count, "signed in", party && `<strong>${e((party.players || []).join(", "))}</strong> all played in one game${party.seats > party.count ? ` of ${party.seats}` : ""}${party.at ? ` · ${when(party.at)}` : ""}`, "No game with two signed-in players yet.", "", pr(12, party, P.party, P.party?.count, "signed in", "Your biggest")),
  ];
  cards.push(card(13, "c-s2", "hourglass", "Most hours played", hours, played, playedUnit, hours && `<strong>${who(hours)}</strong> has spent ${e(timeLabel(hours.seconds))} in games`, "No games played yet.", "", pr(13, hours, P.most_time, myPlayed, myPlayedUnit, "Yours")));
  cards.push(
    card(14, "c-s6", "cpu.fill", "CPU vs. all players", ai, ai && statNumber(Math.abs(aiLead)), "pts", ai && `<strong>${who(ai)}</strong> ${aiLead > 0 ? "is ahead of" : aiLead < 0 ? "is behind" : "is level with"} everyone put together: ${statNumber(ai.bot_points)} pts to the players' ${statNumber(ai.player_points)} over ${games(ai.games)} of solo play (lowest wins)`, "No solo games against Golfbot yet.", "", pr(14, null, P.vs_cpu, P.vs_cpu && statNumber(Math.abs(myLead)), "pts", myLead > 0 ? "You're ahead of Golfbot" : myLead < 0 ? "You're behind Golfbot" : "You're level with Golfbot")),
    card(15, "c-p1", "dice.fill", "Luck of the draw", luck, luck && statPercent(luck.rate), "", luck && `<strong>${who(luck)}</strong> gets to go first ${statPercent(luck.rate)} of the time (${statNumber(luck.first)} of ${games(luck.games)})… because of course they do!`, "Nobody has played 20 games with a random first turn yet. Counting started with patch 1.4.0.", "", pr(15, luck, P.luck, P.luck && statPercent(P.luck.rate), "", "Yours")),
    card(16, "c-s7", "link", "Spreading the gospel", gospel, gospel?.count, gospel?.count === 1 ? "player" : "players", gospel && `<strong>${who(gospel)}</strong> has brought the most people to Golf through invite links`, "Nobody has signed up through an invite link yet. Share yours from the Friends sheet!", "", pr(16, gospel, P.gospel, P.gospel?.count, plural(P.gospel?.count, "player"), "Yours")),
    card(17, "c-p4", "binoculars.fill", "Quite the spectacle", spectacle, spectacle?.count, spectacle?.count === 1 ? "spectator" : "spectators", spectacle && `<strong>${e((spectacle.players || []).join(" vs "))}</strong>${spectacle.scores ? ` finished ${e(spectacle.scores.join(" to "))}` : ""} in front of the biggest crowd${spectacle.at ? ` · ${when(spectacle.at)}` : ""}`, "No game has had a spectator yet. Counting started with patch 1.4.0.", "", pr(17, spectacle, P.spectacle, P.spectacle?.count, plural(P.spectacle?.count, "spectator"), "Your biggest crowd")),
    card(18, "c-s5", "leaf.fill", "Newest recruit", recruit, recruit && (recruit.at ? (days(recruit.at) === 0 ? "Today" : days(recruit.at)) : "New"), recruit?.at && days(recruit.at) > 0 ? (days(recruit.at) === 1 ? "day ago" : "days ago") : "", recruit && `<strong>${who(recruit)}</strong> is the newest Golf account${recruit.at ? ` · joined ${when(recruit.at)}` : ""}`, "No accounts yet.", "", pr(18, recruit?.id && recruit.id === P.id ? recruit : null, P.recruit, myDays === 0 ? "Today" : statNumber(myDays), myDays === 0 ? "" : myDays === 1 ? "day ago" : "days ago", "You joined")),
    card(19, "c-p2", "arrow.up.right.circle.fill", "David vs. Goliath", upset, upset && statNumber(upset.gap), "pts apart", upset && `<strong>${who(upset)}</strong> (${statNumber(upset.ratings[0])}) won a series against ${e(upset.opponent)} (${statNumber(upset.ratings[1])})${upset.points ? `, ${e([upset.points[upset.winner], upset.points[1 - upset.winner]].join(" to "))}` : ""}: the biggest upset by rating${upset.at ? ` · ${when(upset.at)}` : ""}`, "No rated series has gone to the lower-rated player yet.", "", pr(19, upset, P.upset, P.upset && statNumber(P.upset.gap), "pts apart", "Your biggest")),
  );
  cards.push(card(20, "c-p1", "person.2.fill", "Well connected", connected, connected && statNumber(connected.count), connected?.count === 1 ? "friend" : "friends", connected && `<strong>${who(connected)}</strong> has added the most friends`, "Nobody has added a friend yet.", "", pr(20, connected, P.connected, P.connected && statNumber(P.connected.count), plural(P.connected?.count, "friend"), "Yours")));
  cards.push(card(21, "c-p2", "calendar", "Daily Puzzle streak", daily, daily && statNumber(daily.count), daily?.count === 1 ? "day" : "days", daily && `<strong>${who(daily)}</strong> finished the Daily Puzzle the most days in a row${daily.at ? ` · ${when(daily.at)}` : ""}`, "Nobody has finished a Daily Puzzle yet.", "", pr(21, daily, P.daily_streak, P.daily_streak && statNumber(P.daily_streak.count), plural(P.daily_streak?.count, "day"), "Your longest")));
  const held = [elo, streak, comeback, today, most, least, clutch, stacked, yapper, marathon, bogey, lowest, party, hours, ai, luck, gospel, spectacle, recruit, upset, connected, daily];
  return cards.map((html, i) => ({ html, record: held[i] }));
}
/** The last leaderboards fetched (Aces and You draw from it). */
let leaderboardCache = null;

/* ---------- patch notes & rules ---------- */
function patchDateLabel(date) {
  if (!date) return "";
  const parts = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return String(date);
  return new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
async function patchesPage() {
  markPatchSeen();
  document.title = "Patch notes · Golf";
  history.replaceState({}, "", appPath("/patch-notes"));
  show(
    "patches",
    `<div class="page scroll">${subHeader("Patch Notes")}<div class="loading">Loading patch notes…</div></div>`,
  );
  try {
    const notes = await api("/api/patch-notes");
    if (page !== "patches") return;
    show(
      "patches",
      `<div class="page scroll">${subHeader("Patch Notes")}<div class="stack wide">${notes.patches
        .map(
          (patch) =>
            `<article class="panel ${patch.version === notes.current ? "c-p4" : "c-fw"}"><div class="patch-head"><span class="pill">${patch.version === notes.current ? "Latest update" : "Previous update"}</span>${patch.date ? `<time class="patch-date" datetime="${e(patch.date)}">${e(patchDateLabel(patch.date))}</time>` : ""}</div><h2 style="margin-top:.8rem">Patch ${e(patch.version)}</h2>${patchNotesHtml(patch)}</article>`,
        )
        .join("")}</div></div>`,
    );
  } catch (error) {
    if (page === "patches")
      show(
        "patches",
        `<div class="page scroll">${subHeader("Patch Notes")}<p class="empty">${e(error.message)}</p></div>`,
      );
  }
}
/** The Tutorial, to play (again): on How to Play, under what the cards are worth (its button on the home screen goes once it is done). */
const tutorialAgainButton = () =>
  `<button type="button" class="btn c-s4" data-tutorial-start>${tilted("hand.tap.fill", 26)} ${(prefs.tutorial || 0) > 0 ? "Replay tutorial" : "Play tutorial"}</button>`;
function rulesPage() {
  document.title = "How to Play · Golf";
  const body = (text) => `<p>${text}</p>`;
  show(
    "rules",
    `<div class="page scroll">${subHeader("How to Play")}<div class="stack wide">
    <section class="panel c-p1"><h2>${tilted("flag.pattern.checkered", 26)} The goal</h2>${body("Everyone gets six face-down cards in two rows of three. Flip, draw and swap to build the <b>lowest</b> score. When a player has all six cards face up, everyone else gets one final turn.")}</section>
    <section class="panel c-p3"><h2>${tilted("hand.tap.fill", 26)} Your turn</h2>${body("<b>Double-tap</b> a face-down card to flip it, or the go-fish pile to draw.")}${body("<b>Drag</b> any card to move it. While you drag, every legal move lights up: swap with the discards, swap with your go-fish card, or discard.")}${body("After flipping a card you can swap it away, go fish, or end your turn.")}</section>
    <section class="panel c-p2"><h2>${tilted("number", 26)} Card points</h2><div class="table-wrap"><table><tbody><tr><th>Ace</th><td>1</td></tr><tr><th>2</th><td>−2</td></tr><tr><th>3–10</th><td>Face value</td></tr><tr><th>Jack, Queen</th><td>10</td></tr><tr><th>King</th><td>0</td></tr><tr><th>Matching column</th><td>0 for both</td></tr></tbody></table></div></section>
    ${tutorialAgainButton()}
    ${[true, false].map(house => `<section class="panel ${house ? "c-p4" : "c-fw"}"><h2>${house ? "House rules" : "Optional rules"}</h2>${catalog.filter(rule => !!matchOptions.house_rules[rule.key] === house).map(rule => ruleHelpCard(rule)).join("")}</section>`).join("")}
    </div></div>`,
  );
}

/* ---------- events ---------- */
async function navigate(target) {
  leaveAfterSignIn = null;
  if (target === "home") return home();
  if (target === "history") return historyPage();
  // (Leaderboard and Spectate live on the home screen now, as Aces and Watch;
  // Advanced stats was split between You and each player's card)
  if (target === "leaderboard") return home("aces");
  if (target === "stats") return home("you");
  if (["flags", "you", "play", "watch", "aces"].includes(target)) return home(target);
  if (target === "patches") return patchesPage();
  if (target === "notifications") return notificationsPage();
  if (target === "account") return home("you"); // (the old Profile page: it is the You tab now)
  if (target === "rules") return rulesPage();
  if (target === "cards") return cardGallery();
  if (target === "friends") return friendsPage();
  if (target === "spectate") return home("watch");
  if (target === "passplay") return passPlayPage(0);
  if (target === "resume") {
    closeSheet();
    page = "room";
    return resume();
  }
  if (target === "solo") return playSolo();
  if (target === "host" || target === "tournament") {
    if (document.getElementById("username")) saveName(name());
    return startSetup(target);
  }
}
document.addEventListener("click", async (event) => {
  // tapping the dimmed area behind a sheet closes it
  if (event.target === sheetRoot) return closeSheet();
  // and tapping the dimmed table around the results sets them aside to look
  // at the table (the Results button brings them back)
  // (the results float over the table, so that is any tap that misses their
  // panel, graph, emotes and buttons, not only one on the scrim itself)
  const onTable =
    event.target.classList?.contains("summary-scrim") ||
    (event.target.closest?.(".summary.floating") &&
      !event.target.closest(".summary-panel, .eval-chart, .summary-emote-anchor, button"));
  if (onTable && !board.summaryHidden) {
    board.summaryHidden = true;
    return renderSummary();
  }
  const button = event.target.closest("button, a[data-nav]");
  if (!button || button.disabled) return;
  if (button.matches("a[data-nav]")) event.preventDefault();
  const data = button.dataset;
  try {
    if (data.leaveChoice) return resolveLeavePrompt(data.leaveChoice);
    if (await tournamentClick(button, data)) return;
    if (await homeClick(button, data, event)) return;
    if (button.classList.contains("slot")) {
      // pointer taps are handled by the board; this is keyboard activation.
      // (A tap on the haptic switch also clicks with no detail: not a key press.)
      if (event.detail === 0 && event.target === button)
        tapSlot(JSON.parse(data.ref), button);
      return;
    }
    if (data.notesView) return setNotesView(data.notesView);
    if ("notesOpen" in data) return notificationsPage("history");
    if (data.bracketRound !== undefined) return showRound(Number(data.bracketRound));
    if (data.listTab) return historyGo(data.listTab);
    if (data.listStep) return historyGo(LIST_TABS[historyIndex(historyTab) + Number(data.listStep)]?.key);
    if (data.historyRetry) {
      delete historyLists[data.historyRetry];
      redrawPane(data.historyRetry);
      return loadHistoryList(data.historyRetry);
    }
    if (data.info) {
      event.preventDefault();
      const open = !openInfo.delete(data.info);
      if (open) openInfo.add(data.info);
      document.getElementById(`info-${data.info}`).classList.toggle("open", open);
      button.setAttribute("aria-expanded", open);
      return;
    }
    if (data.ruleExample) {
      const example = document.getElementById(`example-${data.ruleExample}`);
      example.hidden = !example.hidden;
      if (data.rulePlayer !== undefined) {
        const key = matchExampleKey(Number(data.rulePlayer), data.ruleKey);
        if (example.hidden) matchRuleExampleOpen.delete(key);
        else matchRuleExampleOpen.add(key);
      }
      button.setAttribute("aria-expanded", String(!example.hidden));
      button.classList.toggle("c-p3", !example.hidden);
      return;
    }
    if ("voidOffer" in data || "voidReply" in data) {
      const id = state.id;
      button.disabled = true;
      try {
        const next = await api(`/api/lobbies/${id}/${"voidOffer" in data ? "void-offer" : "void-reply"}`, "POST", "voidReply" in data ? {accept:data.voidReply === "accept"} : {});
        closeSheet();
        if (session.room_id === id) accept(next);
      } finally { button.disabled = false; }
      return;
    }
    if ("sheetClose" in data) return closeSheet();
    if ("lobbyRules" in data) return chipMatch && openLobbyRules();
    if ("confirm" in data) return await confirmStaged();
    if ("undo" in data) return cancelStaged();
    if (data.pref) return togglePref(data.pref);
    if ("settings" in data) return settingsSheet();
    if ("signin" in data) return signIn();
    if ("splitRecapDemo" in data) return previewSplitRecap();
    if ("welcomeDemo" in data) return welcomeAgain();
    if ("inviteShare" in data) return shareInvite();
    if ("accountSheet" in data) return accountSheet();
    if ("uniqueName" in data) return uniqueNameSheet();
    if ("themeSettings" in data) return themeSheet();
    if ("offlineCheck" in data) return offlineCheck();
    if ("homeScreen" in data) return await addToHomeScreen();
    if (data.themePick) return pickTheme(data.themePick);
    if (data.emotePick || data.emoteDrop) {
      if (performance.now() - emoteDragEnded < 400) return; // the end of a drag, not a tap
      return data.emotePick ? pickEmote(...data.emotePick.split(":")) : dropEmote(...data.emoteDrop.split(":"));
    }
    if ("gameMenu" in data) return gameMenuSheet();
    if ("sheetPlayer" in data) return openRulesSheet(Number(data.sheetPlayer));
    if (data.statsFor)
      return await playerStatsSheet(data.statsFor === "me" ? state.viewer : board.view.opp);
    if (data.rulesPlayer != null) {
      closeSheet();
      return openRulesSheet(Number(data.rulesPlayer));
    }
    if (data.rulesFor)
      return openRulesSheet(
        data.rulesFor === "me" ? state.viewer : board.view.opp,
      );
    if (data.puzzleAddon) {
      // (the rules your puzzles may be about: from the next puzzle on, this one as it is)
      const chosen = new Set(puzzleAddons());
      if (data.enable === "true") chosen.add(data.puzzleAddon);
      else chosen.delete(data.puzzleAddon);
      setPref("puzzleAddons", [...chosen].join(","));
      haptic("snap");
      return closeSheetIfStale();
    }
    if (data.liveRule) {
      await move("set_rule", {
        rule: data.liveRule,
        enabled: data.enable === "true",
      });
      return;
    }
    if ("summaryEmotes" in data) {
      // (opened where it is: the results are not drawn again for it)
      board.summaryEmotes = !board.summaryEmotes;
      if (!setEmoteDrawer(button.closest(".summary-emote-anchor"), board.summaryEmotes)) renderSummary();
      return;
    }
    if ("chartCycle" in data) {
      const views = chartViews();
      board.chartView = views[(views.indexOf(chartView()) + 1) % views.length];
      board.chartFor = chartKey(); // (the next game's results open on what suits them)
      return renderSummary();
    }
    if ("summaryToggle" in data) {
      // (the Tutorial's results, come to from a house-rule lesson left part-way: View goes back to it)
      if (state?.tutorial && state.tutorial_paused != null && !state.spectator && !board.summaryHidden) return lessonGo(null, { resume: true });
      board.summaryHidden = !board.summaryHidden;
      return renderSummary();
    }
    if ("emotes" in data) {
      board.emotesOpen = !board.emotesOpen;
      return renderEmotes();
    }
    if ("lobbyEmotes" in data) {
      lobbyEmotesOpen = !lobbyEmotesOpen;
      return redrawLobby();
    }
    if ("emoteMute" in data) {
      opponentEmotesMuted = !opponentEmotesMuted;
      try {
        localStorage.setItem("golf-mute-emotes", String(opponentEmotesMuted));
      } catch {}
      if (opponentEmotesMuted)
        for (const opponent of Object.keys(activeEmotes)) {
          if (Number(opponent) === state.viewer) continue;
          clearTimeout(emoteTimers[opponent]);
          delete activeEmotes[opponent];
        }
      // (in a waiting room the bell is on the page, not the board)
      return state.game ? renderEmotes() : renderRoom();
    }
    if (data.emote) {
      if (state.game) {
        board.emotesOpen = false;
        renderEmotes();
      } else closeLobbyEmotes(); // (sent from a waiting room: its menu closes as the table's does)
      return await sendEmote(data.emote);
    }
    if ("queueToggle" in data) {
      // Play Ranked or Quick Play: in that queue already, it leaves; with a match found
      // there, it shows the offer; otherwise it joins (leaving the other queue, if in it)
      const mode = data.queueToggle || "ranked";
      // (Rule Bonanza and Fog of War, limited-time modes: before one is out, its sheet says what
      // it is and how long there is to go; once it has gone, so said)
      if (LTM_QUEUES[mode] && !queuedIn(mode) && !ltmWindowNow(mode).open)
        return ltmWindowNow(mode).over ? toast(`${LTM_QUEUES[mode].name} has ended.`) : ltmIntroSheet(mode);
      // (Rule Draft: the same)
      if (mode === "draft" && !queuedIn(mode) && typeof draftWindowNow === "function" && !draftWindowNow().open) {
        const out = draftWindowNow();
        return out.over ? toast("Rule Draft has ended.") : ltmIntroSheet("draft");
      }
      if (queuedIn(mode) && shownQueue().status === "waiting") return await leaveQueue();
      if (queuedIn(mode) && presenceState.queue.status === "offer") {
        hiddenQueueOffer = null;
        socialSignature = "";
        return renderSocial();
      }
      // (a limited-time mode: what it is, first, until that is switched off)
      if (typeof ltmIntroWanted === "function" && ltmIntroWanted(mode)) return ltmIntroSheet(mode);
      return await joinQueue(mode);
    }
    if ("quickRequeue" in data) {
      // Quick Play, the opponent gone: back to the menu and straight into its queue
      const epoch = tableEpoch;
      if (!(await abandonExisting())) return;
      if (epoch !== tableEpoch) return;
      state = null;
      home();
      try {
        await joinQueue(data.quickRequeue || "quick");
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    if ("queueHide" in data) {
      hiddenQueueOffer = presenceState.queue.id;
      return closeSocial();
    }
    if ("queuePeek" in data) return peekQueuePill();
    if ("queueView" in data) return renderQueueBanner(); // the offer is in the pill
    if ("queueLeave" in data || data.queueReply) {
      button.disabled = true;
      try {
        if ("queueLeave" in data) await leaveQueue();
        else await answerQueueOffer(data.queueReply === "accept");
        socialSignature = "";
        renderQueueBanner();
        renderSocial();
      } catch (error) {
        toast(error.message);
        button.disabled = false;
        await pollPresence();
      }
      return;
    }
    if ("socialClose" in data) return closeSocial();
    if ("patchClose" in data) return closePatchPopup();
    if ("flagDismiss" in data) return dismissFlagNews();
    if ("flagClaim" in data) return claimFlags(data.flagClaim === "demo");
    if ("puzzleHelp" in data) return puzzleHelpSheet();
    // (debug: a flag earned, its Flag Complete! sheet a moment after this one closes, a different flag each time)
    if ("flagDemo" in data) {
      closeSheet();
      const flag = FLAGS[(flagDemoAt = (flagDemoAt + 1) % FLAGS.length)];
      return void setTimeout(() => claimSheet([flag.name], true), 600);
    }
    if (data.challenge) return challengeSheet(data.challenge, data.challengeName);
    if (data.challengeSend || data.challengeReply || "challengeCancel" in data) {
      button.disabled = true;
      try {
        if (data.challengeSend) await sendChallenge(data.challengeTo, data.challengeSend);
        else if (data.challengeReply) await answerChallenge(data.challengeId, data.challengeReply === "accept");
        else {
          presenceState.challenges = (await api("/api/challenges/cancel", "POST", {})).challenges;
          challengeSent = false;
          renderSocial();
        }
      } catch (error) {
        toast(error.message);
        pollPresence();
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (data.invitePlayer || data.inviteReply) {
      button.disabled = true;
      try {
        if (data.invitePlayer) {
          const cup = hostedLobby();
          await api(cup ? `/api/tournaments/${cup.id}/invite` : `/api/lobbies/${state.id}/invite`, "POST", {
            player_id: data.invitePlayer,
          });
          await pollPresence();
        } else {
          const invited = presenceState.invitations.find((item) => item.id === data.invitation);
          const epoch = tableEpoch;
          // accepting from a game against Golfbot leaves that table first (and may ask, as leaving it does)
          if (data.inviteReply === "accept" && session.room_id && !(await abandonExisting())) {
            button.disabled = false;
            return;
          }
          const next = await api(
            `/api/invitations/${data.invitation}/respond`,
            "POST",
            {
              accept: data.inviteReply === "accept",
              username: name(),
              avatar: session.avatar,
            },
          );
          dismissedInvites.add(data.invitation);
          closeSocial();
          if (data.inviteReply === "accept" && epoch === tableEpoch) {
            if (invited?.tournament) {
              // into the tournament's lobby, to wait for the start with everyone else
              tournament = next;
              tournamentBack = "friends";
              await tournamentPage(next.id);
            } else enterRoom(next);
          }
          await pollPresence();
        }
      } catch (error) {
        toast(error.message);
        button.disabled = false;
        await pollPresence();
      }
      return;
    }
    if ("inviteOpen" in data) {
      socialMode = "players";
      socialSignature = "";
      // (your friends too, to ask those who are not on)
      const friends = session.account ? api("/api/friends").then((info) => (homeData.friends = info)).catch(() => {}) : null;
      await Promise.all([pollPresence(), friends]);
      return renderSocial();
    }
    if (data.inviteFriend) {
      button.disabled = true;
      try {
        await api(`/api/lobbies/${state.id}/invite-friend`, "POST", { unique_name: data.inviteFriend });
        friendsNotified.add(data.inviteFriend);
        toast("Notification sent.");
      } catch (error) {
        toast(error.message);
        button.disabled = false;
      }
      return renderSocial();
    }
    if ("signout" in data) {
      const keep = { username: session.username, avatar: session.avatar };
      session = await api("/api/auth/logout", "POST", {
        csrf_token: session.csrf_token,
      });
      Object.assign(session, keep);
      closeSheet();
      if (page !== "home") return home();
      redrawPane(homeTab);
      loadTab(homeTab);
      return;
    }
    if ("debugEnd" in data) {
      closeSheet();
      setDebugTool(null);
      return debugEdit({ op: "end" });
    }
    if (data.debugTool) {
      closeSheet();
      return setDebugTool(data.debugTool);
    }
    if ("debugDone" in data) return setDebugTool(null);
    if ("debugBots" in data) {
      if (!(await abandonExisting())) return;
      saveName(name());
      return enterRoom(await api("/api/debug/bot-table", "POST", {}));
    }
    if (data.avatar) return pickAvatar(data.avatar);
    if (data.preset) return applyPreset(data.preset);
    if (data.draftRule) {
      draft.rules[data.draftRule] = !draft.rules[data.draftRule];
      draft.preset = "custom";
      return refreshRulesPicker();
    }
    if ("rulesToggle" in data) return toggleRulesPicker();
    if ("setupNext" in data) {
      saveName(name());
      draft.step = 1;
      return setupPage();
    }
    if ("setupBack" in data) {
      draft.step = 0;
      return setupPage();
    }
    if ("setupGo" in data) {
      button.disabled = true;
      try {
        await submitSetup();
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (data.nav) return await navigate(data.nav);
    if (data.statsPlayer) {
      // (at a table, the profile comes up in a sheet; from the home screen it is a page)
      closeSheet();
      // (the puzzle's best margins open the page itself, with Back leading to the table)
      return page === "room" && !button.closest(".pz-leaders") ? playerSheet(data.statsPlayer) : profilePage(data.statsPlayer);
    }
    if (data.lobby) return await publicLobby(data.lobby);
    if (data.join) {
      const epoch = tableEpoch;
      saveName(name());
      if (!(await abandonExisting())) return;
      const next = await api(`/api/lobbies/${data.join}/join`, "POST", {
        username: session.username,
        avatar: session.avatar,
        // opened from the table's invite link (it counts for the host's record)
        ...(linkedLobby === data.join ? { via: "link" } : {}),
      });
      if (epoch === tableEpoch) enterRoom(next);
      return;
    }
    if ("leave" in data && state?.spectator) return home("watch");
    if ("watch" in data) return watchGame(data.watch);
    if ("passStart" in data) return startPassPlay();
    if ("passNext" in data) return passPlayPage(passStep + 1);
    if ("passBack" in data) return passPlayPage(passStep - 1);
    if ("passReady" in data) return document.querySelector(".pass-shade")?.remove();
    if ("leave" in data) {
      const epoch = tableEpoch;
      if (!(await abandonExisting())) return;
      if (epoch !== tableEpoch) return;
      state = null;
      return home();
    }
    if (data.copy) {
      try {
        await navigator.clipboard.writeText(data.copy);
        toast("Invite link copied.");
      } catch {
        toast("Copy the lobby link from the address bar.");
      }
      return;
    }
    if ("guessSave" in data) {
      board.guessSave = !board.guessSave;
      haptic("snap");
      return renderModal();
    }
    if (data.guess) {
      const save = !!board.guessSave;
      if (await move("guess", { rank: Number(data.guess), save })) board.guessSave = false;
      return;
    }
    if (data.columns) {
      await move("arrange", {
        columns:
          data.columns === "keep" ? null : data.columns.split(",").map(Number),
      });
      return;
    }
    if (data.draftPick) {
      if (busy || board.el?.querySelector("[data-draft] .draft-flight")) return; // (one pick at a time)
      flyDraftPick(button);
      haptic("snap");
      if (!(await move("draft_pick", { rule: data.draftPick }))) undoDraftPick();
      return;
    }
    if (data.action) {
      if (button.closest("[data-actionbar], [data-side-actions]")) await barAction(data.action);
      else if (button.closest(".summary")) await resultsMove(button, data.action);
      else await move(data.action);
    }
  } catch (error) {
    toast(error.message);
  }
});
document.addEventListener("pointerdown", (event) => {
  // tapping anywhere else dismisses the emote tray
  if (
    board.emotesOpen &&
    !event.target.closest?.(".emote-pop, [data-emotes]")
  ) {
    board.emotesOpen = false;
    if (state?.game && board.el?.isConnected) renderEmotes();
  }
  // (and a lobby's menu, floating from the chat button in your name card)
  if (lobbyEmotesOpen && !event.target.closest?.(".emote-pop, [data-lobby-emotes]")) closeLobbyEmotes();
});
/**
 * The Profile page saves itself: the avatar as the wheel settles on one, the
 * name a moment after typing stops (and again when the field is left).
 */
let profileTimer = 0;
async function saveProfile() {
  clearTimeout(profileTimer);
  const input = document.getElementById("account-display-name");
  if (!input) return;
  const value = input.value.trim();
  if (!value) return; // an empty name is never saved; the last one stays
  const before = { username: localStorage.getItem("golf-name"), avatar: localStorage.getItem("golf-avatar") };
  saveName(value);
  saveAvatar(session.avatar);
  if (before.username === value && before.avatar === session.avatar) return;
  if (session.account) {
    // saved to the account, so every device you sign in on uses it
    try {
      const next = await api("/api/name", "POST", { username: value, avatar: session.avatar });
      saveName(next.username);
    } catch (error) {
      return toast(error.message);
    }
  } else pollPresence(); // the server learns the new name with the next presence update
  const status = root.querySelector("[data-profile-status]");
  if (status) {
    status.textContent = "Saved";
    status.classList.remove("show");
    void status.offsetWidth;
    status.classList.add("show");
  }
}
root.addEventListener("input", (event) => {
  if (event.target.id !== "account-display-name") return;
  clearTimeout(profileTimer);
  profileTimer = setTimeout(saveProfile, 700);
});
root.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (event.target.id === "display-name-form") return saveProfile();
});
// pass & play setup: one handler each for the whole page (the page's elements are
// reused from screen to screen, so a listener per screen would pile up)
root.addEventListener("input", (event) => {
  const index = event.target.dataset?.passName;
  if (index !== undefined && passPlayers?.[Number(index)]) passPlayers[Number(index)].name = event.target.value;
});
root.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.id === "account-display-name") return saveProfile();
  if (target.matches("select.cover"))
    target.previousElementSibling.textContent =
      target.selectedOptions[0]?.textContent || "";
  if (target.matches("[data-pass-count]")) {
    const n = Number(target.value);
    passPlayers = Array.from({ length: n }, (_, p) => passPlayers[p] ?? { name: `Player ${p + 1}`, avatar: null });
    return passPlayPage(0);
  }
  if (target.dataset.draft) {
    const key = target.dataset.draft;
    draft[key] = key === "length" ? Number(target.value) : target.value;
    if (["style", "length", "scorePreview", "showOdds", "gameType", "format", "seeding", "fill", "ranked"].includes(key) && draft.step === 0) {
      saveName(name());
      setupPage();
    }
    if (key === "gameType") refreshRulesPicker();
    return;
  }
  if (target.id === "username") {
    saveName(target.value.trim() || "Player");
    pollPresence();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !sheetRoot.hidden) return closeSheet();
  if (page === "room" && board.staged && sheetRoot.hidden) {
    // a staged move: Enter plays it; Escape, Delete or Backspace undo it
    if (
      ["Escape", "Delete", "Backspace"].includes(event.key) &&
      !["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)
    ) {
      event.preventDefault();
      // the key would otherwise light up a focus ring on the card just played
      document.activeElement?.blur?.();
      return cancelStaged();
    }
    // While the Confirm button is showing, Enter presses it, even with focus
    // still on the card just played (only typing, or Undo itself, keeps Enter).
    if (
      event.key === "Enter" &&
      !event.repeat &&
      board.staged.ready &&
      !["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName) &&
      !event.target.closest?.("[data-undo], dialog, .emote-pop")
    ) {
      event.preventDefault();
      document.activeElement?.blur?.();
      return confirmStaged();
    }
  }
  // Enter ends the turn once it can end (after flipping a card, say), even with
  // focus still on the card just tapped; other buttons keep Enter for themselves
  if (
    event.key === "Enter" &&
    !event.repeat &&
    page === "room" &&
    sheetRoot.hidden &&
    (!["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(event.target.tagName) || event.target.matches?.(".slot")) &&
    state?.game?.legal.end_turn
  ) {
    event.preventDefault();
    document.activeElement?.blur?.();
    move("end_turn");
  }
});
window.addEventListener("resize", () => centerAvatar(false));
/*
 * A player's invite link (…/invite/<their unique name>, shared from the Friends sheet)
 * brings a friend to Golf. Whoever opens it is welcomed and asked to sign in; once they
 * have an account with a unique name the two are friends, and a new account counts as
 * a sign-up for the inviter (Spreading the gospel). Who invited them is kept on this
 * device until then.
 */
function invitedBy() {
  try {
    return localStorage.getItem("golf-invited-by") || null;
  } catch {
    return null;
  }
}
function setInvitedBy(name) {
  try {
    if (name) localStorage.setItem("golf-invited-by", name);
    else localStorage.removeItem("golf-invited-by");
  } catch {}
}
/** Arrived by someone's invite link: home, with a welcome from them (or, signed in already, friends at once). */
async function arriveByInvite(name) {
  history.replaceState({}, "", appPath());
  let inviter = null;
  try {
    inviter = await api(`/api/invite/${encodeURIComponent(name)}`);
  } catch {}
  home("play");
  if (!inviter) return toast("That invite link isn't anyone's.");
  if (session.account?.unique_name === inviter.unique_name) return; // (your own link)
  if (session.account?.unique_name) return acceptInvite(inviter.unique_name);
  setInvitedBy(inviter.unique_name);
  // The way in: Sign in, with Google's button over it from the start. An account from before
  // that never chose its unique name chooses it here (friends at once then). Inside another
  // app's browser, where Google signs nobody in, the link is copied to open in Safari or Chrome.
  const app = session.account ? null : inAppBrowser();
  const url = `${location.origin}${appPath(`/invite/${encodeURIComponent(inviter.unique_name)}`)}`;
  const together = `you'll be friends right away: you'll see when ${e(inviter.display_name)} is playing, and can invite each other to a table.`;
  const [note, way] = session.account
    ? [`Choose your unique name and ${together}`, `<button type="button" class="btn c-p1" data-unique-name>${tilted("character.cursor.ibeam", 26)}Choose your unique name</button>`]
    : app
      ? [`Google doesn't allow signing in from inside ${e(app)}. Copy the link and open it in Safari or Chrome to sign in and play together.`, `<button type="button" class="btn c-p1" data-copy="${e(url)}">${tilted("link", 26)}Copy the link</button>`]
      : [`Sign in to make an account and ${together}`, canSignIn() ? signInButton("c-p1", `${tilted("person.crop.circle.fill", 26)}Sign in to play together`) : ""];
  openSheet(`<section class="sheet c-p1 invite-welcome" role="dialog" aria-modal="true" aria-label="Invited to Golf">
    <div class="sheet-head"><h2>You're invited!</h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    <div class="list-item c-p1 invite-host">${avatarBadge(inviter.avatar, "c-p1")}<div class="grow"><strong>${e(inviter.display_name)}</strong><small>@${e(inviter.unique_name)} invited you to play Golf</small></div></div>
    <p>${note}</p>
    <div class="stack" style="margin-top:1.6rem">${way}<button type="button" class="btn c-fw" data-sheet-close>${tilted("figure.golf", 26)}Look around first</button></div>
  </section>`);
  mountGoogleSignIn();
}
/** Signed in with an account from before, after opening someone's invite link: friends with them. */
async function acceptInvite(name) {
  setInvitedBy(null);
  try {
    const result = await api("/api/invite/accept", "POST", { unique_name: name, csrf_token: session.csrf_token });
    toast(`You and @${result.invited_by.unique_name} are now friends!`);
    if (page === "home" && typeof refreshFriends === "function") refreshFriends().catch(() => {});
  } catch (error) {
    toast(error.message);
  }
}
/** Invite a friend: the share sheet (or the clipboard) with your invite link, which makes whoever signs up through it your friend. */
async function shareInvite() {
  const name = session.account?.unique_name;
  if (!name) return toast("Choose your unique name first.");
  const url = `${location.origin}${appPath(`/invite/${encodeURIComponent(name)}`)}`;
  if (navigator.share) {
    try {
      await navigator.share({ text: "Let's play some golf !", url });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return; // (the share sheet was closed)
    }
  }
  try {
    await navigator.clipboard.writeText(`Let's play some golf !\n${url}`);
    toast("Invite link copied. Send it to a friend!");
  } catch {
    toast(`Your invite link: ${url}`);
  }
}
/** The table this page was opened at by its address (an invite link), if any. */
let linkedLobby = null;
function route() {
  const path = currentPath();
  // (someone new to Golf, arriving at its front door, is welcomed first: see welcomePage)
  if (path === "/" && typeof welcomeDue === "function" && welcomeDue()) return welcomePage();
  if (path.startsWith("/player/")) return profilePage(decodeURIComponent(path.slice("/player/".length)));
  if (path === "/patch-notes") return patchesPage();
  if (path === "/notifications") return notificationsPage();
  if (path === "/account") return home("you");
  if (path === "/leaderboard") return home("aces");
  if (path === "/stats") return home("you");
  if (path === "/history") return historyPage();
  if (path === "/spectate" || path === "/watch") return home("watch");
  if (path === "/flags" || path === "/you") return home(path.slice(1));
  const aces = path.match(/^\/aces(?:\/(records|solo|pvp|puzzles))?$/);
  if (aces) {
    acesView = aces[1] || "records";
    return home("aces");
  }
  if (path === "/puzzle") return home("play");
  const invite = path.match(/^\/invite\/([^/]+)$/)?.[1];
  if (invite) return arriveByInvite(decodeURIComponent(invite));
  const id = path.match(/^\/lobby\/([^/]+)$/)?.[1];
  if (id) {
    // (a game played in this browser, with no connection: sat back down at, where it was left)
    // (one that was not kept, a puzzle, is simply gone)
    if (typeof offlineTable === "function" && offlineTable(id)) return offlineSavedId() === id || offlineSeated === id ? resume(id) : home();
    linkedLobby = id; // arrived by its address: an invite link
    return publicLobby(id);
  }
  const cup = path.match(/^\/tournament\/([^/]+)$/)?.[1];
  if (cup) {
    tournamentLinked = cup;
    return tournamentPage(cup);
  }
  return home();
}
window.addEventListener("popstate", () => {
  Promise.resolve(route()).catch((error) => {
    toast(error.message);
    home();
  });
});
/**
 * The faces the first page is set in. Waiting for them means the page arrives
 * in its real type instead of flashing a fallback face first; a font that is
 * slow or missing never holds the page up for more than a moment.
 */
function fontsReady() {
  if (!document.fonts?.load) return Promise.resolve();
  // (and the stickers' rough cuts of both, so no sticker is first drawn smooth)
  const faces = ['700 16px "FOT-Seurat Pro"', '700 16px "SF Pro Rounded"', ...[14, 20, 28, 40, 56].map((cut) => `700 16px "Golf Rough Round ${cut}"`), '700 16px "Golf Rough Seurat 14"', '700 16px "Golf Rough Seurat 56"'].map((face) => document.fonts.load(face).catch(() => {}));
  return Promise.race([Promise.all(faces), new Promise((done) => setTimeout(done, 1500))]);
}
function bootData() {
  try {
    return JSON.parse(document.getElementById("boot-data")?.textContent || "{}");
  } catch {
    return {};
  }
}
(async () => {
  // a slow start shows the backdrop with the loading line (style.css: .loading.boot)
  setTimeout(booted, 800);
  try {
    let avatarInfo;
    // The server puts what the first page needs in the page itself (boot-data),
    // so it can be drawn straight away; anything missing is fetched as before.
    const boot = bootData();
    [session, catalog, matchOptions, avatarInfo] = await Promise.all([
      boot.session || api("/api/session"),
      boot.rules || api("/api/rules"),
      boot.matchOptions || api("/api/match-options"),
      boot.avatars || api("/api/avatars"),
      fontsReady(),
    ]);
    avatars = avatarInfo.avatars;
    if (boot.queue) presenceState.queue = boot.queue;
    // (opened with no connection: the table to go back to is the one kept on this device)
    if (typeof offlineBoot === "function") offlineBoot();
    // (the Puzzle Rush, a limited-time mode: when it is released, and when it goes)
    if (typeof raceWindowTold === "function") raceWindowTold(session.race_window);
    if (typeof draftWindowTold === "function") draftWindowTold(session.draft_window);
    if (typeof ltmWindowsTold === "function") ltmWindowsTold(session.ltm_windows);
    try {
      // signed in, the account's saved display name wins; otherwise this device's
      if (session.account?.display_name) saveName(session.account.display_name);
      else session.username = localStorage.getItem("golf-name") || session.username;
      const saved = localStorage.getItem("golf-avatar");
      if (avatars.some((avatar) => avatar.id === saved && avatar.selectable))
        session.avatar = saved;
    } catch {}
    syncPrefs();
    loadMyFlags();
    // (a record taken from you, or by you, while you were away)
    api("/api/leaderboards").then((boards) => ((leaderboardCache = boards), checkRecords(boards.records))).catch(() => {});
    // (your custom card designs, for the tables you sit at)
    if (Object.keys(deckChoices).length) syncDeck();
    // (your time zone, so the server knows the hour your games end where you are: Just one more game)
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zone) api("/api/clock", "POST", { zone }).catch(() => {});
    } catch {}
    // (the server is told this device's switches as they are now: on, they are sent again; with
    // notifications no longer allowed here, or none wanted, it stops sending to this device, so a
    // friend challenging you is told so: see sendChallenge)
    if (anyAlertWanted(prefs))
      subscribeAlerts(false).catch(() => {
        setPref("alerts", false);
        dropAlerts().catch(() => {});
      });
    else if (pushSupported()) dropAlerts().catch(() => {});
    const firstPoll = pollPresence();
    // while in the queue the server is asked far more often, so a match shows at once
    let lastPoll = performance.now();
    setInterval(() => {
      // (and in a tournament, so the next match takes its players without a wait)
      // (and with a challenge sent to a friend, so their answer is acted on at once)
      const queued = ["waiting", "offer"].includes(presenceState.queue?.status) || !!presenceState.tournament || !!presenceState.challenges?.outgoing;
      if (performance.now() - lastPoll < (queued ? 1500 : 5000) - 50) return;
      lastPoll = performance.now();
      pollPresence();
    }, 500);
    try {
      await route();
    } catch (error) {
      home();
      toast(error.message);
    }
    await firstPoll;
    autoJoinQueue();
    // (once the page is up and settled: keep what solo games need to be played with no connection)
    if (typeof keepForOffline === "function" && navigator.onLine !== false && !navigator.connection?.saveData)
      setTimeout(() => keepForOffline().catch(() => {}), 3000);
  } catch (error) {
    booted();
    root.innerHTML = `<div class="empty">${e(error.message)}<p>Refresh to reconnect to your server.</p></div>`;
  }
})();
