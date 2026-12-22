# Rule Bonanza and Fog of War: design

Two new limited-time modes, built but not released.

## Intent

Golf has two limited-time modes today: Puzzle Rush and Rule Draft. Alex wants two more
ready to switch on later:

- **Rule Bonanza**: Quick Play's casual games, with every rule in the game switched on.
- **Fog of War**: Quick Play's casual games, where you never see your opponent's cards
  until the game is over.

"Functionality in, not implemented yet" means what Rule Draft is today: the mode is
complete and tested, `RELEASED = False`, and only a debug server shows it. Nobody else
sees a button, a queue or an announcement.

## Goals

- Both modes are queued for, matched and played exactly as Quick Play is: two players,
  casual games one after another at the same table (both ready up for the next), a
  running total, nothing rated, leaving costs nothing, and "play again against someone
  else" back into the same mode's queue.
- Each is a limited-time mode as the others are: a release date, seven days, a button in
  Start a Game with the countdown pill, an intro sheet with "Don't show again", a push
  announcement on release.
- On a debug server each can be played alone against Golfbot, as Rule Draft can.
- Fog of War cannot be beaten by reading the page's data: what is hidden never leaves
  the server.

## Non-goals

- Releasing either mode. No release date is chosen; the dates in the code are placeholders.
- Patch notes. They are written when a mode is released.
- Changing Rule Draft or Puzzle Rush. Their code and tests are left as they are.
- Challenging a friend to either mode, tournaments, big tables, pass and play, offline play.
- A better opponent than the debug server's existing random-move Golfbot.

## Anti-goals

- Fog of War must not be a visual effect over data the page already has.
- The new modes must not add a third and fourth copy of Rule Draft's window, pill and
  queue code.

## Constraints

- Spencer pushes to `main` in parallel, and a push to `main` deploys. The change stays
  off code paths live players use: every new branch is behind a mode key nobody can
  queue for while `RELEASED` is False.
- A released mode must not need a data migration: saved results only gain an optional
  field.
- The page is plain scripts with no build step. Shared page code goes in the existing
  files (`tabs.js`, `app.js`, `board.js`, `ui.js`, `style.css`); no new script file, so
  `index.html`, the service worker and the offline bundle are untouched.
- Tests are `python -m unittest discover -s tests` and `node --test web/frontend.test.cjs`;
  every `web/*.js` must pass `node --check`.

## How limited-time modes work today

Each mode is a module (`rule_draft.py`, `puzzle_race.py`) holding `OPENS`, `DAYS`,
`OPENS_AT`, `CLOSES_AT` and `window(now, always)`, which says whether the mode is open
and how long until it opens or closes. `rule_draft.py` also has `RELEASED` and a
`released` key in its window (Puzzle Rush, already out, has neither); the new modes
follow `rule_draft`. `drops.py` lists them for the release announcement. Rule Draft is a queue mode: `"draft"` is a value of the queue's `mode`,
the matched table is a Quick Play `Room` with `rule_draft=True`, and the server sends
`draft_window` with the session and each presence update. The page has, per mode, a
window store, a pill painter, a Start a Game button, an `LTM_INTRO` entry and branches
in the queue pill.

## Approaches considered

1. **Copy the Rule Draft pattern twice.** A module, a `Room` flag, a `*_window` field
   and a set of page functions per mode. Quickest, but leaves four near-identical copies.
2. **A shared piece for queue-based limited-time modes, used by the two new modes only.**
   One server module that describes such a mode as data, one `Room` field naming the
   mode, one `ltm_windows` field, and one set of page helpers keyed by mode. Rule Draft
   and Puzzle Rush are untouched.
3. **Refactor all four modes onto the shared piece.** Cleanest, but rewrites live,
   widely tested code and is likely to collide with Spencer's work.

**Alex chose 2.** It removes the duplication for everything new without touching
anything live. Rule Draft can move onto the shared piece later, on its own.

## The shared piece

