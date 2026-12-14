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

function load(config) {
  loading ??= (async () => {
    // (as a module: asked for the way the page asked when it kept it, so what was kept answers)
    const { loadPyodide } = await import(config.engine + "pyodide.mjs");
    const [python, bundle] = await Promise.all([
      loadPyodide({ indexURL: config.engine }),
      fetch(config.python).then((response) => {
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
