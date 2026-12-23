"use strict";
/* The game, played in the browser with no server (see offline.js, which starts this
   worker, and offline_table.py, which is the table it plays at: against Golfbot, Pass &
   Play, or a puzzle).

   It loads Pyodide (a Python that runs in the browser) and this site's own game code,
   both kept by the page for when there is no connection, and then answers the page as
   the server would: {id, call, args} in, {id, result} out, where a result is the table
   as the page draws it. Golfbot's moves are made here too, a beat after the player's,
   and pushed to the page as they are made ({push}). With every table goes `kept`: the
   game as it stands, for the page to put by, so that it is still there next time. */
let table = null; // offline_table, once loaded
let loading = null;
let botTimer = 0;
const REACTION_DELAY = 900; // ms before Golfbot's emote, so the cards land first (the server's is the same)

/* Everything is read from what the page kept (the Cache Storage it filled: see keepForOffline)
   by this worker itself, and from the network only when it is not there. The service worker
   hands the page what was kept, but whether it answers a worker's requests too is the
   browser's to say, and on an iPhone with no signal it did not: Pyodide's files were asked of
   a network there was none of, and offline play never started. */
const network = self.fetch.bind(self);
let kept = "golf-offline-v1"; // (offline.js names the cache it keeps in: see load)
async function keptOrFetched(url, init) {
  try {
    const had = await (await caches.open(kept)).match(url, { ignoreVary: true });
    if (had) return had;
  } catch {}
  return network(url, init);
}
/** A module (Pyodide's), from what was kept: imported from its text, since it is not asked for by its address. */
async function keptModule(url) {
  const response = await keptOrFetched(url);
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  const text = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
  try {
    return await import(text);
  } finally {
    URL.revokeObjectURL(text);
  }
}
function load(config) {
  loading ??= (async () => {
    if (config.cache) kept = config.cache;
    // (Pyodide fetches its own files, the wasm, the standard library, its lock file: those of
    // the engine's, and the game's bundle, come from what was kept)
    const ours = (url) => url.startsWith(config.engine) || url === config.python;
    self.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), self.location.href).href;
      return ours(url) ? keptOrFetched(url, init) : network(input, init);
    };
    const [{ loadPyodide }, asm] = await Promise.all([keptModule(config.engine + "pyodide.mjs"), keptModule(config.engine + "pyodide.asm.mjs")]);
    const [python, bundle] = await Promise.all([
      loadPyodide({ indexURL: config.engine, createPyodideModule: asm.default }),
      self.fetch(config.python).then((response) => {
        if (!response.ok) throw new Error("The game could not be loaded.");
        return response.json();
      }),
    ]);
    python.FS.mkdir("/golf");
    for (const [name, text] of Object.entries(bundle.files)) python.FS.writeFile(`/golf/${name}`, text);
    python.runPython('import sys\nsys.path.insert(0, "/golf")');
    table = python.pyimport(bundle.entry);
  })();
  return loading;
}
/** A table (or whatever was answered), with the game as it stands for the page to keep. */
const withKept = (result) => (result && typeof result === "object" && result.id ? { ...result, kept: table.saved() } : result);
/** Golfbot moves when it is its move: after the pause it takes, one move at a time. */
function botSoon() {
  clearTimeout(botTimer);
  const wait = JSON.parse(table.bot_wait());
  if (wait === null) return;
  botTimer = setTimeout(() => {
    const after = JSON.parse(table.bot_move());
    if (after && !after.error) {
      const { reaction, ...view } = after;
      postMessage({ push: withKept(view) });
      if (reaction)
        setTimeout(() => {
          const said = JSON.parse(table.bot_react(reaction));
          if (said && !said.error) postMessage({ push: withKept(said) });
        }, REACTION_DELAY);
    }
    botSoon();
  }, wait * 1000);
}
const CALLS = {
  start: (who) => table.start(JSON.stringify(who)),
  pass_play: (settings) => table.pass_play(JSON.stringify(settings)),
  puzzle: (who) => table.puzzle(JSON.stringify(who)),
  resume: (kept, who) => table.resume(kept, JSON.stringify(who)),
  state: () => table.state(),
  act: (move) => table.act(JSON.stringify(move)),
  preview: (move) => table.preview(JSON.stringify(move)),
  emote: (which) => table.emote(which),
  leave: () => table.leave(),
};
self.onmessage = async ({ data }) => {
  const { id, call, args = [] } = data;
  try {
    if (call === "load") {
      await load(args[0]);
      return postMessage({ id, result: true });
    }
    await loading;
    if (!table || !CALLS[call]) throw new Error("The game is not loaded.");
    if (call === "leave") clearTimeout(botTimer);
    const result = JSON.parse(CALLS[call](...args));
    postMessage({ id, result: withKept(result) });
    // (whatever was asked, it may be Golfbot's move now: a table sat back down at, too)
    if (call !== "preview" && call !== "leave") botSoon();
  } catch (error) {
    postMessage({ id, error: String(error?.message || error) });
  }
};