**Server.** A new module, `limited_modes.py`, describes each queue-based mode as one
record: its key (`"bonanza"`, `"fog"`), name, the line its announcement uses, whether
it is released, when it opens, how many days it runs, whether its tables count as House
rules, and the rules it deals. Each record exposes `RELEASED`, `OPENS`, `OPENS_AT`,
`CLOSES_AT` and `window(now, always)` with the same meaning and return shape as
`rule_draft`'s, so `drops.py` lists them beside the existing modes with no change to how
it works.

A table of either mode is a Quick Play `Room` (`quick=True`) with one new field,
`ltm`, holding the mode's key. Everything Quick Play does (running total, rematch,
closing when someone is away, nothing rated) applies unchanged. The key travels with the
table's public state and is saved with its results as an optional `ltm` field, as
`rule_draft` is.

The queue accepts the two keys as modes. Each has a queue of its own: players are only
matched within one mode, joining one leaves any other, the mode can only be joined
while its window is open (always, on a debug server), and players still waiting when it
closes are told it has ended. The session and every presence update carry
`ltm_windows` (each mode's window) and `ltm_queue_sizes` (how many wait in each).
Each mode has its "someone joined" notification, under the existing casual-queue switch.

On a debug server, joining either queue with nobody else in it seats the player against
the debug Golfbot at once, and nothing is saved, as Rule Draft does.

**Page.** One table in `tabs.js` describes the two modes (name, symbol, sub line, intro
lines, offer line, toast). One set of helpers, keyed by mode, replaces what Rule Draft
has per mode: the window as last told, the pill's text, the pill painter, the Start a
Game button. Each mode gets an `LTM_INTRO` entry and a "Don't show again" preference.
The queue pill, the queue icon on the table, the match label, the history label, the
"play again against someone else" button and the entering toast learn the two modes
through that table instead of through new per-mode branches.

## Rule Bonanza

Every game is dealt with every rule in `RULE_OPTIONS` on, read when the game is dealt,
so a rule added to the game later joins without a change here. J-J / Q-Q plays whole
(both pairs). The table is not a House rules table. Nothing else differs from Quick
Play. The engine already supports any combination of rules (custom lobbies allow it).

## Fog of War

Played with the House rules, as Quick Play is.

**While a game is in play** (from the deal until the hands are turned up for scoring), a
player is told nothing about any other seat's six cards:

- Each of the opponent's places is sent as a fogged place: no card, no face-up or
  face-down state, no marks. All six look the same all game, including during the
  opening flips.
- A card the opponent draws from the go-fish pile is not shown; the page is told only
  that they hold one.
- The discard pile stays public. What the opponent throws out is seen, and so is what
  they take from the pile, as at a real table.
- The opponent's score and the rules their hand has brought into play are not sent.
  Every entry for their seat is blank, including the Poisoned Card's, which the engine
  reads off who went out and not off cards.
- The score timeline is not sent at all while the fog is down: your own line on it is
  kept from the real game and so carries their effects. After the reveal the whole
  real timeline is sent, and the results graph is the true game.
- **The player's own score counts only their own cards.** Under House rules an
  opponent's hand can change your score (a red suited row, all red, Angel numbers). In
  fog those effects are left out of your running score and land when the hands are
  revealed. (My call: otherwise your own score would tell you what they hold.)
- The move line names no card that entered or stayed in the opponent's hand: "swapped a
  card", "flipped a card and ended the turn". A discard is still named.
- The last-turn warning and the move clock are unchanged, so a player always knows when
  the opponent has gone out.

**The fog lifts** the moment the hands are turned up for scoring (the engine's scoring
reveal), which is before any final bonus swap and before the results. From then on the
table is sent as in any other game.

**Moves that touch the opponent's hand** still work, as Alex chose with House rules. A
J-J / Q-Q bonus swap may take any card on the table; an opponent's card is picked blind,
so their six fogged places stay selectable. The engine is unchanged, which means:

- A card keeps its face-up or face-down state when it moves. One you take face up is
  shown in your hand; one you take face down stays face down in your hand.
- Swapping one of their cards with the discard pile puts it face up on the pile. A
  bonus swap can be spent to scout one card this way.
- A card you put in their hand disappears under the fog, though you know where it went.
- A face-up card planted in their hand can be their sixth and end the game.
- When they bonus-swap with your hand you see your own card change, and the move line
  says only that a bonus swap was used.

**What a careful player can still work out.** Turn order, whose decision it is, the
opening-flips wait, that a bonus swap was earned, and every change to the discard pile
are part of playing at all and stay visible. From them an attentive player can count
roughly how many cards the opponent has turned up. Hiding that would mean hiding the
pile, which is not playable.

**How it is hidden.** The server builds what a seat is shown from a copy of the game in
which every other seat's cards are face down and their earned Angel numbers are empty,
and reads every displayed number off that copy. Scores, rule chips and previews are
therefore right by construction instead of scrubbed field by field. The real game is
still used for what is legal and for everything saved.

**Elsewhere:**

- Fog of War tables cannot be watched. That is refused at each way in, not only left
  off the list: the Watch list and its count, watching a table by its id, following a
  player to their next table, and the watch socket. A friend's status shows them in a
  game with no score and no way in. (My call: a spectator's view would either leak or
  show nothing. Easy to revisit.)
- As a defence, a watcher's view of a fog table, if one were ever asked for, fogs every
  hand.
- Score previews (the score a swap or discard would leave, shown before Confirm) stay for
  your own cards, read off the same masked copy. A bonus swap that takes another seat's
  card is not previewed: the preview would show that card's value before you had it.
- Results, match history, stats and flags are computed from the real game, and both
  modes count exactly as Quick Play games do (stats and flags, not records or streaks),
  as Rule Draft's do.

**On the page.** The opponent's six places are drawn under drifting smoke in the
game's flat style, made in CSS with no new image, still under reduced motion. Their
score tag shows no number. Their drawn card is a card back. When the fog lifts the smoke
clears and the cards show.

## Names and copy

| | Rule Bonanza | Fog of War |
|---|---|---|
| Key | `bonanza` | `fog` |
| Symbol | `wand.and.stars` | `questionmark.circle.fill` |
| Button sub line | Every rule, all at once | Their cards stay hidden |
| Intro | "Casual games against another player, with every rule in the game switched on." / "All 22 rules are in play from the first card. Nothing is at stake: play as many games as you like." | "Casual games against another player, on House rules, with one twist: you never see their cards." / "Their hand stays under the fog until the game ends. Watch the discard pile, and count your own." |
| Offer line | Casual games · every rule | Casual games · their cards hidden |
| Toast on sitting down | Rule Bonanza · every rule is in play. | Fog of War · your opponent's cards stay hidden until the game ends. |
| Announcement | Every rule in the game, all at once. | Play without ever seeing your opponent's cards. |
| "Don't show again" preference | `bonanzaIntroHidden` | `fogIntroHidden` |

The intro's rule count is read from the rule list, not written as "22".

## My calls

Decisions I made that Alex did not; each is cheap to change.

- Placeholder release date for both: 4 January 2027, seven days. Irrelevant until `RELEASED` is set.
- Your own score excludes the opponent's effects until the reveal. Under House rules
  that can be a large jump at the end (an all-red hand doubles your score, Angel numbers
  multiply it).
- Bonus swaps may touch the fogged hand, with everything that follows from the engine
  as it is (scouting through the discard pile, planting a card, a planted sixth card
  ending the game). The alternative is own hand and piles only at a fog table.
- The move line and turn flow stay as at a real table, so face-up cards can be roughly
  counted by someone paying attention.
- Both modes count in stats and flags as Quick Play does.
- Fog tables cannot be watched.
- Fog of War's symbol is the question mark: the icon set has no cloud or fog, and adding
  one needs the Mac-only icon build tool.
- The smoke is CSS only.
- No patch note and no "Coming Soon" line until release.

## Left to the builder

- The smoke's exact look and the clearing animation.
- How the opponent's discard is animated when it cannot fly from a known place.
- Whether the neutral move line is made in the engine or where the table is sent.
- Names of helpers not fixed by the plan.
