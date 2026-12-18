"use strict";
// The game table. Card elements persist between server updates, so every
// change — yours, an opponent's, or the bot's — animates from where the card
// was to where it goes. Cards are moved by dragging; double-tap flips.

const SUIT_ICON = {
  S: "suit.spade.fill",
  H: "suit.heart.fill",
  D: "suit.diamond.fill",
  C: "suit.club.fill",
};
const SUIT_NAME = { S: "spades", H: "hearts", D: "diamonds", C: "clubs" };
// Colors go by seat, so every screen shows the same player in the same color:
// player 1 blue, 2 red, 3 yellow, 4 purple, 5 orange, 6 dark blue, 7 lavender,
// 8 dark green (then round again at bigger tables).
const SEAT_COLORS = ["c-s0", "c-s1", "c-s2", "c-s3", "c-s4", "c-s5", "c-s6", "c-s7"];
const OPPONENT_COLORS = ["c-p1", ...SEAT_COLORS]; // every class a tag may be wearing
const RULE_ICON = {
  royal_pairs: "crown.fill",
  angel_numbers: "sparkles",
  king_queen: "paintpalette.fill",
  holdem: "hand.raised.fill",
  v10: "v.circle",
  tricky_straights: "stairs",
  ripped_five: "scissors",
  roman_fives: "building.columns.fill",
  beggars: "questionmark.circle.fill",
  four_kind: "square.grid.2x2.fill",
  poisoned_card: "flag.pattern.checkered",
  suited_rows: "rectangle.split.1x2.fill",
  all_in_color: "circle.lefthalf.filled",
  socialism: "person.2.fill",
  capitalism: "dollarsign.circle.fill",
  colorblind: "drop.fill",
  interlocking_tens: "lock.fill",
  peeking_nines: "eye.fill",
  burn_card: "flame.fill",
  v3: "triangle.circle.fill",
  royal_rows: "rectangle.split.3x1.fill",
  v_color: "chevron.down",
};
// Rules with more than one way to trigger get a sticker per variant, drawn from
// one visual family so they read as siblings: [symbol, what it means].
const RULE_VARIANTS = {
  angel_numbers: [
    ["flame.fill", "666: opponents ×6"],
    ["dice.fill", "777: your score ÷7"],
    ["8.circle.fill", "888: opponents ×8"],
    ["star.fill", "999: your score ÷9"],
  ],
  royal_pairs: [
    ["j.circle.fill", "Jack pair"],
    ["q.circle.fill", "Queen pair"],
  ],
  king_queen: [
    ["equal.circle.fill", "Same color: 5 pts"],
    ["notequal.circle.fill", "Different colors: 15 pts"],
  ],
  holdem: [
    ["heart.circle.fill", "Flush"],
    ["arrow.right.circle.fill", "Straight"],
    ["house.circle.fill", "Full house"],
    ["4.circle.fill", "Four of a kind"],
  ],
  tricky_straights: [
    ["arrow.up.right.circle.fill", "Ascending: adds to opponents"],
    ["arrow.down.right.circle.fill", "Descending: subtracts from you"],
  ],
  suited_rows: [
    ["suit.diamond.fill", "Red row: adds to opponents"],
    ["suit.club.fill", "Black row: subtracts from you"],
  ],
  all_in_color: [
    ["suit.heart.fill", "All red: opponents ×2"],
    ["suit.spade.fill", "All black: your score ÷2"],
  ],
  v_color: [
    ["suit.diamond.fill", "Red V: adds to opponents"],
    ["suit.club.fill", "Black V: subtracts from you"],
  ],
};
// The server describes active effects as text; this maps each back to its rule.
const EFFECT_RULE = [
  [/Ripped 5/, "ripped_five"],
  [/V10/, "v10"],
  [/^V2 /, "roman_fives"],
  [/Angel \d{3}/, "angel_numbers"],
  [/Hold/, "holdem"],
  [/traight row/, "tricky_straights"],
  [/uited row/, "suited_rows"],
  [/All in/, "all_in_color"],
  [/Poisoned/, "poisoned_card"],
  [/King-Queen/, "king_queen"],
  [/^V3\b/, "v3"],
  [/oyal row/, "royal_rows"],
  [/(Red|Black|red) V\b/, "v_color"],
  [/Colorblind/, "colorblind"],
];
const HAND_TILT = [
  [-0.6, 0.6, -0.4, -0.8, -0.4, 0.5],
  [-0.4, 0.6, -0.4, -0.8, -0.4, 0.5],
];
const DRAG_START = 7; // px of travel before a press becomes a drag
const DOUBLE_TAP_MS = 400; // from one tap's lift to the next one's press
const TAP_SLOP = 30; // px a quick tap may slide and still count as a tap…
const TAP_SLOP_MS = 280; // …if it was over this soon

const board = {
  el: null,
  key: "",
  view: null,
  slots: new Map(),
  selected: [],
  drag: null,
  hover: null,
  lastTap: null,
  primed: new Map(), // cards already turning while the server is asked to flip them
  guessHeld: null, // the card just flipped, held up while an opponent guesses at it
  guessSave: false, // the guess card's "Save choice and don't show again", as it is switched now
  queuedFlip: null, // a flip asked for while another move was still on its way
  pendingDrop: null,
  staged: null, // a move waiting for the Confirm button
  carry: null, // a card being carried with the controller trigger
  emotesOpen: false,
  summaryHidden: false,
  signatures: {},
  viewedOpponent: null,
  viewedTurn: "",
  slide: null, // the opponent's side of the table sliding over to the next one
  quiet: false, // the opponent changes without the cards popping
  fogLifting: null, // the table (its element) whose smoke is clearing: see liftFog
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasRef = (list, ref) => list.some((item) => same(item, ref));
const refKey = (ref) => `${ref[0]}:${ref[1] ?? ""}`;
const cardKey = (card) => (card ? card.label + card.suit : "X");
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/* ---------- which opponent is shown ---------- */
function opponentSeat() {
  const g = state.game,
    order = g.turn_order;
  const turn = `${state.id}:${state.round}:${g.turns}:${g.current}`;
  if (
    turn !== board.viewedTurn ||
    board.viewedOpponent === state.viewer ||
    !order.includes(board.viewedOpponent)
  ) {
    board.viewedTurn = turn;
    board.viewedOpponent =
      g.current === state.viewer
        ? order[(order.indexOf(g.current) + 1) % order.length]
        : g.current;
  }
  return board.viewedOpponent;
}
function otherPlayers() {
  return state.game.turn_order.filter((p) => p !== state.viewer);
}
const canCycle = () => !!state?.game && state.names.length > 2 && !!board.el?.isConnected;
/** The opponent one step round the table from the one showing. */
function neighbor(direction) {
  const others = otherPlayers();
  return others[(others.indexOf(opponentSeat()) + direction + others.length) % others.length];
}
function showOpponent(player) {
  board.viewedOpponent = player;
  board.quiet = true;
  renderBoard();
  board.quiet = false;
}
function cycleOpponent(direction) {
  if (!canCycle()) return;
  const slide = beginSlide(direction);
  if (slide) settleSlide(slide, true);
  else {
    board.viewedOpponent = neighbor(direction);
    renderBoard();
  }
  spinCycle(direction);
}
/** Turn the table to one player's board: a slide when they sit next door. */
function goToOpponent(player) {
  if (!canCycle() || player === opponentSeat()) return;
  if (neighbor(1) === player) return cycleOpponent(1);
  if (neighbor(-1) === player) return cycleOpponent(-1);
  board.viewedOpponent = player;
  renderBoard();
  spinCycle(1);
}
/** The cycle arrows turn once round, the way the table went. */
function spinCycle(direction) {
  const arrows = board.el.querySelector("[data-cycle-next] .cycle-ico");
  if (!arrows?.animate || reducedMotion.matches) return;
  arrows.animate([{ transform: "rotate(0deg)" }, { transform: `rotate(${direction * 360}deg)` }], {
    duration: 620,
    easing: "cubic-bezier(0.3, 1.25, 0.5, 1)",
  });
}

/* ---------- sliding between opponents ---------- */
// The opponent's whole side of the table (tags, hand, avatar) moves as one
// page. A copy of the side being left slides out while the real one, already
// showing the next opponent, slides in beside it; under a finger the pair
// follows the swipe and only changes over if it is carried far enough.
const SLIDE_BLUR = 4; // px of blur on a side that has gone all the way
function beginSlide(direction) {
  if (!canCycle() || reducedMotion.matches) return null;
  if (board.slide) endSlide(board.slide);
  const top = board.el.querySelector(".b-top");
  if (!top?.cloneNode) return null;
  const from = opponentSeat(),
    to = neighbor(direction);
  const shell = document.createElement("div");
  shell.className = "board board-ghost";
  shell.dataset.seat = board.el.dataset.seat;
  shell.inert = true;
  shell.setAttribute("aria-hidden", "true");
  const copy = top.cloneNode(true);
  // the copy shows the side at rest: nothing mid-flight, pressed or popping
  copy.querySelectorAll(".incoming, .dragging, .returning, .hot, .target, .bump").forEach((node) =>
    node.classList.remove("incoming", "dragging", "returning", "hot", "target", "bump"),
  );
  copy.querySelectorAll(".slot").forEach((slot) => {
    for (const [name] of Object.values(MOTION_SPEC)) slot.style.removeProperty(name);
  });
  shell.append(copy);
  const slide = { direction, from, to, top, shell, copy, el: board.el, width: board.el.offsetWidth, x: 0, frame: 0, commit: false };
  board.slide = slide;
  board.el.before(shell); // under the table, so the cycle button stays on top of both sides
  top.classList.add("sliding");
  setSlide(slide, 0);
  showOpponent(to);
  return slide;
}
/** `x` is how far the side being left has traveled: 0 is at rest, a full width is gone. */
function setSlide(slide, x) {
  const { direction, width } = slide;
  slide.x = direction > 0 ? clamp(x, -width, 0) : clamp(x, 0, width);
  slide.copy.style.translate = `${slide.x}px 0`;
  slide.top.style.setProperty("--slide", `${slide.x + direction * width}px`);
  // each side fades and softens with its distance from rest, so neither is cut off at the table's edge
  const gone = Math.abs(slide.x) / width;
  const fade = (away) => [(1 - away ** 2).toFixed(3), `blur(${(away * SLIDE_BLUR).toFixed(2)}px)`];
  [slide.copy.style.opacity, slide.copy.style.filter] = fade(gone);
  const [opacity, blur] = fade(1 - gone);
  slide.top.style.setProperty("--slide-opacity", opacity);
  slide.top.style.setProperty("--slide-blur", blur);
}
/** Carry the slide the rest of the way over, or back to where it started. */
function settleSlide(slide, commit) {
  slide.commit = commit;
  const from = slide.x,
    to = commit ? -slide.direction * slide.width : 0;
  const duration = 170 + 250 * (Math.abs(to - from) / slide.width);
  const start = performance.now();
  const step = (now) => {
    if (board.slide !== slide) return;
    const t = slide.top.isConnected ? clamp((now - start) / duration, 0, 1) : 1;
    setSlide(slide, from + (to - from) * (1 - (1 - t) ** 3));
    if (t < 1) slide.frame = requestAnimationFrame(step);
    else endSlide(slide);
  };
  slide.frame = requestAnimationFrame(step);
}
/**
 * The cycle button sits under the opponent's score tag, which is taller for a
 * long name: when a redraw moves the button, it glides to its new place.
 */
function glideCycle(wrap, wasAt) {
  if (wasAt === undefined || !wrap.animate || reducedMotion.matches) return;
  wrap.getAnimations().forEach((animation) => animation.cancel());
  const moved = wasAt - wrap.getBoundingClientRect().top;
  if (Math.abs(moved) < 0.5) return;
  wrap.animate([{ translate: `0 ${moved}px` }, { translate: "0 0" }], {
    duration: 450,
    easing: "cubic-bezier(0.34, 1.4, 0.64, 1)",
  });
}
function endSlide(slide) {
  cancelAnimationFrame(slide.frame);
  if (board.slide === slide) board.slide = null;
  // a swipe that was let go early goes back to the opponent it started on
  if (!slide.commit && slide.top.isConnected && state?.game && board.viewedOpponent === slide.to)
    showOpponent(slide.from);
  void slide.top.offsetWidth; // the tags take their color before they may fade again
  slide.top.classList.remove("sliding");
  for (const name of ["--slide", "--slide-opacity", "--slide-blur"]) slide.top.style.removeProperty(name);
  slide.shell.remove();
}
function colorFor(player) {
  return SEAT_COLORS[player % SEAT_COLORS.length];
}

/* ---------- the cycle button's name ---------- */
// radii of the two arcs the name is set on under the arrows (the second, outer
// one only when the name is too long for the first)
const CYCLE_ARCS = [40, 54];
const CYCLE_SWEEP = (135 / 180) * Math.PI; // the most of the circle a line may take
/**
 * Set a name round the bottom of the cycle button: on one arc if it fits in
 * 135° of it, otherwise broken onto a second arc further out (at a space if
 * one fits, else mid-word with a dash); whatever still does not fit ends in "…".
 */
function layoutCycleName(holder, name) {
  const [first, second] = holder.querySelectorAll("textPath");
  if (!first) return;
  const fits = (path, text, radius) => {
    path.textContent = text;
    const measure = path.parentNode.getComputedTextLength?.();
    return measure === undefined || measure <= radius * CYCLE_SWEEP;
  };
  const chars = [...name];
  if (fits(first, name, CYCLE_ARCS[0])) return void (second.textContent = "");
  // the longest start that fits: at a space, or with a dash
  let cut = chars.length - 1;
  while (cut > 1 && !fits(first, chars.slice(0, cut).join("") + "-", CYCLE_ARCS[0])) cut--;
  const space = chars.slice(0, cut + 1).lastIndexOf(" ");
  if (space > 0 && fits(first, chars.slice(0, space).join(""), CYCLE_ARCS[0])) {
    first.textContent = chars.slice(0, space).join("");
    cut = space + 1;
  } else first.textContent = chars.slice(0, cut).join("") + "-";
  let rest = chars.slice(cut);
  if (!fits(second, rest.join(""), CYCLE_ARCS[1])) {
    while (rest.length > 1 && !fits(second, rest.join("").trimEnd() + "…", CYCLE_ARCS[1])) rest = rest.slice(0, -1);
    second.textContent = rest.join("").trimEnd() + "…";
  }
}
/**
 * Each letter as its own sticker, the leftmost on top: SVG paints later
 * letters over earlier ones, so they are laid out where the whole line put
 * them and then drawn right to left.
 */
function stackCycleName(holder) {
  holder.querySelectorAll("text.glyph").forEach((glyph) => glyph.remove());
  holder.querySelectorAll("textPath").forEach((path, line) => {
    const text = path.parentNode,
      chars = [...path.textContent];
    if (!chars.length || !text.getSubStringLength || !text.getComputedTextLength) return;
    const arc = holder.querySelector(`#cycle-arc-${line}`);
    const start = arc.getTotalLength() / 2 - text.getComputedTextLength() / 2;
    let offset = start,
      index = 0;
    const placed = chars.map((char) => {
      const at = offset;
      offset += text.getSubStringLength(index, char.length);
      index += char.length;
      return [char, at];
    });
    text.style.visibility = "hidden";
    for (const [char, at] of placed.reverse()) {
      const glyph = document.createElementNS("http://www.w3.org/2000/svg", "text");
      glyph.setAttribute("class", "glyph");
      const on = document.createElementNS("http://www.w3.org/2000/svg", "textPath");
      on.setAttribute("href", `#cycle-arc-${line}`);
      on.setAttribute("startOffset", at.toFixed(2));
      on.textContent = char;
      glyph.appendChild(on);
      text.parentNode.appendChild(glyph);
    }
  });
}

/* ---------- custom cards: your deck ----------
   A custom card is one card in a color of its own (the ace of spades in gold, say). The
   ones you have collected wait in Your Deck (the You tab), a box for each suit;
   tap one and it takes the place of that card's design, on every table you see.
   A custom card may instead carry a picture (`art`: one of the pictures made by
   tools/design/make_card_faces.py), drawn on the card with its rank and suit.
   (The colored ones are for trying out: debug servers only.) */
const CARD_SKINS = [
  // the 5 of diamonds torn across (the Tear it up! flag's to unlock): the only thing that
  // tears it, whether or not the Ripped 5 rule is in play
  { id: "ripped-5d", card: "5D", name: "Ripped", ripped: true },
  // the Queens as geese: a Canada goose on the black ones, a white goose on the red (all
  // four are the Silly Goose flag's to unlock)
  { id: "goose-qs", card: "QS", name: "Canada Goose", art: "canada-goose" },
  { id: "goose-qc", card: "QC", name: "Canada Goose", art: "canada-goose" },
  { id: "goose-qh", card: "QH", name: "Goose", art: "goose" },
  { id: "goose-qd", card: "QD", name: "Goose", art: "goose" },
  // the Jacks as raccoons: a raccoon on the black ones, a cinnamon raccoon on the red (all
  // four are the Masked Bandit flag's to unlock)
  { id: "raccoon-js", card: "JS", name: "Raccoon", art: "raccoon" },
  { id: "raccoon-jc", card: "JC", name: "Raccoon", art: "raccoon" },
  { id: "raccoon-jh", card: "JH", name: "Cinnamon Raccoon", art: "cinnamon-raccoon" },
  { id: "raccoon-jd", card: "JD", name: "Cinnamon Raccoon", art: "cinnamon-raccoon" },
  // the Kings as bucks: a melanistic buck on the black ones, a whitetail on the red (all
  // four are A buck or two's to unlock)
  { id: "buck-ks", card: "KS", name: "Melanistic Buck", art: "melanistic-buck" },
  { id: "buck-kc", card: "KC", name: "Melanistic Buck", art: "melanistic-buck" },
  { id: "buck-kh", card: "KH", name: "Whitetail Buck", art: "whitetail-buck" },
  { id: "buck-kd", card: "KD", name: "Whitetail Buck", art: "whitetail-buck" },
  // the Ace of Clubs with the logo's golf club laid across it (Ace of Clubs, the flag, to unlock)
  { id: "club-ac", card: "AC", name: "Golf Club", art: "golf-club" },
  // the card cut into puzzle pieces (Puzzle Master's to unlock): one for each card it may be,
  // of which a player's own is the one shown and worn (see PUZZLE_CARDS in ui.js)
  ...PUZZLE_CARDS.map((card) => ({ id: `puzzle-${card.toLowerCase()}`, card, name: "Puzzle", puzzle: true })),
  ...(document.documentElement.dataset?.debug !== undefined
  ? [
      // a card in a color of its own: `tint` its face, `ink` its corners on a dark one
      { id: "gold-as", card: "AS", name: "Gold", tint: "#f6d77a" },
      { id: "midnight-7s", card: "7S", name: "Midnight", tint: "#2c3a66", ink: "#f6e7a3" },
      { id: "rose-ah", card: "AH", name: "Rose", tint: "#ffc7d1" },
      { id: "gold-kh", card: "KH", name: "Gold", tint: "#f6d77a" },
      { id: "lavender-qd", card: "QD", name: "Lavender", tint: "#dccbff" },
      { id: "sky-10d", card: "10D", name: "Sky", tint: "#bfe6ff" },
      { id: "mint-jc", card: "JC", name: "Mint", tint: "#c6f0d2" },
      { id: "coral-3c", card: "3C", name: "Coral", tint: "#ffc9b0" },
      { id: "sky-3c", card: "3C", name: "Sky", tint: "#bfe6ff" },
    ]
  : []),
].map((skin) => ({ ...skin, suit: skin.card.slice(-1), label: skin.card.slice(0, -1) }));
const cardSkin = (id) => CARD_SKINS.find((skin) => skin.id === id) || null;
/** The design each card wears: {"AS": "hole-in-one"} (a card not in it wears the ordinary face).
 *  Kept with the settings (prefs.deck), so with a signed-in account and through every update,
 *  and on this device as well ("golf-deck", where it was kept before). */
let deckChoices = {};
function loadDeck() {
  const read = (text) => {
    try {
      const found = JSON.parse(text || "{}");
      return found && typeof found === "object" && !Array.isArray(found) ? found : {};
    } catch {
      return {};
    }
  };
  let kept = "";
  try {
    kept = localStorage.getItem("golf-deck") || "";
  } catch {}
  // (the settings' copy, the account's once it has been read; else this device's, from before)
  const chosen = typeof prefs === "object" && prefs.deck ? read(prefs.deck) : read(kept);
  const changed = JSON.stringify(chosen) !== JSON.stringify(deckChoices);
  deckChoices = chosen;
  if (typeof prefs === "object" && !prefs.deck && Object.keys(chosen).length) setPref("deck", JSON.stringify(chosen));
  try {
    localStorage.setItem("golf-deck", JSON.stringify(deckChoices));
  } catch {}
  return changed;
}
loadDeck();
/** The custom design `card` ("AS", "10H") wears, if any. */
function equippedSkin(card) {
  const skin = cardSkin(deckChoices[card]);
  return skin && skin.card === card && flagUnlocked("card", skin.id) ? skin : null;
}
/** Wear `id` on `card` (null: back to the ordinary face). */
function equipSkin(card, id) {
  if (id) deckChoices[card] = id;
  else delete deckChoices[card];
  try {
    localStorage.setItem("golf-deck", JSON.stringify(deckChoices));
  } catch {}
  setPref("deck", JSON.stringify(deckChoices));
  syncDeck();
}
/** Players' custom designs on the table.
 *  - A card in a player's hand wears that player's design for it, on every screen (the
 *    ordinary face, if they have none for it): a hand shows its owner's deck.
 *  - A card on the piles wears the design of whoever is looking: your own, on your screen.
 *    So a card you throw away keeps your design for you, and each of the others sees it
 *    in theirs (two screens may show the same discard differently: meant).
 *  - A card picked up (from either pile, held before it is placed) wears the design of
 *    the player holding it, on every screen.
 *  `owner`: the seat whose hand it is in or who holds it; null for a card on the piles.
 *  (Yours from Your Deck as it stands; everyone else's as the table last said.) */
function tableSkin(card, owner) {
  if (!card) return null;
  const name = card.label + card.suit;
  if (owner == null || (owner === state?.viewer && !state?.spectator)) return equippedSkin(name);
  const theirs = cardSkin(state?.skins?.[owner]?.[name]);
  return theirs && theirs.card === name ? theirs : null;
}
/**
 * The server keeps each player's designs only while it runs, and under whoever they were
 * when they sent them: a table that does not know yours (the server restarted, you signed
 * in since) is told them, once, so the others there see your cards as you chose them.
 */
let deckToldAt = "";
function tellTableDeck() {
  if (!state || state.spectator || state.viewer == null || !state.skins) return;
  const wears = {};
  for (const card of Object.keys(deckChoices)) if (equippedSkin(card)) wears[card] = deckChoices[card];
  const known = state.skins[state.viewer] || {};
  const same = Object.keys(wears).length === Object.keys(known).length && Object.keys(wears).every((card) => known[card] === wears[card]);
  const told = `${state.id}|${JSON.stringify(wears)}`;
  if (same || told === deckToldAt) return;
  deckToldAt = told;
  syncDeck();
}
/** Tell the server your designs, for the tables you are at to show. */
function syncDeck() {
  if (typeof api !== "function") return;
  api("/api/deck", "POST", { choices: deckChoices }).catch(() => {});
}

/* ---------- card markup ---------- */
/** `skin`: the custom design to draw it in (null: the one it wears in Your Deck; false: the ordinary face).
 *  (The 5 of diamonds is torn only in its Ripped design: the Ripped 5 rule alone leaves it whole.) */
function faceHtml(card, skin = null) {
  if (!card)
    return `<span class="face front"></span><span class="face back"></span>`;
  const red = card.suit === "H" || card.suit === "D";
  // (a card's own picture, .art, with its shadow; over it the rank and suit, twice: their edges, .marks.edge,
  // which are overlaid on what is under them, and their insides, .marks, drawn as they are; the card's
  // border, .rim, laid back over that, so nothing on the card covers it; the noise, .grain, over it all)
  // (a 6 and a 9 are underlined: one corner of every card is upside down, where each reads as the other)
  const lined = card.label === "6" || card.label === "9";
  const corner = `<span class="corner"><b${lined ? ' class="lined"' : ""}>${e(card.label)}${lined ? rankLineHtml() : ""}</b>${icon(SUIT_ICON[card.suit], 15.5, { idle: false, sw: 4 })}</span>`;
  // (your own design for this card, from Your Deck: `skin` false for the ordinary face, or a design to show)
  let worn = skin === false ? null : skin || equippedSkin(card.label + card.suit);
  // the Ripped design: the card torn across the middle; the Puzzle design: the card cut into puzzle pieces
  const ripped = worn?.ripped ? " ripped" : "";
  const puzzle = worn?.puzzle ? " puzzle" : "";
  if (ripped || puzzle) worn = null;
  // (its two halves are drawn apart, so they can tear open as it turns over: motion.js, tearOpen)
  const halves = ripped ? `<span class="rip-half top"></span><span class="rip-half bottom"></span>` : "";
  // (a custom card is its color: the face tinted, inside its drawn border; or its picture,
  // under the rank and suit)
  const pictured = !!worn?.art;
  const custom = pictured ? " pictured" : worn ? ` skin${worn.ink ? " inked" : ""}" style="--skin-tint:${worn.tint}${worn.ink ? `;--skin-ink:${worn.ink}` : ""}` : "";
  const art = pictured ? `<span class="art ${worn.art}"></span>` : "";
  return `<span class="face front${red ? " red" : ""} suit-${card.suit}${ripped}${puzzle}${custom}">${halves}${art}<span class="marks edge">${corner}${corner}</span><span class="marks">${corner}${corner}</span><span class="rim"></span><span class="grain"></span></span><span class="face back"></span>`;
}
/**
 * The line a 6 and a 9 stand on: a bar with the stickers' rough edge (roughened as the
 * suits are, a unit of it to a screen pixel), drawn twice: its thick edge behind the
 * number, running into the number's own, and its inside over it.
 */
const RANK_LINE = { width: 7.6, height: 1.8 }; // (in tenths of a rem, as the card is measured)
let rankLinePath = "";
function rankLineHtml() {
  const { width, height } = RANK_LINE;
  rankLinePath ||= roughPath(`M0 0H${width}V${height}H0Z`, 1);
  const bar = (part) => `<svg class="rank-line${part}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><path d="${rankLinePath}"/></svg>`;
  return bar(" edge") + bar("");
}
function slotHtml(ref, tilt, extra = "") {
  return `<button type="button" class="slot ${extra}" data-ref='${e(JSON.stringify(ref))}' style="--rot:${tilt}deg"><span class="shadow"></span><span class="card"><span class="card-flip">${faceHtml(null)}</span></span><span class="move-label"></span></button>`;
}
function cardName(card) {
  return `${{ A: "Ace", J: "Jack", Q: "Queen", K: "King" }[card.label] || card.label} of ${SUIT_NAME[card.suit]}`;
}

/* ---------- mounting ---------- */
// controller button shown on each action while a controller is in use
const PAD_ACTION_KEY = { flip: "lb", swap: "rb", draw: "y", discard: "x" }; // End Turn has none
const padActionKey = (action) =>
  PAD_ACTION_KEY[action] ? `<kbd class="pad-key" data-key="${PAD_ACTION_KEY[action]}"></kbd>` : "";
// The five table actions: a bar under your panels on desktop, and on phones
// the same buttons split to the left and right of the piles.
const ACTIONS = [
  ["flip", "Flip", "rectangle.portrait.rotate"],
  ["swap", "Swap", "rectangle.2.swap"],
  ["draw", "Draw", "figure.fishing"],
  ["discard", "Discard", "trash.fill"],
  ["end_turn", "End Turn", "flag.pattern.checkered"],
];
function sideAction(action) {
  const [, label, symbol] = ACTIONS.find(([key]) => key === action);
  return `<button type="button" class="act side-act bar-act" data-action="${action}"><span class="act-ico">${icon(symbol, 24, { sw: 3.4 })}</span><span class="side-label">${padActionKey(action)}${label}</span></button>`;
}
/* ---------- friends, beside the table ----------
   On a large screen there is room to the right of the table, across from the action bar:
   a slim list of your friends stands there, as the Play tab's Friends box lists them
   (busiest first), each with their avatar, their name (no MMR: there is not the room) and
   one mark with no words by it: binoculars for one who is in a game, a green dot for one
   who is online, and for one who is not, no mark and a faded avatar. No friends, no list.
   It is as tall as the action bar it stands across from (sizeBoardFriends), and scrolls
   if there are more friends than that has room for. It is your friends as the Play tab has them
   (homeData.friends), asked after again every so often while the table is up. */
const BOARD_FRIENDS_SCREEN = "(min-width: 900px) and (min-aspect-ratio: 1/1)"; // (style.css draws it on the same screens)
const BOARD_FRIENDS_EVERY = 20000; // ms between looks, as on the Play tab
const boardFriendsScreen = typeof matchMedia === "function" ? matchMedia(BOARD_FRIENDS_SCREEN) : { matches: false };
/** Your friends, as the panel lists them: in a game first, then online, then the rest, as the server orders them. */
const boardFriends = () => homeData.friends?.friends || [];
function boardFriendsHtml() {
  // (not in the Tutorial, where the table is the lesson's)
  if (!state || state.tutorial) return "";
  const friends = boardFriends();
  if (!friends.length) return "";
  const rows = friends.map((friend) => {
    const kind = friend.status === "in_game" || friend.status === "puzzle" ? "playing" : friend.status === "online" ? "online" : "offline";
    const says = kind === "playing" ? (friend.status === "puzzle" ? "solving the puzzle" : "in a game") : kind;
    // (a dot for each: orange in a game, green online; their colors are the row's, see .bf-row in style.css)
    const mark = kind === "offline" ? "" : icon("circle.fill", 12, { idle: false });
    return `<div class="bf-row ${kind}" role="listitem" aria-label="${e(friend.display_name)}, ${says}"><span class="bf-ava">${icon(avatarIcon(friend.avatar), 19, { idle: false })}</span><b>${e(friend.display_name)}</b><span class="bf-state" aria-hidden="true">${mark}</span></div>`;
  }).join("");
  return `<span class="box-label">Friends</span><div class="bf-list" role="list">${rows}</div>`;
}
/** The panel is as tall as the action bar across the table from it (which stands at the table's side only on a wide screen). */
function sizeBoardFriends() {
  const holder = board.el?.querySelector?.("[data-board-friends]"),
    bar = board.el?.querySelector?.("[data-actionbar]");
  if (!holder?.style || !bar) return;
  const height = getComputedStyle(bar).position === "absolute" ? bar.offsetHeight : 0;
  holder.style.height = height ? `${height}px` : "";
}
window.addEventListener?.("resize", sizeBoardFriends);
/** Draw the panel as it now stands (only when what it shows has changed). */
function renderBoardFriends() {
  const holder = board.el?.querySelector?.("[data-board-friends]");
  if (!holder) return;
  const html = boardFriendsHtml();
  if (holder.dataset.html !== html) {
    holder.dataset.html = html;
    holder.innerHTML = html;
    holder.hidden = !html;
  }
  sizeBoardFriends();
}
/** Ask after your friends again, where the panel is on show: at a table, on a large screen, signed in. */
let boardFriendsAt = 0;
async function refreshBoardFriends(now = false) {
  if (page !== "room" || !board.el?.isConnected || !boardFriendsScreen.matches || !session?.account || document.visibilityState !== "visible") return;
  if (!now && performance.now() - boardFriendsAt < BOARD_FRIENDS_EVERY) return;
  boardFriendsAt = performance.now();
  try {
    homeData.friends = await api("/api/friends");
  } catch {
    return; // (as they were: the next look may get through)
  }
  renderBoardFriends();
}
if (typeof setInterval === "function") setInterval(refreshBoardFriends, 2000);
boardFriendsScreen.addEventListener?.("change", () => refreshBoardFriends(true));
function mountBoard() {
  warmAllEmotes(); // (anyone here may send any face: their pictures are made ready)
  const me = state.viewer;
  const hand = (player, tilts) =>
    tilts.map((tilt, i) => slotHtml([player, i], tilt)).join("");
  booted(); // a refresh at the table lands here first
  root.innerHTML = `<div class="board" data-board>
    <section class="b-top">
      <div class="race-panel" data-race hidden></div>
      <div class="b-main">
        <div class="tag race-bar c-s5" data-race-bar hidden><span class="tag-in"><span class="race-title">${tilted("flag.pattern.checkered", 26, { key: "race-flag" })}<span>Puzzle Rush</span></span></span></div>
        <button type="button" class="tag tag-rules" data-rules-for="opp"><span class="tag-in"><span class="txt"></span><span class="icons"></span></span></button>
        <div class="hand" data-hand="opp">${hand("opp", HAND_TILT[1])}</div>
      </div>
      <div class="b-side">
        <div class="tag tag-score race-time c-s5" data-race-time hidden><span class="tag-in"><span class="score"><span class="digits race-clock" data-race-clock role="timer" aria-label="Seconds left"></span>${stickerText("seconds", { cls: "pts", key: "race-seconds" })}</span></span><span class="turn-label" data-race-time-label aria-hidden="true">Time left</span></div>
        <button type="button" class="tag tag-score" data-score-for="opp" data-stats-for="opp"><span class="tag-in"></span><span class="watch-badge" data-watch-badge hidden></span><span class="turn-label" data-turn-label aria-hidden="true">Up next</span></button>
        <span class="tag-avatar" data-avatar-for="opp" aria-hidden="true"></span>
        <div class="turn-slot" data-turn-slot></div>
        <div class="side-row">
          <div class="streak" data-streak data-practice-streak role="img" hidden></div>
          <div class="cycle-wrap"><button type="button" class="cycle" data-cycle-next hidden><span class="cycle-ico"></span><span class="cycle-name"></span></button><div class="cycle-emotes" data-emote-others></div></div>
        </div>
      </div>
    </section>
    <section class="b-mid">
      <div class="pile">
        <div class="pile-label" data-draw-label></div>
        <div class="pile-area">
          ${slotHtml(["under", null], 97, "under")}
          ${slotHtml(["draw", null], 84)}
          ${slotHtml(["held", null], 88, "is-face held")}
          <div class="pile-side left" data-side-actions>
            <button type="button" class="act side-act" data-undo hidden><span class="act-ico">${icon("delete.left.fill", 30, { sw: 4 })}</span><span class="side-label"><kbd class="pad-key" data-key="b"></kbd>Undo</span></button>
            ${sideAction("flip")}${sideAction("draw")}
          </div>
        </div>
      </div>
      <div class="pile">
        <div class="pile-label">discards</div>
        <div class="pile-area">${slotHtml(["discard", null], 90.6, "is-face")}
          <div class="pile-side" data-side-actions>
            <button type="button" class="act side-act" data-confirm hidden><span class="act-ico">${icon("checkmark.circle.fill", 30, { sw: 4 })}</span><span class="side-label"><kbd class="pad-key" data-key="a"></kbd>Confirm</span></button>
            ${sideAction("swap")}${sideAction("discard")}${sideAction("end_turn")}
          </div>
        </div>
      </div>
    </section>
    <div class="bottom-wrap">
      <section class="b-bottom">
        <div class="b-side">
          <div class="board-extra"></div>
          <div class="board-btns">
            <button type="button" class="icon-btn" data-game-menu aria-label="Table menu">${icon("gear", 44)}${padTag("start", "under")}</button>
            <button type="button" class="icon-btn" data-emotes aria-label="Quick emotes">${icon("text.bubble.fill", 44)}</button>
          </div>
          <span class="tag-avatar" data-avatar-for="me" aria-hidden="true"></span>
          <button type="button" class="tag tag-score c-p1" data-score-for="me" data-stats-for="me"><span class="tag-in"></span><span class="watch-badge" data-watch-badge hidden></span><span class="turn-label" data-turn-label aria-hidden="true">Your turn</span></button>
        </div>
        <div class="b-main">
          <div class="hand" data-hand="me">${hand(me, HAND_TILT[0])}</div>
          <button type="button" class="tag tag-rules c-p1" data-rules-for="me"><span class="tag-in"><span class="txt"></span><span class="icons"></span></span></button>
        </div>
      </section>
      <div class="actionbar" data-actionbar></div>
    </div>
    <aside class="board-friends boxed c-fw" data-board-friends aria-label="Friends online" hidden></aside>
    <div class="callout" hidden></div>
    <div class="layer" data-emote-pop></div>
    <div class="layer" data-emote-layer></div>
    <div class="layer" data-summary></div>
    <div class="layer" data-modal></div>
    <div class="draft-overlay" data-draft hidden></div>
    <div class="tutor" data-tutor hidden><svg class="tutor-dim" aria-hidden="true"><defs><mask id="tutor-mask" maskUnits="userSpaceOnUse"><rect data-mask-all fill="#fff"/><g data-holes fill="#000"></g></mask></defs><rect data-shade class="tutor-shade" mask="url(#tutor-mask)"/><path data-line class="tutor-line" d=""/></svg><div class="tutor-bubble panel c-fw" role="status" aria-live="polite"></div></div>
  </div>`;
  if (board.slide) cancelAnimationFrame(board.slide.frame);
  board.slide = null;
  board.el = root.querySelector("[data-board]");
  // inside the table, "player 1 blue" (--p1) becomes your own seat's color
  board.el.dataset.seat = String(me % SEAT_COLORS.length);
  board.signatures = {};
  board.view = null;
  board.selected = [];
  board.drag = null;
  board.pendingDrop = null;
  board.primed = new Map();
  board.guessHeld = null;
  board.guessSeen = undefined;
  board.queuedFlip = null;
  board.staged = null;
  board.carry = null;
  board.emotesOpen = false;
  board.summaryHidden = false;
  // (your friends who are online, beside the table on a large screen: as last known, then asked
  // after; kept as tall as the action bar, whatever that comes to hold)
  renderBoardFriends();
  refreshBoardFriends(true);
  if (typeof ResizeObserver === "function") new ResizeObserver(sizeBoardFriends).observe(board.el.querySelector("[data-actionbar]"));
  board.el.addEventListener("pointerdown", onBoardPointerDown);
  board.el.addEventListener("pointermove", onBoardPointerMove);
  board.el.addEventListener("pointerup", onBoardPointerUp);
  board.el.addEventListener("pointercancel", onBoardPointerCancel);
  board.el.addEventListener("pointerleave", () => setHover(null));
  board.el.addEventListener("wheel", onBoardWheel, { passive: false });
  board.el.querySelector("[data-tutor]").addEventListener("click", onTutorTap);
  board.el.addEventListener("pointerdown", () => state?.tutorial && !board.el.querySelector("[data-tutor]").hidden && trackTutor(), true);
  const summary = board.el.querySelector("[data-summary]");
  summary.addEventListener("pointermove", evalHover);
  summary.addEventListener("pointerdown", evalHover);
  // A finger on the graph reads it out as it slides along. Safari hands such a slide to
  // the results panel to scroll (it can scroll, on a short screen) and cancels the
  // pointer, so the touch itself is followed here and kept from scrolling anything.
  const onChart = (event) => event.target.closest?.("[data-eval-chart] .eval-plot");
  const follow = (event) => {
    const plot = onChart(event);
    if (!plot || event.touches.length !== 1) return;
    if (event.type === "touchmove" && event.cancelable) event.preventDefault();
    evalHover({ type: "pointermove", target: plot, clientX: event.touches[0].clientX });
  };
  summary.addEventListener("touchstart", follow, { passive: true });
  summary.addEventListener("touchmove", follow, { passive: false });
  for (const type of ["touchend", "touchcancel"])
    summary.addEventListener(type, (event) => {
      const plot = onChart(event);
      if (plot && !event.touches.length) evalHover({ type: "pointerleave", target: plot });
    });
  summary.addEventListener("pointerout", (event) => {
    const figure = event.target.closest?.("[data-eval-chart]");
    if (figure && !figure.contains(event.relatedTarget))
      evalHover({ type: "pointerleave", target: figure });
  });
  board.el.addEventListener("contextmenu", (event) => {
    if (event.target.closest(".slot")) event.preventDefault();
  });
}
function indexSlots(opponent) {
  board.slots.clear();
  board.el.querySelectorAll(".slot").forEach((slot) => {
    let ref = JSON.parse(slot.dataset.ref);
    if (slot.closest("[data-hand='opp']")) {
      ref = [opponent, ref[1]];
      slot.dataset.ref = JSON.stringify(ref);
    }
    board.slots.set(refKey(ref), slot);
  });
}
const slotFor = (ref) => board.slots.get(refKey(ref));

/** Replace an element's contents only when what it shows has changed. */
function patch(key, element, signature, html) {
  if (board.signatures[key] === signature) return false;
  board.signatures[key] = signature;
  element.innerHTML = typeof html === "function" ? html() : html;
  return true;
}

/* ---------- view model ---------- */
function boardView() {
  const g = state.game,
    me = state.viewer,
    opp = opponentSeat();
  // (each card in the custom design of the player it belongs to: see tableSkin)
  // (a Puzzle Rush that has not started: every card lies face down, and the puzzle's own are
  // turned over as the countdown ends)
  const down = typeof raceNotYet === "function" && raceNotYet(state.puzzle?.race);
  // (a burned card's empty place: "B"; a face-down card you have peeked at: its face, marked peeked;
  // a place under the fog, Fog of War: a card back like any other, so it can still be picked)
  const hand = (player) =>
    g.players[player].map((slot) => {
      const peeked = !slot.visible && !down && slot.peeked ? slot.peeked : null;
      return {
        key: slot.burned ? "B" : slot.visible && !down ? cardKey(slot.card) : peeked ? cardKey(peeked) : "X",
        card: slot.card || peeked,
        skin: tableSkin(slot.visible && !down && slot.card, player),
        locked: !!slot.locked,
        burned: !!slot.burned,
        peeked: !!peeked,
        fog: !!slot.fog,
      };
    });
  const table = {};
  for (const player of [me, opp])
    if (player != null) hand(player).forEach((slot, i) => (table[`${player}:${i}`] = slot));
  // (the top discard in the design of whoever is looking; a card in the hand, its holder's)
  table["discard:"] = { key: g.discard ? cardKey(g.discard) : "", card: g.discard, skin: tableSkin(g.discard, null), locked: !!g.discard_locked };
  // (a card drawn by a player under the fog: only its back)
  table["held:"] = { key: g.held ? cardKey(g.held) : g.held_hidden ? "X" : "", card: g.held, skin: tableSkin(g.held, g.current) };
  table["draw:"] = { key: g.draw_count > 0 ? "X" : "", card: null };
  table["under:"] = { key: g.draw_count > 1 ? "X" : "", card: null };
  return { id: state.id, round: state.round, me, opp, table, phase: g.phase, draws: g.draw_count };
}
function applySlot(slot, entry, ref) {
  const key = entry.key;
  // (drawn again when the card changes, or the design it wears does)
  const skin = entry.skin?.id || "";
  if (slot.dataset.key !== key || (slot.dataset.skin || "") !== skin) {
    // (a card burned away, Burn a card: it burns up where it lay before its empty place shows)
    if (key === "B" && slot.dataset.key && slot.dataset.key !== "B") burnCard(slot);
    slot.dataset.key = key;
    slot.dataset.skin = skin;
    slot.querySelector(".card-flip").innerHTML = faceHtml(entry.card, entry.skin || false);
  }
  const faceUp = key !== "" && key !== "X" && key !== "B";
  slot.classList.toggle("is-face", faceUp);
  slot.classList.toggle("empty", key === "");
  // (the newer rules' marks: a card locked in place, a burned card's empty place (its dashed
  // outline), a card you have peeked at; the lock and the eye are stickers on the slot, the
  // lock over the card's middle and the eye over its corner)
  slot.classList.toggle("locked", !!entry.locked);
  slot.classList.toggle("burned", !!entry.burned);
  slot.classList.toggle("peeked", !!entry.peeked);
  slotBadge(slot, "slot-lock", "lock.fill", !!entry.locked, 30);
  slotBadge(slot, "slot-peek", "eye.fill", !!entry.peeked);
  // (Fog of War: the smoke over it, three drifting puffs. Once there it stays, out of sight
  // with no fog, so it can clear when the fog lifts: see liftFog)
  slot.classList.toggle("fog", !!entry.fog);
  if (entry.fog && !slot.querySelector(":scope > .slot-fog"))
    slot.insertAdjacentHTML("beforeend", `<span class="slot-fog" aria-hidden="true"><i></i><i></i><i></i></span>`);
  if (ref[0] === "under") {
    slot.setAttribute("aria-hidden", "true");
    slot.tabIndex = -1;
    return;
  }
  const owner =
    ref[0] === state.viewer
      ? "Your"
      : typeof ref[0] === "number"
        ? `${state.names[ref[0]]}'s`
        : "";
  slot.setAttribute(
    "aria-label",
    ref[0] === "draw"
      ? "Go-fish pile"
      : ref[0] === "discard"
        ? `Discard pile, ${entry.card ? cardName(entry.card) : "empty"}`
        : ref[0] === "held"
          ? `Drawn card, ${entry.card ? cardName(entry.card) : key ? "hidden" : "none"}`
          : `${owner} ${entry.burned ? "empty place (a card was burned)" : entry.peeked ? `face-down card you peeked at, ${cardName(entry.card)}` : faceUp ? cardName(entry.card) : entry.fog ? "hidden card" : "face-down card"}, row ${Math.floor(ref[1] / 3) + 1}, column ${(ref[1] % 3) + 1}${entry.locked ? ", locked" : ""}`,
  );
}
/* ---------- a card burning (Burn a card) ----------
   The card as it lay is copied over its slot and burns away: a fire caught at one spot
   spreads out across it through a noise texture, so its front is ragged. Drawn as the rest
   of Golf is, in flat colors with an ink line: the burning edge is a band of yellow, then
   the flame's orange, then a thin line of the cards' ink. What is eaten away is cut out of the
   copy by a clip-path, frame by frame; the edge is drawn over it on a canvas (small, and
   stretched over the card). */
const BURN_MS = 1250,
  BURN_W = 84,
  BURN_H = 118,
  BURN_EDGE = 0.1; // (how deep the glowing edge is, in the field's 0 to 1)
/** Where the fire reaches when: 0 (first) to 1 (last) for each of the field's points (the card's, small). */
function burnField(w, h) {
  // value noise: a grid of random values, eased between, three octaves of it
  const grid = (cells) => {
    const values = Array.from({ length: (cells + 2) * (cells + 2) }, () => Math.random());
    return (x, y) => {
      const gx = (x / w) * cells, gy = (y / h) * cells;
      const x0 = Math.floor(gx), y0 = Math.floor(gy);
      const fx = gx - x0, fy = gy - y0;
      const ease = (t) => t * t * (3 - 2 * t);
      const at = (i, j) => values[(j + 0) * (cells + 2) + i];
      const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * ease(fx);
      const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * ease(fx);
      return top + (bottom - top) * ease(fy);
    };
  };
  const octaves = [[grid(3), 0.55], [grid(6), 0.3], [grid(12), 0.15]];
  // (caught a little way in from the edge, somewhere different each time)
  const cx = w * (0.25 + Math.random() * 0.5), cy = h * (0.25 + Math.random() * 0.5);
  const far = Math.max(...[[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => Math.hypot(x - cx, y - cy)));
  const field = new Float32Array(w * h);
  let low = Infinity, high = -Infinity;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const noise = octaves.reduce((sum, [at, weight]) => sum + at(x, y) * weight, 0);
      const value = (Math.hypot(x - cx, y - cy) / far) * 0.6 + noise * 0.4;
      field[y * w + x] = value;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  for (let i = 0; i < field.length; i++) field[i] = (field[i] - low) / (high - low);
  return field;
}
/**
 * Burn the card lying in this slot away. It is copied, and the copy laid over the table
 * where the card lay, as a card in flight is (see flyCard): nothing the slot goes on to do
 * reaches it, so it burns all the way through whatever else the move sets going there (the
 * slot turned to its empty place, popped or turned over, a card flown into it, the pile
 * emptied, the table drawn again as the game ends) and the results wait for it to finish.
 */
function burnCard(slot) {
  const card = slot.querySelector(":scope > .card");
  if (!card || reducedMotion.matches || typeof document.createElement("canvas").getContext !== "function") return;
  const rect = card.getBoundingClientRect();
  if (!rect.width) return;
  tableBusy(BURN_MS + 60);
  const pose = poseOf(slot);
  const width = slot.offsetWidth,
    height = slot.offsetHeight;
  const layer = document.createElement("div");
  layer.className = "flyer burn-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = `left:${pose.x - width / 2}px;top:${pose.y - height / 2}px;width:${width}px;height:${height}px;--rot:${pose.angle}deg;--scale:${pose.scale}`;
  const ghost = card.cloneNode(true);
  ghost.classList.add("burner");
  ghost.removeAttribute("style");
  // (lying as it lay, face up or face down, and burning that way)
  const faceUp = slot.classList.contains("is-face");
  ghost.classList.toggle("is-face", faceUp);
  ghost.querySelector(".card-flip")?.style.setProperty("--face", faceUp ? "0deg" : "180deg");
  const glow = document.createElement("canvas");
  glow.width = BURN_W;
  glow.height = BURN_H;
  glow.className = "burn-glow";
  ghost.append(glow);
  layer.append(ghost);
  // (under the shade with the rest of the table, where the Tutorial's coach or a Rule Draft has dimmed it)
  (slot.closest(".board.tutoring, .board.drafting") || document.body).append(layer);
  slot.classList.add("burning");
  const glowCtx = glow.getContext("2d");
  if (!glowCtx) return finish();
  const field = burnField(BURN_W, BURN_H);
  const glowImage = glowCtx.createImageData(BURN_W, BURN_H);
  // What is eaten away is cut out of the copy by a clip-path: the outline of the field's points
  // still whole, traced between them (marching squares: each square of four points gives the
  // part of it still whole, its edge cut where the fire's front falls between two of them, and
  // a row's run of whole squares one box), over the same box the glow covers (a little past the
  // card's edge, as its face is). Not a mask: a mask is a picture, a new one each frame, and
  // Safari shows a card none of whose mask it has decoded yet as all cut away, so the card
  // blinked out of sight as it burned. A clip-path is cut as it is set.
  const pad = -glow.offsetLeft || 0;
  const sx = (ghost.offsetWidth + pad * 2) / (BURN_W - 1),
    sy = (ghost.offsetHeight + pad * 2) / (BURN_H - 1);
  const X = (x) => (x * sx - pad).toFixed(1),
    Y = (y) => (y * sy - pad).toFixed(1);
  function clipTo(front) {
    const parts = [];
    for (let y = 0; y < BURN_H - 1; y++) {
      let run = -1;
      const flush = (end) => {
        if (run >= 0) parts.push(`M${X(run)} ${Y(y)}H${X(end)}V${Y(y + 1)}H${X(run)}z`);
        run = -1;
      };
      for (let x = 0; x < BURN_W - 1; x++) {
        const top = y * BURN_W + x;
        // (how far the front is from each of its corners, clockwise from the top left)
        const a = field[top] - front,
          b = field[top + 1] - front,
          c = field[top + BURN_W + 1] - front,
          d = field[top + BURN_W] - front;
        if (a > 0 && b > 0 && c > 0 && d > 0) {
          if (run < 0) run = x;
          continue;
        }
        flush(x);
        if (a <= 0 && b <= 0 && c <= 0 && d <= 0) continue;
        const corners = [
          [x, y, a],
          [x + 1, y, b],
          [x + 1, y + 1, c],
          [x, y + 1, d],
        ];
        const points = [];
        corners.forEach(([px, py, d], k) => {
          const [qx, qy, e] = corners[(k + 1) % 4];
          if (d > 0) points.push(`${X(px)} ${Y(py)}`);
          if (d > 0 !== e > 0) {
            const t = d / (d - e);
            points.push(`${X(px + (qx - px) * t)} ${Y(py + (qy - py) * t)}`);
          }
        });
        parts.push(`M${points.join("L")}z`);
      }
      flush(BURN_W - 1);
    }
    ghost.style.clipPath = ghost.style.webkitClipPath = parts.length ? `path("${parts.join("")}")` : "inset(50%)";
  }
  // the edge's flat bands, from the fire's front back into the card: yellow, the flame's
  // orange (the game's own --flame), and a thin ink line where the card is still whole
  const flame = cssColor("--flame", [255, 138, 61]);
  const BANDS = [
    [0.34, [255, 214, 107, 255]],
    [0.78, [...flame, 255]],
    [1, [51, 33, 24, 255]],
  ];
  const colorAt = (k) => BANDS.find(([upTo]) => k <= upTo)[1];
  const start = performance.now();
  function finish() {
    layer.remove();
    slot.classList.remove("burning");
  }
  const frame = (now) => {
    // (gone with the table, should the player leave it)
    if (!layer.isConnected || !board.el?.isConnected) return finish();
    const t = Math.min(1, (now - start) / BURN_MS);
    // (catching slowly, then taking hold: the front sweeps from before the first point to past the last)
    const front = -BURN_EDGE + (1 + 2 * BURN_EDGE) * (t * t * (1.6 - 0.6 * t));
    const g = glowImage.data;
    for (let i = 0; i < field.length; i++) {
      const d = field[i] - front; // (below 0: burned away; 0 to BURN_EDGE: burning; beyond: not yet)
      if (d > 0 && d < BURN_EDGE) {
        const [r, gr, b, a] = colorAt(d / BURN_EDGE);
        g[i * 4] = r;
        g[i * 4 + 1] = gr;
        g[i * 4 + 2] = b;
        g[i * 4 + 3] = a;
      } else g[i * 4 + 3] = 0;
    }
    glowCtx.putImageData(glowImage, 0, 0);
    clipTo(front);
    ghost.style.setProperty("--burn", String(t));
    if (t < 1) requestAnimationFrame(frame);
    else finish();
  };
  requestAnimationFrame(frame);
}
/** A theme color, as [r, g, b] (`fallback` where it can't be read). */
function cssColor(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  return hex ? [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) : fallback;
}
/** A sticker on a slot, over its card (`on`), or none. */
function slotBadge(slot, cls, symbol, on, size = 22) {
  const badge = slot.querySelector(`:scope > .${cls}`);
  if (on && !badge) slot.insertAdjacentHTML("beforeend", `<span class="slot-badge ${cls}" aria-hidden="true">${icon(symbol, size, { idle: false })}</span>`);
  else if (!on && badge) badge.remove();
}

/* ---------- rendering ---------- */
function renderBoard() {
  if (!state?.game) return;
  const key = `${state.id}:${state.viewer}`;
  if (!board.el || !board.el.isConnected || board.key !== key) {
    board.key = key;
    mountBoard();
  }
  document.documentElement.classList.add("in-game");
  // anything half-done belongs to the table as it was; a new state drops it
  const stale = (pending) =>
    pending && (pending.version !== state.version || state.status !== "playing");
  if (stale(board.staged)) cancelStaged(false);
  if (stale(board.carry)) cancelCarry(false);
  tellTableDeck();
  // (the top discard burned away, Burn a card: it burns where it lay, the one under it showing
  // through as it goes; a burn not seen happen, at a table come back to, is not shown again)
  const burn = state.game?.last_burn;
  if (burn && board.burnSeen?.id === state.id && burn.count > board.burnSeen.count && burn.ref[0] === "discard")
    burnCard(slotFor(["discard", null]));
  board.burnSeen = { id: state.id, count: burn?.count || 0 };
  const view = boardView();
  syncCards(board.view, view);
  board.view = view;
  renderTags();
  renderChrome();
  renderRace();
  renderDraft();
  paintSelection();
  drainFlip();
  settlePrimed();
  reportGuess();
}
/* J-J / Q-Q is two rules in Rule Draft, one pair each (rule_draft.py: "royal_jacks" and
   "royal_queens"); a game with just one of them in play has state.rules.royal_only "J" or
   "Q", and the rule is named and drawn as that pair alone. */
const ROYAL_PARTS = {
  royal_jacks: {
    only: "J",
    icon: "j.circle.fill",
    name: "J-J: bonus swap",
    description: "A face-up pair of Jacks in a column swaps any two table cards (hands or pile tops), at turn end or the final reveal. Each Jack counts once per game, so a pair needs two unused ones.",
  },
  royal_queens: {
    only: "Q",
    icon: "q.circle.fill",
    name: "Q-Q: bonus swap",
    description: "A face-up pair of Queens in a column swaps any two table cards (hands or pile tops), at turn end or the final reveal. Each Queen counts once per game, so a pair needs two unused ones.",
  },
};
/** A rule as it is played at this table: J-J / Q-Q as the one pair, where only one is in play. */
function ruleAsPlayed(rule, rules = typeof state === "object" ? state?.rules : null) {
  const part = rule?.key === "royal_pairs" && Object.values(ROYAL_PARTS).find((one) => one.only === rules?.royal_only);
  return part ? { ...rule, name: part.name, description: part.description, icon: part.icon } : rule;
}
/* ---------- Rule Draft (a limited-time mode: see rule_draft.py) ----------
   Each game is dealt with no rules, and before a card is turned up both players draft
   them: eight rules each (no rule in both players' eight), shown two at a time over the
   table, dimmed as it is for the Tutorial's coach. Tapping one keeps it. What you have
   drafted lines up under the two; what your opponent has, over them, a little smaller and
   dimmed. The slowest to pick is on the clock: out of time, one of the two is taken for
   them. Once both have drafted, every rule drafted is in play and the cards go up. */
function draftRuleHtml(key, { pick = false, color = "c-p1", small = false } = {}) {
  const rule = ROYAL_PARTS[key] ? { key, ...ROYAL_PARTS[key] } : (typeof catalog !== "undefined" && catalog.find((item) => item.key === key)) || { key, name: key, description: "" };
  const body = `<span class="draft-ico">${icon(ROYAL_PARTS[key]?.icon || RULE_ICON[key] || "star.fill", small ? 22 : 34, { idle: false })}</span><strong class="draft-name">${e(rule.name)}</strong>${small ? "" : `<span class="draft-text">${e(rule.description)}</span>`}`;
  return pick
    ? `<button type="button" class="draft-card panel ${color}" data-draft-pick="${e(key)}" aria-label="Keep ${e(rule.name)}: ${e(rule.description)}">${body}</button>`
    : `<span class="draft-card panel ${color}${small ? " small" : ""}" role="img" aria-label="${e(rule.name)}" title="${e(rule.description)}">${body}</span>`;
}
/** A row of drafted rules: those picked, then an empty place for each still to come. */
function draftRowHtml(picks, steps, color) {
  const empty = Math.max(0, steps - picks.length);
  return picks.map((key) => draftRuleHtml(key, { color, small: true })).join("") + `<span class="draft-card panel small empty" aria-hidden="true"></span>`.repeat(empty);
}
function renderDraft() {
  const layer = board.el?.querySelector("[data-draft]");
  if (!layer) return;
  const draft = state.draft;
  const showing = !!draft && !draft.done && state.status === "playing" && state.game?.phase === "setup";
  const shown = !layer.hidden && !layer.classList.contains("leaving");
  board.el.classList.toggle("drafting", showing);
  if (!showing) {
    board.draftSeen = null;
    if (!shown) return;
    // (the draft done: it fades away off the table, as it came)
    if (reducedMotion.matches || !layer.animate) return void (layer.hidden = true);
    layer.classList.add("leaving");
    layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: "ease-in", fill: "forwards" }).finished.then(() => {
      if (!layer.classList.contains("leaving")) return;
      layer.classList.remove("leaving");
      layer.hidden = true;
      layer.getAnimations?.().forEach((motion) => motion.cancel());
    }, () => {});
    return;
  }
  layer.classList.remove("leaving");
  layer.getAnimations?.().forEach((motion) => motion.cancel());
  layer.hidden = false;
  // (what is drawn goes in a holder of its own: a rule flying to its place, see flyDraftPick,
  // is laid beside it, and so outlives the draft being drawn again under it)
  let content = layer.querySelector(":scope > .draft-content");
  if (!content) {
    layer.innerHTML = `<div class="draft-content"></div>`;
    content = layer.firstElementChild;
    board.signatures.draft = null;
  }
  const me = state.spectator ? 0 : state.viewer;
  const opp = me === 0 ? 1 : 0;
  const mine = draft.picks[me] || [],
    theirs = draft.picks[opp] || [];
  const pair = state.spectator ? null : draft.pair;
  const step = Math.min(draft.step + 1, draft.steps);
  const choose = pair
    ? `<div class="draft-pair">${draftRuleHtml(pair[0], { pick: true })}<span class="draft-or" aria-hidden="true">or</span>${draftRuleHtml(pair[1], { pick: true })}</div>`
    : `<p class="draft-wait panel c-fw" role="status">${state.spectator ? `${e(state.names[me])} and ${e(state.names[opp])} are drafting their rules…` : `Waiting for ${e(state.names[opp])} to finish drafting…`}</p>`;
  // (drawn in three parts, each only when it changes: your opponent's pick redraws their row
  // alone, so nothing of yours in motion starts over)
  const mineLabel = state.spectator ? `${e(state.names[me])}'s rules` : "Your rules";
  const frame = `<div class="draft-body">
    <section class="draft-side theirs" aria-label="${e(state.names[opp])}'s rules"><h3 class="draft-label">${e(state.names[opp])}'s rules</h3><div class="draft-row" data-draft-part="theirs"></div></section>
    <section class="draft-choose" aria-label="Draft a rule" data-draft-part="choose"></section>
    <section class="draft-side mine" aria-label="${mineLabel}"><h3 class="draft-label">${mineLabel}</h3><div class="draft-row" data-draft-part="mine"></div></section>
  </div>`;
  const key = `${state.id}|${state.round}`;
  const opening = patch("draft", content, `${key}|${frame}`, frame);
  if (opening) for (const part of ["theirs", "choose", "mine"]) board.signatures[`draft-${part}`] = null;
  const part = (name) => content.querySelector(`[data-draft-part="${name}"]`);
  const changed = {
    theirs: patch("draft-theirs", part("theirs"), draftRowHtml(theirs, draft.steps, colorFor(opp)), draftRowHtml(theirs, draft.steps, colorFor(opp))),
    choose: patch("draft-choose", part("choose"), `${pair ? pair.join() : ""}|${step}`, `<h2 class="draft-title">${pair ? `Pick a rule <span class="draft-count">${step} of ${draft.steps}</span>` : "Rules drafted"}</h2>
      <span class="draft-clock" data-draft-clock hidden></span>
      ${choose}`),
    mine: patch("draft-mine", part("mine"), draftRowHtml(mine, draft.steps, state.spectator ? colorFor(me) : "c-p1"), draftRowHtml(mine, draft.steps, state.spectator ? colorFor(me) : "c-p1")),
  };
  if (opening || changed.theirs || changed.choose || changed.mine)
    animateDraft(content, { key, opening: opening || !shown, pair: pair ? pair.join() : "", mine: mine.length, theirs: theirs.length, step });
  renderDraftClock();
}
/*
 * The draft in motion, with the moves Golf makes elsewhere: opening, everything on it rises
 * into place one after another, as the ways to play do out of Start a Game; each new pair
 * rises in the same way; a rule kept flies down into its place among yours (flyDraftPick)
 * and lands there with a pop, as a card does, and your opponent's land the same way; the
 * count bumps as a score does when it changes. With motion reduced, it is simply drawn.
 */
const DRAFT_RISE = { duration: 420, easing: "cubic-bezier(0.22, 1.35, 0.36, 1)", fill: "backwards" };
const DRAFT_FLIGHT = 480;
function animateDraft(content, now) {
  const seen = board.draftSeen?.key === now.key ? board.draftSeen : null;
  board.draftSeen = now;
  if (reducedMotion.matches || !content.animate) return;
  const rise = (el, delay) => el?.animate([{ translate: "0 2.4rem", scale: "0.86", opacity: 0 }, { translate: "0 0", scale: "1", opacity: 1 }], { ...DRAFT_RISE, delay });
  const pop = (el, delay = 0) =>
    el?.animate([{ scale: "0.6", opacity: 0 }, { scale: "1.12", opacity: 1, offset: 0.6 }, { scale: "1" }], { duration: 420, delay, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)", fill: "backwards" });
  if (!seen || now.opening) {
    [...content.querySelectorAll(".draft-side.theirs, .draft-title, .draft-pair > *, .draft-wait, .draft-side.mine")].forEach((el, i) => rise(el, 120 + i * 55));
    return;
  }
  // (a rule of yours just kept lands as its flight ends: see flyDraftPick)
  const landing = Math.max(0, (board.draftLanding || 0) - performance.now());
  if (now.mine > seen.mine) pop(content.querySelectorAll(".draft-side.mine .draft-card:not(.empty)")[now.mine - 1], landing ? landing - 60 : 0);
  if (now.theirs > seen.theirs) pop(content.querySelectorAll(".draft-side.theirs .draft-card:not(.empty)")[now.theirs - 1]);
  if (now.pair && now.pair !== seen.pair) [...content.querySelectorAll(".draft-pair > *")].forEach((el, i) => rise(el, (landing ? 160 : 0) + i * 45));
  if (!now.pair && seen.pair) rise(content.querySelector(".draft-wait"), landing ? 160 : 0);
  if (now.step !== seen.step)
    content.querySelector(".draft-count")?.animate([{ transform: "none" }, { transform: "scale(1.3) rotate(-4deg)", offset: 0.3 }, { transform: "none" }], { duration: 500, delay: landing, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
}
/** A rule kept: it flies from the two down into the first empty place among yours, shrinking
 *  to that place's size, while the other sinks away (it lands with a pop: animateDraft). */
function flyDraftPick(card) {
  const layer = card?.closest("[data-draft]");
  const slot = layer?.querySelector(".draft-side.mine .draft-card.empty");
  if (!slot || reducedMotion.matches || !card.animate) return;
  const from = card.getBoundingClientRect(),
    to = slot.getBoundingClientRect();
  // (a copy of the card, in a pair of its own so that it is drawn as the two are, at the card's place)
  const flight = document.createElement("div");
  flight.className = "draft-pair draft-flight";
  flight.setAttribute("aria-hidden", "true");
  flight.style.cssText = `left:${from.left.toFixed(1)}px;top:${from.top.toFixed(1)}px;width:${from.width.toFixed(1)}px;height:${from.height.toFixed(1)}px`;
  const ghost = card.cloneNode(true);
  ghost.removeAttribute("data-draft-pick");
  ghost.tabIndex = -1;
  flight.append(ghost);
  layer.append(flight);
  card.style.visibility = "hidden";
  const dx = to.left + to.width / 2 - (from.left + from.width / 2),
    dy = to.top + to.height / 2 - (from.top + from.height / 2),
    size = Math.min(to.width / from.width, to.height / from.height);
  flight
    .animate(
      [
        { transform: "none" },
        { transform: `translate(${(dx * 0.45).toFixed(1)}px, ${(dy * 0.45 - 24).toFixed(1)}px) scale(${((1 + size) / 2).toFixed(3)}) rotate(-5deg)`, offset: 0.45 },
        { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${size.toFixed(3)})`, opacity: 0.4 },
      ],
      { duration: DRAFT_FLIGHT, easing: "cubic-bezier(0.45, 0, 0.25, 1)", fill: "forwards" },
    )
    .finished.then(() => flight.remove(), () => flight.remove());
  board.draftLanding = performance.now() + DRAFT_FLIGHT;
  for (const other of layer.querySelectorAll(".draft-pair:not(.draft-flight) > *"))
    if (other !== card) other.animate([{ opacity: 1 }, { opacity: 0, translate: "0 1.2rem", scale: "0.9" }], { duration: 260, easing: "ease-in", fill: "forwards" });
}
/** A pick the table turned down: the two as they were, back in their place. */
function undoDraftPick() {
  board.el?.querySelectorAll("[data-draft] .draft-flight").forEach((flight) => flight.remove());
  board.draftLanding = 0;
  for (const part of ["theirs", "choose", "mine"]) board.signatures[`draft-${part}`] = null;
  renderDraft();
}
/** The seconds left to pick, beside the two, while it is yours. */
function renderDraftClock() {
  const holder = board.el?.querySelector("[data-draft-clock]");
  if (!holder) return;
  const left = clockLeft();
  const mine = left != null && !state.spectator && state.draft?.pair && state.clock.seats.includes(state.viewer);
  holder.hidden = !mine;
  if (!mine) return;
  const seconds = Math.ceil(left);
  holder.classList.toggle("low", seconds <= 5);
  const text = `${seconds}s`;
  if (holder.textContent !== text) holder.textContent = text;
}
/** An info card for each Beggars guess someone else makes: the rank they called, and what the card
 * was. (Your own is told too when it was your saved guess, made for you without asking.) */
function reportGuess() {
  const guess = state.game.last_guess;
  const key = guess ? `${state.id}|${state.round}|${guess.count}` : "";
  const seen = board.guessSeen;
  board.guessSeen = key;
  // arriving at a table, a guess made before you got here is old news
  const mine = guess?.player === state.viewer && !state.spectator;
  if (seen === undefined || !guess || key === seen || (mine && !guess.saved)) return;
  const named = (rank) => {
    const name = { 1: "Ace", 11: "Jack", 12: "Queen", 13: "King" }[rank] || String(rank);
    return `${[1, 8].includes(rank) ? "an" : "a"} ${name}`;
  };
  const who = mine ? "you" : state.names[guess.player];
  const whose = guess.owner === state.viewer ? "your card" : `${state.names[guess.owner]}'s card`;
  if (guess.saved) {
    const guessed = mine ? `your saved guess, ${named(guess.rank).replace(/^an? /, "")},` : `${named(guess.rank)} (their saved guess)`;
    return toast(
      guess.correct
        ? `Beggars: ${mine ? `${guessed} was right for ${whose}!` : `${who} guessed ${guessed} for ${whose}, and got it right!`}`
        : `Beggars: ${mine ? `${guessed} missed ${whose}. It was ${named(guess.card)}.` : `${who} guessed ${guessed} for ${whose}. It was ${named(guess.card)}.`}`,
    );
  }
  toast(
    guess.rank === null
      ? `Beggars: ${who} passed on guessing ${whose}.`
      : guess.correct
        ? `Beggars: ${who} guessed ${named(guess.rank)} for ${whose}, and got it right!`
        : `Beggars: ${who} guessed ${named(guess.rank)} for ${whose}. It was ${named(guess.card)}.`,
  );
}
/** Lay down a card held up for a Beggars guess if the guess ends without turning it (the table moved on, say). */
function settlePrimed() {
  const ref = board.guessHeld;
  if (!ref || busy || state.game.phase === "guess") return;
  board.guessHeld = null;
  unprime(ref); // nothing to do once it has turned over
}

/* ---------- the fog (Fog of War) ----------
   Under the fog the other hand is six card backs that never change, so nothing says which of
   them a card went to or came from: it goes into the middle of the hand, and comes out of it. */
const FOG_LIFT_MS = 800; // (how long the smoke takes to clear: fog-lift in style.css)
/** The middle of the other hand: a card's place there, seen only as the smoke takes in what lands on it. */
function fogMiddle() {
  const hand = board.el.querySelector("[data-hand='opp']");
  hand.classList.add("fog-hand");
  hand.insertAdjacentHTML("beforeend", `<span class="fog-middle" aria-hidden="true"><span class="card"><span class="card-flip">${faceHtml(null)}</span></span></span>`);
  return hand.lastElementChild;
}
/** A card into the other hand (`into`: the pose it leaves from) and one out of it, onto the discard pile. */
function flyFog(into, cardIn, cardOut) {
  if (reducedMotion.matches) return;
  const middle = fogMiddle();
  const from = poseOf(middle);
  flyCard({
    html: faceHtml(cardIn, false),
    from: into,
    to: middle,
    faceFrom: !!cardIn,
    faceTo: false,
    onLand: () => {
      middle.classList.add("sinking");
      setTimeout(() => middle.remove(), 300);
    },
  });
  flyCard({ html: faceHtml(cardOut, tableSkin(cardOut, null) || false), from, to: board.slots.get("discard:"), faceFrom: false, faceTo: true, delay: 60 });
}
/** The fog lifts: the smoke clears off the other hand, whose cards then turn over, and whose tags
    are told with them (see renderTags). How long that takes. */
function liftFog() {
  if (reducedMotion.matches) return 0;
  const hand = board.el.querySelector("[data-hand='opp']");
  const table = (board.fogLifting = board.el);
  hand.classList.add("fog-lifting");
  setTimeout(() => {
    hand.classList.remove("fog-lifting");
    if (board.fogLifting !== table) return;
    board.fogLifting = null;
    if (board.el === table && table.isConnected && state?.game) renderTags();
  }, FOG_LIFT_MS);
  return FOG_LIFT_MS;
}

function syncCards(prev, view) {
  const fresh = !prev || prev.id !== view.id || prev.round !== view.round;
  const opponentChanged = fresh || prev.opp !== view.opp;
  if (opponentChanged) indexSlots(view.opp);
  const before = prev ? prev.table : {};
  const after = view.table;
  const changedKeys = Object.keys(after).filter(
    (key) => !before[key] || before[key].key !== after[key].key,
  );
  if (!fresh && !opponentChanged && !changedKeys.length) {
    for (const [key, entry] of Object.entries(after))
      applySlot(board.slots.get(key), entry, JSON.parse(board.slots.get(key).dataset.ref));
    return;
  }
  cancelFlights();
  // A card that began turning when it was double-tapped finishes from there.
  const primedFace = {};
  for (const key of changedKeys) {
    if (!board.primed.has(key)) continue;
    primedFace[key] = motionFor(board.primed.get(key)).values.face?.value;
    board.primed.delete(key);
  }
  // A card the player just dropped starts its flight from where it was released.
  const drop = board.pendingDrop;
  board.pendingDrop = null;
  const dropPose = drop ? drop.pose : null;
  if (drop) {
    const slot = board.slots.get(drop.key);
    if (slot) {
      motionFor(slot).reset();
      slot.classList.remove("dragging", "returning");
    }
  }
  const pose = (key) =>
    drop && drop.key === key ? dropPose : poseOf(board.slots.get(key));
  const poses = {};
  for (const key of Object.keys(after)) poses[key] = pose(key);
  for (const [key, entry] of Object.entries(after)) {
    const slot = board.slots.get(key);
    if (changedKeys.includes(key)) {
      motionFor(slot).reset();
      // (with its motion forgotten, nothing else would set a card that was on its way
      // back down: it would stay lifted over whatever is drawn above the table)
      if (!(board.drag?.slot === slot || board.carry?.slot === slot)) slot.classList.remove("returning");
    }
    applySlot(slot, entry, JSON.parse(slot.dataset.ref));
  }
  if (fresh) {
    if (view.phase === "setup") dealIn(view);
    return;
  }
  if (opponentChanged) {
    // sliding over to them is the animation; otherwise the new hand pops in
    if (!board.quiet)
      board.el
        .querySelectorAll("[data-hand='opp'] .slot")
        .forEach((slot, i) => setTimeout(() => popSlot(slot, 0.7), i * 28));
    return;
  }
  const fly = (fromKey, toKey, card, faceFrom, delay = 0) =>
    flyCard({
      html: faceHtml(card, after[toKey]?.skin || false),
      from: poses[fromKey],
      to: board.slots.get(toKey),
      faceFrom,
      faceTo: !!card && after[toKey].key !== "X",
      delay,
    });
  const handKeys = changedKeys.filter((key) => /^\d+:/.test(key));
  // (Fog of War: whether the other hand was under the fog until now, and if it has just lifted,
  // how long its cards wait to turn over)
  const inOpp = (key) => key.startsWith(`${view.opp}:`);
  const fogged = !!before[`${view.opp}:0`]?.fog;
  const lifting = fogged && !after[`${view.opp}:0`].fog ? liftFog() : 0;
  // (one of the other hand's places you have just swapped with, by a drop or a staged move)
  const moved = fogged && !drop && board.el.querySelector("[data-hand='opp'] .slot.dragging");
  const placed = !fogged ? null : drop ? [drop.key, drop.to].find((key) => key && inOpp(key)) : moved ? refKey(JSON.parse(moved.dataset.ref)) : null;
  // (whether a card went into that hand and one came out of it: only the move line tells that from
  // a drawn card thrown away, or the two piles' top cards traded by a bonus swap)
  const theySwapped = fogged && / swapped (a card|\S+ for \S+)\.$/.test(state.game.last_move || "");
  // (the hand cards a card can be seen to go to)
  const seenKeys = fogged ? handKeys.filter((key) => !inOpp(key)) : handKeys;
  const handled = new Set();
  const held = before["held:"],
    discard = before["discard:"];
  const discardChanged = discard.key !== after["discard:"].key;
  if (!held.key && after["held:"].key) {
    // drew from the go-fish pile
    fly("draw:", "held:", after["held:"].card, false);
  } else if (held.key && !after["held:"].key) {
    const target = held.key === "X" ? null : seenKeys.find((key) => after[key].key === held.key);
    if (target) {
      // the drawn card went into the hand; the card it replaced is discarded
      fly("held:", target, after[target].card, true);
      handled.add(target);
      if (discardChanged)
        fly(target, "discard:", after["discard:"].card, before[target].key !== "X", 60);
    } else if (held.key === "X" && discardChanged && theySwapped) {
      // (their drawn card, kept)
      flyFog(poses["held:"], null, after["discard:"].card);
    } else if (discardChanged) fly("held:", "discard:", after["discard:"].card, held.key !== "X");
  } else if (discardChanged && discard.key) {
    const target = seenKeys.find((key) => after[key].key === discard.key);
    if (target) {
      // swapped a hand card with the top discard
      fly("discard:", target, after[target].card, true);
      fly(target, "discard:", after["discard:"].card, before[target].key !== "X", 60);
      handled.add(target);
    } else if (placed && after["discard:"].key) {
      // your own bonus swap of the top discard with a card under the fog: you know which it was
      motionFor(board.slots.get(placed)).reset();
      fly("discard:", placed, discard.card, true);
      fly(placed, "discard:", after["discard:"].card, false, 60);
      handled.add(placed);
    } else if (theySwapped && after["discard:"].key) {
      // (the top discard taken, or, the go-fish pile's count having changed, a card drawn and
      // kept in one go: seen as one move by a page that was away for the draw)
      const drew = prev.draws !== view.draws;
      flyFog(poses[drew ? "draw:" : "discard:"], drew ? null : discard.card, after["discard:"].card);
    } else popSlot(board.slots.get("discard:"));
  } else if (discardChanged && after["discard:"].key && !held.key && !after["held:"].key) {
    // the first discard, turned over from the go-fish pile to start play (the Tutorial's)
    fly("draw:", "discard:", after["discard:"].card, false);
  }
  const rest = handKeys.filter((key) => !handled.has(key));
  let reveal = 0;
  for (const key of rest) {
    if (handled.has(key)) continue;
    const slot = board.slots.get(key);
    const partner = rest.find(
      (other) =>
        other !== key &&
        !handled.has(other) &&
        after[key].key !== "X" &&
        after[other].key !== "X" &&
        after[key].key === before[other].key &&
        after[other].key === before[key].key,
    );
    if (partner) {
      // two face-up cards traded places (bonus swap, Beggars trade, Fantastic 4)
      fly(partner, key, after[key].card, true);
      fly(key, partner, after[partner].card, true);
      handled.add(key).add(partner);
    } else if (before[key].key === "X" && after[key].key !== "X") {
      if (primedFace[key] !== undefined) flipSlot(slot, true, 0, primedFace[key]);
      else {
        const wait = inOpp(key) ? lifting : 0;
        flipSlot(slot, true, wait + reveal++ * 70);
        // (held face down until the smoke has cleared: it would start turning at once)
        if (wait) motionFor(slot).to({ face: 180 });
      }
    }
    else if (after[key].key === "X") flipSlot(slot, false, reveal++ * 70);
    else popSlot(slot);
  }
}

/** New game: the hands are dealt out of the go-fish pile. */
function dealIn(view) {
  const keys = [view.opp, view.me].filter((player) => player != null).flatMap((player) => [0, 1, 2, 3, 4, 5].map((i) => `${player}:${i}`));
  // Hide the hands now, but aim the cards a frame later: the table is still being
  // drawn (panels, the desktop action bar), and measuring now would land every
  // card short of where its slot ends up, then snap it into place.
  keys.forEach((key) => board.slots.get(key)?.classList.add("incoming"));
  requestAnimationFrame(() => {
    const pile = board.slots.get("draw:");
    if (!pile?.isConnected) return; // the table was redrawn first; it shows the cards itself
    const from = poseOf(pile);
    keys.forEach((key, order) => {
      const entry = view.table[key];
      flyCard({
        html: faceHtml(entry.card, entry.skin || false),
        from,
        to: board.slots.get(key),
        faceFrom: false,
        faceTo: entry.key !== "X",
        delay: order * 45,
      });
    });
  });
  // a tick as each card lands
  hapticFlurry(keys.length, 45, 380);
}

/**
 * A score that changes rolls like an odometer: each place whose digit changed
 * scrolls its new digit in (from below when the score rises, from above when
 * it falls) while the old one scrolls out the other way, both blurring and
 * fading as they move. The ones turn first and each place after a beat later.
 */
function rollScore(score, oldDigits, oldBox) {
  const digits = score?.querySelector(".digits");
  if (!digits?.animate || !oldDigits || !oldBox?.width || reducedMotion.matches) return;
  const before = oldDigits.textContent,
    after = digits.textContent;
  const up = (parseInt(after, 10) || 0) > (parseInt(before, 10) || 0) ? 1 : -1;
  // the old number, laid exactly where it stood, shows only the digits leaving
  const ghost = oldDigits.cloneNode(true);
  const at = score.getBoundingClientRect();
  ghost.classList.add("roll-out");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.cssText = `left:${oldBox.left - at.left}px;top:${oldBox.top - at.top}px;width:${oldBox.width}px`;
  score.appendChild(ghost);
  const olds = [...ghost.children],
    news = [...digits.children];
  // the new digit pushes the old one out of the way: both travel together, a
  // whole digit's height, on the same curve
  // (held only before they start: kept after the end, the last frame's filter
  // would replace the digit's sticker texture for good)
  const timing = (place) => ({ duration: 380, delay: place * 60, easing: "cubic-bezier(0.3, 0.75, 0.3, 1.08)", fill: "backwards" });
  const places = Math.max(olds.length, news.length);
  let last = null;
  for (let place = 0; place < places; place++) {
    const gone = olds[olds.length - 1 - place],
      come = news[news.length - 1 - place];
    if (gone && come && gone.textContent === come.textContent) {
      gone.style.visibility = "hidden";
      continue;
    }
    if (come)
      come.animate(
        [
          { translate: `0 ${up * 0.9}em`, filter: "blur(0.3rem)", opacity: 0 },
          { translate: `0 ${up * 0.3}em`, filter: "blur(0.1rem)", opacity: 1, offset: 0.45 },
          { translate: "0 0", filter: "blur(0)", opacity: 1 },
        ],
        timing(place),
      );
    if (gone)
      last = gone.animate(
        [
          { translate: "0 0", filter: "blur(0)", opacity: 1 },
          { translate: `0 ${-up * 0.6}em`, filter: "blur(0.2rem)", opacity: 0.6, offset: 0.45 },
          { translate: `0 ${-up * 0.9}em`, filter: "blur(0.3rem)", opacity: 0 },
        ],
        { ...timing(place), fill: "both" },
      );
  }
  if (last) last.finished.then(() => ghost.remove(), () => ghost.remove());
  else ghost.remove();
}

/** A chance of winning as a spectator reads it: whole percents, never a flat 0 or 100 while it could still go either way. */
function oddsText(value) {
  if (value === null || value === undefined) return null;
  if (value > 0 && value < 1) return "<1%";
  if (value > 99 && value < 100) return ">99%";
  return `${Math.round(value)}%`;
}
/** A score as it is shown: a question mark for one the fog hides (Fog of War). */
const fogScore = (value) => value ?? "?";
function scoreDigits(value, side) {
  const text = String(value);
  return `<span class="digits${text.length > 2 ? " long" : ""}">${stickerText(text, { split: true, key: `score:${side}` })}</span>${stickerText("pts", { cls: "pts", key: `pts:${side}` })}`;
}
/**
 * The stickers a hand has earned: one per rule (or rule variant) that is
 * affecting that player right now. Rules that are merely enabled show nothing.
 */
/**
 * An effect line split into the rule and what it does to the score, so the
 * maths can sit in the right-hand column: "Poisoned Card: +1" and "V2 /2"
 * become "Poisoned Card" | "+1" and "V2" | "/2".
 */
function effectParts(effect) {
  const colon = effect.indexOf(": ");
  const divide = effect.match(/^(.*\S) (\/\d+)$/);
  const [name, op] =
    colon > 0 ? [effect.slice(0, colon), effect.slice(colon + 2)] : divide ? [divide[1], divide[2]] : [effect, ""];
  return `<span class="effect-name">${e(name)}</span>${op ? `<b class="effect-op">${e(op)}</b>` : ""}`;
}
/** The rules (and their variants) one effect line, as the server words it, stands for. */
function effectStickers(effect) {
  const found = [];
  const add = (rule, variant) => found.push({ rule, variant });
  const rule = EFFECT_RULE.find(([pattern]) => pattern.test(effect))?.[1];
  if (!rule) return found;
  if (rule === "king_queen") add(rule, /: 5 \(/.test(effect) ? 0 : 1);
  else if (rule === "holdem")
    ["flush", "straight", "full house", "four kind"].forEach(
      (hand, variant) => effect.includes(hand) && add(rule, variant),
    );
  else if (rule === "tricky_straights")
    add(rule, /Incoming|opponent/.test(effect) ? 0 : 1);
  else if (rule === "suited_rows") add(rule, /Incoming|opponents/.test(effect) ? 0 : 1);
  else if (rule === "all_in_color") add(rule, /red/.test(effect) ? 0 : 1);
  else if (rule === "v_color") add(rule, /Red|red/.test(effect) ? 0 : 1);
  else if (rule === "angel_numbers") add(rule, Number(effect.match(/Angel (\d)/)[1]) - 6);
  else add(rule);
  return found;
}
/** Gather rule/variant pairs into one sticker per rule, variants riding along. */
function groupStickers(pairs) {
  const groups = new Map();
  for (const { rule, variant } of pairs) {
    if (!groups.has(rule))
      groups.set(rule, { rule, icon: RULE_ICON[rule] || "star.fill", subs: [] });
    const sub = variant === undefined ? null : RULE_VARIANTS[rule][variant][0];
    if (sub && !groups.get(rule).subs.includes(sub)) groups.get(rule).subs.push(sub);
  }
  return [...groups.values()];
}
/**
 * A rule's sticker. When a variant of the rule is what triggered, the variant's
 * sticker sits small on the bottom-right corner of the main one.
 */
function ruleStickerHtml(sticker, size, opts = {}) {
  // On the table the pair drifts as one piece: the idle motion lives on the
  // wrapper, so the variant moves exactly as if stuck to the main sticker.
  const drifting = opts.tilt !== undefined;
  const main = drifting
    ? tilted(sticker.icon, size, { tilt: opts.tilt, idle: false })
    : icon(sticker.icon, size, { idle: false });
  const subs = sticker.subs
    .map(
      (name, i) =>
        `<span class="rule-sub" style="--n:${i}">${icon(name, Math.round(size * 0.5), { idle: false, sw: 2.4 })}</span>`,
    )
    .join("");
  return drifting
    ? `<span class="rule-stk idle" style="${idleStyle(`rule:${sticker.rule}`)}">${main}${subs}</span>`
    : `<span class="rule-stk">${main}${subs}</span>`;
}
/**
 * The stickers a hand has earned: one per rule that is affecting that player
 * right now. Rules that are merely enabled show nothing.
 */
function ruleStickers(player, effects = state.game.effects[player]) {
  const g = state.game,
    pairs = [];
  // A Jack or Queen pair earns a bonus swap; it has no score line of its own.
  if (state.rules.royal_pairs)
    for (let column = 0; column < 3; column++) {
      const top = g.players[player][column],
        bottom = g.players[player][column + 3];
      if (
        top.visible &&
        bottom.visible &&
        top.card.rank === bottom.card.rank &&
        ({ J: [11], Q: [12] }[state.rules.royal_only] || [11, 12]).includes(top.card.rank)
      )
        pairs.push({ rule: "royal_pairs", variant: top.card.rank === 11 ? 0 : 1 });
    }
  for (const effect of effects || []) pairs.push(...effectStickers(effect));
  return groupStickers(pairs);
}
function activeRules(player) {
  if (state.game.rule_previews) return Object.keys(state.game.rule_previews[player] || {});
  return [...new Set(ruleStickers(player).map((sticker) => sticker.rule))];
}
/** The plain points of a hand's face-up cards, before any pairing or rule. */
function faceValue(player) {
  return state.game.players[player].reduce((sum, slot) => sum + (slot.visible ? slot.card.points : 0), 0);
}
const signed = (points) => `${points > 0 ? "+" : ""}${points}`;
/** True while the table is waiting on this player (including opening flips). */
/** The seat on show at the bottom is yours, unless you are only watching. */
const isYou = (p) => !state.spectator && !state.local && p === state.viewer;
function myTurn() {
  const g = state.game;
  if (!g || state.spectator || state.status !== "playing" || g.phase === "over") return false;
  return g.phase === "setup"
    ? g.legal.flip.length > 0
    : g.decision_player === state.viewer;
}
/**
 * Whose turn it is. Under Beggars Will be Choosers, flipping a card can hand
 * one decision (the guess at that card, then any trade it wins) to another
 * player, but the turn stays with the player who flipped it.
 */
function turnPlayer() {
  const g = state.game;
  return ["guess", "guess_trade"].includes(g.phase) ? g.current : g.decision_player;
}
/** True while it is this player's turn, even while an opponent guesses at their card. */
function ownTurn() {
  const g = state.game;
  if (state.spectator) return false;
  if (["guess", "guess_trade"].includes(g?.phase)) return state.status === "playing" && g.current === state.viewer;
  return myTurn();
}
/** True while the table is waiting on this opponent (opening flips are everyone's at once). */
function theirTurn(player) {
  const g = state.game;
  return state.status === "playing" && !["setup", "over"].includes(g.phase) && turnPlayer() === player;
}
/**
 * At tables of three or more, the player whose turn comes after the one in
 * progress (null at smaller tables, and when the round ends with this turn).
 */
function nextUp() {
  const g = state.game;
  if (state.names.length < 3 || state.status !== "playing") return null;
  if (g.next_up !== undefined) return g.next_up;
  // A server started before it reported this: the next seat in turn order.
  // Once someone has gone out, only the server knows who still has a final turn.
  if (g.ending || ["setup", "over"].includes(g.phase)) return null;
  const order = g.turn_order;
  return order[(order.indexOf(g.current) + 1) % order.length];
}
/** How many turns away a player's next turn is at a table of three or more (1 = up next), else null. */
function turnsUntil(player) {
  if (state.names.length < 3 || state.status !== "playing") return null;
  return state.game.up_in?.[player] ?? null;
}
/**
 * Solo only: your win streak against Golfbot, a flame over a sticker number
 * like the points counter. Faded at zero; lit and glowing brighter as it grows.
 */
function renderStreak() {
  const holder = board.el.querySelector("[data-practice-streak]");
  // Practice's saved streak (1.2.0) when there is one, else this browser's run against Golfbot
  const saved = state.practice && state.streak && typeof state.streak === "object" ? state.streak : null;
  const count = saved ? (saved.current ?? 0) : state.solo && typeof state.streak === "number" ? state.streak : null;
  holder.hidden = count === null;
  if (count === null) return;
  // a draw puts a saved streak on notice: it fades until the next win
  holder.classList.toggle("hot", count > 0 && saved?.draws !== 1);
  holder.style.setProperty("--heat", Math.min(count, 10));
  holder.setAttribute("aria-label", saved ? `Solo streak: ${count}. Best: ${saved.best}. Draws in a row: ${saved.draws}.` : `Win streak against Golfbot: ${count}`);
  holder.title = saved ? `Best streak: ${saved.best}` : "";
  const before = board.signatures.streak;
  const changed = patch(
    "streak",
    holder,
    `${count}`,
    () =>
      `<span class="flame">${icon("flame.fill", 40, { key: "streak-flame" })}</span><span class="score"><span class="digits streak-count${String(count).length > 2 ? " long" : ""}" data-count="${count}">${stickerText(String(count), { split: true, key: "streak" })}</span></span>`,
  );
  // a new win pops the number, like the points counter
  if (changed && before !== undefined && count > Number(before)) holder.querySelector(".score").classList.add("bump");
}
/*
 * People playing each other have state.move_seconds for a move (see Room.clock on the
 * server); then it is made for them: a card drawn and discarded. state.clock is the clock
 * running now: whose it is (seats) and the seconds left as the state was sent, counted
 * down here from when it arrived (not by the two machines' clocks, which need not agree).
 *
 * For the last CLOCK_LOW seconds the band of that player's tag says so in place of
 * "Your turn" / "Their turn", flashing. On wide screens your own clock also stands at the
 * top of the action bar, all the time: counting down on your move, full while you wait.
 */
const CLOCK_LOW = 15;
const clockSeen = new WeakMap();
function clockLeft() {
  const clock = state?.clock;
  if (!clock || state.status !== "playing") return null;
  if (!clockSeen.has(clock)) clockSeen.set(clock, performance.now());
  // (it stands still while a void offer waits for its answer)
  return clock.paused ? clock.left : Math.max(0, clock.left - (performance.now() - clockSeen.get(clock)) / 1000);
}
function renderClock() {
  if (!board.el || !state?.game) return;
  renderDraftClock();
  const left = clockLeft();
  const seconds = left == null ? null : Math.ceil(left);
  const on = (player) => seconds != null && player != null && state.clock.seats.includes(player);
  for (const [side, player] of [["me", state.viewer], ["opp", board.view?.opp]]) {
    const tag = board.el.querySelector(`[data-score-for='${side}']`);
    if (!tag) continue;
    const low = on(player) && seconds <= CLOCK_LOW;
    tag.classList.toggle("clock-low", low);
    if (!low) continue;
    // (one piece, so the band lays it out as a line; the s stays small though the band is in capitals)
    const words = `<span class="clock-left">${seconds}<span class="lc">s</span> left!</span>`;
    const label = tag.querySelector("[data-turn-label]");
    if (label.innerHTML !== words) label.innerHTML = words;
  }
  const holder = state.move_seconds ? board.el.querySelector("[data-clock]") : null;
  if (!holder) return;
  const mine = !state.spectator && on(state.viewer);
  const shown = mine ? seconds : state.move_seconds;
  holder.classList.toggle("resting", !mine);
  holder.setAttribute("aria-label", mine ? `${shown} seconds left for your move` : `${shown} seconds for each move`);
  patch("clock-num", holder.querySelector("[data-clock-num]"), String(shown), () => stickerText(String(shown), { split: true, idle: false }));
}
if (typeof setInterval === "function") setInterval(() => typeof page !== "undefined" && page === "room" && state?.clock && board.el?.isConnected && renderClock(), 250);
/** A move made for you when your time ran out is said once, as it lands. */
let forcedTold = "";
function tellForced() {
  const forced = state?.forced;
  const key = forced ? `${state.id}|${state.round}|${forced.version}` : "";
  if (!forced || key === forcedTold || forced.version !== state.version) return;
  forcedTold = key;
  if (!state.spectator && forced.seats.includes(state.viewer) && typeof toast === "function") toast("Out of time: your move was made for you");
}
let lastTurnBuzz = "";
function renderTags() {
  renderStreak();
  const g = state.game;
  const turn = ownTurn();
  // a buzz (and a controller rumble) once for each turn that comes to you,
  // including the first one of a game or the one waiting when the table opens,
  // and once when an opponent's flip asks you for a Beggars guess
  const guessing = !turn && myTurn();
  const turnKey = turn || guessing ? `${state.id}|${state.round}|${g.turns}|${g.phase === "setup"}|${guessing}` : "";
  if (turnKey && turnKey !== lastTurnBuzz) {
    haptic("turn");
    // with turn notifications on, a phone also gets a short notification, which buzzes
    if (typeof buzzTurnNotification === "function" && document.visibilityState === "visible") buzzTurnNotification();
  }
  lastTurnBuzz = turnKey;
  board.signatures.turn = turn;
  const upNext = nextUp();
  // where the cycle button is now, if it is showing (it may be about to move)
  const cycleWrap = board.el.querySelector(".cycle-wrap");
  const cycleAt = board.signatures.cycleShown ? cycleWrap.getBoundingClientRect?.().top : undefined;
  for (const [side, player] of [
    ["me", state.viewer],
    ["opp", board.view.opp],
  ].filter(([, player]) => player != null)) {
    const enabled = (g.modifier_counts || state.modifier_counts || [])[player] ?? 0;
    const label = state.names[player] + (state.rated ? ` (${state.ratings[player]})` : "");
    const color = colorFor(player);
    const scoreTag = board.el.querySelector(`[data-score-for='${side}']`);
    const rulesTag = board.el.querySelector(`[data-rules-for='${side}']`);
    // spectators watching from this player's seat: a small eye and count on the tag's corner
    const watchBadge = scoreTag.querySelector("[data-watch-badge]");
    const watchers = state.watchers_by_seat?.[player] || 0;
    watchBadge.hidden = !watchers;
    patch(`watch-${side}`, watchBadge, String(watchers), () =>
      watchers ? `${icon("eye.fill", 12, { idle: false })}${stickerText(String(watchers), { idle: false })}` : "",
    );
    watchBadge.setAttribute("aria-label", `${watchers} watching`);
    for (const tag of [scoreTag, rulesTag]) {
      tag.classList.remove(...OPPONENT_COLORS);
      tag.classList.add(color);
      // your own tags carry the "your turn" label and a gentle pulse
      tag.classList.toggle("my-turn", side === "me" && turn);
    }
    // the band of a score tag says whose turn it is (in white), and who plays
    // after it (darker, like the frame); the wording only changes as the label
    // comes in, never while it fades out
    // (a spectator's bottom seat is someone else's too)
    const theirs = (side === "opp" || state.spectator) && theirTurn(player);
    // at a table of three or more, anyone further back in the order reads "Up in 3"
    const wait = turnsUntil(player);
      // (PuzzleBot's band is always up between its turns: the moves it has left)
    // (a puzzle runs a set number of moves each: both tags say how many each side has
    // left between their turns; you have one fewer than PuzzleBot while it moves)
    const puzzleLeft = !!state.puzzle && player <= 1 && g.bot_moves_left != null && g.phase !== "over";
    const movesLeft = player === 1 ? g.bot_moves_left : Math.max(g.bot_moves_left - (g.current === 1 ? 1 : 0), 0);
    const next = ((player === upNext || wait > 1) && !theirs && !(side === "me" && turn)) || (puzzleLeft && !theirs && !(side === "me" && turn));
    scoreTag.classList.toggle("their-turn", theirs);
    scoreTag.classList.toggle("up-next", next);
    if (next || theirs || (side === "me" && turn))
      scoreTag.querySelector("[data-turn-label]").textContent = next
        ? puzzleLeft
          ? `${movesLeft} left`
          : player === upNext
          ? "Up next"
          : `Up in ${wait}`
        : theirs
          ? "Their turn"
          : "Your turn";
    // the player's avatar, a big sticker tucked behind their score tag
    const avatarTag = board.el.querySelector(`[data-avatar-for='${side}']`);
    const avatarId = state.avatars?.[player];
    avatarTag.classList.remove(...OPPONENT_COLORS);
    avatarTag.classList.add(color);
    patch(`avatar-${side}`, avatarTag, `${avatarId}`, () =>
      icon(avatarIcon(avatarId), 54, { key: `avatar:${side}` }),
    );
    // (Fog of War: the other hand's tags stay as they were under the fog until its smoke has cleared)
    const smoked = side === "opp" && board.fogLifting === board.el;
    const score = smoked ? null : g.phase === "over" ? g.scores[player] : g.effect_totals[player];
    // While a move waits for Confirm, the tag already shows the score it would leave.
    const preview = smoked ? null : board.staged?.preview;
    const shown = preview && g.phase !== "over" ? preview.effect_totals[player] : score;
    const offline = !state.connected[player] && !state.solo;
    scoreTag.classList.toggle("offline", offline);
    const oldDigits = scoreTag.querySelector(".score .digits");
    const oldBox = oldDigits?.getBoundingClientRect?.();
    // spectators see each player's chance of winning this game, tucked into the top of their points
    const chance = state.spectator && prefs.showOdds ? oddsText(state.odds?.[player]) : null;
    const changed = patch(
      `score-${side}`,
      scoreTag.firstElementChild,
      `${player}|${label}|${shown}|${state.spectator}`,
      () =>
        // (a name too long for the tag breaks between its words first: PuzzleBot as Puzzle / Bot)
        `<span class="who">${e(label).replace(/([a-z])([A-Z])/g, "$1<wbr>$2")}</span>${state.spectator ? `<span class="odds" data-odds hidden></span>` : ""}<span class="score">${scoreDigits(fogScore(shown), side)}</span>`,
    );
    if (changed) delete board.signatures[`odds-${side}`];
    const oddsTag = scoreTag.querySelector("[data-odds]");
    if (oddsTag) {
      oddsTag.hidden = chance === null;
      patch(`odds-${side}`, oddsTag, `${player}|${chance}`, () =>
        chance === null ? "" : stickerText(chance, { split: true, key: `odds:${side}` }),
      );
    }
    if (changed && board.signatures[`seen-${side}`] === player)
      rollScore(scoreTag.querySelector(".score"), oldDigits, oldBox);
    board.signatures[`seen-${side}`] = player;
    scoreTag.setAttribute(
      "aria-label",
      `${state.names[player]}: ${shown == null ? "score hidden by the fog" : `${shown} points`}${chance === null ? "" : `, ${chance} chance to win`}${shown !== score ? " once this move is confirmed" : ""}${offline ? ", offline" : ""}${side === "me" && turn ? ", your turn" : ""}${theirs ? ", their turn" : ""}${next ? (player === upNext ? ", up next" : `, up in ${wait} turns`) : ""}${side === "opp" ? ". Open their stats." : ". Open your stats."}`,
    );
    // The bar under the score: how many modifiers this hand has in play, and
    // what they (and its matched columns) add to or take off the face value of
    // its cards. While a move waits for Confirm, it reads as it would once the
    // move is played, new score first.
    const after = !!preview && (side === "me" || preview.effect_totals[player] !== score);
    const total = after ? preview.effect_totals[player] : score;
    const count = after ? preview.modifier_counts[player] : enabled;
    const delta = total - (after ? preview.face_values[player] : faceValue(player));
    // previewing, what the move newly sets off (going out and taking the
    // Poisoned Card, say) comes first, so it is never one of those cut off
    let stickers = smoked ? [] : ruleStickers(player, after ? preview.effects[player] : undefined);
    if (after) {
      const now = new Set(ruleStickers(player).map((sticker) => sticker.rule));
      const rank = (sticker) => (now.has(sticker.rule) ? 2 : sticker.rule === "poisoned_card" ? 0 : 1);
      stickers = stickers.map((sticker, i) => [rank(sticker), i, sticker]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , sticker]) => sticker);
    }
    const modifiers = `${count} Rule${count === 1 ? "" : "s"}`;
    // (a hand under the fog, Fog of War: what it has in play is not told)
    const hidden = score == null;
    rulesTag.classList.toggle("previewing", after);
    patch(
      `rules-txt-${side}`,
      rulesTag.querySelector(".txt"),
      hidden ? "fog" : `${count}|${delta}|${after ? total : ""}`,
      hidden
        ? "Rules<br>hidden"
        : after
        ? `<b class="new-score">New score: ${total}pts</b><br>${modifiers} (${signed(delta)}pts)`
        : `${modifiers} in<br>play (${signed(delta)}pts)`,
    );
    patch(
      `rules-ico-${side}`,
      rulesTag.querySelector(".icons"),
      `${color}|${stickers.map((sticker) => `${sticker.icon}:${sticker.subs.join("+")}`).join()}`,
      () =>
        stickers
          .slice(0, 3)
          .map((sticker, i) => ruleStickerHtml(sticker, 36, { tilt: [-13, -4, 16][i] }))
          .join(""),
    );
    rulesTag.setAttribute(
      "aria-label",
      `${state.names[player]}: ${hidden ? "rules in play hidden by the fog. Open details." : `${after ? `new score ${total} points. ` : ""}${count} rule${count === 1 ? "" : "s"} in play, ${signed(delta)} points against the cards' face value. Open details.`}`,
    );
  }
  // the cycle button wears the color of the opponent it turns to
  const cycle = board.el.querySelector("[data-cycle-next]");
  const others = otherPlayers();
  // a spectator's turns the whole table, so it shows even at a 1v1
  const cycles = state.spectator ? state.names.length > 1 : others.length > 1;
  cycle.hidden = !cycles;
  board.signatures.cycleShown = cycles;
  if (cycles) {
    const next = state.spectator
      ? (state.viewer + 1) % state.names.length
      : others[(others.indexOf(board.view.opp) + 1) % others.length];
    cycle.classList.remove(...OPPONENT_COLORS);
    cycle.classList.add(colorFor(next));
    patch("cycle", cycle.querySelector(".cycle-ico"), "static", () =>
      icon("arrow.trianglehead.2.clockwise.rotate.90", 44),
    );
    // the name of the player it turns to, curving round under the arrows
    const nameHolder = cycle.querySelector(".cycle-name");
    if (patch("cycle-name", nameHolder, state.names[next], () =>
      `<svg viewBox="0 0 120 120" aria-hidden="true">${CYCLE_ARCS.map((r, i) => `<path id="cycle-arc-${i}" d="M${60 - r} 60A${r} ${r} 0 0 0 ${60 + r} 60" fill="none"/>`).join("")}<text><textPath href="#cycle-arc-0" startOffset="50%" text-anchor="middle"></textPath></text><text><textPath href="#cycle-arc-1" startOffset="50%" text-anchor="middle"></textPath></text></svg>`,
    ))
    {
      layoutCycleName(nameHolder, state.names[next]);
      stackCycleName(nameHolder);
    }
    cycle.setAttribute(
      "aria-label",
      state.spectator ? `Watch from ${state.names[next]}'s seat.` : `Show ${state.names[next]}'s cards. Swipe to browse opponents.`,
    );
  }
  board.el.querySelector("[data-draw-label]").textContent =
    `go-fish pile (${g.draw_count})`;
  glideCycle(cycleWrap, cycleAt);
  renderClock();
  tellForced();
}

/**
 * The moves a rule hands you on top of a turn (a bonus swap, a Beggars trade, Socialism's
 * swap, a peek, a lock, a burn): what to do is always said for these, with tooltips off too,
 * as they come up seldom and work unlike a turn.
 */
const BONUS_PHASES = ["bonus", "guess_trade", "socialism", "peek", "lock", "burn"];
const bonusMove = () => state?.status === "playing" && BONUS_PHASES.includes(state.game?.phase) && myTurn();
function promptText() {
  const [text, side] = promptFor();
  const bonus = bonusMove();
  // (the labels naming a move while it is dragged, too: see .no-tips in style.css)
  document.documentElement.classList.toggle("bonus-move", bonus);
  // with tooltips hidden, your own prompts go (but for a bonus move's, and a rule puzzle's for
  // its first few seconds: see puzzleTipShowing); whose turn it is stays
  if (prefs.hideTips && side === "me" && state.status === "playing" && !bonus && !puzzleTipShowing())
    return [state.game.final_turn && ownTurn() ? "Final turn" : null, "me"];
  return [text, side];
}
/* A rule puzzle's prompt, with its difficulty and the rule in play, is shown even with tooltips
   hidden, for PUZZLE_TIP_MS from when the puzzle is dealt; then it fades away, shrinking toward
   its foot (.callout.tip-out, PUZZLE_TIP_FADE long), and goes as any prompt of yours does. */
const PUZZLE_TIP_MS = 5000;
const PUZZLE_TIP_FADE = 320;
function puzzleTipAge() {
  const info = state?.puzzle;
  if (info?.kind !== "move" || state.spectator) return null;
  const key = `${state.id}|${info.count}`;
  if (board.puzzleTip?.key !== key) {
    board.puzzleTip = { key, at: performance.now() };
    // (drawn again as it starts to fade, and once it has)
    for (const wait of [PUZZLE_TIP_MS, PUZZLE_TIP_MS + PUZZLE_TIP_FADE])
      setTimeout(() => {
        if (board.puzzleTip?.key === key && board.el?.isConnected && state?.puzzle) renderChrome();
      }, wait + 20);
  }
  return performance.now() - board.puzzleTip.at;
}
function puzzleTipShowing() {
  const age = puzzleTipAge();
  return age !== null && age < PUZZLE_TIP_MS + PUZZLE_TIP_FADE;
}
/** Whether a rule puzzle's prompt, shown with tooltips hidden, is fading away now. */
function puzzleTipFading() {
  const age = prefs.hideTips ? puzzleTipAge() : null;
  return age !== null && age >= PUZZLE_TIP_MS && age < PUZZLE_TIP_MS + PUZZLE_TIP_FADE;
}
function promptFor() {
  const g = state.game,
    me = state.viewer;
  if (state.status === "closed") return [state.spectator ? "Table closed · waiting for their next game…" : "Table closed", "me"];
  if (state.status !== "playing") return [null, "me"];
  const final = g.final_turn ? "Final turn · " : "";
  if (state.spectator) {
    if (g.phase === "setup") return ["Opening flips…", "opp"];
    const p = turnPlayer();
    return [`${final}${state.names[p]}'s turn`, p === me ? "me" : "opp"];
  }
  if (g.phase === "setup")
    return g.legal.flip.length
      ? [`Double-tap ${2 - g.players[me].filter((s) => s.visible).length === 1 ? "one more card" : "two cards"} to flip`, "me"]
      : ["Waiting for opening flips…", "opp"];
  // an opponent guessing at a card just flipped: still that player's turn
  if (["guess", "guess_trade"].includes(g.phase) && g.decision_player !== me) {
    const guesser = state.names[g.decision_player];
    const whose = g.current === me ? "your" : `${state.names[g.current]}'s`;
    return [
      final + (g.phase === "guess" ? `${guesser} is guessing ${whose} card…` : `${guesser} guessed right! Trading cards…`),
      g.current === me ? "me" : "opp",
    ];
  }
  // (someone else using an ability the cards earned them)
  if (g.decision_player !== me && g.ability) {
    const who = state.names[g.decision_player];
    return [`${final}${who} ${{ socialism: "is swapping a card (Socialism)", peek: "is peeking at a card", lock: "is locking a card", burn: "is burning a card" }[g.ability.kind]}…`, "opp"];
  }
  if (g.decision_player !== me)
    return [`${final}${state.names[g.decision_player]}'s turn`, "opp"];
  return [
    final +
      ({
        choose: "Your turn",
        revealed: "Swap it, draw, or end turn",
        drawn: "Place your card or discard it",
        drawn_revealed: "Swap with the flipped card or discard",
        bonus: `Bonus swap! Drag any two cards together`,
        guess: "Guess the hidden card",
        guess_trade: "Correct! Trade the highlighted cards",
        arrange: "Arrange your four of a kind",
        socialism: "Socialism! Swap a card with theirs",
        peek: `Tap a face-down card to peek${g.ability?.left > 1 ? ` (${g.ability.left} left)` : ""}`,
        lock: "Tap any card to lock it in place",
        burn: "Tap any card in a hand to burn it",
      }[g.phase] || "Your turn"),
    "me",
  ];
}
/* A rule puzzle's difficulty, as dealt for your level (rule_puzzles.difficulty): a pill in its
   own color, from the easiest's blue up to the impossible's purple. On your prompt at the
   table, on the result, and in the table's sheet. Nothing for a puzzle with none (a Puzzle Rush's). */
const DIFFICULTY_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard", expert: "Expert", impossible: "Impossible" };
function difficultyPill(name) {
  return DIFFICULTY_NAMES[name] ? `<span class="pz-diff ${name}">${DIFFICULTY_NAMES[name]}</span>` : "";
}
// At a rule puzzle's table, under your own prompt: the one rule that is on there
function puzzleHint(side) {
  const info = state.puzzle;
  if (info?.kind !== "move" || side !== "me" || state.status !== "playing" || state.spectator) return null;
  const rule = (catalog.find((item) => item.key === info.rule) || {}).name;
  return rule ? `Hint: only "${rule}" is in play` : null;
}
function placeCallout() {
  const callout = board.el?.querySelector(".callout");
  if (!callout || callout.hidden) return;
  const box = board.el.getBoundingClientRect();
  const top = board.el.querySelector(".b-top").getBoundingClientRect();
  const mid = board.el.querySelector(".b-mid").getBoundingClientRect();
  const bottom = board.el.querySelector(".b-bottom").getBoundingClientRect();
  const anchor =
    callout.dataset.anchor === "card" ? slotFor([state.viewer, 0]) : null;
  if (anchor) {
    // the opening hint points straight at the first card of your hand
    const card = anchor.getBoundingClientRect();
    const half = callout.offsetWidth / 2 + 6;
    const x = clamp(card.left + card.width / 2 - box.left, half, box.width - half);
    callout.style.setProperty("--callout-x", `${x}px`);
    callout.style.removeProperty("--tip-x");
    callout.style.top = `${card.top - box.top - callout.offsetHeight / 2 - 10}px`;
    return;
  }
  if (callout.dataset.anchor === "turn") {
    // in the gap kept for it between the opponent's avatar and the cycle
    // button, its arrow under the middle of that column even where the box is
    // held in from the table's edge. Measured from the layout, not the screen,
    // so it lands where things rest while the opponent's side is sliding in.
    const slot = board.el.querySelector("[data-turn-slot]");
    const width = callout.offsetWidth,
      center = slot.offsetLeft + slot.offsetWidth / 2;
    const x = clamp(center, width / 2 + 6, box.width - width / 2 - 6);
    callout.style.setProperty("--callout-x", `${x}px`);
    callout.style.setProperty("--tip-x", `${clamp(center - x + width / 2, 20, width - 20)}px`);
    callout.style.top = `${slot.offsetTop + slot.offsetHeight / 2}px`;
    return;
  }
  callout.style.removeProperty("--callout-x");
  callout.style.removeProperty("--tip-x");
  const y =
    callout.dataset.side === "opp"
      ? (top.bottom + mid.top) / 2
      : (mid.bottom + bottom.top) / 2;
  callout.style.top = `${y - box.top}px`;
}
function actionAllowed(action) {
  const g = state.game;
  if (!g || busy || state.void_offer || state.status !== "playing") return false;
  const legal = g.legal,
    picked = board.selected;
  const own = picked.length === 1 && picked[0][0] === state.viewer;
  const index = own ? picked[0][1] : null;
  if (action === "flip")
    return picked.length === 1 && picked[0][0] === "draw"
      ? legal.draw
      : own && legal.flip.includes(index);
  if (["draw", "discard", "end_turn"].includes(action)) return legal[action];
  if (action === "swap") {
    if (picked.length === 2)
      return movesFrom(picked[0]).some((move) => same(move.ref, picked[1]));
    return own && legal.swap.includes(index);
  }
  return false;
}
function renderChrome() {
  const g = state.game;
  const [text, side] = promptText();
  const callout = board.el.querySelector(".callout");
  callout.hidden = !text;
  if (text) {
    const player = side === "me" ? state.viewer : g.decision_player;
    const color = side === "me" ? "c-p1" : colorFor(player === state.viewer ? board.view.opp : player);
    // An opponent's turn is announced between their avatar and the cycle
    // button: pointing up at the player on show when the turn is theirs, and
    // down at the button that leads to whoever's it is when it is not.
    const anchor =
      g.phase === "setup" && g.legal.flip.length && !prefs.hideTips
        ? "card"
        : side === "opp" && theirTurn(player)
          ? "turn"
          : "";
    const arrow = side === "me" || (anchor === "turn" && player !== board.view.opp) ? "down" : "up";
    const hint = puzzleHint(side);
    // (and how hard the puzzle is: the tooltip in the difficulty's own color, ringed in white, its name before the prompt)
    const level = hint && state.puzzle?.difficulty in DIFFICULTY_NAMES ? state.puzzle.difficulty : "";
    callout.className = `callout ${color} ${arrow}${hint ? " hinted" : ""}${level ? ` graded ${level}` : ""}${side === "me" && puzzleTipFading() ? " tip-out" : ""}`;
    // "Bob's turn" pointing down at the cycle button can be tapped to go to Bob
    const away = side === "opp" && theirTurn(player) && player !== state.viewer && player !== board.view.opp && canCycle();
    if (away) callout.dataset.goto = String(player);
    else delete callout.dataset.goto;
    callout.dataset.side = side;
    callout.dataset.anchor = anchor;
    if (board.signatures.callout !== text + side + (hint || "") + level) {
      board.signatures.callout = text + side + (hint || "") + level;
      callout.textContent = level ? `${DIFFICULTY_NAMES[level]} • ${text}` : text;
      if (hint) {
        const line = document.createElement("small");
        line.className = "callout-hint";
        line.textContent = hint;
        callout.append(line);
      }
      callout.classList.add("pop");
    }
    placeCallout();
  }
  const extra = board.el.querySelector(".board-extra");
  const queue = presenceState.queue;
  patch(
    "extra",
    extra,
    `${queue?.status}:${queue?.mode}`,
    () =>
      queue && ["waiting", "offer"].includes(queue.status)
        ? `<button type="button" class="icon-btn queue${queue.mode === "quick" ? " quick" : LTM_QUEUES[queue.mode] || queue.mode === "draft" ? " race" : ""}" ${queue.status === "offer" ? "data-queue-view" : "data-queue-peek"} aria-label="Show the ${queueModeName(queue)} queue">${icon(LTM_QUEUES[queue.mode] ? LTM_QUEUES[queue.mode].symbol : queue.mode === "quick" ? "bolt.fill" : queue.mode === "draft" ? "rectangle.stack.fill" : "sparkles", 22)}</button>`
        : "",
  );
  const bar = board.el.querySelector("[data-actionbar]");
  // (people playing each other: your move clock heads the bar, a line between it and the actions)
  const timed = !!state.move_seconds && !state.spectator;
  const drawn = patch(
    "actionbar",
    bar,
    `static|${timed}`,
    (timed ? `<div class="act-clock" data-clock role="timer"><span class="clock-num" data-clock-num></span><span class="clock-unit">left</span></div><hr class="act-rule">` : "") +
    ACTIONS
      .map(
        ([action, label, symbol]) =>
          `<button type="button" class="act" data-action="${action}"${action === "end_turn" ? ' title="Enter"' : ""}><span class="act-ico">${icon(symbol, 30, { sw: 4 })}${padActionKey(action)}</span><span class="act-label">${label}</span></button>`,
      )
      .join(""),
  );
  if (drawn) {
    delete board.signatures["clock-num"];
    renderClock();
  }
  if (drawn && text) placeCallout(); // on desktop the bar's arrival moves the table up under the tooltip
  bar.querySelectorAll("[data-action]").forEach((button) => {
    button.disabled = !actionAllowed(button.dataset.action);
  });
  bar.classList.toggle("my-turn", ownTurn()); // it pulses along with your tags
  renderSummary();
  renderEmotes(); // after the results, whose tiles the reactions sit on
  renderPuzzleTip();
  renderModal();
  renderTutor();
}

/**
 * A player's emote stands beside their avatar, wherever the table has put it: yours to its
 * right, the player across the table's to its left, level with it. (Placed from where the
 * avatar is, not by fixed distances from the screen's edges, which put it in a different
 * spot on every screen size.)
 */
function placeEmotes() {
  for (const [where, side] of [["me", "me"], ["them", "opp"]]) {
    const bubble = board.el?.querySelector(`.player-emote.${where}`),
      avatar = board.el?.querySelector(`.tag-avatar[data-avatar-for="${side}"]`);
    const holder = bubble?.offsetParent;
    if (!bubble || !avatar || !holder) continue;
    const box = holder.getBoundingClientRect(),
      a = avatar.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const gap = 1.2 * rem,
      w = bubble.offsetWidth,
      h = bubble.offsetHeight;
    const left = where === "me" ? a.right + gap : a.left - gap - w;
    bubble.style.left = `${Math.round(left - box.left)}px`;
    bubble.style.top = `${Math.round(a.top + a.height / 2 - h / 2 - box.top)}px`;
    bubble.style.right = bubble.style.bottom = "auto";
  }
}
if (typeof addEventListener === "function") addEventListener("resize", () => board.el?.isConnected && placeEmotes());
function renderEmotes() {
  const layer = board.el.querySelector("[data-emote-layer]");
  // spectators cheer on behalf of the player they watch, each in their own row ("spectator:<slot>");
  // a phone has room for one bubble a side, the newest
  let spectators = Object.keys(activeEmotes).filter((key) => key.startsWith("spectator:"));
  if (window.matchMedia?.("(max-width: 699px)").matches) {
    const newest = {};
    for (const key of spectators) {
      const side = Number(activeEmotes[key].seat) === state.viewer ? "left" : "right";
      if (!newest[side] || activeEmotes[key].sequence > activeEmotes[newest[side]].sequence) newest[side] = key;
    }
    spectators = Object.values(newest);
  }
  const signature = state.names
    .map((_, p) => activeEmotes[p]?.sequence || 0)
    .join() + `|${spectators.map((key) => `${key}=${activeEmotes[key].sequence}`).join()}`;
  // you and the opponent showing react beside your own cards; anyone else
  // speaks up from the cycle button that leads to them
  const players = state.names.map((_, p) => p);
  const showing = (p) => p === state.viewer || p === board.view.opp;
  // on the results everyone has a tile, and reacts from above it instead
  const tiles = [...(board.el.querySelectorAll?.("[data-tile-emote]") ?? [])];
  const results = tiles.length > 0;
  // spectators' bubbles slide in from the edges, over the results too
  patch("emotes", layer, signature + board.view.opp + results + state.viewer, () =>
    (results ? "" : players.filter(showing).map((p) => playerEmote(p)).join("")) + spectators.map(spectatorEmote).join(""),
  );
  placeEmotes();
  patch("emotes-others", board.el.querySelector("[data-emote-others]"), signature + board.view.opp + results, () =>
    results ? "" : players.filter((p) => !showing(p)).map((p) => playerEmote(p)).join(""),
  );
  for (const tile of tiles) {
    // (the tiles are redrawn with the results, so each remembers what it holds)
    const player = Number(tile.dataset.tileEmote);
    const shown = `${activeEmotes[player]?.sequence || 0}|${opponentEmotesMuted}`;
    if (tile.dataset.shown === shown) continue;
    tile.dataset.shown = shown;
    // (beside a name in a list, a speech bubble: see rowEmote; else the emote itself, over the tile)
    tile.innerHTML = tile.dataset.tileSay ? rowEmote(player, tile.dataset.tileSay, tile.dataset.tileName || "") : playerEmote(player, true);
  }
  const pop = board.el.querySelector("[data-emote-pop]");
  // (drawn again while it is open, for the bell in it or a change to the bar: it stays put)
  const steady = pop?.querySelector?.(".emote-pop") ? " steady" : "";
  patch(
    "emote-pop",
    pop,
    `${board.emotesOpen}|${opponentEmotesMuted}|${state.status}|${prefs.emoteFaces}|${prefs.emoteWords}`,
    () =>
      board.emotesOpen ? `<div class="emote-pop${steady}" role="group" aria-label="Quick emotes">${emoteButtons()}</div>` : "",
  );
  keepEmoteScroll(pop);
}
/*
 * The emote menu opens where it was left (its faces and its sayings scrolled as they
 * were) when it was closed less than EMOTE_SCROLL_KEPT_MS ago; after that, back at the start.
 */
const EMOTE_SCROLL_KEPT_MS = 3000;
const emoteScroll = { faces: 0, words: 0, open: false, closedAt: -Infinity };
const EMOTE_STRIPS = { faces: ".emote-faces", words: ".emote-words" };
function keepEmoteScroll(pop) {
  const menu = pop?.querySelector?.(".emote-pop");
  if (!menu) {
    if (emoteScroll.open) emoteScroll.closedAt = performance.now();
    emoteScroll.open = false;
    return;
  }
  if (menu.dataset.scrollKept) return;
  menu.dataset.scrollKept = "1";
  // (drawn again while open, it keeps its place too)
  const keep = emoteScroll.open || performance.now() - emoteScroll.closedAt < EMOTE_SCROLL_KEPT_MS;
  emoteScroll.open = true;
  for (const [kind, selector] of Object.entries(EMOTE_STRIPS)) {
    if (!keep) emoteScroll[kind] = 0;
    const strip = menu.querySelector(selector);
    if (!strip) continue;
    strip.scrollLeft = emoteScroll[kind];
    strip.classList.toggle("at-end", strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2);
  }
}
/** The quick emotes and the mute bell: in the chat bubble's pop-up, and under the results. */
function emoteButtons() {
  const closed = state.status === "closed" ? "disabled" : "";
  // the ones this player keeps on their bar, in their order (Settings > Emotes): the faces...
  const faces = emoteBar("faces")
    .map(
      (id) =>
        `<button type="button" data-emote="${id}" aria-label="Send ${emoteNames[id].toLowerCase()} emote" ${closed}><img src="${emoteSrc(id)}" alt=""></button>`,
    )
    .join("");
  // ...and the sayings, in two rows that scroll sideways together: the first
  // half of them over the rest (one row for a single saying, none with none)
  const word = (id) =>
    `<button type="button" class="emote-word" data-emote="${id}" aria-label="Say ${e(emoteNames[id])}" ${closed}>${e(emoteNames[id])}</button>`;
  const said = emoteBar("words");
  const half = Math.ceil(said.length / 2);
  const words = [said.slice(0, half), said.slice(half)]
    .filter((row) => row.length)
    .map((row) => `<div class="emote-words-row">${row.map(word).join("")}</div>`)
    .join("");
  // (the faces scroll sideways in a strip four and a half wide: the half hints at more;
  // four or fewer fit whole, with no fade)
  return `<div class="emote-row"><div class="emote-faces${emoteBar("faces").length <= 4 ? " at-end" : ""}">${faces}</div><button type="button" data-emote-mute aria-pressed="${opponentEmotesMuted}" aria-label="${opponentEmotesMuted ? "Unmute opponent emotes" : "Mute opponent emotes"}">${icon(opponentEmotesMuted ? "bell.slash.fill" : "bell.fill", 28, { idle: false })}</button></div>${words ? `<div class="emote-words">${words}</div>` : ""}`;
}
// the emotes' fade at the edge (the sayings', the faces') goes once they are scrolled to the end
document.addEventListener?.(
  "scroll",
  (event) => {
    const row = event.target;
    if (row.classList?.contains("emote-words") || row.classList?.contains("emote-faces")) {
      row.classList.toggle("at-end", row.scrollLeft + row.clientWidth >= row.scrollWidth - 2);
      // (the menu's place, kept for a while after it closes: see keepEmoteScroll)
      if (row.closest?.("[data-emote-pop]")) emoteScroll[row.classList.contains("emote-faces") ? "faces" : "words"] = row.scrollLeft;
    }
  },
  true,
);
// a mouse wheel turned up or down scrolls the emotes along (their strips only go sideways),
// wherever a menu of them is: at the table, under the results, in a lobby
document.addEventListener?.(
  "wheel",
  (event) => {
    const strip = event.target.closest?.(".emote-faces, .emote-words");
    // (pinch-zooming, a scroll that is already sideways, and a strip with nothing more to show are left alone)
    if (!strip || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth + 1) return;
    event.preventDefault();
    // (their snapping is for a finger's drag: it would pull each small step of a wheel back
    // to where it began, so it is off from the first turn until the screen is next touched)
    document.documentElement.classList.add("wheeled");
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? strip.clientWidth : 1;
    strip.scrollBy({ left: event.deltaY * unit, behavior: "instant" });
  },
  { passive: false },
);
document.addEventListener?.("pointerdown", (event) => event.pointerType === "touch" && document.documentElement.classList.remove("wheeled"), true);
/** A face emote is its sticker; a text emote is a speech bubble saying it. */
function emoteArt(item, player) {
  const who = String(player).startsWith("spectator") ? "Spectator" : state.names[player];
  if (TEXT_EMOTES.includes(item.id))
    return `<span class="emote-say" aria-label="${e(who)}: ${e(emoteNames[item.id])}">${e(emoteNames[item.id])}</span>`;
  return `<img src="${emoteSrc(item.id)}" alt="${e(who)}: ${emoteNames[item.id]} emote">`;
}
/**
 * A spectator's emote, on behalf of the player they watch: a speech bubble in
 * that player's color, sliding in from the left for the hand at the bottom of
 * this screen and from the right for anyone across the table.
 */
/** Where the board's edges are on screen: wide screens set spectator bubbles beside it. */
function measureBoardEdges() {
  const box = board.el?.getBoundingClientRect?.();
  if (!box) return;
  const root = document.documentElement;
  root.style.setProperty("--board-l", `${Math.round(box.left)}px`);
  root.style.setProperty("--board-r", `${Math.round(box.right)}px`);
  // With the action bar at the board's side, your spectators' bubbles stand over it, and the
  // other side's at the same spot mirrored across the table.
  const bar = board.el.querySelector?.("[data-actionbar]");
  const b = bar && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect() : null;
  root.classList.toggle("spectators-over-bar", !!b?.width);
  if (!b?.width) return;
  const middle = (box.left + box.right) / 2;
  root.style.setProperty("--spec-left", `${Math.round(b.left)}px`);
  root.style.setProperty("--spec-right", `${Math.round(innerWidth - (2 * middle - b.left))}px`);
  root.style.setProperty("--spec-bottom", `${Math.round(innerHeight - b.top + 12)}px`);
}
window.addEventListener?.("resize", measureBoardEdges);
function spectatorEmote(key) {
  measureBoardEdges();
  const item = activeEmotes[key];
  if (!item || item.ends <= Date.now() || (opponentEmotesMuted && !state.spectator)) return "";
  const seat = Number(item.seat);
  if (!Number.isInteger(seat) || seat >= state.names.length) return "";
  const age = Math.max(0, 4000 - (item.ends - Date.now()));
  const side = seat === state.viewer ? "from-left" : "from-right";
  const art = TEXT_EMOTES.includes(item.id)
    ? `<b class="spectator-say">${e(emoteNames[item.id])}</b>`
    : `<img src="${emoteSrc(item.id)}" alt="${emoteNames[item.id]} emote">`;
  // wide screens give each spectator their own row, and name them beside their emote
  const row = (Number(item.slot) || 0) % 6;
  const name = item.name ? `<span class="spectator-name">${e(item.name)}</span>` : "";
  return `<div class="spectator-emote ${side} ${colorFor(seat)}" data-emote-player="${e(key)}" role="status" aria-label="${e(item.name || "A spectator")}, watching ${e(state.names[seat])}: ${e(emoteNames[item.id])}" style="animation-delay:-${age}ms;--slot:${row}">${art}${name}</div>`;
}
/** A player's emote beside their name in a list of results (a race's): a speech bubble in their
 *  color (`color`, a seat's class), its tail pointing back at the name, as beside a name in a
 *  tournament's standings (cupEmoteHtml, tournament.js). */
function rowEmote(player, color, name) {
  if (opponentEmotesMuted && player !== state.viewer) return "";
  const item = activeEmotes[player];
  if (!item || item.ends <= Date.now()) return "";
  const age = Math.max(0, 4000 - (item.ends - Date.now()));
  const art = TEXT_EMOTES.includes(item.id) ? `<b class="spectator-say">${e(emoteNames[item.id])}</b>` : `<img src="${emoteSrc(item.id)}" alt="">`;
  return `<span class="spectator-emote from-left cup-emote ${color}" role="status" aria-label="${e(name)}: ${e(emoteNames[item.id] || "")}" style="animation-delay:-${age}ms">${art}</span>`;
}
function playerEmote(player, onTile = false) {
  if (opponentEmotesMuted && player !== state.viewer) return "";
  const item = activeEmotes[player];
  if (!item || item.ends <= Date.now()) return "";
  const age = Math.max(0, 4000 - (item.ends - Date.now()));
  const where =
    player === state.viewer ? "me" : player === board.view.opp ? "them" : "other";
  const image = emoteArt(item, player);
  if (onTile)
    return `<div class="player-emote tile" data-emote-player="${player}" role="status" style="animation-delay:-${age}ms">${image}</div>`;
  // a white tooltip with the player's avatar and name in their own color, pointing back at the cycle button
  if (where === "other")
    return `<div class="player-emote other ${colorFor(player)}" data-emote-player="${player}" role="status" style="animation-delay:-${age}ms"><span class="emote-who">${icon(avatarIcon(state.avatars?.[player]), 26, { idle: false })}<b>${e(state.names[player])}</b></span>${image}</div>`;
  return `<div class="player-emote ${where}" data-emote-player="${player}" role="status" style="animation-delay:-${age}ms">${image}</div>`;
}

/**
 * The post-game graph: every player's showing score after each turn, ending
 * on the final reveal. Lines wear the seat colors (outlined in the seat's
 * dark tone so the yellow still reads) and are named at their right-hand end.
 */
const CHART = { w: 300, h: 160, left: 24, right: 84, top: 12, bottom: 22 };
/**
 * What the graph can show: this game turn by turn; each game's points (not in solo play),
 * once two have been played; and the running total through the series, once two have been
 * played or, in a series of a set number of games, from its first. A cycle button steps
 * through whichever of them there are.
 *
 * Which it opens on is what matters where the table is: the game just played, turn by turn;
 * but in a series of a set number of games, once half of them (rounded down) are done, the
 * total through the series, which is what the series is being won on from there.
 */
const CHART_VIEWS = {
  game: "Points through the game",
  games: "Points per game",
  series: "Points through the series",
};
/** How many games the series at this table is played over: null for a single game, or one played until someone leaves. */
const seriesLength = () => (state.best_of >= 2 ? state.best_of : null);
function chartViews() {
  // a game ended before anyone moved has no turns to plot
  const views = (state.timeline || []).length >= 2 ? ["game"] : [];
  const played = (state.history || []).length;
  // (against Golfbot there is no game-by-game view: the run through the series says it)
  if (played >= 2) views.push(...(state.solo ? ["series"] : ["games", "series"]));
  else if (played === 1 && seriesLength()) views.push("series");
  return views;
}
/** The results the graph is being drawn for: a view picked by hand holds for these alone. */
const chartKey = () => `${state.id}|${(state.history || []).length}`;
/** The view the graph opens on (see CHART_VIEWS). */
function chartDefault(views = chartViews()) {
  const games = seriesLength();
  const series = games && views.includes("series") && (state.history || []).length >= Math.floor(games / 2);
  return series ? "series" : views[0] || "game";
}
function chartView() {
  const views = chartViews();
  return board.chartFor === chartKey() && views.includes(board.chartView) ? board.chartView : chartDefault(views);
}
/** The chosen view's points: {scores, label} in order, and the labels under the axis. */
function chartPoints() {
  const view = chartView();
  const games = state.history || [];
  if (view === "games") {
    const points = games.map((game, i) => ({ scores: game.scores, label: `Game ${i + 1}` }));
    return { points, axis: ["Game 1", "", `Game ${games.length}`] };
  }
  if (view === "series") {
    const totals = state.names.map(() => 0);
    const points = [{ scores: [...totals], label: "Start" }];
    games.forEach((game, i) => {
      game.scores.forEach((score, p) => (totals[p] += score));
      points.push({ scores: [...totals], label: `After game ${i + 1}` });
    });
    return { points, axis: ["Start", "", `Game ${games.length}`] };
  }
  const timeline = state.timeline || [];
  const points = timeline.map((point, i) => ({
    scores: point.scores,
    label: point.final ? "Reveal" : i === 0 ? "Start" : `Turn ${point.turn}`,
  }));
  const turns = timeline.filter((point) => !point.final).at(-1)?.turn ?? 0;
  return { points, axis: ["Start", `${turns} turn${turns === 1 ? "" : "s"}`, "Reveal"] };
}
function evalScale() {
  const { points } = chartPoints();
  const all = points.flatMap((point) => point.scores);
  let lo = Math.min(0, ...all),
    hi = Math.max(...all);
  if (hi - lo < 6) hi = lo + 6;
  const { w, h, left, right, top, bottom } = CHART;
  return {
    points,
    lo,
    hi,
    x: (i) => left + (points.length > 1 ? i / (points.length - 1) : 0.5) * (w - left - right),
    y: (v) => top + (1 - (v - lo) / (hi - lo)) * (h - top - bottom),
  };
}
/** Which lines get color and a name: everyone at a small table, else you and the winner. */
function evalFeatured() {
  const count = state.names.length;
  if (count <= 4) return state.names.map((_, p) => p);
  const winner = state.history.at(-1)?.winner;
  return [...new Set([state.viewer, winner].filter((p) => p !== null && p !== undefined))];
}
function evalChart() {
  const { points, lo, hi, x, y } = evalScale();
  if (points.length < 2) return "";
  const { w, h, left, right, top, bottom } = CHART;
  const featured = evalFeatured();
  const short = (p) => {
    const name = isYou(p) ? "You" : state.names[p];
    return name.length > 7 ? `${name.slice(0, 6)}…` : name;
  };
  // top, bottom and zero first; the middle one only where it has room
  const ticks = [];
  for (const v of [hi, lo, ...(lo < 0 ? [0] : []), Math.round((hi + lo) / 2)])
    if (ticks.every((kept) => Math.abs(y(kept) - y(v)) >= 14)) ticks.push(v);
  const grid = ticks
    .map(
      (v) =>
        `<line class="grid${v === 0 ? " zero" : ""}" x1="${left}" x2="${w - right}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${left - 6}" y="${y(v)}">${v}</text>`,
    )
    .join("");
  const path = (p) => points.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(point.scores[p]).toFixed(1)}`).join("");
  // muted lines first, then the colored ones, with your own drawn last (on top)
  const order = state.names
    .map((_, p) => p)
    .sort((a, b) => featured.includes(a) - featured.includes(b) || (a === state.viewer) - (b === state.viewer));
  const lines = order
    .map((p) => {
      if (!featured.includes(p)) return `<path class="line muted" d="${path(p)}"/>`;
      const seat = p % 8;
      const end = points.at(-1).scores[p];
      return `<g class="series" style="--line:var(--s${seat});--case:var(--s${seat}t)"><path class="case" d="${path(p)}"/><path class="line" d="${path(p)}"/><circle class="end" cx="${x(points.length - 1)}" cy="${y(end)}" r="4"/></g>`;
    })
    .join("");
  // a tooltip-style tag at each line's end, nudged apart so they never overlap;
  // the arrow keeps pointing at its own line however far the tag moved
  const gap = 19;
  const labels = featured
    .map((p) => ({ p, at: y(points.at(-1).scores[p]) }))
    .sort((a, b) => a.at - b.at);
  for (let i = 1; i < labels.length; i++) labels[i].at = Math.max(labels[i].at, labels[i - 1].at + gap);
  const overflow = labels.length ? labels.at(-1).at - (h - bottom) : 0;
  if (overflow > 0) for (const label of labels) label.at -= overflow;
  for (let i = labels.length - 2; i >= 0; i--) labels[i].at = Math.min(labels[i].at, labels[i + 1].at - gap);
  const endX = x(points.length - 1);
  // the arrow is drawn in the graph; the tag itself is plain HTML laid over it,
  // so its text centers the same in every browser (Safari places SVG text its own way)
  const arrows = labels
    .map(({ p, at }) => {
      const point = y(points.at(-1).scores[p]);
      const mid = Math.min(Math.max(point, at - 4), at + 4);
      return `<polygon class="tag-arrow" style="--tip:var(--s${p % 8})" points="${(endX + 4.5).toFixed(1)},${point.toFixed(1)} ${(endX + 11).toFixed(1)},${(mid - 4).toFixed(1)} ${(endX + 11).toFixed(1)},${(mid + 4).toFixed(1)}"/>`;
    })
    .join("");
  const tags = labels
    .map(
      ({ p, at }) =>
        `<span class="end-tag" style="--tip:var(--s${p % 8});--on:var(--s${p % 8}on);left:${(((endX + 10) / w) * 100).toFixed(2)}%;top:${((at / h) * 100).toFixed(2)}%">${e(short(p))} <b>${points.at(-1).scores[p]}</b></span>`,
    )
    .join("");
  const [first, middle, last] = chartPoints().axis;
  const axis = `<text class="axis" x="${left}" y="${h - 6}" text-anchor="start">${first}</text><text class="axis" x="${(left + w - right) / 2}" y="${h - 6}">${middle}</text><text class="axis" x="${w - right}" y="${h - 6}" text-anchor="end">${last}</text>`;
  const summary = featured
    .map((p) => `${isYou(p) ? "You" : state.names[p]}: ${points.map((point) => point.scores[p]).join(", ")}`)
    .join("; ");
  const views = chartViews();
  const view = chartView();
  const next = views[(views.indexOf(view) + 1) % views.length];
  const cycle =
    views.length > 1
      ? `<button type="button" class="chart-cycle" data-chart-cycle aria-label="Show ${CHART_VIEWS[next].toLowerCase()}">${glyph("arrow.left.arrow.right", 14)}</button>`
      : "";
  return `<figure class="eval-chart" data-eval-chart><figcaption><span class="chart-title">${cycle}${CHART_VIEWS[view]}</span> <small>lower is better</small></figcaption><div class="eval-plot"><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${CHART_VIEWS[view]}. ${e(summary)}">${grid}${axis}${lines}<line class="cross" x1="0" x2="0" y1="${top}" y2="${h - bottom}"/>${arrows}<rect class="hit" x="${left}" y="${top}" width="${w - left - right}" height="${h - top - bottom}"/></svg>${tags}<div class="eval-tip" hidden></div></div></figure>`;
}
const RESULTS_DELAY = 750; // ms between a game's last move and its results
const RESULTS_SETTLE = 350; // ms more once the table's cards have come to rest (see tableSettleIn)
/** The big result word: sticker letters that celebrate, or droop. */
function resultTitle(mood, sentence, sub, word = { win: "You Win!", lose: "You Lose", draw: "Draw" }[mood], {
  key = `${state.id}|${state.round}|${state.status}`,
  feedback = { win: "win", lose: "lose", draw: "tie" }[mood],
} = {}) {
  // letters keep their place in the animation when the card redraws (someone readies up)
  if (board.resultShown?.key !== key) {
    board.resultShown = { key, at: performance.now() };
    if (feedback) haptic(feedback);
  }
  const elapsed = ((performance.now() - board.resultShown.at) / 1000).toFixed(2);
  const letters = [...word]
    .map((char, i) => {
      const sag = (i % 2 ? -1 : 1) * (3 + ((i * 7) % 5));
      return char === " "
        ? `<span class="gap"></span>`
        : `<span class="stk" data-t="${e(char)}" style="--i:${i};--sag:${sag}deg;${idleStyle(`result:${i}`)}">${e(char)}</span>`;
    })
    .join("");
  return `<h2 class="result-title ${mood}" style="--t:-${elapsed}s" aria-label="${e(sentence)}"><span class="word" aria-hidden="true">${letters}</span>${sub ? `<small aria-hidden="true">${e(sub)}</small>` : ""}</h2>`;
}
/** Hovering (or dragging a finger along) the graph reads out that turn. */
function evalHover(event) {
  const figure = event.target.closest?.("[data-eval-chart]");
  if (!figure) return;
  const svg = figure.querySelector("svg"),
    tip = figure.querySelector(".eval-tip"),
    cross = figure.querySelector(".cross");
  if (event.type === "pointerleave" || event.type === "pointercancel") {
    tip.hidden = true;
    cross.classList.remove("on");
    return;
  }
  const { points, x } = evalScale();
  const box = svg.getBoundingClientRect();
  const unit = (event.clientX - box.left) * (CHART.w / box.width);
  let i = 0;
  for (let k = 1; k < points.length; k++) if (Math.abs(x(k) - unit) < Math.abs(x(i) - unit)) i = k;
  cross.setAttribute("x1", x(i));
  cross.setAttribute("x2", x(i));
  cross.classList.add("on");
  const label = points[i].label;
  const rows = evalFeatured()
    .map((p) => ({ p, v: points[i].scores[p] }))
    .sort((a, b) => a.v - b.v)
    .map(({ p, v }) => `<div><i style="background:var(--s${p % 8})"></i><span>${isYou(p) ? "You" : e(state.names[p])}</span><b>${v}</b></div>`)
    .join("");
  tip.innerHTML = `<strong>${label}</strong>${rows}`;
  tip.hidden = false;
  // beside the crosshair, on whichever side has room, so it never covers the title,
  // and always kept inside the graph: the results panel would clip anything past it
  const px = (x(i) / CHART.w) * box.width;
  const left = px < box.width / 2;
  const width = tip.offsetWidth;
  const wanted = left ? px + 8 : px - 8 - width;
  tip.style.left = `${Math.max(0, Math.min(wanted, box.width - width))}px`;
}

/**
 * The game is over: any card still lifted off the table (a staged swap, a drag,
 * a card carried with the controller) is set back down in its place, so none is
 * left hovering over the results.
 */
function settleLifted() {
  if (board.staged) board.staged = null;
  if (board.carry) cancelCarry();
  // (a card still under a finger as the game ended is let go of here: let go of later, over the
  // results, it would try a move on a table that has none left to make)
  if (board.drag) onBoardPointerUp({ type: "pointercancel", pointerId: board.drag.pointer });
  for (const slot of board.el.querySelectorAll(".slot.dragging, .slot.returning")) {
    slot.classList.remove("dragging", "returning");
    motionFor(slot).to({ x: 0, y: 0, lean: 0, scale: 1, lift: 0, rx: 0, ry: 0 });
  }
}
/**
 * The Daily Puzzle's result, laid out as a game's results are: how you did
 * against Golfbot, this try's margin and your best today, and Try again (the same deal).
 */
function renderPuzzle() {
  const holder = board.el.querySelector("[data-summary]");
  if (!holder) return;
  const info = state.puzzle;
  if (info.race) return renderRacePuzzle(holder, info);
  const last = state.status === "finished" && info.last;
  if (!last) {
    board.sawPlay = state.status === "playing";
    patch("summary", holder, "", "");
    return;
  }
  // (the last move is left on the table a moment before the result comes up)
  const holdKey = `${state.id}|puzzle|${info.attempts ?? info.count}`;
  if (board.summaryHold?.key !== holdKey) board.summaryHold = { key: holdKey, until: board.sawPlay ? performance.now() + RESULTS_DELAY : 0 };
  // (and until the table has come to rest: a Burn a card puzzle's card burning away, the reveal's flips)
  // (once up, the results stay up: nothing that moves later takes them down again)
  const moving = board.summaryHold.until && !board.summaryHold.shown ? tableSettleIn() : 0;
  const settle = moving ? moving + RESULTS_SETTLE : 0;
  const wait = board.summaryHold.shown ? 0 : Math.max(board.summaryHold.until - performance.now(), settle);
  if (wait <= 0) board.summaryHold.shown = true;
  if (wait > 0) {
    patch("summary", holder, "", "");
    clearTimeout(board.summaryTimer);
    board.summaryTimer = setTimeout(() => {
      if (board.el?.isConnected && board.summaryHold?.key === holdKey) renderPuzzle();
    }, wait + 10);
    return;
  }
  settleLifted();
  if (info.kind === "move") return renderRulePuzzle(holder, info, last);
  // the day's score is the margin against PuzzleBot (your points minus its): -5 is a win by 5,
  // and lower is better, as a score in Golf is
  const margin = last.margin ?? last.score - last.bot;
  // (the puzzle is scored by margin: what matters is whether this try beat your best)
  const mood = last.new_best ? "win" : "lose";
  const word = last.new_best ? "New Best!" : "Not a Best";
  const title = last.new_best ? "New best margin!" : "Not a best margin this time";
  const sub = `You ${last.score} pts · PuzzleBot ${last.bot} pts`;
  const signature = JSON.stringify([info.attempts, info.best, last, info.rank, info.board, board.summaryHidden]);
  const drawn = patch("summary", holder, signature, () => {
    if (board.summaryHidden)
      return `<div class="summary mini"><button type="button" class="btn small c-p1" data-summary-toggle>${glyph("chevron.up", 16)} Results</button></div>`;
    // two tiles where the players would be: this try's margin, and your best today
    // (a trophy beside the best when this try just set it)
    const tile = (color, value, label, trophy) =>
      `<div class="ready-tile ${color}${trophy ? " won" : ""}"><span class="tile-points">${trophy ? `<span class="tile-trophy">${icon("trophy.fill", 22, { idle: false })}</span>` : ""}${stickerText(value == null ? "–" : puzzleMargin(value), { split: true, idle: false })}${value == null ? "" : stickerText("pts", { cls: "pts", idle: false })}</span><span class="who"><span class="name">${label}</span></span></div>`;
    const tiles = tile("c-p1", margin, "This try", false) + tile("c-p3", info.best, info.rank ? `Best today · #${info.rank}` : "Best today", last.new_best);
    const sticker = (attrs, color, symbol, label, size = 30) =>
      `<button type="button" class="close-btn ${color}" ${attrs}>${icon(symbol, size)}<span>${label}</span></button>`;
    const action = `<div class="summary-actions">${sticker("data-leave", "c-fw", "rectangle.portrait.and.arrow.right", "Quit")}<button type="button" class="btn c-p1 summary-main" data-puzzle-retry>${tilted("arrow.clockwise", 30)}<span>${padTag("y")}Try again</span></button>${sticker('data-summary-toggle aria-label="View the board"', "c-fw", "binoculars.fill", "View")}</div>`;
    // where a game's points graph would be: today's best margins (the home screen's rows)
    const leaders = `<figure class="eval-chart pz-leaders c-p1"><figcaption><span class="chart-title">Today's best margins</span> <small>lower is better</small></figcaption><div class="pz-leaders-scroll"><div class="pb-list${info.board?.length ? "" : " empty"}">${puzzleRowsHtml({ board: info.board || [] }, 30, { ranked: true })}</div></div></figure>`;
    // (a puzzle piece either side of the verdict, in its colors: whatever the verdict says)
    const piece = (side) => `<span class="result-ico ${side}">${tilted("puzzlepiece.fill", 26, { key: `result-ico:${side}`, sw: 5, tilt: side === "left" ? -8 : 8, mirror: side === "right" })}</span>`;
    const heading = resultTitle(mood, title, sub, word).replace(/<span class="word" aria-hidden="true">([^]*?)<\/span>(<small|<\/h2>)/, (_, letters, after) => `<span class="word" aria-hidden="true">${piece("left")}${letters}${piece("right")}</span>${after}`); // (first: it starts the clock the entrance runs on)
    const lag = ((performance.now() - board.resultShown.at) / 1000).toFixed(2);
    return `<div class="summary-scrim" style="--t:-${lag}s"></div><section class="summary floating puzzle-result" role="dialog" aria-label="Puzzle result" style="--t:-${lag}s">${heading}${leaders}<div class="panel c-fw summary-panel"><p class="summary-match">Daily Puzzle #${info.number} · Same deal every try</p><div class="ready-tiles">${tiles}</div><div class="stack">${action}</div></div></section>`;
  });
  if (drawn) fitSummary();
}
/** A tiny 2×3 hand in its owner's color, with the cards meant filled in. */
function miniHand(owner, lit) {
  const color = owner === state.viewer ? "c-p1" : colorFor(owner);
  return `<span class="mini-hand ${color}" aria-hidden="true">${[0, 1, 2, 3, 4, 5].map((i) => `<i${lit.includes(i) ? ' class="on"' : ""}></i>`).join("")}</span>`;
}
const SUIT_OF = { "♠": "S", "♥": "H", "♦": "D", "♣": "C" };
/**
 * A card named in a move's words ("K♥"): its rank, then its suit's symbol as the sticker
 * that heads the suit on the Your Deck page, small: its cards' colors (the suit's own as
 * the outline, the card face's light color inside), the rough edge and the shadow.
 */
function cardWords(name) {
  const suit = SUIT_OF[name.slice(-1)];
  if (!suit) return e(name);
  // (the Your Deck page's suit stickers, small: the same edge for its size, 3 in 26)
  return `<span class="pz-card suit-${suit}">${e(name.slice(0, -1))}${icon(SUIT_ICON[suit], 12, { idle: false, sw: 1.4 })}</span>`;
}
/**
 * A move in words. Each card on the table it means is drawn as a little hand with that
 * card marked (where the words alone would say "top left card"), then what the card is
 * if it shows, as the discard's is told: "(K♥)". A face-down card is just "card". (The
 * hand and what follows it stay on one line.)
 */
function moveWords(parts) {
  return parts
    .map((part) =>
      // ("face-down" is one word: its hyphen is no place to break the line)
      typeof part === "string" ? e(part).replace(/-/g, "\u2011") : part.slot == null ? cardWords(part.card) : `<span class="pz-spot">${miniHand(part.owner, [part.slot])}${part.card ? ` (${cardWords(part.card)})` : " card"}</span>`,
    )
    .join("");
}
/**
 * A rule puzzle's result: whether your move was the best there was (correct), one of the
 * best three (almost) or neither (incorrect),
 * the best three moves there were with yours marked, and your two scores: how often you
 * have made the best move, and how often a move among the best three (each over all time).
 * A move is judged on the margin against PuzzleBot it gives on average (your points minus
 * its: lower is better), so the luck of a draw is no part of it.
 */
function renderRulePuzzle(holder, info, last) {
  const percent = (value) => (value == null ? null : Math.round(value));
  const points = (value) => `${puzzleMargin(Number(Number(value).toFixed(1)))} pts`;
  const stats = last.stats || {};
  const rule = (catalog.find((item) => item.key === info.rule) || {}).name;
  const mood = last.best ? "win" : "lose";
  // (one of the best three, but not the best, is almost it; any other move is wrong)
  const near = !last.best && !!last.top3;
  const word = last.best ? "Correct!" : near ? "Almost!" : "Incorrect!";
  const title = last.best ? "Correct: you found the best move" : near ? "Almost: your move was one of the best three" : "Incorrect: there was a better move";
  const sub = last.bot == null ? `You scored ${last.score} pts` : `You ${last.score} pts · ${state.names[1] || "PuzzleBot"} ${last.bot} pts`;
  const signature = JSON.stringify([info.count, last, board.summaryHidden]);
  const key = `${state.id}|rule-puzzle|${info.count}`;
  const drawn = patch("summary", holder, signature, () => {
    if (board.summaryHidden)
      return `<div class="summary mini"><button type="button" class="btn small c-p4" data-summary-toggle>${glyph("chevron.up", 16)} Results</button></div>`;
    // (the stickers on this panel drift as stickers do everywhere, each from a seed of its own)
    const tile = (color, value, label) =>
      `<div class="ready-tile ${color}"><span class="tile-points">${stickerText(value == null ? "–" : String(value), { split: true, key: `pz-tile:${label}` })}${value == null ? "" : stickerText("%", { cls: "pts", key: `pz-tile:${label}:unit` })}</span><span class="who"><span class="name">${label}</span></span></div>`;
    // this puzzle is right, almost right (a gray dash) or wrong; then the two scores, the share of your puzzles
    // where you made the best move and the share where your move was among the best three
    const verdict = `<div class="ready-tile ${last.best ? "c-p4" : "c-p2"} pz-verdict${near ? " near" : ""}"><span class="tile-points">${tilted(last.best ? "checkmark.circle.fill" : near ? "minus.circle.fill" : "xmark.circle.fill", 34, { key: "pz-verdict" })}</span><span class="who"><span class="name">${last.best ? "Correct" : near ? "Almost" : "Incorrect"}</span></span></div>`;
    // (with points kept for the player: what this puzzle earned takes the verdict's place, in its
    // color: these are the points that fly into the level's bar below)
    const got = last.progress?.earned;
    const earnedTile = got == null ? "" : `<div class="ready-tile ${got ? "c-p4" : "c-p2"} pz-earned" data-pz-earned><span class="tile-points">${stickerText(`${got ? "+" : ""}${got}`, { split: true, key: "pz-tile:earned" })}${stickerText("pts", { cls: "pts", key: "pz-tile:earned:unit" })}</span><span class="who"><span class="name">Earned</span></span></div>`;
    const tiles =
      (earnedTile || verdict) +
      tile("c-p1", percent(stats.all?.best_score), "Best move") +
      tile("c-p3", percent(stats.all?.top3_score), "Top 3 move");
    const sticker = (attrs, color, symbol, label, size = 30) =>
      `<button type="button" class="close-btn ${color}" ${attrs}>${icon(symbol, size)}<span>${label}</span></button>`;
    const action = `<div class="summary-actions">${sticker("data-leave", "c-fw", "rectangle.portrait.and.arrow.right", "Quit")}<button type="button" class="btn c-p4 summary-main" data-rule-puzzle-next>${tilted("arrowshape.backward.fill", 28, { mirror: true })}<span>${padTag("y")}Next puzzle</span></button>${sticker('data-summary-toggle aria-label="View the board"', "c-fw", "binoculars.fill", "View")}</div>`;
    // where a game's points graph would be: the best three moves there were, best first,
    // each with the margin against PuzzleBot it gives on average (lower is better), and its place (1, 2 or 3) by
    // it. Yours among them has a sign instead, and a line over it saying so: a tick if it
    // was the best, a gray dash if it was the second or third (neither right nor wrong);
    // a move outside the three has a row of its own under them, with a cross and its place
    // among all the moves there were
    const PLACES = { 1: "Best move", 2: "2nd best", 3: "3rd best" };
    const placed = (place) => PLACES[place] || `#${place}`;
    const SIGN = { good: "checkmark.circle.fill", near: "minus.circle.fill", bad: "xmark.circle.fill" };
    const mark = (kind, place) =>
      kind === "other"
        ? `<span class="pz-move-mark" role="img" aria-label="${placed(place)}"><span class="pz-move-place">${place}</span></span>`
        : `<span class="pz-move-mark">${icon(SIGN[kind], 26, { key: `pz-move:${kind}` })}</span>`;
    const line = (kind, label, text, value, place, parts) =>
      `<div class="pz-move ${kind}">${mark(kind, place)}<div class="grow">${label ? `<small>${label}</small>` : ""}<b${parts ? ` aria-label="${e(text || "")}"` : ""}>${parts ? moveWords(parts) : e(text || "")}</b></div><span class="pz-move-pts">${points(value)}<small>on avg</small></span></div>`;
    const top = last.top || [];
    const listed = top.some((row) => row.yours);
    const rows =
      top.map((row) => line(row.yours ? (row.place === 1 ? "good" : "near") : "other", row.yours ? `${placed(row.place)} · Your move` : "", row.text, row.value, row.place, row.parts)).join("") +
      // (a play told as one move, "Go fish then ...", where points were given up twice, has no place among them)
      (top.length && !listed ? line("bad", last.place ? `Your move · #${last.place} of ${last.moves}` : "Your move", last.played, last.value, last.place, last.played_parts) : "");
    // (how a move is judged: a note under the moves, in the card's small gray)
    const judged = `<p class="pz-note">Judged on average margin vs PuzzleBot, so luck is ruled out. Lower is better!</p>`;
    const review = `<figure class="eval-chart pz-review c-p4">${rows}${judged}</figure>`;
    const piece = (side) => `<span class="result-ico ${side}">${tilted("puzzlepiece.fill", 26, { key: `result-ico:${side}`, sw: 5, tilt: side === "left" ? -8 : 8, mirror: side === "right" })}</span>`;
    const progress = last.progress;
    const animate = board.sawPlay && board.resultShown?.key !== key;
    const leveledUp = progress && pzLevelAt(progress.total, progress).level > pzLevelAt(progress.total - progress.earned, progress).level;
    const feedback = animate ? (leveledUp || (!progress && last.best) ? "win" : progress?.earned ? "snap" : "lose") : null;
    const heading = resultTitle(mood, title, sub, word, { key, feedback }).replace(/<span class="word" aria-hidden="true">([^]*?)<\/span>(<small|<\/h2>)/, (_, letters, after) => `<span class="word" aria-hidden="true">${piece("left")}${letters}${piece("right")}</span>${after}`);
    const level = progress ? puzzleLevelHtml(progress, animate) : "";
    const lag = ((performance.now() - board.resultShown.at) / 1000).toFixed(2);
    return `<div class="summary-scrim" style="--t:-${lag}s"></div><section class="summary floating puzzle-result rule-puzzle-result" role="dialog" aria-label="Puzzle result" style="--t:-${lag}s">${heading}${review}<div class="panel c-fw summary-panel"><p class="summary-match">${difficultyPill(last.difficulty)}Puzzle ${info.count}${rule ? ` · ${e(rule)}` : ""}</p><div class="ready-tiles">${tiles}</div>${level}<div class="stack">${action}</div></div></section>`;
  });
  if (drawn) fitSummary();
  // (the points just earned fly into the bar, once, the first time this result is shown)
  const meter = holder.querySelector?.("[data-pz-level]");
  if (meter?.dataset.play) {
    delete meter.dataset.play;
    playPuzzleLevel(meter, last.progress);
  }
}
/** A Rule Puzzle level as it is written everywhere: "level" over its number, in sticker letters,
 *  the number the bigger and drawn over the foot of the word, each of its numerals a sticker of
 *  its own (they drift apart from one another, as a score's do). On a puzzle's result, at the end
 *  of the level's bar, and on the Puzzles board in Aces (`color`: yellow, but for the rows under
 *  the leader's there, which are green). */
function puzzleLevelBadgeHtml(level, { color = "c-p3", live = false } = {}) {
  return `<span class="pz-level-badge ${color}" role="img" aria-label="Level ${level}"><span class="pz-level-word">${stickerText("level", { key: "pz-level-word" })}</span><span class="pz-level-num"${live ? " data-pz-num" : ""}>${stickerText(String(level), { split: true, key: "pz-level-num" })}</span></span>`;
}
/* ---------- Puzzle Rush (see puzzle_race.py; the waiting for one is in tabs.js) ----------
   A race is played at a puzzle's table, but nobody is across it: a puzzle is one move, and
   PuzzleBot makes none. So its side of the table is put away, and the race stands there
   instead: how long is left, and everyone's points, the leader first. Each puzzle played
   flashes what it earned and the next is dealt at once; when the time is up, the places. */
const RACE_FLASH = 650; // ms a puzzle's points are shown before the next is dealt
const placeWord = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
/** m:ss of a number of seconds, rounded up (never less than nothing). */
function raceClock(seconds) {
  const whole = Math.ceil(Math.max(0, seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
/** Whether a race has not started yet: its players at their tables, waiting or counting down. */
const raceNotYet = (race) => !!race && ["gathering", "countdown"].includes(race.status);
/** How long a race lasts, in words: "1 minute", "90 seconds". */
const raceLength = (seconds) => (seconds % 60 ? `${seconds} seconds` : `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}`);
/** Sticker letters changed in place, a letter at a time, so each keeps its drift (drawn afresh only when there are more or fewer). */
function setStickerText(el, text, key) {
  const letters = el.querySelectorAll?.(":scope > .stk") || [];
  const chars = [...text];
  if (letters.length !== chars.length) return void (el.innerHTML = stickerText(text, { split: true, key }));
  chars.forEach((char, i) => {
    if (letters[i].dataset.t === char) return;
    letters[i].dataset.t = char;
    letters[i].textContent = char;
  });
}
/**
 * The race, in place of the opponent's side of the table: along the top, in the very places of
 * the opponent's rules bar and name tag (so at their widths on every screen: they are part of
 * the board, see mountBoard), a bar made as the one with the mode's name, and beside it a tag
 * made as the other with the seconds left, as that has a player's points (both run up under the notch); and
 * under them everyone racing, as a card on Watch shows a game's players: each one's avatar
 * over their name, floating, with their points under in their own color, whoever leads
 * first, at the top left. They are kept in step as that card is (patchWatchCard, tabs.js):
 * a score that moves pops, and a player who passes another slides to their new place.
 * Two racing are drawn big, side by side; more, at the size of a Watch card's. Before the
 * start, the countdown stands where the players will be, over who you are up against.
 */
function renderRace() {
  const panel = board.el?.querySelector("[data-race]");
  if (!panel) return;
  const race = state.puzzle?.race;
  const waiting = raceNotYet(race);
  board.el.classList.toggle("racing", !!race);
  board.el.classList.toggle("race-waiting", waiting);
  panel.hidden = !race;
  // (its bar and its seconds' tag stand in the opponent's own places: where the rules bar and the name tag are, at their widths)
  for (const part of board.el.querySelectorAll("[data-race-bar], [data-race-time]")) part.hidden = !race;
  if (!race) {
    clearInterval(board.raceTick);
    board.raceTick = 0;
    return;
  }
  // (when it starts and ends, by this page's clock: kept steady, not moved by each telling's small lateness)
  const steady = (key, seconds) => {
    const at = performance.now() + seconds * 1000;
    if (board.raceId !== race.id || board.raceWas !== race.status || Math.abs((board[key] || 0) - at) > 700) board[key] = at;
  };
  if (race.status === "countdown") steady("raceStarts", race.starts_in);
  if (race.status === "running") steady("raceEnds", race.remaining);
  const started = board.raceId === race.id && raceNotYet({ status: board.raceWas }) && !waiting;
  board.raceId = race.id;
  board.raceWas = race.status;
  patch("race", panel, race.id, () =>
    `<div class="race-standings"><div class="race-starting c-s5" data-race-starting hidden></div><div class="race-holder" data-race-card></div></div>`);
  // before the start: the countdown (or the wait for a second player), where the players will be
  const starting = panel.querySelector("[data-race-starting]"),
    holder = panel.querySelector("[data-race-card]");
  if (starting && holder) {
    if (waiting) {
      // (who you are up against: each one's avatar by their name, in their own color)
      const rivals = race.players
        .filter((player) => !player.you)
        .map((player) => `<span class="race-rival ${SEAT_COLORS[player.seat % SEAT_COLORS.length]}">${icon(avatarIcon(player.avatar), 20, { idle: false })}<b>${e(player.name)}</b></span>`)
        .join("");
      const html = race.status === "countdown"
        ? `<p class="race-status">Race starts in</p><div class="race-count" data-race-count></div><p class="race-who"><span>vs</span>${rivals}</p>`
        : `<p class="race-status">Waiting for another player…</p><p class="race-who">The race starts 5 seconds after someone joins</p>`;
      if (starting.dataset.html !== html) {
        starting.dataset.html = html;
        starting.innerHTML = html;
      }
      starting.classList.remove("going");
      starting.hidden = false;
      holder.hidden = true;
    } else if (!starting.hidden && !starting.classList.contains("going")) {
      // the race is on: the countdown goes (bigger, and away), and the players come in where it was
      holder.hidden = false;
      if (started && !reducedMotion.matches && starting.animate) {
        starting.classList.add("going");
        starting.animate([{ scale: "1", opacity: 1 }, { scale: "1.5", opacity: 0 }], { duration: 380, easing: "ease-in", fill: "forwards" }).finished.then(() => {
          starting.hidden = true;
          starting.classList.remove("going");
          starting.getAnimations?.().forEach((animation) => animation.cancel());
        }, () => {});
        holder.animate?.([{ scale: "0.6", opacity: 0 }, { scale: "1", opacity: 1 }], { duration: 480, delay: 200, easing: "cubic-bezier(0.34, 1.5, 0.64, 1)", fill: "backwards" });
        haptic("win");
      } else starting.hidden = true;
    }
  }
  // everyone racing: two are drawn big, more at a Watch card's size (your points still
  // flying to you are not yet counted: see raceEarned)
  if (board.raceHeldFor !== race.id) board.raceHeld = 0;
  board.raceHeldFor = race.id;
  raceEarned();
  const shown = raceShown(race, board.raceHeld || 0, [...(holder?.querySelectorAll(".race-cell") || [])].map((cell) => Number(cell.dataset.seat)));
  const duo = race.players.length === 2;
  const cells = shown
    .map((player) => `<div class="wc-player race-cell ${SEAT_COLORS[player.seat % SEAT_COLORS.length]}${player.you ? " you" : ""}${player.left ? " left" : ""}" data-seat="${player.seat}" data-sig="${player.points}/${player.left ? 1 : 0}/${e(player.name)}"><span class="wc-who">${icon(avatarIcon(player.avatar), duo ? 40 : 22, { idle: false })}<span><b>${player.you ? youStar() : ""}${e(player.name)}</b></span></span><span class="wc-score" data-k="p" data-v="${player.points}">${stickerText(String(player.points), { split: true, key: `race:${player.seat}` })}${stickerText("pts", { cls: "pts", key: `race:${player.seat}:u` })}</span></div>`)
    .join("");
  const card = `<div class="race-card" role="group" aria-label="Race standings"><div class="wc-players race-players n${Math.min(race.players.length, 5)}">${cells}</div></div>`;
  const signature = JSON.stringify([race.id, shown.map((player) => [player.seat, player.points, player.left, player.name, player.avatar])]);
  if (holder && board.signatures.raceCard !== signature) {
    board.signatures.raceCard = signature;
    const template = document.createElement("template");
    template.innerHTML = card;
    const fresh = template.content?.firstElementChild,
      shown = holder.firstElementChild;
    // (patched as a Watch card is, where there is one to patch and a page to do it on)
    if (fresh && shown && typeof patchWatchCard === "function") patchWatchCard(shown, fresh, !reducedMotion.matches);
    else holder.innerHTML = card;
  }
  tickRace();
  if (!board.raceTick) board.raceTick = setInterval(tickRace, 200);
}
/** The race's clock, a few times a second: the countdown to its start, then the time left; and
 *  when either runs out, the server is asked how things stand. */
function tickRace() {
  const race = state?.puzzle?.race;
  const clock = board.el?.isConnected && board.el.querySelector("[data-race-clock]");
  if (!race || !clock) {
    clearInterval(board.raceTick);
    board.raceTick = 0;
    return;
  }
  const now = performance.now();
  const left = race.status === "running" ? (board.raceEnds - now) / 1000 : race.duration;
  // (in sticker numerals, each drifting on its own: changed in place, so none starts over as the seconds pass)
  // (the seconds left, as a name tag has a player's points: the number big, what it counts under it)
  const seconds = race.status === "over" ? 0 : Math.ceil(Math.max(0, left));
  setStickerText(clock, String(seconds), "race-clock");
  const unit = clock.parentElement?.querySelector(".pts"),
    word = seconds === 1 ? "second" : "seconds";
  if (unit && unit.dataset.t !== word) {
    unit.dataset.t = word;
    unit.textContent = word;
  }
  const low = race.status === "running" && left <= 10;
  clock.classList.toggle("low", low);
  // (the band along the foot of its tag says what the numbers are; it flashes through the last seconds, as a move's clock does)
  const tag = clock.closest(".race-time"),
    label = tag?.querySelector("[data-race-time-label]"),
    words = race.status === "over" ? "Time's up" : "Time left";
  tag?.classList.toggle("clock-low", low);
  if (label && label.textContent !== words) label.textContent = words;
  // (before the start: the seconds to go, where the players will be)
  const count = board.el.querySelector("[data-race-count]");
  const toStart = race.status === "countdown" ? (board.raceStarts - now) / 1000 : null;
  if (count && toStart != null) {
    const whole = String(Math.max(0, Math.ceil(toStart)));
    if (count.dataset.at !== whole) {
      count.dataset.at = whole;
      count.innerHTML = stickerText(whole, { split: true, key: "race-count" });
      if (!reducedMotion.matches) count.animate?.([{ scale: "1.35" }, { scale: "1" }], { duration: 320, easing: "cubic-bezier(0.34, 1.5, 0.64, 1)" });
      haptic("tap");
    }
  }
  const due = (race.status === "running" && left <= 0) || (toStart != null && toStart <= 0);
  if (due && now - (board.raceAsked || 0) > 700) {
    board.raceAsked = now;
    const id = state.id;
    // (asking after the race is what moves it on: it starts, or ends, when its time has come)
    api("/api/race")
      .then(() => api(`/api/lobbies/${id}/state`))
      .then((next) => state?.id === id && accept(next))
      .catch(() => {});
  }
}
/* A puzzle's points are not simply added to your score: the card that says what the puzzle
   earned (the flash over the table: "+3 Best move!") stands a moment, then flies up into
   your points in the race, shrinking as it goes, and they take it in as it lands: the
   number pops to its new total, sparks are thrown up, and you slide past whoever it puts
   you ahead of. Landing in first place is the level up of it: a ring and a burst round
   you. Until the card lands its points are held back from what is shown (board.raceHeld),
   for you alone; the next puzzle is dealt meanwhile, as soon as ever. (A puzzle that
   earned nothing has nothing to fly: its card just goes.) */
const RACE_POINTS = { wait: 380, flight: 460 };
/** The race's players as they are shown: yours without the `held` points still in the air, and so
 *  in the place that leaves you. (Of two then level, whoever was ahead stays ahead: `before` is the
 *  seats in the order last shown.) */
function raceShown(race, held = 0, before = []) {
  if (!held) return race.players;
  const was = (player, i) => (before.includes(player.seat) ? before.indexOf(player.seat) : before.length + i);
  return race.players
    .map((player, i) => [player.you ? { ...player, points: Math.max(0, player.points - held) } : player, was(player, i)])
    .sort((a, b) => b[0].points - a[0].points || a[1] - b[1])
    .map(([player]) => player);
}
/** A puzzle of the race just played is noticed, once: its points are held back, and set flying. */
function raceEarned() {
  const info = state?.puzzle,
    race = info?.race;
  if (!race || race.status !== "running") return void (board.raceHeld = 0);
  const last = state.status === "finished" && info.last;
  const key = last && `${state.id}|race|${info.count}`;
  if (!key || board.raceEarnedKey === key) return;
  board.raceEarnedKey = key;
  const earned = last.race_points || 0;
  if (!earned || reducedMotion.matches || !board.el?.animate || typeof setTimeout !== "function") return;
  board.raceHeld = (board.raceHeld || 0) + earned;
  setTimeout(playRacePoints, RACE_POINTS.wait, earned, race.id);
}
/** The card of what a puzzle earned flies into your score (see above). */
function playRacePoints(earned, raceId) {
  const el = board.el;
  const alive = () => !!el?.isConnected && board.el === el && state?.puzzle?.race?.id === raceId && state.puzzle.race.status === "running";
  /** The points are in: no longer held back, and the race drawn with them. */
  const release = () => {
    board.raceHeld = Math.max(0, (board.raceHeld || 0) - earned);
    if (el?.isConnected && board.el === el && state?.puzzle?.race) renderRace();
  };
  const mine = () => el.querySelector(".race-cell.you");
  const leading = () => !!el.querySelector(".race-players")?.firstElementChild?.classList.contains("you");
  const card = alive() && el.querySelector(".race-flash");
  const score = card && mine()?.querySelector(".wc-score");
  if (!score) return release();
  // (the layer it flies on, over everything: in your own color, as your points are)
  const color = [...(mine()?.classList || [])].find((name) => /^c-/.test(name)) || "c-p4";
  const fx = document.createElement("span");
  fx.className = `race-fx ${color}`;
  el.append(fx);
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  const centre = (node) => {
    const box = fx.getBoundingClientRect(),
      r = node.getBoundingClientRect();
    return { x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2 };
  };
  const from = centre(card),
    to = centre(score);
  // the card itself goes on standing where it was, on that layer (the table under it is
  // dealt its next puzzle meanwhile, and what was drawn over it is cleared away)
  const flying = card.cloneNode(true);
  flying.classList.add("flying");
  flying.removeAttribute("role");
  flying.style.cssText = `left:${from.x.toFixed(1)}px;top:${from.y.toFixed(1)}px`;
  fx.append(flying);
  card.style.visibility = "hidden";
  const dx = to.x - from.x,
    dy = to.y - from.y;
  // a little back and bigger first, as something about to be thrown; then into your points, small
  flying.animate(
    [
      { transform: "translate(0, 0) scale(1) rotate(0deg)", opacity: 1, easing: "cubic-bezier(0.3, 0, 0.5, 1)" },
      { transform: `translate(${(-dx * 0.08).toFixed(1)}px, ${(-dy * 0.1).toFixed(1)}px) scale(1.1) rotate(${dx < 0 ? 5 : -5}deg)`, opacity: 1, offset: 0.26, easing: "cubic-bezier(0.55, 0, 0.85, 0.6)" },
      { transform: `translate(${(dx * 0.9).toFixed(1)}px, ${(dy * 0.9).toFixed(1)}px) scale(0.3) rotate(${dx < 0 ? -8 : 8}deg)`, opacity: 1, offset: 0.9 },
      { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(0.16) rotate(${dx < 0 ? -10 : 10}deg)`, opacity: 0 },
    ],
    { duration: RACE_POINTS.flight, fill: "forwards" },
  );
  setTimeout(() => {
    flying.remove();
    const led = alive() && leading();
    release();
    if (!alive()) return;
    haptic("snap");
    // (where your points are now: they may have moved as others scored)
    const cell = mine(),
      at = cell?.querySelector(".wc-score") ? centre(cell.querySelector(".wc-score")) : to;
    fxSparks(fx, rem, at.x, at.y, ["var(--paper)", "var(--c)", "var(--p4)"], 5 + earned * 2, 1.8 + earned * 0.4);
    // (you give a little hop as it lands)
    cell?.querySelector(".wc-who")?.animate([{ translate: "0 0" }, { translate: "0 -0.6rem", offset: 0.35 }, { translate: "0 0" }], { duration: 380, easing: "ease-out" });
    if (cell && !led && leading() && state.puzzle.race.players.length > 1) {
      // into first place: a ring opens round you, and a burst, once you are there
      haptic("win");
      setTimeout(() => {
        if (!alive() || !mine()) return;
        const here = centre(mine());
        const ring = document.createElement("span");
        ring.className = "pz-ring";
        ring.style.cssText = `left:${here.x.toFixed(1)}px;top:${here.y.toFixed(1)}px`;
        fx.append(ring);
        ring.animate([{ transform: "translate(-50%, -50%) scale(0.3)", opacity: 0.9 }, { transform: "translate(-50%, -50%) scale(1.6)", opacity: 0 }], { duration: 620, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "both" });
        fxSparks(fx, rem, here.x, here.y, ["var(--p3)", "var(--paper)", "var(--p3)", "var(--c)"], 12, 4.2);
      }, 300);
    }
  }, RACE_POINTS.flight);
  setTimeout(() => fx.remove(), RACE_POINTS.flight + 1700);
}
/** A race's table between puzzles, and at its end. */
function renderRacePuzzle(holder, info) {
  const race = info.race;
  if (race.status === "over") return renderRaceResult(holder, race);
  if (raceNotYet(race)) {
    // (before the start: nothing over the table; the countdown is up where the players will be)
    patch("summary", holder, "", "");
    return;
  }
  const last = state.status === "finished" && info.last;
  if (!last) {
    board.sawPlay = state.status === "playing";
    patch("summary", holder, "", "");
    return;
  }
  // the puzzle just played: what it earned, for a moment, and then the next
  const earned = last.race_points || 0;
  const key = `${state.id}|race|${info.count}`;
  patch("summary", holder, key, () => {
    const words = last.best ? "Best move!" : last.top3 ? "Top 3 move" : "Missed";
    return `<div class="race-flash ${earned ? "c-p4" : "c-p2"}" role="status"><span class="race-flash-pts">${stickerText(`+${earned}`, { split: true, key: "race-flash" })}</span><span class="race-flash-words">${words}</span></div>`;
  });
  // (someone watching is shown the next one as the player is dealt it: only the player asks for it.
  // A spectator who asked would be leaving for a puzzle table of their own, against PuzzleBot.)
  if (board.raceNext !== key && !state.spectator) {
    board.raceNext = key;
    haptic(earned ? "snap" : "tap");
    setTimeout(() => {
      if (state?.id && !state.spectator && key === `${state.id}|race|${state.puzzle?.count}` && state.puzzle?.race?.status === "running" && state.status === "finished") startRulePuzzle();
    }, RACE_FLASH);
  }
}
/** The race is over: where you came, and everyone's points. */
function renderRaceResult(holder, race) {
  const me = race.players.find((player) => player.you) || { points: 0, solved: 0 };
  const place = race.place || race.players.findIndex((player) => player.you) + 1;
  const won = place === 1 && me.points > 0;
  const key = `${state.id}|race-over`;
  const signature = JSON.stringify([key, race.players, board.summaryHidden]);
  const drawn = patch("summary", holder, signature, () => {
    if (board.summaryHidden)
      return `<div class="summary mini"><button type="button" class="btn small c-s5" data-summary-toggle>${glyph("chevron.up", 16)} Results</button></div>`;
    const animate = board.resultShown?.key !== key;
    // (first place is the winner's: yellow, with a win's entrance and drift; the rest as a loss is told)
    const heading = resultTitle(place === 1 ? "win" : "lose", `${placeWord(place)} place of ${race.players.length}`, `${me.points} pts · ${me.solved} ${me.solved === 1 ? "puzzle" : "puzzles"}`, `${placeWord(place)} Place`, { key, feedback: animate ? (won ? "win" : "lose") : null });
    const rows = race.players
      .map((player, i) => `<div class="list-item board-row ${player.you ? "c-p1 mine" : "c-fw"}${i === 0 ? " race-first" : ""}" style="--i:${i}"><span class="rank">${i === 0 ? tilted("trophy.fill", 28, { key: "race-trophy" }) : stickerText(String(i + 1), { key: `race-rank:${i}` })}</span><div class="grow"><strong class="lb-name"><span class="lb-ava">${icon(avatarIcon(player.avatar), 16, { idle: false })}</span><span class="lb-who">${player.you ? "You" : e(player.name)}</span><span class="race-say" data-tile-emote="${player.you ? 0 : 100 + player.seat}" data-tile-say="${SEAT_COLORS[player.seat % SEAT_COLORS.length]}" data-tile-name="${e(player.name)}"></span></strong><small>${player.solved} ${player.solved === 1 ? "puzzle" : "puzzles"} · ${player.best} best ${player.best === 1 ? "move" : "moves"}${player.left ? " · left" : ""}</small></div><b class="rate lead-rate ${i === 0 ? "c-p3" : "c-fw"}"><span class="lead-stack under"><span class="lead-num">${stickerText(String(player.points), { split: true, key: `race-final:${i}` })}</span>${stickerText("pts", { cls: "pts", key: `race-final:${i}:unit` })}</span></b></div>`)
      .join("");
    const sticker = (attrs, symbol, label) => `<button type="button" class="close-btn c-fw" ${attrs}>${icon(symbol, 30)}<span>${label}</span></button>`;
    const lag = ((performance.now() - board.resultShown.at) / 1000).toFixed(2);
    return `<div class="summary-scrim" style="--t:-${lag}s"></div><section class="summary floating puzzle-result race-result" role="dialog" aria-label="Race result" style="--t:-${lag}s">${heading}<div class="panel c-fw summary-panel"><p class="summary-match">Puzzle Rush · ${raceLength(race.duration)}</p><div class="list leader-list race-final">${rows}</div><div class="stack"><div class="summary-actions">${sticker("data-leave", "rectangle.portrait.and.arrow.right", "Quit")}<button type="button" class="btn c-s5 summary-main" data-race-again>${tilted("flag.pattern.checkered", 28)}<span>${padTag("y")}Race again</span></button>${sticker('data-summary-toggle aria-label="View the board"', "binoculars.fill", "View")}</div></div></div>${summaryEmotesHtml()}</section>`;
  });
  if (drawn) fitSummary();
}
/** "5 more points to level up!": how far the next level is. */
const puzzleLevelLeft = (left) => `${left} more ${left === 1 ? "point" : "points"} to level up!`;
/**
 * Where `points` put a player among the Rule Puzzle levels, by the curve the server sends
 * with them (rule_puzzles.LEVEL_CURVE: `per_level` points a level, `level_step` more for each
 * `levels_per_step` levels after; a curve without a step is flat): {level, at: the points
 * into it, need: the points it takes to climb out of it}.
 */
function pzLevelAt(points, { per_level: base, level_step: step = 0, levels_per_step: run = 10 } = {}) {
  let level = 1,
    at = Math.max(0, points | 0);
  for (let need = base; at >= need; need = base + step * Math.floor(level / run), level++) at -= need;
  return { level, at, need: base + step * Math.floor((level - 1) / run) };
}
/**
 * A player's Rule Puzzle level: how far the next one is, over a bar filled that far, and
 * the level itself at the bar's end, in sticker letters. Drawn as it stands; the first
 * time a result is shown (`animate`) with points earned, playPuzzleLevel then winds it
 * back to how it stood before them and plays them in.
 */
function puzzleLevelHtml(progress, animate) {
  const { total, earned } = progress;
  const { level, at: current, need: perLevel } = pzLevelAt(total, progress);
  return `<div class="pz-level"${animate && earned ? ' data-play="1"' : ""} data-pz-level>
    <div class="pz-level-bar">
      <p class="pz-level-label" data-pz-left>${puzzleLevelLeft(perLevel - current)}</p>
      <div class="pz-level-track" role="progressbar" aria-label="Rule Puzzle level ${level}" aria-valuemin="0" aria-valuemax="${perLevel}" aria-valuenow="${current}"><span class="pz-level-fill" style="--pz-to:${current / perLevel}"></span></div>
    </div>
    ${puzzleLevelBadgeHtml(level, { live: true })}
  </div>`;
}
/*
 * The points a puzzle earned, played into the level's bar: each point leaves the Earned
 * tile as a small sticker, is tossed over to the end of the bar's filling, and on
 * landing there the filling grows by a point (the bar gives a little under it, a few
 * sparks fly, the words above count down). A point that fills the bar is a level up: the
 * filling glows and goes back to its start, the old level leaves upward as the new one drops into its
 * place with a burst round it, and any points left go into the new bar.
 * Everything is drawn in its final state first (puzzleLevelHtml), so with motion reduced,
 * or should any of this fail, the bar simply stands as it should.
 */
/** A few sparks thrown out from a point of a layer (`fx`), in the given colors; `reach` in rem. */
function fxSparks(fx, rem, x, y, colors, count, reach) {
  for (let i = 0; i < count; i++) {
    const dot = document.createElement("span");
    dot.className = "pz-spark";
    dot.style.cssText = `left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;background:${colors[i % colors.length]}`;
    fx.append(dot);
    // (evenly round, each a little off its place, so no two bursts look alike)
    const turn = (i / count) * Math.PI * 2 + ((i * 7) % 5) * 0.21,
      far = reach * rem * (0.65 + ((i * 3) % 4) * 0.14);
    dot.animate(
      [
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        { transform: `translate(calc(-50% + ${(Math.cos(turn) * far).toFixed(1)}px), calc(-50% + ${(Math.sin(turn) * far).toFixed(1)}px)) scale(0.2)`, opacity: 0 },
      ],
      { duration: 460 + (i % 3) * 70, easing: "cubic-bezier(0.15, 0.7, 0.3, 1)", fill: "forwards" },
    ).finished.then(() => dot.remove(), () => dot.remove());
  }
}
const PZ_LEVEL = { wait: 620, gap: 190, flight: 620, levelUp: 760 };
function playPuzzleLevel(meter, progress) {
  const { total, earned, per_level: base } = progress || {};
  if (!earned || !base) return;
  // (with motion reduced the bar stands as it will, and the points are felt all the same:
  // a quick tick for each, one after another)
  if (reducedMotion.matches || !meter.animate) return void hapticFlurry(earned, PZ_LEVEL.gap, PZ_LEVEL.wait);
  const panel = meter.closest(".summary-panel") || meter.parentElement;
  const tile = panel.querySelector("[data-pz-earned]"),
    fill = meter.querySelector(".pz-level-fill"),
    track = meter.querySelector(".pz-level-track"),
    words = meter.querySelector("[data-pz-left]"),
    badge = meter.querySelector(".pz-level-badge"),
    num = meter.querySelector("[data-pz-num]");
  if (!tile || !fill || !track || !words || !badge || !num) return;
  const before = total - earned;
  // (where a number of points stands: its level, the points into it, and what that level's bar holds)
  const where = (points) => pzLevelAt(points, progress);
  const levelOf = (points) => where(points).level;
  const setFill = (points, glide = true) => {
    const { at, need } = where(points);
    fill.classList.toggle("live", glide);
    fill.style.setProperty("--pz-to", at / need);
  };
  const setWords = (text) => {
    words.textContent = text;
    words.animate([{ scale: "1" }, { scale: "1.1" }, { scale: "1" }], { duration: 260, easing: "ease-out" });
  };
  // wound back to how it stood before these points
  setFill(before, false);
  words.textContent = puzzleLevelLeft(where(before).need - where(before).at);
  const climbing = levelOf(total) > levelOf(before);
  let old = null;
  if (climbing) {
    old = document.createElement("span");
    old.className = "pz-level-num old";
    old.innerHTML = stickerText(String(levelOf(before)), { split: true, key: "pz-level-num" });
    badge.append(old);
    num.style.opacity = "0";
  }
  const alive = () => meter.isConnected;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  // what flies (the points, their sparks, the level's ring) is laid over the panel on a layer
  // of its own, which cuts it off at the panel's edges: nothing of it adds to what scrolls
  const fx = document.createElement("span");
  fx.className = "pz-fx";
  panel.append(fx);
  /** Where something is, within that layer. */
  const spot = (el) => {
    const box = fx.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
  };
  const sparks = (x, y, colors, count, reach) => fxSparks(fx, rem, x, y, colors, count, reach);
  /** The bar gives under a point landing on it, and springs back. */
  const bump = (much = 1) =>
    track.animate(
      [{ transform: "none" }, { transform: `translateY(${0.14 * much}rem) scale(${1 + 0.012 * much}, ${1 - 0.16 * much})`, offset: 0.28 }, { transform: `translateY(${-0.05 * much}rem) scale(1, ${1 + 0.07 * much})`, offset: 0.62 }, { transform: "none" }],
      { duration: 420, easing: "ease-out" },
    );
  /** The level changes: the old number leaves upward, the new one drops in with a burst. */
  const levelUp = () => {
    haptic("win");
    setWords("Level up!");
    fill.animate([{ filter: "brightness(1)" }, { filter: "brightness(1.35)", offset: 0.4 }, { filter: "brightness(1)", opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 520, easing: "ease-out" }).finished.then(() => {
      if (!alive()) return;
      // (the new level's bar: empty, which is the filling as a circle at its start, popping in)
      setFill(0, false);
      fill.animate([{ scale: "0", opacity: 0 }, { scale: "1.2", opacity: 1, offset: 0.6 }, { scale: "1" }], { duration: 320, easing: "ease-out" });
    }, () => {});
    bump(1.6);
    old?.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-75%) rotate(-10deg) scale(0.6)", opacity: 0 }], { duration: 300, easing: "cubic-bezier(0.5, 0, 0.9, 0.5)", fill: "forwards" }).finished.then(() => old.remove(), () => old.remove());
    num.style.opacity = "";
    num.animate(
      [
        { transform: "translateY(70%) rotate(8deg) scale(0.3)", opacity: 0 },
        { transform: "translateY(-14%) rotate(-5deg) scale(1.28)", opacity: 1, offset: 0.5 },
        { transform: "translateY(4%) rotate(2deg) scale(0.95)", offset: 0.74 },
        { transform: "none" },
      ],
      { duration: 700, delay: 140, easing: "cubic-bezier(0.3, 0.7, 0.3, 1)", fill: "backwards" },
    );
    meter.querySelector(".pz-level-word")?.animate([{ transform: "none" }, { transform: "translateY(-0.5rem) rotate(-4deg)", offset: 0.4 }, { transform: "none" }], { duration: 520, delay: 180, easing: "ease-out" });
    const at = spot(badge);
    const ring = document.createElement("span");
    ring.className = "pz-ring";
    ring.style.cssText = `left:${(at.x + at.w / 2).toFixed(1)}px;top:${(at.y + at.h / 2).toFixed(1)}px`;
    fx.append(ring);
    ring.animate([{ transform: "translate(-50%, -50%) scale(0.3)", opacity: 0.9 }, { transform: "translate(-50%, -50%) scale(1.5)", opacity: 0 }], { duration: 620, delay: 200, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "both" }).finished.then(() => ring.remove(), () => ring.remove());
    setTimeout(() => alive() && sparks(at.x + at.w / 2, at.y + at.h / 2, ["var(--p3)", "var(--paper)", "var(--p3)", "var(--p4)"], 12, 4.2), 260);
  };
  /** Point `i` of those earned (from 1) lands: the filling takes it in. */
  const land = (i, x, y) => {
    if (!alive()) return;
    const points = before + i;
    // (felt as it goes into the bar: a quick tick a point, so three in a row for a best move's
    // three points and one for a single point)
    haptic("point");
    sparks(x, y, ["var(--paper)", "var(--c)"], 5, 1.7);
    const { at: into, need } = where(points);
    if (into === 0) {
      // (the bar's last point: full, and so a level up)
      fill.classList.add("live");
      fill.style.setProperty("--pz-to", 1);
      setTimeout(() => alive() && levelUp(), 240);
      // (the words for the new bar, once the level has had its moment)
      setTimeout(() => alive() && i === earned && setWords(puzzleLevelLeft(need)), 240 + PZ_LEVEL.levelUp);
    } else {
      setFill(points);
      bump();
      setWords(puzzleLevelLeft(need - into));
    }
    // (the bar now counts to the level it is in: a new level's may hold more)
    track.setAttribute("aria-valuenow", into);
    track.setAttribute("aria-valuemax", need);
  };
  /** Point `i` is tossed from the tile to the end of the bar's filling. */
  const toss = (i) => {
    if (!alive()) return;
    const from = spot(tile.querySelector(".tile-points") || tile),
      bar = spot(track),
      height = fill.offsetHeight || bar.h,
      over = (height - bar.h) / 2;
    // (where the filling will end once this point is in it; the last of a bar lands at its far end)
    const { at: into, need } = where(before + i - 1);
    const share = (into + 1) / need;
    const x1 = bar.x - over + height + share * (bar.w + over * 2 - height) - height / 2,
      y1 = bar.y + bar.h / 2;
    const x0 = from.x + from.w / 2,
      y0 = from.y + from.h / 2;
    const orb = document.createElement("span");
    orb.className = `pz-orb ${tile.classList.contains("c-p2") ? "c-p2" : "c-p4"}`;
    orb.innerHTML = `<span>+1</span>`;
    orb.style.cssText = `left:${x0.toFixed(1)}px;top:${y0.toFixed(1)}px`;
    fx.append(orb);
    const timing = { duration: PZ_LEVEL.flight, fill: "forwards" };
    // across at an even pace, and up then down on its own: together, a toss
    orb.animate([{ transform: "translateX(0)" }, { transform: `translateX(${(x1 - x0).toFixed(1)}px)` }], { ...timing, easing: "cubic-bezier(0.4, 0, 0.6, 1)" });
    const lift = Math.max(1.8 * rem, Math.abs(y1 - y0) * 0.28);
    orb.firstElementChild.animate(
      [
        { transform: "translate(-50%, -50%) translateY(0) scale(0.3)", opacity: 0, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
        { transform: `translate(-50%, -50%) translateY(${(-lift).toFixed(1)}px) scale(1.15)`, opacity: 1, offset: 0.38, easing: "cubic-bezier(0.6, 0, 0.9, 0.6)" },
        { transform: `translate(-50%, -50%) translateY(${(y1 - y0).toFixed(1)}px) scale(0.75)`, opacity: 1 },
      ],
      timing,
    ).finished.then(() => {
      orb.remove();
      land(i, x1, y1);
    }, () => orb.remove());
  };
  // the tile's number jumps as its points leave it, one after another (those after a level up wait for it)
  tile.querySelector(".tile-points")?.animate([{ transform: "none" }, { transform: "scale(1.22) rotate(-4deg)", offset: 0.35 }, { transform: "none" }], { duration: 420, delay: PZ_LEVEL.wait - 120, easing: "cubic-bezier(0.34, 1.5, 0.64, 1)" });
  let at = PZ_LEVEL.wait;
  for (let i = 1; i <= earned; i++) {
    setTimeout(toss, at, i);
    at += PZ_LEVEL.gap + (where(before + i).at === 0 ? PZ_LEVEL.levelUp : 0);
  }
  // (the layer goes once the last of it has landed and settled)
  setTimeout(() => fx.remove(), at + PZ_LEVEL.flight + PZ_LEVEL.levelUp + 900);
}
function renderSummary() {
  if (state.puzzle) return renderPuzzle(); // (its result is told in its own panel)
  const holder = board.el.querySelector("[data-summary]");
  const over = ["round_over", "finished", "closed"].includes(state.status);
  if (!over) {
    board.summaryHidden = false;
    board.summaryEmotes = false; // the next results open with the emotes tucked away
    board.sawPlay = state.status === "playing";
    leaveSummary(holder);
    return;
  }
  stayHolder(holder);
  // A game that ends while you watch leaves its last move on the table for a
  // moment before the results come up (arriving at a finished game, they show at once).
  const holdKey = `${state.id}|${state.history.length}`;
  if (board.summaryHold?.key !== holdKey)
    board.summaryHold = { key: holdKey, until: board.sawPlay && state.status !== "closed" ? performance.now() + RESULTS_DELAY : 0 };
  // (and, a game seen to its end, until what its last moves set moving has come to rest: the
  // final reveal's flips, a card burning away; then a beat more, for it to be seen settled)
  // (once up, the results stay up: nothing that moves later takes them down again)
  const moving = board.summaryHold.until && !board.summaryHold.shown ? tableSettleIn() : 0;
  const settle = moving ? moving + RESULTS_SETTLE : 0;
  const wait = board.summaryHold.shown ? 0 : Math.max(board.summaryHold.until - performance.now(), settle);
  if (wait <= 0) board.summaryHold.shown = true;
  if (wait > 0) {
    patch("summary", holder, "", "");
    clearTimeout(board.summaryTimer);
    board.summaryTimer = setTimeout(() => {
      if (board.el?.isConnected && board.summaryHold?.key === holdKey) renderSummary();
    }, wait + 10);
    return;
  }
  // (the Tutorial's game over: its house rules are offered first, and the results wait for the answer)
  if (state.tutorial && state.tutorial_offer && !state.spectator) {
    patch("summary", holder, "", "");
    renderTutor();
    return;
  }
  settleLifted();
  // a spectator has no seat: every result is told by name
  const viewer = state.spectator || state.local ? -1 : state.viewer;
  const result = state.history.at(-1);
  // a series that was decided before someone left still shows its result: the table
  // is closed, so the only thing gone is the rematch
  const left = state.status === "closed" && !!state.series_complete && state.history.length > 0;
  const finished = state.status === "finished" || left;
  const closed = state.status === "closed" && !left;
  const title = closed
    ? state.quick ? "Lobby closed" : "Table closed"
    : finished
      ? state.champion === null
        ? "Series drawn"
        : state.champion === viewer
          ? "You win the series!"
          : `${state.names[state.champion]} wins the series`
      : result.winner === null
        ? "Game drawn"
        : result.winner === viewer
          ? "You win this game!"
          : `${state.names[result.winner]} wins this game`;
  const signature = [
    state.status,
    state.round,
    state.ready.join(),
    board.summaryHidden,
    state.history.length,
    (state.rematch_votes || []).join(),
    (state.timeline || []).length,
    chartView(),
    opponentEmotesMuted,
    prefs.emoteFaces,
    prefs.emoteWords,
  ].join("|");
  const drawn = patch("summary", holder, signature, () => {
    if (board.summaryHidden)
      return `<div class="summary mini"><button type="button" class="btn small c-p1" data-summary-toggle>${glyph("chevron.up", 16)} Results</button></div>`;
    if (closed) {
      // the way on: a tournament's bracket; from Quick Play, another opponent (straight back
      // into its queue) or the menu, set as the results set theirs: Exit as a sticker over
      // its word on the left, and the move on (Play again) as the full button beside it;
      // otherwise the menu
      if (state.quick && !state.spectator && !state.tournament)
        return `<section class="summary panel c-p2" role="dialog" aria-label="Results"><h2>${e(title)}</h2><p style="margin:1rem 0;text-align:center">${e(state.message)}</p><div class="summary-actions closed-actions"><button type="button" class="close-btn c-p2" data-leave>${icon("rectangle.portrait.and.arrow.right", 30)}<span>Exit</span></button><button type="button" class="btn c-p1 summary-main" data-quick-requeue="${LTM_QUEUES[state.ltm] ? state.ltm : state.rule_draft ? "draft" : "quick"}">${tilted(LTM_QUEUES[state.ltm] ? LTM_QUEUES[state.ltm].symbol : state.rule_draft ? "rectangle.stack.fill" : "bolt.fill", 30)}<span>${padTag("y")}Play again</span></button></div></section>`;
      const ways = state.tournament
        ? `<button type="button" class="btn c-p4" data-tournament-open="${e(state.tournament.id)}">${tilted("trophy.fill", 28)} Back to the bracket</button>`
        : `<button type="button" class="btn c-p1" data-leave>${tilted("house.fill", 28)} Back to menu</button>`;
      return `<section class="summary panel c-p2" role="dialog" aria-label="Results"><h2>${e(title)}</h2><p style="margin:1rem 0;text-align:center">${e(state.message)}</p><div class="stack">${ways}</div></section>`;
    }
    const between = state.status === "round_over";
    const series = state.names.length > 2 || state.best_of !== 1;
    const verdict = finished ? state.champion : result.winner;
    const mood = verdict === null || verdict === undefined ? "draw" : verdict === viewer ? "win" : "lose";
    const sub =
      mood === "lose" ? title : mood === "win" ? (finished ? "The series is yours" : "Lowest score this game") : finished ? "The series is tied" : "Nobody takes this game";
    // one tile per player: this game's points, the series so far, and whether
    // they're ready; lowest points (the best) on the left, ties by seat
    const tiles = state.names
      .map((name, p) => [name, p])
      .sort(([, a], [, b]) => (result ? result.scores[a] - result.scores[b] : 0) || a - b)
      .map(([name, p]) => {
        const ready = !!state.ready[p];
        const crown = finished ? state.champion === p : result?.winner === p;
        // (between games, whether they are ready: a mark before their name, no words)
        const status = between
          ? `<span class="ready-state${ready ? " on" : ""}" role="img" aria-label="${ready ? "Ready" : "Not ready"}">${icon(ready ? "checkmark.circle.fill" : "hourglass", 18, { idle: false })}</span>`
          : "";
        // Each player: this game's points, big, as stickers in their color (a trophy beside
        // them for whoever won the game), over their name, and the series so far in plain words.
        // (the game's winner has a trophy beside their points)
        // (everyone else has their avatar there, small, in their color)
        const trophy = crown
          ? `<span class="tile-trophy">${icon("trophy.fill", 22, { idle: false })}</span>`
          : `<span class="tile-trophy tile-ava">${icon(avatarIcon(state.avatars?.[p]), 16, { idle: false })}</span>`;
        const tally = state.series_mode === "points" ? [state.points[p], "total"] : [state.wins[p], state.wins[p] === 1 ? "win" : "wins"];
        return `<div class="ready-tile ${colorFor(p)}${crown ? " won" : ""}"><span class="tile-emote" data-tile-emote="${p}"></span><span class="tile-points">${trophy}${stickerText(result ? String(result.scores[p]) : "–", { split: true, idle: false })}${stickerText("pts", { cls: "pts", idle: false })}</span><span class="who">${status}<span class="name">${p === viewer ? youStar() : ""}${e(name)}</span></span>${series ? `<small class="tile-tally">${tally[0]} ${tally[1]}</small>` : ""}</div>`;
      })
      .join("");
    // Quit and View board: sticker icons with their labels underneath, either
    // side of the main move
    const sticker = (attrs, color, symbol, label, extra = "", size = 30) =>
      `<button type="button" class="close-btn ${color}" ${attrs}>${icon(symbol, size)}<span>${extra}${label}</span></button>`;
    // (a tournament match is played once: when it is over, or for someone watching it, the way out
    // is its tournament's page, and there is no move to make in the middle)
    const toTournament = !!state.tournament && (finished || state.spectator);
    const quit = toTournament
      ? sticker(`data-tournament-open="${e(state.tournament.id)}"`, "c-fw", "trophy.fill", "Return", padTag("y"))
      : sticker("data-leave", "c-fw", "rectangle.portrait.and.arrow.right", "Quit");
    const look = sticker('data-summary-toggle aria-label="View the board"', "c-fw", "binoculars.fill", "View");
    // the main move is a full button, filling the room between Quit and View
    const wide = (attrs, symbol, label, extra = "") =>
      `<button type="button" class="btn c-p1 summary-main" ${attrs}>${tilted(symbol, 30)}<span>${extra}${label}</span></button>`;
    const main = toTournament
      ? ""
      : state.spectator
      ? wide("disabled", "binoculars.fill", "Watching…")
      : state.local
      ? between
        ? wide('data-action="next_round"', "checkmark.circle.fill", "Next game", padTag("y"))
        : wide('data-action="rematch"', "arrow.clockwise", "Play again", padTag("y"))
      : between
      ? state.ready[viewer]
        ? wide("disabled", "hourglass", "Waiting…")
        : state.solo
          ? // (against Golfbot there is nobody to be ready for: the next game straight away)
            wide('data-action="next_round"', "arrow.clockwise", "Play Again", padTag("y"))
          : state.quick && state.ready.some((ready, p) => ready && p !== viewer)
            ? // Quick Play asks for the next game as Ranked asks for a rematch: the other
              // player has asked, and this one accepts
              `<button type="button" class="btn c-p1 summary-main two-line" data-action="next_round" aria-label="Accept rematch">${tilted("checkmark.circle.fill", 30)}<span>${padTag("y")}Accept<br>rematch</span></button>`
            : state.quick
              ? wide('data-action="next_round"', "arrow.clockwise", "Rematch", padTag("y"))
              : wide('data-action="next_round"', "checkmark.circle.fill", "Ready", padTag("y"))
      : left
        ? // someone has left the table: there is nobody to play a rematch with
          wide('disabled title="A player has left the table."', "arrow.clockwise", state.solo ? "Play again" : "Rematch")
      : state.rated && (state.rematch_votes || []).includes(viewer)
        ? // a Ranked rematch needs both players: this one has asked, and waits for the other
          wide("disabled", "hourglass", "Waiting…")
        : state.rated && (state.rematch_votes || []).length
        ? // the other player has asked: a check to the left of two short lines, so the words fit the button
          `<button type="button" class="btn c-p1 summary-main two-line" data-action="rematch" aria-label="Accept rematch">${tilted("checkmark.circle.fill", 30)}<span>${padTag("y")}Accept<br>rematch</span></button>`
        : // between players the button is Rematch, and anyone at the table can start one
          wide('data-action="rematch"', "arrow.clockwise", state.solo ? "Play again" : "Rematch", padTag("y"));
    const action = `<div class="summary-actions${main ? "" : " pair"}">${quit}${main}${look}</div>`;
    // spectators get the result told plainly: who won is the line under it
    const heading = state.spectator || state.local
      ? resultTitle("draw", title, title, verdict === null || verdict === undefined ? "Draw" : finished ? "Series Over" : "Game Over")
      : resultTitle(mood, title, sub);
    const lag = ((performance.now() - board.resultShown.at) / 1000).toFixed(2);
    // the verdict and the graph float over the table; the green panel holds the rest
    return `<div class="summary-scrim" style="--t:-${lag}s"></div><section class="summary floating" role="dialog" aria-label="Results" style="--t:-${lag}s">${heading}${evalChart()}<div class="panel c-fw summary-panel"><p class="summary-match">${e(matchProgress(finished))}</p><div class="ready-tiles">${tiles}</div><div class="stack">${action}</div></div>${summaryEmotesHtml()}</section>`;
  });
  // (fitted as they are drawn: every other update of the table, a ping or an emote, leaves them
  // as they are, scrolled where they were)
  if (drawn) fitSummary();
}
/**
 * The results go as the next game is dealt: faded out over the table, taking no more taps,
 * rather than gone in a blink (at once with reduced motion, or when nothing was showing).
 */
function leaveSummary(holder) {
  if (summaryLeaving(holder)) return; // (on its way out already)
  if (board.signatures.summary && holder.firstElementChild && !(typeof reducedMotion === "object" && reducedMotion.matches)) {
    board.signatures.summary = "";
    holder.classList.add("leaving");
    clearTimeout(board.summaryLeave);
    board.summaryLeave = setTimeout(() => {
      holder.classList.remove("leaving");
      // (unless results have come up again meanwhile)
      if (board.signatures.summary === "") holder.innerHTML = "";
    }, 240);
    return;
  }
  patch("summary", holder, "", "");
}
const summaryLeaving = (holder) => !!holder.classList?.contains?.("leaving");
/** Results drawn into the holder: whatever was fading out of it is done with. */
function stayHolder(holder) {
  if (!summaryLeaving(holder)) return;
  clearTimeout(board.summaryLeave);
  holder.classList.remove("leaving");
  holder.innerHTML = "";
}

/** The match style and how many games are left, for the line above the results' player tiles. */
function matchProgress(finished) {
  const played = (state.history || []).length;
  const n = state.best_of;
  const games = (count) => `${count} game${count === 1 ? "" : "s"}`;
  if (n === null || n === undefined) return `${LTM_QUEUES[state.ltm] ? LTM_QUEUES[state.ltm].name : state.rule_draft ? "Rule Draft" : state.quick ? "Quick Play" : "Play until you leave"} · ${games(played)} played`;
  if (n === 1) return "Single game";
  const points = state.series_mode === "points";
  const style = points ? `Lowest total over ${n} games` : `Best of ${n}`;
  if (finished) return `${style} · Match over`;
  if (points) return `${style} · ${games(Math.max(n - played, 0))} left`;
  // by wins: as few as the leader needs, as many as it takes if nobody else wins
  // first (draws can add more)
  const target = Math.floor(n / 2) + 1;
  const wins = state.wins || [];
  const fewest = Math.max(target - Math.max(0, ...wins), 1);
  const most = Math.max(wins.reduce((sum, w) => sum + Math.max(target - 1 - w, 0), 0) + 1, fewest);
  return `${style} · ${fewest === most ? games(most) : `${fewest}–${most} games`} left`;
}

/**
 * The results must fit on the screen whole: on a short screen (a phone with
 * its browser bars showing) the graph narrows, keeping its shape, until the
 * title, graph, ready-up card and emotes all fit with nothing cut off. Only if
 * it would have to shrink past half its width does the panel scroll instead.
 */
function fitSummary() {
  const summary = board.el?.querySelector(".summary.floating");
  // sayings that fit whole need no fade hinting at more to scroll to
  for (const row of summary?.querySelectorAll(".emote-words, .emote-faces") || [])
    row.classList.toggle("at-end", row.scrollLeft + row.clientWidth >= row.scrollWidth - 2);
  const plot = summary?.querySelector(".eval-plot");
  if (!plot) return;
  plot.style.maxWidth = "";
  const over = summary.scrollHeight - summary.clientHeight;
  if (over <= 0) return;
  // (its laid-out size, not its size on screen: the results are fitted as they are drawn, while
  // they are still springing in from half size, which once left the graph half as wide as it
  // should be until the table's next update fitted them again)
  const width = plot.offsetWidth,
    height = plot.offsetHeight;
  if (!width || !height) return;
  plot.style.maxWidth = `${Math.max(width * 0.5, width - (over + 2) * (width / height)).toFixed(1)}px`;
  summary.scrollTop = 0;
}
window.addEventListener("resize", fitSummary);

/**
 * The quick emotes under the results: a little green tab peeking out from the
 * bottom of the ready-up card, which drops the emotes down when tapped.
 */
function summaryEmotesHtml() {
  const open = !!board.summaryEmotes;
  // the tab never changes size, only its chevron turns; the emotes drop down
  // below it, on their own, into room kept for them so nothing else moves
  return `<div class="summary-emote-anchor"><div class="summary-emote-drawer c-fw"><button type="button" class="emote-tab" data-summary-emotes aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} quick emotes">${icon("text.bubble.fill", 22, { idle: false })}${glyph(open ? "chevron.up" : "chevron.down", 14)}</button></div><div class="emote-pop summary-emotes${open ? "" : " tucked"}" role="group" aria-label="Quick emotes" ${open ? "" : "inert"}>${emoteButtons()}</div></div>`;
}

function renderModal() {
  const holder = board.el.querySelector("[data-modal]");
  const g = state.game;
  if (g.legal.guess) {
    const target = g.guess_target;
    // (a guess has to be made: no passing. Switched on, the rank chosen is guessed for you,
    // without asking, every time a guess is yours for the rest of this game: see submit_guess)
    const save = !!board.guessSave;
    patch(
      "modal",
      holder,
      `guess${target}|${save}`,
      () =>
        `<div class="modal-shade"><section class="modal panel c-p4" role="dialog" aria-modal="true" aria-label="Beggars rank guess"><h2>Beggars Will be Choosers</h2><p>Guess the hidden card in row ${Math.floor(target / 3) + 1}, column ${(target % 3) + 1}.</p><div class="ranks">${Array.from({ length: 13 }, (_, i) => {
          const label = { 1: "A", 11: "J", 12: "Q", 13: "K" }[i + 1] || String(i + 1);
          return `<button type="button" class="rank-sticker" data-guess="${i + 1}" aria-label="Guess ${label}">${stickerText(label, { key: `rank:${i}` })}</button>`;
        }).join("")}</div><button type="button" class="btn c-p4 pref guess-save" role="switch" aria-checked="${save}" data-guess-save>${tilted("checkmark.circle.fill", 24)}<span class="grow">Save choice and don't show again</span><b class="pref-value${save ? " on" : ""}">${save ? "On" : "Off"}</b></button><p class="guess-save-note">${save ? "The rank you pick now is guessed for you for the rest of this game." : "Just for this game."}</p></section></div>`,
    );
  } else if (g.legal.keep_layout) {
    patch(
      "modal",
      holder,
      `arrange${JSON.stringify(g.legal.arrange)}`,
      () =>
        `<div class="modal-shade"><section class="modal panel c-p4" role="dialog" aria-modal="true" aria-label="Arrange four of a kind"><h2>Fantastic 4</h2><p>Choose two columns for the four matching cards, or keep your layout. Hidden cards stay hidden.</p><div class="cols">${[
          [0, 1],
          [0, 2],
          [1, 2],
        ]
          .map(
            (cols) =>
              `<button type="button" class="btn c-p4" data-columns="${cols.join(",")}" ${g.legal.arrange.some((c) => same(c, cols)) ? "" : "disabled"}>Columns ${cols[0] + 1} + ${cols[1] + 1}</button>`,
          )
          .join(
            "",
          )}</div><button type="button" class="btn small c-fw" data-columns="keep" style="width:100%">Keep layout</button></section></div>`,
    );
  } else patch("modal", holder, "", "");
}

/* ---------- moves ---------- */
/** Every legal destination for a card, with the label shown while dragging. */
function movesFrom(source) {
  const g = state?.game;
  if (!g || state.void_offer || state.status !== "playing") return [];
  const legal = g.legal,
    me = state.viewer;
  const moves = [];
  const swap = (a, b, label) =>
    moves.push({ ref: b, label, action: "swap", extra: { refs: [a, b] } });
  if (legal.bonus) {
    if (source[0] !== "held" && hasRef(g.table_refs, source))
      for (const ref of g.table_refs)
        if (!same(ref, source)) swap(source, ref, "bonus swap");
    return moves;
  }
  if (legal.trade[0].length) {
    const label = g.phase === "socialism" ? "swap" : "trade";
    for (const [from, to] of [legal.trade, [legal.trade[1], legal.trade[0]]])
      if (hasRef(from, source)) for (const ref of to) swap(source, ref, label);
    return moves;
  }
  const place = (index, ref, label) =>
    moves.push({ ref, label, action: "swap", extra: { index } });
  if (source[0] === me && legal.swap.includes(source[1]))
    g.held
      ? place(source[1], ["held", null], "swap with go-fish")
      : place(source[1], ["discard", null], "swap with discard");
  if (source[0] === "held" && g.held) {
    if (legal.discard)
      moves.push({ ref: ["discard", null], label: "discard", action: "discard", extra: {} });
    for (const index of legal.swap) place(index, [me, index], "swap");
  }
  if (source[0] === "discard" && !g.held)
    for (const index of legal.swap) place(index, [me, index], "swap");
  return moves;
}
function canFlip(ref) {
  const legal = state?.game?.legal;
  if (!legal || state.void_offer || state.status !== "playing") return false;
  return (
    (ref[0] === "draw" && legal.draw) ||
    (ref[0] === state.viewer && legal.flip.includes(ref[1]))
  );
}
/**
 * Flips play at once: there is no confirm step for turning a card over. Only
 * the server knows the card, so it has to be asked, but the card starts to
 * turn right away and the answer finishes the turn. A flip asked for while
 * another move is still on its way is kept, and sent as soon as that one lands.
 */
function flipMove(ref) {
  // (not the move the Tutorial's lesson is about: nothing starts to turn)
  if (tutorRefuses(ref[0] === "draw" ? "draw" : "flip", { index: ref[1] })) return Promise.resolve(false);
  haptic("flip");
  primeFlip(ref);
  if (busy) {
    const waiting = board.queuedFlip;
    if (waiting && !same(waiting, ref)) unprime(waiting); // only the latest one waits
    board.queuedFlip = ref;
    return Promise.resolve(false);
  }
  return sendFlip(ref);
}
async function sendFlip(ref) {
  // the card keeps turning, on toward edge-on, while the server is asked what
  // it is: the answer then carries it the rest of the way without a stop
  const turning = board.primed.get(refKey(ref));
  if (turning && !reducedMotion.matches) motionFor(turning).to({ face: 92 });
  // someone else acting at the same moment (opening flips are everyone's at
  // once) only changes the table's version: the flip is sent again
  const opts = { stillLegal: () => canFlip(ref) };
  const ok = await (ref[0] === "draw" ? move("draw", {}, opts) : move("flip", { index: ref[1] }, opts));
  // under Beggars an opponent may guess at the card before it turns: it waits
  // there, lifted, and finishes turning over once the guess is in
  const g = state?.game;
  if (ok && ref[0] === state.viewer && g?.phase === "guess" && g.guess_target === ref[1]) {
    board.guessHeld = ref;
    const held = board.primed.get(refKey(ref));
    if (held) motionFor(held).to({ face: 140 }); // tipped back, its back showing, while they guess
  } else unprime(ref);
  return ok;
}
function primeFlip(ref) {
  const slot = slotFor(ref);
  if (!slot || slot.classList.contains("empty")) return;
  const motion = motionFor(slot);
  if (ref[0] === "draw" || reducedMotion.matches) return void motion.kick({ scale: 2.2 });
  if (slot.classList.contains("is-face") || board.primed.has(refKey(ref))) return;
  board.primed.set(refKey(ref), slot);
  // up off the table and starting to turn, the back still showing
  motion.to({ face: 140, lift: 1, scale: 1.1, rx: 0, ry: 0 });
  motion.kick({ scale: 2.2 });
}
/** Lay a card that was turning back down (the flip was called off, or refused). */
function unprime(ref) {
  const slot = board.primed.get(refKey(ref));
  if (!slot) return;
  board.primed.delete(refKey(ref));
  if (slot.isConnected && !slot.classList.contains("is-face"))
    motionFor(slot).to({ face: 180, lift: 0, scale: 1 });
}
/** Send the flip that was waiting on another move, once that move has landed. */
function drainFlip() {
  const ref = board.queuedFlip;
  if (!ref || busy) return;
  board.queuedFlip = null;
  if (canFlip(ref)) sendFlip(ref);
  else unprime(ref);
}

function clearTargets() {
  board.el
    ?.querySelectorAll(".slot.target")
    .forEach((slot) => slot.classList.remove("target", "hot"));
}
function showTargets(moves) {
  clearTargets();
  for (const item of moves) {
    const slot = slotFor(item.ref);
    if (!slot || slot.classList.contains("empty")) continue;
    slot.classList.add("target");
    slot.querySelector(".move-label").textContent = item.label;
  }
}
/**
 * After a flip, the card just turned over is the only one in play: it has to
 * be swapped, or left where it is. It stays selected until that is settled.
 */
function pinnedCard() {
  const g = state?.game;
  if (!g || !myTurn() || !["revealed", "drawn_revealed"].includes(g.phase)) return null;
  return g.legal.swap.length === 1 ? [state.viewer, g.legal.swap[0]] : null;
}
/**
 * Where a card rests in its slot: on the table, or (selected) lifted a little
 * toward you. The lift runs through the same springs as hover, drag and flip,
 * so moving between them eases instead of snapping to the stylesheet's pose.
 */
function restPose(slot) {
  if (!slot.classList.contains("selected")) return { scale: 1, lift: 0, y: 0 };
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  return { scale: 1.07, lift: 0.8, y: -0.6 * rem };
}
function paintSelection() {
  if (!board.el) return;
  // nothing can be picked up when it is not your turn, so nothing stays outlined;
  // a card picked from an opponent's hand stays picked while you cycle to another
  // opponent, so a bonus swap can trade cards between two opponents
  const onTable = (ref) => slotFor(ref) || (Number.isInteger(ref[0]) && !!state.game?.players?.[ref[0]]?.[ref[1]]);
  board.selected = myTurn() ? board.selected.filter(onTable) : [];
  const pinned = pinnedCard();
  if (pinned && !board.staged && !board.carry && !board.drag?.active) board.selected = [pinned];
  board.slots.forEach((slot) => {
    const ref = JSON.parse(slot.dataset.ref);
    const was = slot.classList.contains("selected");
    const now = hasRef(board.selected, ref);
    slot.classList.toggle("selected", now);
    // a card in hand (dragged, carried, previewing a move) has its own pose
    // (written at once, so the stylesheet's pose never shows for a frame)
    if (was !== now && !slot.matches(".dragging, .returning"))
      motionFor(slot).to(restPose(slot)).write();
    slot.classList.toggle(
      "can-act",
      !slot.classList.contains("empty") &&
        (canFlip(ref) || movesFrom(ref).length > 0 || hasRef(state.game?.legal?.pick || [], ref)),
    );
  });
  const staged = board.staged,
    carry = board.carry;
  if (staged)
    showTargets([]); // the preview itself shows the move
  else if (carry) {
    showTargets(carry.moves);
    if (carry.hot) slotFor(carry.hot.ref)?.classList.add("hot");
  } else if (!board.drag?.active)
    showTargets(board.selected.length === 1 ? movesFrom(board.selected[0]) : []);
  board.el
    .querySelectorAll("[data-actionbar] [data-action], [data-side-actions] [data-action]")
    .forEach((button) => {
      button.disabled = !actionAllowed(button.dataset.action);
    });
  // Beside the piles: Undo and Confirm while a move is staged; otherwise
  // whichever table actions can be used right now (phones).
  const confirm = board.el.querySelector("[data-confirm]");
  confirm.hidden = !staged?.ready;
  if (staged) confirm.setAttribute("aria-label", `Confirm: ${staged.label}`);
  board.el.querySelector("[data-undo]").hidden = !staged?.ready;
  board.el.querySelectorAll("[data-side-actions] [data-action]").forEach((button) => {
    button.hidden = !!staged || button.disabled;
  });
  if (state?.tutorial) renderTutor(); // (the coach points at Confirm while a move waits on it, and at these buttons)
}

/* ---------- confirm step, and trigger-drag for controllers ---------- */
const wantsConfirm = () => prefs.confirm;
/** Play a move now, or (with the confirm step on) stage it for the Confirm button. */
function playMove(action, extra = {}, info = {}) {
  if (!wantsConfirm()) return move(action, extra);
  if (!busy) stageMove({ action, extra, ...info });
  return Promise.resolve(false);
}
/**
 * Where each card ends up if this move is played: [card's slot, slot it lands on].
 * Flips and draws reveal a card nobody has seen yet, so they have no preview.
 */
function previewPlan(item) {
  const { action, extra } = item;
  const discard = slotFor(["discard", null]);
  if (action === "discard") return [[slotFor(["held", null]), discard]];
  if (action !== "swap") return [];
  if (extra.refs) {
    // two table cards trade places (bonus swap, Beggars trade)
    const [a, b] = extra.refs.map(slotFor);
    return [
      [a, b],
      [b, a],
    ];
  }
  // the drawn card (or the top discard) goes into the hand; the card it
  // replaces goes onto the discard pile
  const hand = slotFor([state.viewer, extra.index]);
  const incoming = state.game.held ? slotFor(["held", null]) : discard;
  return [
    [incoming, hand],
    [hand, discard],
  ];
}
/** Ask what the score tags would read once a staged swap or discard is played. */
async function previewScore(item) {
  if (!["swap", "discard"].includes(item.action) || state.score_preview === false) return;
  try {
    const result = await api(`/api/lobbies/${state.id}/preview`, "POST", {
      action: item.action,
      version: item.version,
      ...item.extra,
    });
    if (board.staged !== item || result.version !== state.version) return;
    item.preview = result;
    renderTags();
  } catch {} // (a server from before previews: the bar keeps what it showed)
}
function stageMove(staged) {
  if (tutorRefuses(staged.action, staged.extra)) {
    board.selected = [];
    paintSelection();
    return;
  }
  const shown = board.staged?.preview;
  if (board.staged) cancelStaged(false);
  if (shown) renderTags();
  // Confirm and Undo are there at once: the preview plays out beside them
  const item = (board.staged = { ...staged, version: state.version, ready: true, movers: [], preview: null });
  const plan = previewPlan(item).filter(([slot, to]) => slot && to && slot !== to);
  board.selected = item.from && !plan.length ? [item.from] : [];
  board.lastTap = null;
  paintSelection();
  previewScore(item);
  if (!plan.length) return;
  // Preview: every card involved travels to where the move will leave it, and
  // turns to lie the way its new place does. Undo sends them all back.
  const offset = (slot, key) => motionFor(slot).values[key]?.value || 0;
  const rest = new Map(); // where each slot sits when nothing is moving it
  for (const slot of new Set(plan.flat())) {
    const pose = poseOf(slot);
    rest.set(slot, {
      x: pose.x - offset(slot, "x"),
      y: pose.y - offset(slot, "y"),
      angle: pose.angle - offset(slot, "lean"),
    });
  }
  for (const [slot, to] of plan) {
    if (slot.classList.contains("empty")) continue;
    const from = rest.get(slot),
      goal = rest.get(to);
    item.movers.push(slot);
    slot.classList.remove("returning");
    slot.classList.add("dragging");
    motionFor(slot).to({
      x: goal.x - from.x,
      y: goal.y - from.y,
      lean: goal.angle - from.angle,
      scale: 1.04,
      lift: 0.8,
      rx: 0,
      ry: 0,
    });
  }
  haptic("snap");
}
function cancelStaged(paint = true) {
  const staged = board.staged;
  if (!staged) return;
  board.staged = null;
  for (const slot of staged.movers) if (slot.isConnected) releaseDrag(slot);
  board.selected = [];
  if (!paint) return;
  paintSelection();
  if (staged.preview) renderTags(); // the bar goes back to the table as it is
}
async function confirmStaged() {
  const staged = board.staged;
  if (!staged || !staged.ready || busy) return false;
  board.staged = null;
  board.selected = [];
  paintSelection();
  haptic("drop");
  // the cards stay where the preview left them; the new state settles from there
  const ok = await move(staged.action, staged.extra);
  for (const slot of staged.movers) {
    if (!slot.isConnected) continue;
    if (ok) slot.classList.remove("dragging");
    else releaseDrag(slot);
  }
  if (ok)
    for (const slot of staged.movers)
      if (slot.isConnected && Object.keys(motionFor(slot).values).length) releaseDrag(slot);
  return ok;
}
/** Play a move for a card that is being held away from its slot. */
async function dropCard(slot, ref, item) {
  // Hold the card where it was dropped; the state update animates from there.
  motionFor(slot).to({ lean: 0, scale: 1.04 });
  board.pendingDrop = { key: refKey(ref), to: refKey(item.ref), pose: poseOf(slot) };
  const ok = await move(item.action, item.extra);
  if (board.pendingDrop?.key === refKey(ref)) board.pendingDrop = null;
  if (!ok || slot.classList.contains("dragging")) releaseDrag(slot);
  return ok;
}
/** Pick a card up with the controller: it then rides along with the cursor. */
function grabCard(slot) {
  if (busy || board.carry || board.staged || board.drag) return false;
  const ref = JSON.parse(slot.dataset.ref);
  const moves = movesFrom(ref).filter((item) => {
    const target = slotFor(item.ref);
    return target && !target.classList.contains("empty");
  });
  if (!moves.length) {
    popSlot(slot, 0.3);
    return false;
  }
  board.selected = [];
  board.lastTap = null;
  paintSelection();
  board.carry = { slot, ref, moves, hot: null, home: poseOf(slot), x: 0, y: 0, version: state.version };
  slot.classList.remove("returning");
  slot.classList.add("dragging");
  showTargets(moves);
  motionFor(slot).to({ scale: 1.14, lift: 1 }).kick({ scale: 2.4 });
  haptic("grab");
  return true;
}
/**
 * Move the carried card freely by a step (in px). Near a place it can go, it
 * snaps onto it; pushing on past the edge of that pull lets it go again.
 */
function carryBy(dx, dy) {
  const carry = board.carry;
  if (!carry) return;
  const bounds = board.el.getBoundingClientRect();
  carry.x = clamp(carry.x + dx, bounds.left - carry.home.x, bounds.right - carry.home.x);
  carry.y = clamp(carry.y + dy, bounds.top - carry.home.y, bounds.bottom - carry.home.y);
  const at = { x: carry.home.x + carry.x, y: carry.home.y + carry.y };
  const well = (item) => {
    const rect = slotFor(item.ref).getBoundingClientRect();
    const x = rect.left + rect.width / 2,
      y = rect.top + rect.height / 2;
    return { x, y, pull: Math.max(rect.width, rect.height) * 0.5, away: Math.hypot(at.x - x, at.y - y) };
  };
  let hot = carry.hot;
  // already snapped: it takes a firm push (a wider radius) to pull free
  if (hot && well(hot).away > well(hot).pull * 1.3) hot = null;
  if (!hot) {
    let nearest = Infinity;
    for (const item of carry.moves) {
      const spot = well(item);
      if (spot.away < spot.pull && spot.away < nearest) [hot, nearest] = [item, spot.away];
    }
    if (hot) {
      // the free position jumps to the center too, so leaving takes real travel
      const spot = well(hot);
      carry.x = spot.x - carry.home.x;
      carry.y = spot.y - carry.home.y;
    }
  }
  const motion = motionFor(carry.slot);
  if (hot !== carry.hot) {
    if (carry.hot) slotFor(carry.hot.ref)?.classList.remove("hot");
    carry.hot = hot;
    if (hot) {
      slotFor(hot.ref).classList.add("hot");
      motion.kick({ scale: 1.2 });
      haptic("snap");
    }
  }
  const shown = hot ? well(hot) : at;
  // lean into the direction of travel, as a dragged card does
  motion.to({
    x: shown.x - carry.home.x,
    y: shown.y - carry.home.y,
    lean: hot ? 0 : clamp(dx * 1.6, -18, 18),
  });
}
/** Let go: play the move under the card, or put the card back. */
function dropCarry() {
  const carry = board.carry;
  if (!carry) return;
  board.carry = null;
  clearTargets();
  const item = carry.hot;
  if (!item || busy) {
    releaseDrag(carry.slot);
    paintSelection();
    return;
  }
  if (wantsConfirm())
    return stageMove({ ...item, to: item.ref, from: carry.ref });
  haptic("drop");
  paintSelection();
  return dropCard(carry.slot, carry.ref, item);
}
function cancelCarry(paint = true) {
  const carry = board.carry;
  if (!carry) return;
  board.carry = null;
  if (carry.slot.isConnected) releaseDrag(carry.slot);
  if (paint) paintSelection();
}

/** Desktop action bar: the same moves, driven by the current selection. */
function barAction(action) {
  const picked = board.selected;
  if (action === "flip") return picked.length ? flipMove(picked[0]) : null;
  if (action === "swap") {
    if (picked.length === 2) {
      const item = movesFrom(picked[0]).find((m) => same(m.ref, picked[1]));
      return item
        ? playMove(item.action, item.extra, { from: picked[0], to: picked[1], label: item.label })
        : null;
    }
    return playMove("swap", { index: picked[0][1] }, { from: picked[0], label: "swap" });
  }
  if (action === "discard")
    return playMove("discard", {}, { from: ["held", null], to: ["discard", null], label: "discard" });
  return move(action);
}

/* ---------- pointer input ---------- */
function setHover(slot, event) {
  if (board.hover && board.hover !== slot && !board.hover.classList.contains("dragging"))
    motionFor(board.hover).to({ rx: 0, ry: 0, scale: restPose(board.hover).scale });
  board.hover = slot;
  // a card being dragged or previewing a staged move is away from its slot:
  // measuring the pointer against the slot would spin it right over
  if (!slot || !event || slot.classList.contains("empty") || slot.classList.contains("dragging"))
    return;
  const rect = slot.getBoundingClientRect();
  const px = clamp((event.clientX - rect.left) / rect.width - 0.5, -0.5, 0.5);
  const py = clamp((event.clientY - rect.top) / rect.height - 0.5, -0.5, 0.5);
  const targets = { ry: px * 20, rx: -py * 20 };
  if (!slot.classList.contains("selected"))
    targets.scale = slot.classList.contains("can-act") ? 1.06 : 1.02;
  motionFor(slot).to(targets);
}
function onBoardPointerDown(event) {
  let slot = event.target.closest(".slot");
  // with a card drawn, the go-fish pile can't be drawn from again: a press on
  // the pile's visible edge means the drawn card sitting on top of it
  if (slot?.dataset.ref === '["draw",null]' && state.game?.held)
    slot = slotFor(["held", null]) || slot;
  // touching anything but Confirm or a rules tag calls a staged move off
  // (the rules can be read before a move is confirmed)
  if (board.staged && !event.target.closest("[data-confirm], [data-rules-for]")) {
    const moved = board.staged.movers.includes(slot);
    cancelStaged();
    if (moved || event.target.closest("[data-undo]")) return; // the cards just go back
  }
  // a press whose lift was never reported must not swallow the next one
  if (board.drag && event.isPrimary && event.pointerId !== board.drag.pointer)
    onBoardPointerUp({ type: "pointercancel", pointerId: board.drag.pointer });
  if (!slot || board.drag || event.button > 0 || slot.classList.contains("empty"))
    return;
  const ref = JSON.parse(slot.dataset.ref);
  // The second press of a double-tap: the card starts to turn as the finger
  // comes down. Where a press on this card could not be the start of a drag
  // (opening flips, the go-fish pile) the flip is played then and there;
  // otherwise it is played as the finger lifts, unless it turned into a drag.
  const second = secondTap(ref);
  const flipped = second && !movesFrom(ref).length;
  if (second) {
    board.lastTap = null;
    board.selected = [];
    paintSelection();
    if (flipped) flipMove(ref);
    else primeFlip(ref);
  }
  board.drag = {
    slot,
    ref,
    second,
    flipped,
    began: performance.now(),
    pointer: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    time: performance.now(),
    velocity: 0,
    active: false,
    moves: [],
    hot: null,
  };
  try {
    slot.setPointerCapture(event.pointerId);
  } catch {}
  if (!second) motionFor(slot).to({ scale: 0.95, rx: 0, ry: 0 });
}
function beginDrag(drag) {
  drag.active = true;
  if (drag.second) unprime(drag.ref); // it was the start of a drag after all
  board.selected = [];
  paintSelection();
  drag.slot.classList.remove("returning");
  drag.slot.classList.add("dragging");
  // (in the Tutorial's lesson of one move, the only place a card can be put down is that move's)
  drag.moves = movesFrom(drag.ref).filter((item) => tutorTakes(item.action, item.extra));
  showTargets(drag.moves);
  // the pickup "pop": overshoot the lifted size, then settle into the hand
  motionFor(drag.slot).to({ scale: 1.14, lift: 1 }).kick({ scale: 2.4 });
  haptic("grab");
}
function hotTarget(drag) {
  const center = poseOf(drag.slot);
  let best = null,
    bestDistance = Infinity;
  for (const item of drag.moves) {
    const slot = slotFor(item.ref);
    if (!slot || slot.classList.contains("empty")) continue;
    const rect = slot.getBoundingClientRect();
    const cx = rect.left + rect.width / 2,
      cy = rect.top + rect.height / 2;
    const inside =
      drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom;
    const distance = Math.hypot(center.x - cx, center.y - cy);
    const reach = Math.max(rect.width, rect.height) * 0.62;
    if ((inside || distance < reach) && distance < bestDistance) {
      best = item;
      bestDistance = distance;
    }
  }
  return best;
}
function dragNote(drag, text) {
  let note = document.querySelector(".drag-note");
  if (!text) {
    note?.remove();
    return;
  }
  if (!note) {
    note = document.createElement("div");
    note.className = "drag-note";
    document.body.appendChild(note);
  }
  // (in your own color, as your prompt is: the table's, which this note, on the page, is outside of)
  note.style.setProperty("--note", getComputedStyle(board.el).getPropertyValue("--p1"));
  note.textContent = text;
  const rect = drag.slot.querySelector(".card").getBoundingClientRect();
  note.style.left = `${rect.left + rect.width / 2}px`;
  note.style.top = `${rect.top - 6}px`;
}
function onBoardPointerMove(event) {
  const drag = board.drag;
  if (!drag || event.pointerId !== drag.pointer) {
    if (event.pointerType === "mouse" && !drag)
      setHover(event.target.closest(".slot"), event);
    return;
  }
  const dx = event.clientX - drag.startX,
    dy = event.clientY - drag.startY;
  if (!drag.active) {
    if (drag.flipped || Math.hypot(dx, dy) < DRAG_START) return;
    if (swipeFromCard(drag, dx, dy)) return;
    beginDrag(drag);
  }
  const now = performance.now();
  const elapsed = Math.max(1, now - drag.time);
  drag.velocity =
    drag.velocity * 0.6 + ((event.clientX - drag.x) / elapsed) * 1000 * 0.4;
  drag.x = event.clientX;
  drag.y = event.clientY;
  drag.time = now;
  // the card leans into its direction of travel, then swings back upright
  motionFor(drag.slot).to({
    x: dx,
    y: dy,
    lean: clamp(drag.velocity * 0.02, -20, 20),
  });
  clearTimeout(drag.settle);
  drag.settle = setTimeout(() => {
    if (board.drag === drag) motionFor(drag.slot).to({ lean: 0 });
  }, 70);
  const hot = hotTarget(drag);
  if (hot !== drag.hot) {
    if (drag.hot) slotFor(drag.hot.ref)?.classList.remove("hot");
    drag.hot = hot;
    if (hot) {
      slotFor(hot.ref).classList.add("hot");
      motionFor(drag.slot).kick({ scale: 1.2 });
      haptic("snap");
    }
  }
  const drawing =
    drag.ref[0] === "draw" && state.game.legal.draw && Math.hypot(dx, dy) > 44;
  // name the move above the card being carried
  dragNote(drag, hot ? hot.label : drawing ? "release to draw" : null);
}
function releaseDrag(slot) {
  if (!slot) return;
  slot.classList.remove("dragging");
  slot.classList.add("returning");
  const motion = motionFor(slot);
  motion.to({ x: 0, lean: 0, rx: 0, ry: 0, ...restPose(slot) });
  motion.onRest = () => slot.classList.remove("returning");
}
async function onBoardPointerUp(event) {
  const drag = board.drag;
  if (!drag || event.pointerId !== drag.pointer) return;
  board.drag = null;
  clearTimeout(drag.settle);
  dragNote(drag, null);
  try {
    drag.slot.releasePointerCapture(event.pointerId);
  } catch {}
  const lifted = event.type === "pointerup";
  const tapped = () => {
    if (drag.flipped) return; // already played, as the finger came down
    if (!drag.second) {
      motionFor(drag.slot).to({ scale: restPose(drag.slot).scale });
      if (lifted) tapSlot(drag.ref, drag.slot);
    } else if (lifted && canFlip(drag.ref)) flipMove(drag.ref);
    else unprime(drag.ref);
  };
  if (!drag.active) return tapped();
  clearTargets();
  const traveled = Math.hypot(drag.x - drag.startX, drag.y - drag.startY);
  const drawing =
    drag.ref[0] === "draw" && state.game.legal.draw && traveled > 44;
  if (!lifted || busy || (!drag.hot && !drawing)) {
    releaseDrag(drag.slot);
    paintSelection();
    // a quick tap that slid a little under the finger is still a tap
    if (lifted && !drag.hot && !drawing && traveled < TAP_SLOP && performance.now() - drag.began < TAP_SLOP_MS)
      tapped();
    else board.lastTap = null;
    return;
  }
  board.lastTap = null;
  // (a card let go where the Tutorial's lesson does not have it go: back where it came from)
  if (drag.hot && tutorRefuses(drag.hot.action, drag.hot.extra, true)) {
    releaseDrag(drag.slot);
    paintSelection();
    return;
  }
  if (wantsConfirm() && drag.hot) {
    // the cards play the move out, then wait for Confirm (a draw just happens)
    stageMove({ ...drag.hot, to: drag.hot.ref, from: drag.ref });
    return;
  }
  // Hold the card where it was dropped; the state update animates from there.
  haptic("drop");
  motionFor(drag.slot).to({ lean: 0, scale: 1.04 });
  board.pendingDrop = { key: refKey(drag.ref), to: drag.hot && refKey(drag.hot.ref), pose: poseOf(drag.slot) };
  const ok = drag.hot
    ? await move(drag.hot.action, drag.hot.extra)
    : await move("draw");
  if (board.pendingDrop?.key === refKey(drag.ref)) board.pendingDrop = null;
  if (!ok || drag.slot.classList.contains("dragging")) releaseDrag(drag.slot);
}
function onBoardPointerCancel(event) {
  onBoardPointerUp(event);
}

/**
 * True when a tap on this card, now, is the second of a double-tap that
 * should flip it. Nothing about the table having changed in between matters,
 * only that the card can still be flipped.
 */
function secondTap(ref) {
  const last = board.lastTap;
  return !!last && same(last.ref, ref) && performance.now() - last.time <= DOUBLE_TAP_MS && canFlip(ref);
}
/** A tap selects; tapping a highlighted destination plays the move; a double-tap flips. */
function tapSlot(ref, slot) {
  if (!state?.game || state.void_offer || state.status !== "playing") return;
  if (ref[0] === "under") return;
  // (touch and mouse catch the second tap as it is pressed; this is the same
  // rule for the keyboard and the controller)
  if (secondTap(ref)) {
    board.lastTap = null;
    board.selected = [];
    paintSelection();
    flipMove(ref);
    return;
  }
  board.lastTap = { ref, time: performance.now() };
  if (!myTurn()) return popSlot(slot, 0.3); // not your turn: a nudge, no selection
  // (a lock, a peek or a burn: one tap on a card that is lit uses it there)
  const picks = state.game.legal.pick || [];
  if (picks.length) {
    if (hasRef(picks, ref) && !busy) move("pick", { refs: [ref] });
    else popSlot(slot, 0.3);
    return;
  }
  const pinned = pinnedCard();
  if (pinned) {
    // the flipped card keeps the selection: other cards can only receive it
    const item = same(ref, pinned) ? null : movesFrom(pinned).find((m) => same(m.ref, ref));
    if (item && !busy) {
      board.selected = [];
      paintSelection();
      playMove(item.action, item.extra, { from: pinned, to: ref, label: item.label });
      return;
    }
    popSlot(slot, same(ref, pinned) ? 0.45 : 0.3);
    board.selected = [pinned];
    paintSelection();
    return;
  }
  if (board.selected.length === 1 && !same(board.selected[0], ref)) {
    const item = movesFrom(board.selected[0]).find((m) => same(m.ref, ref));
    if (item && !busy) {
      const from = board.selected[0];
      board.selected = [];
      paintSelection();
      playMove(item.action, item.extra, { from, to: ref, label: item.label });
      return;
    }
  }
  board.selected = hasRef(board.selected, ref) ? [] : [ref];
  popSlot(slot, 0.45);
  paintSelection();
}

/* ---------- swipe between opponents ---------- */
// A sideways swipe anywhere on the opponent's side of the table (or on the
// cycle button) drags that side along with it; a tap on the button cycles.
let tableSwipe = null,
  swipeEnded = -Infinity; // (no swipe yet: a click in the page's first moments does not end one)
function trackSwipe(event) {
  tableSwipe = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    dx: 0,
    at: event.clientX,
    time: performance.now(),
    velocity: 0,
    slide: null,
    plain: false, // reduced motion: nothing follows the finger, the swipe just changes opponent
  };
}
/** A card that has nowhere to go can't be dragged off, so a sideways pull on an opponent's swipes instead. */
function swipeFromCard(drag, dx, dy) {
  if (!canCycle() || Math.abs(dx) <= Math.abs(dy)) return false;
  if (!drag.slot.closest("[data-hand='opp']") || movesFrom(drag.ref).length) return false;
  board.drag = null;
  try {
    drag.slot.releasePointerCapture(drag.pointer);
  } catch {}
  motionFor(drag.slot).to({ scale: 1 });
  trackSwipe({ pointerId: drag.pointer, clientX: drag.startX, clientY: drag.startY });
  return true;
}
document.addEventListener("pointerdown", (event) => {
  if (tableSwipe?.slide || tableSwipe?.plain) {
    if (!event.isPrimary) return; // a second finger, while the first is still swiping
    endSwipe({ type: "pointercancel", pointerId: tableSwipe.pointer }); // its lift was never reported
  }
  const zone = event.target.closest?.(".board:not(.board-ghost) .b-top");
  tableSwipe = null;
  if (zone && !event.target.closest(".slot") && !(event.button > 0) && canCycle()) trackSwipe(event);
});
document.addEventListener("pointermove", (event) => {
  const swipe = tableSwipe;
  if (!swipe || event.pointerId !== swipe.pointer) return;
  // a mouse let go outside the window never said so
  if (event.pointerType === "mouse" && !event.buttons)
    return endSwipe({ type: "pointercancel", pointerId: event.pointerId });
  const dx = event.clientX - swipe.x,
    dy = event.clientY - swipe.y;
  swipe.dx = dx;
  if (swipe.plain) return;
  if (!swipe.slide) {
    if (Math.hypot(dx, dy) < DRAG_START) return;
    if (Math.abs(dx) <= Math.abs(dy) || !canCycle()) return void (tableSwipe = null);
    // the table takes the pointer: what was pressed is about to be redrawn
    try {
      board.el.setPointerCapture(event.pointerId);
    } catch {}
  } else if (board.slide !== swipe.slide) return void (tableSwipe = null); // something else moved the table on
  const direction = dx < 0 ? 1 : -1;
  if (!swipe.slide || (swipe.slide.direction !== direction && Math.abs(dx) > DRAG_START)) {
    // starting out, or pulled back past where it began: the other neighbor comes in
    if (swipe.slide) endSlide(swipe.slide);
    swipe.slide = beginSlide(direction);
    if (!swipe.slide) return void (swipe.plain = true);
  }
  const now = performance.now();
  swipe.velocity = swipe.velocity * 0.6 + ((event.clientX - swipe.at) / Math.max(1, now - swipe.time)) * 0.4;
  swipe.at = event.clientX;
  swipe.time = now;
  setSlide(swipe.slide, dx);
});
function endSwipe(event) {
  const swipe = tableSwipe;
  if (!swipe || event.pointerId !== swipe.pointer) return;
  tableSwipe = null;
  const slide = swipe.slide;
  if (!slide && !swipe.plain) return;
  swipeEnded = performance.now(); // the press was a swipe, not a tap on whatever it started on
  try {
    board.el.releasePointerCapture(event.pointerId);
  } catch {}
  const lifted = event.type === "pointerup";
  if (swipe.plain) {
    if (lifted && Math.abs(swipe.dx) > 24) cycleOpponent(swipe.dx < 0 ? 1 : -1);
    return;
  }
  if (board.slide !== slide) return;
  // it goes over when carried far enough across, or flicked that way (px per
  // ms; a finger that stopped before lifting has no flick left)
  const flick = performance.now() - swipe.time < 120 ? swipe.velocity * -slide.direction : 0;
  const far = Math.abs(slide.x) > slide.width * 0.3;
  const commit = lifted && (flick > 0.35 || (far && flick > -0.2));
  settleSlide(slide, commit);
  if (commit) spinCycle(slide.direction);
}
document.addEventListener("pointerup", endSwipe);
document.addEventListener("pointercancel", endSwipe);
document.addEventListener(
  "click",
  (event) => {
    if (performance.now() - swipeEnded < 200) {
      // the click that ends a swipe opens nothing
      swipeEnded = -Infinity;
      event.stopPropagation();
      event.preventDefault();
    } else if (event.target.closest?.("[data-cycle-next]")) {
      if (state?.spectator) {
        watchNextSeat();
        spinCycle(1);
      } else cycleOpponent(1);
    }
    else {
      const tip = event.target.closest?.(".callout[data-goto]");
      if (tip) goToOpponent(Number(tip.dataset.goto));
    }
  },
  true,
);
/* ---------- trackpad: a sideways scroll turns the table too ---------- */
// The opponent's side follows the scroll like a finger dragging it, and goes
// over once it is carried far enough. One continuous scroll turns the table
// once and no more: whatever is left of it (the rest of the swipe, then the
// momentum a trackpad keeps sending for a second or more) is ignored, and the
// next turn of the table waits for a scroll that starts after this one stops.
const WHEEL_QUIET = 120; // ms without a scroll event: the scroll is over
const wheelSwipe = { slide: null, x: 0, y: 0, spent: false, stamp: -Infinity, timer: 0 };
function onBoardWheel(event) {
  // pinch-zooming, and the panels over the table that scroll, are left alone
  if (event.ctrlKey || !canCycle() || event.target.closest?.(".summary, .modal-shade, .emote-pop")) return;
  // Every event of a scroll is claimed, from the very first (often a nudge of
  // nothing, or slightly up or down): one that is let go hands the whole swipe
  // to the browser, which keeps it for its own back and forward gesture.
  event.preventDefault();
  // The gap is read off the events' own times, so a busy moment that delivers
  // them late can't split one scroll in two.
  if (event.timeStamp - wheelSwipe.stamp > WHEEL_QUIET) endWheel();
  wheelSwipe.stamp = event.timeStamp;
  clearTimeout(wheelSwipe.timer);
  wheelSwipe.timer = setTimeout(endWheel, WHEEL_QUIET);
  if (wheelSwipe.spent || tableSwipe?.slide) return;
  const unit = event.deltaMode === 1 ? 16 : 1;
  wheelSwipe.x -= event.deltaX * unit; // scrolling right moves what is under the pointer to the left
  wheelSwipe.y += Math.abs(event.deltaY) * unit;
  if (wheelSwipe.slide && board.slide !== wheelSwipe.slide) wheelSwipe.slide = null; // something else moved the table on
  let slide = wheelSwipe.slide;
  // a scroll that has barely begun, or is mostly up and down, moves nothing yet
  if (!slide && (Math.abs(wheelSwipe.x) < 6 || Math.abs(wheelSwipe.x) <= wheelSwipe.y)) return;
  const direction = wheelSwipe.x < 0 ? 1 : -1;
  if (!slide || slide.direction !== direction) {
    if (slide) endSlide(slide);
    slide = wheelSwipe.slide = beginSlide(direction);
    if (!slide) {
      // reduced motion: nothing follows the scroll, a firm one just changes opponent
      if (Math.abs(wheelSwipe.x) > 60) {
        wheelSwipe.spent = true;
        cycleOpponent(direction);
      }
      return;
    }
  }
  setSlide(slide, wheelSwipe.x);
  if (Math.abs(slide.x) < slide.width * 0.35) return;
  Object.assign(wheelSwipe, { slide: null, spent: true });
  settleSlide(slide, true);
  spinCycle(direction);
}
/** The scroll has stopped: one that was only part-way over either counts, or goes back. */
function endWheel() {
  clearTimeout(wheelSwipe.timer);
  const slide = wheelSwipe.slide;
  Object.assign(wheelSwipe, { slide: null, x: 0, y: 0, spent: false });
  if (!slide || board.slide !== slide) return;
  const commit = Math.abs(slide.x) > slide.width * 0.15;
  settleSlide(slide, commit);
  if (commit) spinCycle(slide.direction);
}
window.addEventListener("resize", placeCallout);

/* ---------- rules sheet ---------- */
function variantsHtml(key) {
  let variants = RULE_VARIANTS[key];
  // (J-J or Q-Q alone, at a Rule Draft table: that pair's sticker only)
  const only = key === "royal_pairs" && typeof state === "object" && state?.rules?.royal_only;
  if (variants && only) variants = variants.filter((_, i) => i === (only === "J" ? 0 : 1));
  return variants
    ? `<div class="rule-variants">${variants.map(([glyph, label]) => `<span>${icon(glyph, 22, { idle: false })}${e(label)}</span>`).join("")}</div>`
    : "";
}
/** The add-on rules chosen for rule puzzles (see puzzleRulesHtml). */
const puzzleAddons = () => String(prefs.puzzleAddons || "").split(",").filter(Boolean);
/**
 * A rule puzzle's rules tag: under the rule in play, the rules your puzzles may be about.
 * The House rules always (a padlock where the checkbox would be); the others, the add-ons, as
 * you choose, each with a checkbox (from the next puzzle on: see startRulePuzzle). Not in a
 * Puzzle Rush, whose puzzles are everyone's, about the House rules alone.
 */
function puzzleRulesHtml() {
  const puzzle = state.puzzle;
  if (puzzle?.kind !== "move" || puzzle.race || state.spectator || !puzzle.house) return "";
  const chosen = new Set(puzzleAddons());
  const card = (key, locked) => {
    const rule = catalog.find((item) => item.key === key);
    return rule ? ruleHelpCard(rule, { on: locked || chosen.has(key), editable: !locked, locked, toggle: "puzzle", flip: `puzzle:${key}` }) : "";
  };
  return `<h3>Puzzle rules</h3>
    <p class="hint dark">The rules your puzzles can be about, from the next puzzle on. House rules are always in.</p>
    <h4 class="rule-section">Add-ons</h4><div>${(puzzle.addons || []).map((key) => card(key, false)).join("")}</div>
    <h4 class="rule-section">House rules</h4><div>${puzzle.house.map((key) => card(key, true)).join("")}</div>`;
}
/** Solo, before the game: every rule, with a checkbox each, in play first. */
function ruleSections(ordered, player) {
  const section = (title, rules, empty) =>
    `<h4 class="rule-section" data-flip="section:${title}">${title}</h4><div>${rules.map((rule) => ruleHelpCard(rule, { player, on: !!state.rules[rule.key], editable: true })).join("") || `<p class="hint dark">${empty}</p>`}</div>`;
  return (
    section("In-Play", ordered.filter((rule) => state.rules[rule.key]), "Base scoring only — no optional rules.") +
    section("Not In-Play", ordered.filter((rule) => !state.rules[rule.key]), "Every rule is in play.")
  );
}
function rulesSheet(player) {
  const g = state.game;
  const color = colorFor(player);
  const active = activeRules(player);
  const effects = g.effects[player] || [];
  const visible = faceValue(player),
    total = g.effect_totals[player];
  // (a hand under the fog, Fog of War: the rules being played, and nothing of what it makes of them)
  const hidden = total == null;
  const enabled = catalog.filter((rule) => state.rules[rule.key]);
  const editable = g.legal.set_rules;
  // your rules one swap away from coming into play follow the ones in play
  const near = player === state.viewer ? g.near_rules || [] : [];
  const rank = (key) => (active.includes(key) ? 2 : near.includes(key) ? 1 : 0);
  const ordered = [...(editable ? catalog : enabled)].sort((a,b) =>
    rank(b.key) - rank(a.key) ||
    Number(!!matchOptions.house_rules[b.key]) - Number(!!matchOptions.house_rules[a.key]));
  const others = state.names.map((_, p) => p).filter((p) => p !== player);
  return `<section class="sheet rules-sheet ${color}" role="dialog" aria-modal="true" aria-label="Rules in play">
    <div class="sheet-head"><h2>${nameMark(state.player_ids?.[player], isYou(player))}${e(state.names[player])}<small class="sheet-sub">${hidden ? "Hidden by the fog" : `${(g.modifier_counts || state.modifier_counts || [])[player] ?? 0} rules in play`}${state.house_rules ? " · House rules" : ""}</small></h2><button type="button" class="close-btn" data-sheet-close>${icon("xmark.circle.fill", 44)}<span>${padTag("b")}Close</span></button></div>
    ${hidden ? "" : `<div class="tally">
      <div><span>Face-up cards</span><b>${visible} pts</b></div>
      ${effects.map((effect) => `<div class="effect"><span class="effect-ico">${groupStickers(effectStickers(effect)).map((sticker) => ruleStickerHtml(sticker, 24)).join("")}</span>${effectParts(effect)}</div>`).join("") || "<div><span>No rules are affecting this hand yet</span></div>"}
      <div class="total"><span>${g.phase === "over" ? "Final score" : "Active score"}</span><b>${total} pts</b></div>
    </div>`}
    ${state.names.length > 2 ? `<div class="meta" style="margin-top:1rem">${others.map((p) => `<button type="button" class="btn small ${colorFor(p)}" data-sheet-player="${p}">${e(state.names[p])}</button>`).join("")}</div>` : ""}
    ${editable ? `<p class="hint dark" style="margin-top:.8rem">You can change rules until you flip your first card.</p>` : ""}
    ${editable ? ruleSections(ordered, player) : `<div>${ordered.map((rule) => ruleHelpCard(rule, {player, on:!!state.rules[rule.key]})).join("") || "<p>Base scoring only — no optional rules.</p>"}</div>`}
    ${player === state.viewer ? puzzleRulesHtml() : ""}
    ${state.puzzle ? "" : `<h3>Match</h3>
    <div class="tally">
      <div><span>Game ${state.round} · ${e(matchLength(state))}</span></div>
      ${state.names.map((name, p) => `<div><span>${e(name)}</span><b>${state.series_mode === "points" ? state.points[p] + " pts" : state.wins[p] + (state.wins[p] === 1 ? " win" : " wins")}</b></div>`).join("")}
      ${state.history.map((game) => `<div><span>Game ${game.round}: ${game.winner === null ? "draw" : e(state.names[game.winner])}</span><b>${game.scores.join(" · ")}</b></div>`).join("")}
    </div>`}
    ${state.names.length > 2 ? `<h3>Turn order · ${g.deck_count} decks</h3><p>${g.turn_order.map((p) => (p === g.current ? `<u>${e(state.names[p])}</u>` : e(state.names[p]))).join(" → ")}</p>` : ""}
    <p class="hint dark" style="margin-top:1.2rem">${e(g.last_move)}<br>Face-down cards are not counted until the game ends.</p>
  </section>`;
}

/*
 * A player's first Daily Puzzle: a tooltip beside the table menu's gear, pointing at it,
 * asking them to read how puzzles are played (the menu's "How to play the daily puzzle"). A tap
 * on it opens that straight away. Once they have read it, or finished a puzzle, it is
 * not shown again (on this device).
 */
const puzzleHelpKey = () => (state?.puzzle?.kind === "move" ? "golf-rule-puzzle-help-seen" : "golf-puzzle-help-seen");
const puzzleHelpSeen = () => {
  try {
    return !!localStorage.getItem(puzzleHelpKey());
  } catch {
    return true;
  }
};
function markPuzzleHelpSeen() {
  try {
    localStorage.setItem(puzzleHelpKey(), "1");
  } catch {}
  renderPuzzleTip();
}
function renderPuzzleTip() {
  let tip = document.getElementById("puzzle-tip");
  const over = state?.game?.phase === "over" || state?.status !== "playing";
  if (state?.puzzle && over && !state.spectator) {
    try {
      localStorage.setItem(puzzleHelpKey(), "1");
    } catch {}
  }
  // (not in a Puzzle Rush: there is no time to read it)
  const show = page === "room" && state?.puzzle && !state.puzzle.race && !state.spectator && !over && !prefs.hideTips && !puzzleHelpSeen() && sheetRoot.hidden;
  const gear = show ? board.el?.querySelector("[data-game-menu]") : null;
  if (!gear) {
    if (tip) tip.hidden = true;
    return;
  }
  if (!tip) {
    tip = document.createElement("button");
    tip.type = "button";
    tip.id = "puzzle-tip";
    tip.className = "callout c-p1 puzzle-tip";
    tip.dataset.puzzleHelp = "";
    tip.textContent = "New to puzzles? Tap here to read how to play";
    document.body.append(tip);
  }
  const r = gear.getBoundingClientRect();
  tip.style.left = `${Math.round(r.right + 12)}px`;
  tip.style.top = `${Math.round(r.top + r.height / 2)}px`;
  tip.hidden = false;
}
window.addEventListener?.("resize", () => renderPuzzleTip());

/* ---------- the Tutorial's coach ----------
   The Tutorial is a plain game against Golfbot (see /api/tutorial) with a coach over the
   table. Each step dims everything but the part of the table it is about, says its piece
   in a bubble, and goes on at a tap ("tap" steps), once the player has done what it asked
   ("do" steps), or once Golfbot has had its turn ("wait" steps: its hand and the piles stay
   lit, so the turn can be watched). The usual prompt keeps out of the way while the coach
   talks. Once the last step is tapped away the Tutorial is done (see tutorReached) and the
   game goes on as any game against Golfbot (the table's deal is the server's, the same
   every time). */
const tutor = { key: "", step: 0, turns: null, spot: null, scene: "", shownAt: 0, top: null, track: 0, steps: [], base: false, going: false, cache: null };
const CARD_POINTS = { A: 1, 2: -2, J: 10, Q: 10, K: 0 };
const cardPoints = (card) => (card.label in CARD_POINTS ? CARD_POINTS[card.label] : Number(card.label));
const RANK_WORD = { A: "an Ace", J: "a Jack", Q: "a Queen", K: "a King", 8: "an 8" };
const rankWord = (card) => RANK_WORD[card.label] || `a ${card.label}`;
const rankName = (card) => rankWord(card).replace(/^an? /, ""); // (the King, the 8)
const pointsWord = (points) => `${points} point${Math.abs(points) === 1 ? "" : "s"}`;
/** The pair the top discard would make in your hand: a face-up card of its rank whose column partner is still face down, as {up, hidden}; or null. */
function tutorPair(g, me = state.viewer) {
  const hand = g.players[me], discard = g.discard;
  if (!discard) return null;
  for (let i = 0; i < 6; i++) {
    const partner = i < 3 ? i + 3 : i - 3;
    if (hand[i].visible && hand[i].card?.label === discard.label && !hand[partner].visible) return { up: i, hidden: partner };
  }
  return null;
}
// a "do" step is done once the turn it asked for has been played: the turn count moved on, or the decision is no longer yours
/** The card flipped while holding a draw (the one card the draw may now swap with), if any. */
const tutorFlipped = (g) => {
  if (g.phase !== "drawn_revealed") return null;
  const index = g.legal?.swap?.[0];
  const card = g.players[state.viewer]?.[index]?.card;
  return card ? { index, card } : null;
};
const tutorTurnPassed = (g) => tutor.turns != null && (g.turns !== tutor.turns || g.decision_player !== state.viewer);
const tutorMyTurn = (g) => g.decision_player === state.viewer && g.phase === "choose";
const confirmNote = () => (prefs.confirm ? " Then tap Confirm." : "");
const tutorEl = (selector) => board.el?.querySelector(selector) || null;
const tutorHand = () => tutorEl('[data-hand="me"]');
const tutorDrawPile = () => slotFor(["draw", null]);
const tutorDiscardPile = () => slotFor(["discard", null]);
/** Where Golfbot's turn is played: its hand and the two piles (lit while it plays, so the turn can be watched). */
const tutorBotTurn = () => [tutorEl('[data-hand="opp"]'), tutorDrawPile(), tutorDiscardPile()];
/** A card of a column of yours whose two cards are up and match (they cancel out), or null. */
function tutorCancelled(g, me = state.viewer) {
  const hand = g.players[me];
  for (let i = 0; i < 3; i++)
    if (hand[i].visible && hand[i + 3].visible && hand[i].card && hand[i].card.label === hand[i + 3].card?.label) return hand[i].card;
  return null;
}
/** The action buttons on show: those beside the piles, and the bar's on a wide screen (the ones with nothing to do are hidden, and left out). */
const tutorActionButtons = () => [...(board.el?.querySelectorAll("[data-side-actions] .act:not([hidden]), [data-actionbar] .act:not([disabled])") || [])];
/** Ask the Tutorial's Golfbot to wait (or to go on): see the server's tutorial-hold. */
function tutorHold(hold) {
  if (!state?.tutorial || !state.id) return;
  api(`/api/lobbies/${state.id}/tutorial-hold`, "POST", { hold }).catch(() => {});
}
/* The lessons, in order. A step with no kind is read and tapped away; a "do" step waits for
   a move on the table (in one of its `phases`); a "wait" step for Golfbot's turn to pass.
   `must`: the one move a "do" step will take (any other is turned away: see tutorRefuses).
   `enter` runs as a step comes up, `after` as a read one is tapped away.
   (Each says one thing, in as few words as say it the way a person would.) */
const TUTOR_STEPS = [
  { title: "Welcome to Golf!", text: () => "In Golf, the lowest score wins. You and Golfbot each start with six cards, face down." },
  { title: "What the cards are worth", values: true, text: () => "Two of the same card in a column cancel out to 0." },
  { kind: "do", phases: ["setup"], spot: () => [tutorHand()], text: () => "To start, double-tap any two of your cards to flip them over.", done: (g) => g.phase !== "setup" },
  { spot: () => [tutorEl('[data-score-for="me"]'), tutorEl('[data-hand="opp"]')], text: () => "Golfbot flipped two of its cards too. This tag shows whose turn it is, and you're up first." },
  { spot: () => [tutorDrawPile()], text: () => "On your turn you take one card. You can draw from the go-fish pile, which is face down…" },
  { spot: () => [tutorDiscardPile()], text: (g) => `…or take the top of the discard pile, which is face up. Right now that's ${rankWord(g.discard)}.` },
  {
    // the pair: the one move this step takes (with a pair there to make, as the Tutorial's deal
    // sees there is). Golfbot is asked to wait from here, so that what the coach says of the
    // move can be read before it plays.
    kind: "do", phases: ["choose"],
    enter: () => tutorHold(true),
    spot: (g) => {
      const pair = tutorPair(g);
      return [tutorDiscardPile(), ...(pair ? [slotFor([state.viewer, pair.up]), slotFor([state.viewer, pair.hidden])] : [tutorHand()])];
    },
    text: (g) => {
      const pair = tutorPair(g), card = g.discard;
      return pair
        ? `The discard is ${rankWord(card)}, and you already have ${rankWord(card)}. Pair them up: drag the discard onto the face-down card ${pair.hidden < 3 ? "above" : "below"} your ${card.label}. (You can also tap the discard, then that card.)${confirmNote()}`
        : `The discard is ${rankWord(card)}, worth ${pointsWord(cardPoints(card))}. Take it: drag it onto any of your face-down cards. (You can also tap the discard, then the card.)${confirmNote()}`;
    },
    must: (g, action, extra) => {
      const pair = tutorPair(g);
      return !pair || (action === "swap" && !g.held && extra?.index === pair.hidden);
    },
    // (the same move, for what the coach says of one waiting on Confirm)
    right: (g, staged) => staged.action === "swap" && !g.held && (!tutorPair(g) || staged.extra?.index === tutorPair(g).hidden),
    done: tutorTurnPassed,
  },
  {
    // (said of whatever was played, and read before anything else happens: Golfbot, held since
    // the step before, is let go once this is tapped away)
    spot: () => [tutorHand()],
    text: (g) => {
      const pair = g && tutorCancelled(g);
      return pair ? `Nice! Your two ${rankName(pair)}s cancel out, so that column is worth 0.` : "That's your turn done.";
    },
    after: () => tutorHold(false),
  },
  { kind: "wait", spot: tutorBotTurn, text: () => "Now it's Golfbot's turn.", done: tutorMyTurn },
  { kind: "do", phases: ["choose"], spot: () => [tutorDrawPile()], text: () => "You're up again. This time, draw a card: double-tap the go-fish pile.", done: (g) => g.phase !== "choose" || tutorTurnPassed(g) },
  {
    // (holding the draw, a face-down card may be flipped first: then it is one or the other)
    kind: "do", phases: ["drawn", "drawn_revealed"],
    spot: (g) => [slotFor(["held", null]), tutorFlipped(g) ? slotFor([state.viewer, tutorFlipped(g).index]) : tutorHand(), tutorDiscardPile()],
    text: (g) => {
      const flipped = tutorFlipped(g);
      if (flipped) return `You flipped ${rankWord(flipped.card)}, worth ${pointsWord(cardPoints(flipped.card))}. Drag the ${rankName(g.held)} onto it to replace it, or onto the discard pile to keep the ${rankName(flipped.card)}.${confirmNote()}`;
      return `You drew ${rankWord(g.held)}, worth ${pointsWord(cardPoints(g.held))}. Drag it onto one of your cards to keep it, or onto the discard pile if you don't want it. You can also flip a face-down card first.${confirmNote()}`;
    },
    done: tutorTurnPassed,
  },
  { kind: "wait", spot: tutorBotTurn, text: () => "Golfbot's turn.", done: tutorMyTurn },
  {
    // (flipped, the turn's choices are Swap, Draw and End turn: the buttons for them are singled out)
    kind: "do", phases: ["choose", "revealed"],
    spot: (g) => (g.phase === "revealed" ? [...tutorActionButtons(), g.legal?.swap?.length === 1 ? slotFor([state.viewer, g.legal.swap[0]]) : null, tutorDrawPile(), tutorDiscardPile()] : [tutorHand()]),
    text: (g) => (g.phase === "revealed" ? "Now pick one: swap it with the discard, draw from the go-fish pile, or end your turn. Use the buttons, or just drag the cards." : "There's one more thing you can do: instead of taking a card, double-tap one of your face-down cards to flip it."),
    done: tutorTurnPassed,
  },
  // (Golfbot's turn is watched, not talked over: the last word waits for yours)
  { kind: "wait", spot: tutorBotTurn, text: () => "Golfbot's turn.", done: tutorMyTurn },
  { title: "That's the game", last: true, text: () => "The game ends once someone has all six cards face up. Everyone else gets one more turn, then every card is revealed and the lowest score wins. Finish this one. Good luck!" },
];
/* ---------- the house rules, after the Tutorial's game ----------
   Once the Tutorial's game is over, before its results, the coach offers the house rules: a
   lesson for each (the server's TUTORIAL_LESSONS), at a table dealt so that its rule is one
   move away. Each shows the cards it is about, has you make the move that brings the rule
   into play (no other is let through), and says what that did. Taking them up is encouraged,
   never needed: Quit leaves the table, as the results' own Quit would; "Skip the house rules"
   at any lesson brings up the game's results as they would have come; so does the last lesson. */
const OFFER_STEPS = [
  {
    kind: "choice",
    title: "Learn the house rules?",
    text: () => `Most games are played with house rules: extra ways to score, swap and steal. Learn all ${houseRuleCount()} with one quick move each.`,
    buttons: [["learn", "c-p1", "Learn 'em!", "list.bullet.clipboard.fill"]],
    // (the way past them: Quit, as the results have it, a sticker over its word beside the way in)
    quit: true,
  },
];
/** How many House rules there are (the lessons teach those alone: see the server's TUTORIAL_LESSONS). */
const houseRuleCount = () => Object.values((typeof matchOptions === "object" && matchOptions?.house_rules) || {}).filter(Boolean).length || 9;
const lessonCard = (index) => slotFor([state.viewer, index]);
const lessonCards = (indexes) => indexes.map(lessonCard);
const lessonOpp = (index) => slotFor([1 - state.viewer, index]);
const myScoreTag = () => tutorEl('[data-score-for="me"]');
const botScoreTag = () => tutorEl('[data-score-for="opp"]');
const botHand = () => tutorEl('[data-hand="opp"]');
/* What the coach says of each rule: what it is (`intro`, over the cards the lesson is
   about), the move (`move`, over the discard and where it goes), any more it takes (`then`:
   steps as TUTOR_STEPS has them), and what it did (`result`, over `resultSpot`). */
const LESSONS = {
  royal_pairs: {
    title: "J-J / Q-Q bonus swap",
    intro: "Make a face-up pair of Jacks or Queens in a column, and you earn a bonus swap: any two cards on the table trade places.",
    move: "The discard is a Jack, like the one in your top row. Drag it onto the card below your Jack to make the pair.",
    then: [
      {
        kind: "do",
        phases: ["bonus"],
        // (Golfbot's King first: the bubble goes under it, clear of your pair of Jacks and the 7)
        spot: () => [lessonOpp(0), lessonCard(4), ...lessonCards([0, 3]), ...tutorActionButtons()],
        text: () => "Your Jacks earned a bonus swap! Tap any two cards on the table, yours or Golfbot's, to swap them. Try your 7 and Golfbot's King.",
        done: (g) => g.phase !== "bonus",
      },
    ],
    result: () => "Each Jack or Queen earns a swap once a game, and a pair of Queens works the same way.",
    resultSpot: () => [tutorHand(), botHand()],
  },
  angel_numbers: {
    title: "Angel numbers",
    intro: "A face-up row of three 6s, 7s, 8s or 9s earns its number for the rest of the game. You have two 6s in your top row.",
    move: "Drag the 6 from the discard onto the face-down card in your top row.",
    result: () => "666! Golfbot's final score will be multiplied by 6. 888 multiplies it by 8, and 777 or 999 divide your own by 7 or 9.",
    resultSpot: () => [...lessonCards([0, 1, 2]), botScoreTag()],
  },
  king_queen: {
    title: "King-Queen column",
    intro: "A King and a Queen in one column score by color: 5 points if they match, 15 if they don't. (Otherwise they'd be 10.)",
    move: "The discard is the Queen of spades, black like your King. Drag it onto the card below your King.",
    result: () => "Two black cards: that column is worth 5. A red Queen would have made it 15.",
    resultSpot: () => [...lessonCards([0, 3]), myScoreTag()],
  },
  holdem: {
    title: "Hold 'em",
    intro: "Five of your cards that make a poker hand (a flush, a straight, a full house or four of a kind) take 5 points off your score. You have four hearts showing.",
    move: "Drag the 7 of hearts onto your face-down card below the 2.",
    result: () => "Five hearts make a flush: 5 points off. It counts once per hand.",
    resultSpot: () => [tutorHand(), myScoreTag()],
  },
  v10: {
    title: "V10 engine",
    intro: "A V is both top corners and the bottom middle (or the other way up). A 10, a Jack and a Queen on a V divide your final score by 5.",
    move: "Drag the Queen onto your face-down top-right card to finish the V.",
    result: () => "10, Jack and Queen on a V: your final score will be divided by 5, rounded up.",
    resultSpot: () => [...lessonCards([0, 4, 2]), myScoreTag()],
  },
  tricky_straights: {
    title: "Tricky straights",
    intro: "Three ranks in order across a row move the last card's points. Going up, they're added to Golfbot's score. Going down, they come off yours.",
    move: "Drag the 5 onto your face-down top-right card to make 3-4-5.",
    result: () => "3-4-5 goes up, so the 5's points are added to Golfbot's score. 5-4-3 would have taken 3 off yours.",
    resultSpot: () => [...lessonCards([0, 1, 2]), botScoreTag()],
  },
  ripped_five: {
    title: "Ripped 5",
    intro: "The 5 of diamonds cancels out itself and a 5 in your other row, in any column.",
    move: "Drag the 5 of diamonds onto your face-down top-left card. Your 5 of clubs is in the row below.",
    result: () => "Both 5s are worth 0 now, though they're not in the same column.",
    resultSpot: () => [...lessonCards([0, 4]), myScoreTag()],
  },
  roman_fives: {
    title: "V2",
    intro: "A V whose cards add up to exactly 10 halves your final score. Your 8 and 4 are on a V already.",
    move: "Drag the 2 onto your face-down top-right card: 8 + 4 − 2 makes 10.",
    result: () => "That V adds up to 10, so your final score will be halved. Both Vs at 10 divide it by 4.",
    resultSpot: () => [...lessonCards([0, 4, 2]), myScoreTag()],
  },
  beggars: {
    title: "Beggars Will be Choosers",
    intro: "Before a card is flipped, whoever shows the highest card has to guess its rank. Your Queen is the highest card showing.",
    then: [
      // (Golfbot, held since the lesson was dealt, is let go once this is tapped away)
      { spot: () => [lessonOpp(2)], text: () => "It's Golfbot's turn, and it's about to flip this card. We peeked: it's a King.", after: () => tutorHold(false) },
      { kind: "wait", spot: () => [botHand()], text: () => "Golfbot's turn.", done: (g) => g.decision_player === state.viewer },
      { kind: "do", phases: ["guess"], modal: true, done: (g) => g.phase !== "guess" },
      {
        kind: "do",
        phases: ["guess_trade"],
        spot: () => [lessonCard(0), lessonOpp(3), ...tutorActionButtons()],
        text: () => "Right! Now your highest card trades places with Golfbot's lowest: tap your Queen and Golfbot's 2.",
        done: (g) => g.phase !== "guess_trade",
      },
      { kind: "wait", spot: tutorBotTurn, text: () => "Golfbot's turn goes on.", done: tutorMyTurn },
    ],
    result: (g) =>
      g.last_guess?.correct
        ? "Your Queen went to Golfbot, and its 2 came to you. A wrong guess just lets the card flip."
        : `Not this time: it was a King. A right guess trades your highest card for Golfbot's lowest.`,
    resultSpot: () => [tutorHand(), botHand()],
  },
  four_kind: {
    title: "Fantastic 4",
    intro: "Get four of a kind face up, and you can move them into two columns, where they cancel out. You have three 9s showing.",
    move: "Drag the 9 onto your face-down top-right card.",
    then: [{ kind: "do", phases: ["arrange"], modal: true, done: (g) => g.phase !== "arrange" }],
    result: (g) =>
      [0, 1, 2].filter((i) => g.players[state.viewer][i].card?.label === "9" && g.players[state.viewer][i + 3].card?.label === "9").length === 2
        ? "Your four 9s fill two columns now, so they're all worth 0."
        : "You kept your layout. In two columns, all four 9s would have been worth 0.",
    resultSpot: () => [tutorHand(), myScoreTag()],
  },
  poisoned_card: {
    title: "Poisoned card",
    intro: "The first player to get all six cards face up takes 1 extra point. You have one card left face down.",
    move: "Drag the 2 onto your last face-down card.",
    result: () => "All six are up, so you took the poisoned point: +1. Going out first still ends the game, so it's often worth it.",
    resultSpot: () => [tutorHand(), myScoreTag()],
  },
  suited_rows: {
    title: "Suited rows",
    intro: "A row of one suit moves its middle card's points. Hearts or diamonds: added to Golfbot's score. Clubs or spades: taken off yours.",
    move: "Drag the 8 of hearts into the middle of your top row.",
    result: () => "A row of hearts: its middle 8 is added to Golfbot's score. A row of spades would have taken 8 off yours.",
    resultSpot: () => [...lessonCards([0, 1, 2]), botScoreTag()],
  },
  all_in_color: {
    title: "All in red/black",
    intro: "End the game with all six cards one color. All black halves your final score; all red doubles Golfbot's. Five of yours are black.",
    move: "Drag the 3 of spades onto your last face-down card.",
    result: () => "All six black: your final score will be halved.",
    resultSpot: () => [tutorHand(), myScoreTag()],
  },
};
/** A house-rule lesson's steps (see LESSONS): the rule, the move, what more it takes, and what it did. */
function lessonSteps(lesson) {
  const coach = LESSONS[lesson.rule];
  if (!coach) return [];
  const label = `House Rule ${lesson.index + 1} of ${lesson.count}`;
  const last = lesson.index + 1 >= lesson.count;
  const intro = {
    label,
    title: coach.title,
    text: () => coach.intro,
    spot: () => [...lessonCards(lesson.setup), ...(lesson.move == null ? [] : [tutorDiscardPile()])],
    door: true,
  };
  const move =
    lesson.move == null
      ? []
      : [
          {
            kind: "do",
            phases: ["choose"],
            label,
            door: true,
            spot: () => [tutorDiscardPile(), lessonCard(lesson.move)],
            text: () => `${coach.move}${confirmNote()}`,
            must: (g, action, extra) => action === "swap" && !g.held && extra?.index === lesson.move,
            right: (g, staged) => staged.action === "swap" && !g.held && staged.extra?.index === lesson.move,
            done: (g) => g.phase !== "choose" || tutorTurnPassed(g),
          },
        ];
  const result = {
    label,
    text: coach.result,
    spot: coach.resultSpot,
    door: true,
    foot: last ? "That's every house rule! Tap anywhere for your results" : "Tap anywhere for the next rule",
    next: true,
    after: () => lessonGo(last ? null : lesson.index + 1),
  };
  return [intro, ...move, ...(coach.then || []).map((step) => ({ label, door: true, ...step })), result];
}
/**
 * What the coach is doing at this table: the Tutorial's lessons (`base`), its offer of the
 * house rules once the game is over (after the moment its results wait for), or a house-rule
 * lesson; with its key (a step reached is kept by it) and its steps. `on`: showing now.
 */
function tutorPlan() {
  const g = state?.game;
  if (!state?.tutorial || state.spectator || !g) return null;
  const lesson = state.tutorial_lesson;
  if (lesson) {
    const key = `${state.id}|lesson:${lesson.index}`;
    if (tutor.cache?.key !== key) tutor.cache = { key, steps: lessonSteps(lesson) };
    return { key, steps: tutor.cache.steps, on: state.status === "playing" };
  }
  if (state.tutorial_offer) return { key: `${state.id}|offer`, steps: OFFER_STEPS, on: performance.now() >= (board.summaryHold?.until || 0) };
  return { key: state.id, steps: TUTOR_STEPS, base: true, on: state.status === "playing" && g.phase !== "over" };
}
/**
 * Into a house-rule lesson (`index`), or (null) out of them, to the game's results; with
 * `{pause: true}`, out to the results with the lesson kept to come back to, and with
 * `{resume: true}` back to it, as it was left.
 */
function lessonGo(index, more = {}) {
  if (!state?.tutorial || !state.id || tutor.going) return;
  tutor.going = true;
  api(`/api/lobbies/${state.id}/tutorial-lesson`, "POST", { lesson: index, ...more })
    .then((next) => typeof accept === "function" && accept(next))
    .catch((error) => typeof toast === "function" && toast(error.message))
    .finally(() => (tutor.going = false));
}
/**
 * Whether the Tutorial's lesson turns a move away: the step on show takes one move alone
 * (`must`), and this is not it. The coach then gives a shake, so it is seen to be the reason.
 * (`quiet`: asked for a card being let go, which says no for itself by going back.)
 */
/** Whether the Tutorial's lesson takes a move (any move, where the step on show asks for no one move). */
function tutorTakes(action, extra = {}) {
  const g = state?.game;
  const step = state?.tutorial && !state.spectator && tutor.key.split("|")[0] === state.id ? tutor.steps[tutor.step] : null;
  return !g || !step?.must || !step.phases.includes(g.phase) || !!step.must(g, action, extra);
}
function tutorRefuses(action, extra = {}, quiet = false) {
  if (tutorTakes(action, extra)) return false;
  haptic("lose");
  const bubble = board.el?.querySelector?.(".tutor-bubble");
  if (!quiet || bubble) bubble?.animate?.([{ translate: "0 0" }, { translate: "-0.7rem 0" }, { translate: "0.6rem 0" }, { translate: "-0.4rem 0" }, { translate: "0 0" }], { duration: 360, easing: "ease-out" });
  return true;
}
const tutorKind = (step) => step.kind || "tap";
/** Whether a step's doing is done (a "tap" step never is: it waits for the tap; nor a "choice", which waits for its answer). */
function tutorStepDone(step, g) {
  return tutorKind(step) !== "tap" && !!step.done?.(g);
}
/** How far through the Tutorial the coach is, in percent (100 once it has said its last). */
const tutorPercent = (step = tutor.step) => Math.min(100, Math.round((step / TUTOR_STEPS.length) * 100));
/**
 * The coach moved on to `step`: its place is kept for this tab (a reload picks the lesson up
 * where it was), and the furthest anyone has got here is kept with the settings (the home
 * screen's Tutorial button says how far, and goes once it is all done).
 */
function tutorReached(step) {
  Object.assign(tutor, { step, turns: null });
  try {
    sessionStorage.setItem("golf-tutor", JSON.stringify({ key: tutor.key, step }));
  } catch {}
  if (tutor.base && tutorPercent(step) > (prefs.tutorial || 0)) setPref("tutorial", tutorPercent(step));
}
/** The step this tab had reached at this table, before a reload (0 for a table not seen). */
function tutorResume(key) {
  try {
    const kept = JSON.parse(sessionStorage.getItem("golf-tutor") || "null");
    return kept?.key === key && kept.step > 0 && kept.step <= tutor.steps.length ? kept.step : 0;
  } catch {
    return 0;
  }
}
/**
 * The step the coach is on for this table, moving past any whose doing is already done; null
 * once the coach has said its last, or has no business here (not a tutorial, a
 * game over). Keeps its place from one update to the next, and starts over for a new deal.
 */
function tutorStep() {
  const g = state?.game;
  const mine = !!state?.tutorial && !state.spectator && !!g;
  // (a tutorial game played out is the Tutorial done, however its lessons went)
  if (mine && !state.tutorial_lesson && (g.phase === "over" || state.status !== "playing") && (prefs.tutorial || 0) < 100) setPref("tutorial", 100);
  const plan = mine ? tutorPlan() : null;
  const on = !!plan?.on;
  const fresh = on && plan.base && g.phase === "setup" && g.players[state.viewer].every((slot) => !slot.visible);
  const key = on ? plan.key : "";
  Object.assign(tutor, { steps: on ? plan.steps : [], base: !!plan?.base });
  if (tutor.key !== key) {
    // (a table come back to after a reload: on from where the coach was, unless it is a new deal)
    const kept = on ? tutorResume(key) : 0;
    Object.assign(tutor, { key, step: fresh && kept > 2 ? 0 : kept, turns: null });
  } else if (fresh && tutor.step > 2) tutorReached(0);
  if (!on) return null;
  let step = tutor.steps[tutor.step];
  while (step && tutorStepDone(step, g)) {
    tutorReached(tutor.step + 1);
    step = tutor.steps[tutor.step];
  }
  if (step && tutor.turns == null) tutor.turns = g.turns; // (where the step began: see tutorTurnPassed)
  return step || null;
}
/** A tap moves a "tap" step on (not one that came with the step itself: a double-tap would skip a lesson unread). */
const TUTOR_TAP_GUARD_MS = 350;
function onTutorTap(event) {
  const step = tutor.steps[tutor.step];
  if (!step || performance.now() - tutor.shownAt < TUTOR_TAP_GUARD_MS) return;
  // (a button in the bubble: the house rules taken up, or put off)
  // (the leave door on a lesson's card: out to the game's results, the lesson kept to come back to)
  const act = event?.target?.closest?.("[data-tutor-act]")?.dataset.tutorAct;
  if (act) return act === "pause" ? lessonGo(null, { pause: true }) : lessonGo(act === "learn" ? 0 : null);
  if (tutorKind(step) !== "tap") return;
  step.after?.();
  // (a lesson's last word goes on to the next lesson, which the table then deals: the coach
  // stays where it is until it has)
  if (step.next) return;
  tutorReached(tutor.step + 1);
  renderTutor();
}
/**
 * What each rank is worth, as cards like the table's with their points under them in
 * sticker numerals: the number cards stand as a 3 and a 10 with the rest left out between.
 * The cards are a rank alone, of no suit (a suit is worth nothing), so all on the plain face.
 */
const TUTOR_VALUES = [[["A"], "1"], [["2"], "−2"], [["3", "10"], "face value"], [["J"], "10"], [["Q"], "10"], [["K"], "0"]];
function tutorValuesHtml() {
  const face = (label) => {
    const corner = `<span class="corner"><b>${label}</b></span>`;
    return `<span class="example-card is-face" aria-hidden="true"><span class="card"><span class="card-flip"><span class="face front"><span class="marks edge">${corner}${corner}</span><span class="marks">${corner}${corner}</span><span class="rim"></span><span class="grain"></span></span><span class="face back"></span></span></span></span>`;
  };
  const name = (label) => ({ A: "Ace", J: "Jack", Q: "Queen", K: "King" })[label] || label;
  return `<div class="tutor-values">${TUTOR_VALUES.map(([cards, points]) => {
    const words = points === "face value";
    const label = `${cards.map(name).join(" to ")}: ${words ? "their number" : points}`;
    const worth = `<span class="tv-pts${words ? " words" : ""}">${points.split(" ").map((word) => stickerText(word, { idle: false })).join("")}</span>`;
    return `<span class="tv${cards.length > 1 ? " span" : ""}" role="img" aria-label="${e(label)}"><span class="tv-cards">${cards.map(face).join(`<span class="tv-dots" aria-hidden="true">…</span>`)}</span>${worth}</span>`;
  }).join("")}</div>`;
}
/** What the coach says while a move waits on Confirm: that it is the lesson's move, when it is. */
function tutorStagedText(step, g) {
  const right = !step.right || step.right(g, board.staged);
  return `${right ? "That's the move. " : ""}Tap Confirm to play it, or anything else to take it back.`;
}
function renderTutor() {
  const layer = board.el?.querySelector("[data-tutor]");
  if (!layer) return;
  const step = tutorStep();
  const g = state?.game, kind = step && tutorKind(step);
  // a "do" step the player has strayed from (flipped a card instead of swapping, say): the coach
  // steps aside, and the table's own small prompt says what can be done, until the turn is played
  const strayed = kind === "do" && !!step.phases && !step.phases.includes(g.phase);
  // (a choice the table asks for in a dialog of its own, as a Beggars guess: the coach steps aside)
  const showing = !!step && !strayed && !step.modal;
  layer.hidden = !showing;
  board.el.classList.toggle("tutoring", showing);
  if (!showing) {
    tutor.scene = "";
    cancelAnimationFrame(tutor.track);
    return;
  }
  // a move staged, waiting on Confirm: the coach points at that
  const staged = kind === "do" && !!board.staged;
  const text = staged ? tutorStagedText(step, g) : step.text(g);
  const foot = step.foot ?? (kind === "do" || kind === "choice" ? "" : kind === "wait" ? "Golfbot is thinking…" : step.last ? "Tap anywhere to play on" : "Tap anywhere to continue");
  layer.classList.toggle("pass", kind === "do" || kind === "wait"); // (the table takes the taps while there is something to do on it)
  const quit = step.quit ? `<button type="button" class="close-btn c-fw" data-leave>${icon("rectangle.portrait.and.arrow.right", 30)}<span>Quit</span></button>` : "";
  const buttons = step.buttons
    ? `<div class="tutor-actions${quit ? " summary-actions closed-actions" : ""}">${quit}${step.buttons.map(([act, color, label, symbol]) => `<button type="button" class="btn ${color}${quit ? " summary-main" : ""}" data-tutor-act="${act}">${symbol ? tilted(symbol, 28) : ""}<span>${e(label)}</span></button>`).join("")}</div>`
    : "";
  // (a lesson's card: a close mark on its top right corner, as the label is on its top left)
  const door = step.door ? `<button type="button" class="tutor-door" data-tutor-act="pause" aria-label="Leave the house rules for now">${icon("xmark.circle.fill", 30, { key: "tutor-door" })}</button>` : "";
  const html = `${step.label ? `<span class="tutor-label">${e(step.label)}</span>` : ""}${door}${step.title ? `<h3>${e(step.title)}</h3>` : ""}${step.values ? tutorValuesHtml() : ""}<p>${e(text || "")}</p>${buttons}${foot ? `<small>${foot}</small>` : ""}`;
  // what the card says, which is what makes it the same card or a new one (not its html: an
  // icon's idle drift is timed from when it is drawn, so the same card is never the same html)
  const said = JSON.stringify([step.label, step.title, text, foot, step.buttons, !!step.door, !!step.quit, !!step.values]);
  patch("tutor", layer.querySelector(".tutor-bubble"), `${tutor.step}|${said}`, html);
  // (looked up afresh each time the coach is placed: buttons come and go, and cards are on the move)
  tutor.spot = staged ? () => [tutorEl("[data-confirm]")] : () => step.spot?.(state.game) || [];
  // what the coach says is the scene: a new one is put in its place at once, and the same
  // one said again keeps the place it has
  const scene = `${tutor.key}|${tutor.step}|${said}`;
  const fresh = scene !== tutor.scene;
  tutor.scene = scene;
  if (fresh) tutor.shownAt = performance.now();
  // (a step come up, or said afresh: what it sets going is set going; asking twice does no harm)
  if (fresh) step.enter?.();
  placeTutor(fresh ? "fresh" : "follow");
  trackTutor();
}
/**
 * The table moves under the coach (cards are dealt, flown, lifted and dragged; buttons pop
 * in): for a moment after each update, and for as long as a card is in the hand, the holes
 * and the line are kept on what they point at, frame by frame.
 */
const TUTOR_TRACK_MS = 900,
  TUTOR_SETTLE_MS = 700;
function trackTutor() {
  cancelAnimationFrame(tutor.track);
  const until = performance.now() + TUTOR_TRACK_MS;
  const tick = () => {
    const held = !!(board.drag || board.carry);
    // (the bubble may still find its place while the table settles; after that, and while a card is carried, it stays put)
    placeTutor(!held && performance.now() - tutor.shownAt < TUTOR_SETTLE_MS ? "settle" : "follow");
    if (held || performance.now() < until) tutor.track = requestAnimationFrame(tick);
  };
  tutor.track = requestAnimationFrame(tick);
}
/**
 * Where the bubble goes: clear of everything it points at, on the side of the first spot
 * the old rule would pick (under it when that is in the top half of the screen, above it
 * otherwise) when there is room there, on the other side when there is not; in the middle
 * when it points at nothing.
 */
function tutorBubbleTop(rects, height, H) {
  const edge = 12, gap = 34;
  if (!rects.length) return Math.max(edge, (H - height) / 2);
  // the room left between the spots, top to bottom
  const taken = rects.map((r) => [r.top, r.bottom]).sort((a, b) => a[0] - b[0]);
  const rooms = [];
  let from = edge;
  for (const [top, bottom] of taken) {
    if (top - gap - from >= height) rooms.push([from, top - gap]);
    from = Math.max(from, bottom + gap);
  }
  if (H - edge - from >= height) rooms.push([from, H - edge]);
  const first = rects[0], middle = (first.top + first.bottom) / 2;
  const under = middle < H / 2;
  // (in a room: against the side nearest the first spot)
  const place = ([start, end]) => (start >= first.bottom ? start : end <= first.top ? end - height : clamp(middle - height / 2, start, end - height));
  const side = (top) => (top >= first.bottom ? "under" : top + height <= first.top ? "over" : "on");
  const far = (top) => Math.abs(top + height / 2 - middle);
  const tops = rooms.map(place).sort((a, b) => (side(b) === (under ? "under" : "over")) - (side(a) === (under ? "under" : "over")) || far(a) - far(b));
  if (tops.length) return tops[0];
  // no room clear of them all: beside the lot of them, as far as the screen allows
  const box = { top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
  return under ? Math.max(edge, Math.min(box.bottom + gap, H - height - edge)) : Math.max(edge, box.top - gap - height);
}
/**
 * Cut the spots out of the shade, and put the bubble (and its line) beside them. "fresh": a
 * new scene, placed at once and faded in. "settle": the same scene while the table is still
 * settling, moved only if what it points at really has (a card lifting under a finger has
 * not). "place": put where it belongs with no fade (the window changed size). "follow":
 * the holes and the line only.
 */
function placeTutor(mode = "fresh") {
  const layer = board.el?.querySelector("[data-tutor]");
  if (!layer || layer.hidden) return;
  const W = innerWidth, H = innerHeight, pad = 10;
  const svg = layer.querySelector("svg");
  const size = `${W}x${H}`;
  if (svg.dataset.size !== size) {
    svg.dataset.size = size;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    for (const rect of svg.querySelectorAll("[data-mask-all], [data-shade]")) {
      rect.setAttribute("width", W);
      rect.setAttribute("height", H);
    }
  }
  // (a slot is cut out where its card is drawn: the card turns inside the slot, so a pile's lies on its side)
  const rectOf = (node) => (node.classList.contains("slot") && node.querySelector(".card")) || node;
  const rects = (tutor.spot?.() || [])
    .filter((node) => node?.isConnected)
    .map((node) => rectOf(node).getBoundingClientRect())
    .filter((r) => r.width && r.height)
    .map((r) => ({ left: Math.round(r.left - pad), top: Math.round(r.top - pad), right: Math.round(r.right + pad), bottom: Math.round(r.bottom + pad) }));
  const holes = rects.map((r) => `<rect x="${r.left}" y="${r.top}" width="${r.right - r.left}" height="${r.bottom - r.top}" rx="14"/>`).join("");
  const cut = svg.querySelector("[data-holes]");
  if (cut.dataset.cut !== holes) {
    cut.dataset.cut = holes;
    cut.innerHTML = holes;
  }
  const bubble = layer.querySelector(".tutor-bubble");
  const line = svg.querySelector("[data-line]");
  const height = bubble.offsetHeight;
  if (mode !== "follow") {
    const top = Math.round(tutorBubbleTop(rects, height, H));
    if (mode !== "settle" || tutor.top == null || Math.abs(top - tutor.top) > 16) {
      tutor.top = top;
      bubble.classList.toggle("glide", mode === "settle");
      bubble.style.top = `${top}px`;
      // (centered on the table, which may not be the window: a narrow screen scrolls it)
      const table = board.el.getBoundingClientRect();
      bubble.style.left = `${Math.round(table.left + table.width / 2)}px`;
      if (mode === "fresh" && bubble.animate && !reducedMotion.matches)
        for (const el of [bubble, line]) {
          el.getAnimations?.().forEach((animation) => animation.cancel());
          el.animate(el === bubble ? [{ opacity: 0, translate: "0 0.8rem" }, { opacity: 1, translate: "0 0" }] : [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
        }
    }
  }
  // the line runs from the bubble to the nearest spot above or below it (where the bubble is
  // laid out, mid-glide included: its fade-in's little rise is not followed)
  const b = { top: bubble.offsetTop, bottom: bubble.offsetTop + height, left: bubble.offsetLeft - bubble.offsetWidth / 2, right: bubble.offsetLeft + bubble.offsetWidth / 2 };
  let d = "";
  const beside = rects
    .map((r) => (r.top >= b.bottom ? { r, far: r.top - b.bottom, under: true } : r.bottom <= b.top ? { r, far: b.top - r.bottom, under: false } : null))
    .filter(Boolean)
    .sort((x, y) => x.far - y.far)[0];
  if (beside) {
    const x = Math.round(clamp((beside.r.left + beside.r.right) / 2, b.left + 24, b.right - 24));
    d = beside.under ? `M${x} ${b.bottom} L${x} ${beside.r.top}` : `M${x} ${b.top} L${x} ${beside.r.bottom}`;
  }
  if (line.getAttribute("d") !== d) line.setAttribute("d", d);
}
window.addEventListener?.("resize", () => placeTutor("place")); // (put where it now belongs, with no fade)
