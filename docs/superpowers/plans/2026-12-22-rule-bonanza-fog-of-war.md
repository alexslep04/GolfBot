# Rule Bonanza and Fog of War Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two new limited-time modes, Rule Bonanza (every rule on) and Fog of War (the opponent's cards never shown), complete and tested but unreleased.

**Architecture:** A new `limited_modes.py` describes each queue-based limited-time mode as a record with the same window interface as `rule_draft`. A table of either mode is a Quick Play `Room` with a new `ltm` field naming the mode. Fog of War is enforced in `snapshot`: what a seat is shown is read off a copy of the game with every other seat's cards masked. The page learns both modes from one table in `tabs.js`.

**Tech Stack:** Python 3.11+, FastAPI, `unittest`; plain browser JavaScript and CSS with no build step, tested with `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-22-rule-bonanza-fog-of-war-design.md`

## Global Constraints

- Both modes ship with `RELEASED = False`: only a debug server (`GOLFBOT_DEBUG`) shows or seats them.
- Rule Draft and Puzzle Rush code and tests are not changed, except where a line must also name the new modes.
- Every new branch is behind a mode key nobody can queue for while `RELEASED` is False.
- Saved results only gain an optional field (`ltm`); no migration.
- No new script file: page code goes in `web/tabs.js`, `web/app.js`, `web/board.js`, `web/ui.js`, `web/style.css`.
- Fog of War: what is hidden never leaves the server.
- Tests: `python -m unittest discover -s tests`, `node --test web/frontend.test.cjs`, and `node --check` on every `web/*.js`.
- Commit on a branch, not `main`: a push to `main` deploys.
- Copy is exactly as the spec's "Names and copy" table gives it.

## Review Focus

- A fog table at the scoring reveal with a final bonus swap pending (`game.scoring_reveal` True, `phase == "bonus"`): the fog is already lifted and every card is sent. (Task 4)
- An opponent's face-up red suited row at a fog table: the viewer's `effect_totals` entry does not move, though `showing_scores` does. (Task 4)
- A non-debug server with `RELEASED = False`: joining either queue answers 409, `ltm_windows[key]["released"]` is False, and the page draws no button. (Tasks 2, 5)
- A player waiting in a mode's queue when its window closes: dropped, with the notice "Rule Bonanza has ended." (Task 2)
- A rule added to `RULE_OPTIONS` after this ships: it is on in the next Rule Bonanza deal, and `royal_only` stays empty. (Task 1)

---

### Task 1: The modes as data (`limited_modes.py`) and their announcement

**Files:**
- Create: `limited_modes.py`
- Modify: `drops.py` (the `LTMS` tuple)
- Test: `tests/test_limited_modes.py`

**Interfaces:**
- Consumes: `splits._midnight(date) -> float`, `game.RULE_OPTIONS`, `game.Rules`, `match_settings.house_rules() -> dict`.
- Produces:
  - `limited_modes.Mode`: a plain (not frozen, so tests can patch it) dataclass with fields `key: str`, `name: str`, `blurb: str`, `house_rules: bool`, `RELEASED: bool = False`, `OPENS: date = date(2027, 1, 4)`, `DAYS: int = 7`; properties `OPENS_AT -> float` and `CLOSES_AT -> float`; methods `window(self, now: float, always: bool = False) -> dict` (same keys and rules as `rule_draft.window`) and `rules(self) -> Rules`.
  - `limited_modes.MODES: dict[str, Mode]`, in the order `bonanza`, `fog`.
  - `limited_modes.windows(now: float, always: bool = False) -> dict[str, dict]`.

- [ ] **Step 1: Write the failing tests**

```python
"""Rule Bonanza and Fog of War: limited-time modes queued for as Quick Play is."""
import unittest
from unittest.mock import patch

import drops
import limited_modes
from game import RULE_OPTIONS, Rules
from match_settings import house_rules

CLOSED = {'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7, 'released': False}


class ModeTests(unittest.TestCase):
    def test_there_are_two_and_neither_is_released(self):
        self.assertEqual(list(limited_modes.MODES), ['bonanza', 'fog'])
        self.assertEqual([mode.name for mode in limited_modes.MODES.values()], ['Rule Bonanza', 'Fog of War'])
        for mode in limited_modes.MODES.values():
            self.assertFalse(mode.RELEASED)
            self.assertEqual(mode.window(mode.OPENS_AT + 60), CLOSED)
            self.assertTrue(mode.window(mode.OPENS_AT - 60, always=True)['open'])
            # (and nobody is told it is out)
            self.assertFalse([key for key in drops.due(mode.OPENS_AT + 60) if key.startswith('ltm:') and mode.key in key])
        self.assertEqual(list(limited_modes.windows(0, always=True)), ['bonanza', 'fog'])

    def test_released_each_is_out_for_a_week_and_announced(self):
        for key, drop, title, body in (
                ('bonanza', 'ltm:rule_bonanza:2027-01-04', 'Rule Bonanza is out now!', 'A limited-time mode: Every rule in the game, all at once.'),
                ('fog', 'ltm:fog_of_war:2027-01-04', 'Fog of War is out now!', "A limited-time mode: Play without ever seeing your opponent's cards.")):
            mode = limited_modes.MODES[key]
            with patch.object(mode, 'RELEASED', True):
                before = mode.window(mode.OPENS_AT - 60)
                self.assertEqual((before['open'], before['opens_in'], before['released']), (False, 60, True))
                self.assertTrue(mode.window(mode.OPENS_AT)['open'])
                self.assertFalse(mode.window(mode.CLOSES_AT)['open'])
                self.assertEqual(mode.CLOSES_AT - mode.OPENS_AT, 7 * 86400)
                self.assertNotIn(drop, drops.due(mode.OPENS_AT - 1))
                told = drops.due(mode.OPENS_AT + 1)[drop]
                self.assertEqual((told['title'], told['body'], told['tag']), (title, body, f"golf-ltm-{drop.split(':')[1]}"))

    def test_bonanza_deals_every_rule_and_fog_the_house_rules(self):
        rules = limited_modes.MODES['bonanza'].rules()
        self.assertEqual({key for key, on in vars(rules).items() if on is True}, {key for key, _ in RULE_OPTIONS})
        self.assertEqual(rules.royal_only, '')
        self.assertEqual(limited_modes.MODES['fog'].rules(), Rules(**house_rules()))
        self.assertEqual((limited_modes.MODES['bonanza'].house_rules, limited_modes.MODES['fog'].house_rules), (False, True))
        # (the rules are read when a game is dealt: one added to the game later is dealt too)
        with patch('game.RULE_OPTIONS', RULE_OPTIONS[:3]):
            dealt = limited_modes.MODES['bonanza'].rules()
            self.assertEqual({key for key, on in vars(dealt).items() if on is True}, {key for key, _ in RULE_OPTIONS[:3]})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `python -m unittest tests.test_limited_modes -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'limited_modes'`

- [ ] **Step 3: Implement `limited_modes.py` and list the modes in `drops.py`**

`window` returns exactly what `rule_draft.window` does for the same inputs (copy its three cases). `rules()` reads `game.RULE_OPTIONS` through the module (`import game`), not a name imported at load, so the last assertion holds. Blurbs: "Every rule in the game, all at once." and "Play without ever seeing your opponent's cards." In `drops.py`, add to `LTMS`: `("rule_bonanza", limited_modes.MODES["bonanza"], "Rule Bonanza", <its blurb>)` and `("fog_of_war", limited_modes.MODES["fog"], "Fog of War", <its blurb>)`; `due` needs no change, as a `Mode` has the attributes it reads.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `python -m unittest tests.test_limited_modes tests.test_rule_draft -v`
Expected: PASS (Rule Draft's drop tests still pass)

- [ ] **Step 5: Commit**

```bash
git add limited_modes.py drops.py tests/test_limited_modes.py
git commit -m "Limited-time modes: Rule Bonanza and Fog of War described as data, unreleased"
```

---

### Task 2: Their queues and tables on the server

**Files:**
- Modify: `server.py` (`QueueJoin`, `Room`, `public_room`, `session_view`, `QUEUE_ALERTS`, `queue_sizes`, `queue_counts`, `prune_queue`, `QUEUE_LOBBIES`, `queue_view`, `join_queue`, `seat_match`, the presence answer beside `draft_window`)
- Modify: `match_history.py:151` (beside `"rule_draft"`)
- Test: `tests/test_limited_modes.py`

**Interfaces:**
- Consumes: Task 1's `limited_modes.MODES`, `Mode.window`, `Mode.rules`, `limited_modes.windows`.
- Produces:
  - `QueueJoin.mode` accepts `"bonanza"` and `"fog"`.
  - `Room.ltm: str | None = None` (the mode's key; such a room is also `quick=True`).
  - `public_room(room)["ltm"]`; saved matches carry `"ltm"` (None for every other table).
  - Session and presence answers carry `"ltm_windows": {key: window}`; presence and the join/leave answers' `counts` carry `"ltm_queue_sizes": {key: int}`.
  - Errors: 409 `"<Name> is not out right now."`; queue notice `"<Name> has ended."`.

- [ ] **Step 1: Write the failing tests** (append to `tests/test_limited_modes.py`)

```python
import time

from fastapi.testclient import TestClient

from match_settings import HOUSE_VERSION
from server import Store, create_app

OPEN = {'open': True, 'opens_in': 0, 'closes_in': 3600, 'days': 7, 'released': True}


class TableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.one, self.two, self.three = self.player(), self.player(), self.player()
        self.out = patch.object(limited_modes.Mode, 'window', lambda mode, now, always=False: dict(OPEN))
        self.out.start()
        self.addCleanup(patch.stopall)

    def player(self):
        client = TestClient(self.app)
        client.get('/api/session')
        self.addCleanup(client.close)
        return client

    def join(self, client, name, mode):
        response = client.post('/api/queue/join', json={'username': name, 'mode': mode})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def match(self, mode):
        self.join(self.one, 'One', mode)
        offer = self.join(self.two, 'Two', mode)
        self.assertEqual((offer['status'], offer['mode'], offer['lobby']['name']),
                         ('offer', mode, limited_modes.MODES[mode].name))
        self.one.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).raise_for_status()
        matched = self.two.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        return self.store.rooms[matched['room_id']], offer

    def test_each_mode_has_a_queue_of_its_own(self):
        self.join(self.three, 'Three', 'quick')
        self.join(self.one, 'One', 'bonanza')
        self.assertEqual(self.join(self.two, 'Two', 'fog')['status'], 'waiting')
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual((seen['ltm_queue_sizes'], seen['quick_queue_size'], seen['draft_queue_size']), ({'bonanza': 1, 'fog': 1}, 1, 0))
        self.assertEqual(seen['ltm_windows'], {'bonanza': OPEN, 'fog': OPEN})
        self.assertEqual(self.one.get('/api/session').json()['ltm_windows'], {'bonanza': OPEN, 'fog': OPEN})
        # (one queue at a time: joining another leaves this one)
        self.assertEqual(self.join(self.one, 'One', 'fog')['status'], 'offer')

    def test_a_rule_bonanza_table_is_quick_play_with_every_rule(self):
        room, offer = self.match('bonanza')
        every = {key for key, _ in RULE_OPTIONS}
        self.assertEqual({key for key, on in offer['lobby']['rules'].items() if on is True}, every)
        self.assertEqual((room.quick, room.ltm, room.rated, room.house_rules, room.house_version), (True, 'bonanza', False, False, None))
        self.assertEqual({key for key, on in vars(room.game.rules).items() if on is True}, every)
        state = self.one.post('/api/queue/enter').json()
        self.assertEqual((state['ltm'], state['quick'], state['rule_draft']), ('bonanza', True, False))
        # the next game is every rule again, and the match saved says what it was
        room.game.phase = 'over'
        with patch.object(room.game, 'score', side_effect=lambda seat, *args: [4, 9][seat]):
            room.record_result()
        for client in (self.one, self.two):
            client.post(f'/api/lobbies/{room.id}/action', json={'version': room.version, 'action': 'next_round'}).raise_for_status()
        self.assertEqual({key for key, on in vars(room.game.rules).items() if on is True}, every)
        saved = self.store.history.results()[0]
        self.assertEqual((saved['ltm'], saved['quick'], saved['rule_draft']), ('bonanza', True, False))

    def test_a_fog_of_war_table_is_quick_play_on_house_rules(self):
        room, offer = self.match('fog')
        self.assertEqual((room.quick, room.ltm, room.rated, room.house_rules, room.house_version), (True, 'fog', False, True, HOUSE_VERSION))
        self.assertEqual(room.game.rules, Rules(**house_rules()))
        self.assertEqual(offer['lobby']['rules'], house_rules())

    def test_neither_can_be_queued_for_while_it_is_not_out(self):
        patch.stopall()
        for mode, name in (('bonanza', 'Rule Bonanza'), ('fog', 'Fog of War')):
            response = self.one.post('/api/queue/join', json={'username': 'One', 'mode': mode})
            self.assertEqual((response.status_code, response.json()['detail']), (409, f'{name} is not out right now.'))
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual(seen['ltm_windows'], {'bonanza': CLOSED, 'fog': CLOSED})

    def test_whoever_is_waiting_when_it_closes_is_told_it_has_ended(self):
        self.join(self.one, 'One', 'bonanza')
        patch.stopall()
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual((seen['queue']['status'], seen['queue']['notice']), ('off', 'Rule Bonanza has ended.'))
        self.assertEqual(seen['ltm_queue_sizes'], {'bonanza': 0, 'fog': 0})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `python -m unittest tests.test_limited_modes.TableTests -v`
Expected: FAIL, the first with a 422 from `/api/queue/join` (`mode` is not one of the allowed values)

- [ ] **Step 3: Implement the queues and tables in `server.py` and `match_history.py`**

Everywhere Rule Draft's queue is special-cased by `mode == 'draft'`, add the general case `mode in limited_modes.MODES` beside it, leaving the `'draft'` branch as it is:
- `queue_sizes()` starts each mode's count at 0; `queue_counts()` adds `ltm_queue_sizes`.
- `prune_queue()` and `join_queue()` ask the mode's `window(now, debug_mode())['open']`, with the two messages above.
- `QUEUE_LOBBIES[key] = {'name': mode.name, 'best_of': None, 'series_mode': 'points', 'first': 'random', 'house_rules': mode.house_rules}`; `queue_view` sends `rules_dict(mode.rules())` as the offer's `lobby['rules']`.
- `QUEUE_ALERTS[key] = (f'Join a {name} match!', f'the {name} queue', 'play them')`.
- `seat_match` builds the room as the Quick Play branch does, with `mode.rules()`, `house_rules=mode.house_rules`, `house_version=HOUSE_VERSION if mode.house_rules else None`, `quick=True, ltm=mode.key`.
- `Room.start_round` deals each game of an `ltm` room with `limited_modes.MODES[self.ltm].rules()` (so every game reads the rule list afresh).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `python -m unittest tests.test_limited_modes tests.test_rule_draft tests.test_quick_play tests.test_queue_alerts -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server.py match_history.py tests/test_limited_modes.py
git commit -m "Rule Bonanza and Fog of War: a queue each, and Quick Play tables dealt with their rules"
```

---

### Task 3: A debug server seats you against Golfbot

**Files:**
- Modify: `server.py` (`join_queue`'s debug branch, beside `seat_draft_bot`)
- Test: `tests/test_limited_modes.py`

**Interfaces:**
- Consumes: Task 2's `Room.ltm`, `QUEUE_LOBBIES[key]`.
- Produces: `async def seat_ltm_bot(session, mode: str) -> Room` (inside `create_app`, beside `seat_draft_bot`): a table as `seat_match` makes for `mode`, the second seat a debug bot, `history_store=None`.

- [ ] **Step 1: Write the failing test** (in `TableTests`)

```python
    def test_a_debug_server_seats_you_against_golfbot(self):
        patch.stopall()  # (a debug server has every mode, released or not)
        for mode in ('bonanza', 'fog'):
            with TestClient(self.app) as client, patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
                client.get('/api/session')
                matched = self.join(client, 'Me', mode)
                self.assertEqual(matched['status'], 'matched')
                room = self.store.rooms[matched['room_id']]
                self.assertEqual((room.names, room.bot_seats, room.ltm, room.quick), (['Me', 'Golfbot'], [1], mode, True))
                self.assertIsNone(room.history_store)  # (nothing saved)
                self.assertEqual(room.game.rules, limited_modes.MODES[mode].rules())
                for _ in range(40):
                    if room.game.visible_count(1) == 2:
                        break
                    time.sleep(0.1)
                self.assertEqual(room.game.visible_count(1), 2)  # (Golfbot turns its two up and plays)
        # (with someone else waiting, a debug server pairs you with them as ever)
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            self.join(self.one, 'One', 'fog')
            self.assertEqual(self.join(self.two, 'Two', 'fog')['status'], 'offer')
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `python -m unittest tests.test_limited_modes.TableTests.test_a_debug_server_seats_you_against_golfbot -v`
Expected: FAIL with `AssertionError: 'waiting' != 'matched'`

- [ ] **Step 3: Implement `seat_ltm_bot(session, mode: str) -> Room`**

As `seat_draft_bot` (leave the old table, make the room, `room.bot_seats = [1]`, `start_round`, `queue_results`, `drop_from_queue`, `kick_bot`), with the room built as Task 2's `seat_match` branch builds it. Called from `join_queue` under the same condition Rule Draft's is: a debug server, and nobody else waiting in that mode's queue.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `python -m unittest tests.test_limited_modes -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server.py tests/test_limited_modes.py
git commit -m "Rule Bonanza and Fog of War: a debug server plays them against Golfbot"
```

---

### Task 4: Fog of War on the server (nothing hidden is sent)

**Files:**
- Modify: `server.py` (`Room`, `snapshot`, `preview_move`, `friend_status`, and the ways in to watching: `watchable`, `spectate`, `spectate_follow`, the watch socket's handler)
- Test: `tests/test_fog_of_war.py`

**Interfaces:**
- Consumes: Task 2's `Room.ltm`.
- Produces:
  - `Room.fog -> bool` (property): `self.ltm == "fog"`.
  - `Room.fogged -> bool` (property): a fog table whose game is in play and not yet revealed: `self.fog and self.game is not None and self.game.phase != "over" and not self.game.scoring_reveal`.
  - `preview_move(room, token, move)` at a fogged table: the previewed game is passed through `fog_view(after, seat)` before it is scored; other seats' `effect_totals` and `face_values` are `None`, their `effects` `[]` and `modifier_counts` `0`; and a two-card swap (`move.refs`) naming another seat's place raises `HTTPException(403, "A swap with a hidden card can't be previewed.")`.
  - `fog_view(game: GolfGame, viewer: int | None) -> GolfGame` (module level, beside `showing_scores`): a shallow copy of `game` whose `players` has every seat but `viewer` replaced by `Slot(slot.card, False)` copies, and whose `angels_earned` is empty for those seats. `viewer=None` masks every seat. The game passed in is not changed.
  - While `room.fogged`, `snapshot(room, token)["game"]` has: `"fog": True`; every other seat's places exactly `{"visible": False, "card": None, "fog": True}`; for every other seat `scores`, `base_scores` and `effect_totals` are `None`, `effects` is `[]`, `modifier_counts` is `0`, `rule_previews` is `{}`; `"held": None` and `"held_hidden": True` while another seat holds a drawn card; `"last_guess": None`, `"last_burn": None`; and the top-level `"timeline"` is `[]`. Otherwise `"fog": False` and `"held_hidden": False`.
  - The viewer's own `scores`, `base_scores`, `effect_totals`, `effects`, `rule_previews` and `near_rules` are computed from `fog_view(game, viewer)`.
  - Watching a fog table is refused wherever it can be asked for: `watchable(room)` is False (which takes it off the Watch list, its count and `spectate_follow`'s search), and `POST /api/spectate/{room_id}`, `spectate_follow`'s "same table" branch and the watch socket each answer as for a table that cannot be watched: `HTTPException(409, "This table can't be watched.")` (the socket closes).
  - `game["table_refs"]` and `game["legal"]` are unchanged: a fogged place is still a legal bonus-swap pick.
  - `last_move`, for a move by another seat while fogged: a line beginning `"<who> swapped "` or `"<who> filled "` becomes `"<name> swapped a card."`; one beginning `"<who> revealed "` becomes `"<name> flipped a card and ended the turn."`; every other line is sent as it is.

- [ ] **Step 1: Write the failing tests**

```python
"""Fog of War: a limited-time mode where the opponent's cards are never sent until the game is over."""
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

import limited_modes
from game import Card, Slot
from server import (Move, Room, Store, create_app, fog_view, legal_actions, play_action, preview_move,
                    showing_scores, snapshot)

FOGGED = {'visible': False, 'card': None, 'fog': True}


def fog_room():
    room = Room('r', 'Fog of War', limited_modes.MODES['fog'].rules(), None, 'random', False, ['a', 'b'], ['A', 'B'],
                house_rules=True, quick=True, ltm='fog')
    room.start_round()
    return room


def play(room):
    """Past the opening flips, seat 0 to move."""
    game = room.game
    for seat in (0, 1):
        for index in (0, 1):
            game.opening_reveal(seat, index)
    if game.current != 0:
        game.current = 0
    return game


class FogTests(unittest.TestCase):
    def test_the_other_hand_is_six_fogged_places_from_the_deal_to_the_reveal(self):
        room = fog_room()
        self.assertTrue(room.fog and room.fogged)
        dealt = snapshot(room, 'a')['game']
        self.assertEqual((dealt['fog'], dealt['players'][1]), (True, [FOGGED] * 6))
        game = play(room)
        seen = snapshot(room, 'a')['game']
        self.assertEqual(seen['players'][1], [FOGGED] * 6)  # (their opening flips change nothing)
        self.assertEqual([slot['visible'] for slot in seen['players'][0]], [True, True, False, False, False, False])
        self.assertEqual(snapshot(room, 'b')['game']['players'][0], [FOGGED] * 6)
        for key in ('scores', 'base_scores', 'effect_totals'):
            self.assertIsNone(seen[key][1], key)
            self.assertIsNotNone(seen[key][0], key)
        self.assertEqual((seen['effects'][1], seen['modifier_counts'][1], seen['rule_previews'][1]), ([], 0, {}))
        self.assertEqual(snapshot(room, 'a')['timeline'], [])
        # the fog lifts as the hands are turned up for scoring, before any final bonus swap
        game.scoring_reveal = True
        game._resolve_scoring_reveal()
        self.assertFalse(room.fogged)
        after = snapshot(room, 'a')['game']
        self.assertFalse(after['fog'])
        self.assertTrue(all(slot['visible'] and slot['card'] for slot in after['players'][1]))
        self.assertIsNotNone(after['scores'][1])

    def test_your_own_score_counts_only_your_own_cards(self):
        room = fog_room()
        game = play(room)
        # their top row: three hearts, face up (a red suited row, which adds to YOUR score)
        for index, rank in enumerate((2, 5, 9)):
            game.players[1][index] = Slot(Card(rank, 'H'), True)
        fogged = snapshot(room, 'a')['game']['effect_totals'][0]
        self.assertNotEqual(showing_scores(game)[0], fogged)
        self.assertEqual(fogged, showing_scores(fog_view(game, 0))[0])
        # (and the copy the view is read off leaves the game as it was)
        self.assertTrue(all(slot.visible for slot in game.players[1][:3]))
        self.assertFalse(any(slot.visible for slot in fog_view(game, 0).players[1]))
        self.assertFalse(any(slot.visible for hand in fog_view(game, None).players for slot in hand))

    def test_a_card_they_draw_is_not_shown_and_the_move_line_names_no_card_of_theirs(self):
        room = fog_room()
        game = play(room)
        game.current = 1
        game.draw()
        mine, theirs = snapshot(room, 'a')['game'], snapshot(room, 'b')['game']
        self.assertEqual((mine['held'], mine['held_hidden']), (None, True))
        self.assertEqual((theirs['held']['rank'], theirs['held_hidden']), (game.held_card.rank, False))
        game.swap(2)
        self.assertEqual(snapshot(room, 'a')['game']['last_move'], 'B swapped a card.')
        self.assertRegex(snapshot(room, 'b')['game']['last_move'], r'^B swapped \S+ for \S+\.$')
        # (what they throw out is on the pile for all to see)
        self.assertIsNotNone(snapshot(room, 'a')['game']['discard'])

    def test_a_preview_is_of_your_own_cards_and_never_of_a_hidden_one(self):
        room = fog_room()
        game = play(room)
        game.draw()
        seen = preview_move(room, 'a', Move(action='discard', version=room.version))
        self.assertEqual(seen['effect_totals'], [showing_scores(fog_view(game.preview(), 0))[0], None])
        self.assertIsNone(seen['face_values'][1])
        self.assertEqual((seen['effects'][1], seen['modifier_counts'][1]), ([], 0))
        # a bonus swap that would take one of their cards is not previewed; one among your own is
        game.discard()
        game.current, game.phase, game.bonus_remaining = 0, 'bonus', 1
        # (their fogged places can still be picked, blind)
        self.assertIn((1, 0), [tuple(ref) for ref in snapshot(room, 'a')['game']['table_refs']])
        with self.assertRaises(HTTPException) as refused:
            preview_move(room, 'a', Move(action='swap', version=room.version, refs=[[0, 0], [1, 0]]))
        self.assertEqual((refused.exception.status_code, refused.exception.detail), (403, "A swap with a hidden card can't be previewed."))
        self.assertIsNone(preview_move(room, 'a', Move(action='swap', version=room.version, refs=[[0, 0], [0, 1]]))['effect_totals'][1])

    def test_nobody_watches(self):
        room = fog_room()
        play(room)
        # (a watcher's view, were one ever asked for, fogs every hand)
        watched = snapshot(room, None, watch=True)['game']
        self.assertEqual(watched['players'], [[FOGGED] * 6, [FOGGED] * 6])
        store = Store()
        app = create_app(store)
        store.rooms[room.id] = room
        with TestClient(app) as client:
            client.get('/api/session')
            self.assertEqual(client.get('/api/spectate').json(), [])
            refused = client.post(f'/api/spectate/{room.id}')
            self.assertEqual((refused.status_code, refused.json()['detail']), (409, "This table can't be watched."))
            self.assertEqual(client.post('/api/presence', json={'username': 'W'}).json()['spectatable_games'], 0)

    def test_nothing_of_theirs_is_sent_at_any_step_of_a_game(self):
        import random
        for seed in range(6):
            room, rng = fog_room(), random.Random(seed)
            game = play(room)
            for _ in range(200):
                if not room.fogged:
                    break
                for token, me, them in (('a', 0, 1), ('b', 1, 0)):
                    state = snapshot(room, token)
                    seen = state['game']
                    self.assertEqual(seen['players'][them], [FOGGED] * 6)
                    self.assertEqual([seen[key][them] for key in ('scores', 'base_scores', 'effect_totals')], [None] * 3)
                    self.assertEqual((seen['effects'][them], seen['modifier_counts'][them], seen['rule_previews'][them]), ([], 0, {}))
                    self.assertEqual((state['timeline'], seen['last_guess'], seen['last_burn']), ([], None, None))
                    if game.held_card and game.decision_player != me:
                        self.assertEqual((seen['held'], seen['held_hidden']), (None, True))
                    self.assertEqual(seen['effect_totals'][me], showing_scores(fog_view(game, me))[me])
                play_action(game, rng.choice(legal_actions(game)))
                room.track_scores()
            self.assertFalse(room.fogged, seed)  # (every game played reaches its reveal)
            self.assertTrue(all(slot['card'] for hand in snapshot(room, 'a')['game']['players'] for slot in hand))

    def test_every_other_table_is_sent_as_it_always_was(self):
        room = Room('q', 'Quick Play', limited_modes.MODES['fog'].rules(), None, 'random', False, ['a', 'b'], ['A', 'B'],
                    house_rules=True, quick=True)
        room.start_round()
        play(room)
        seen = snapshot(room, 'a')['game']
        self.assertEqual((seen['fog'], seen['held_hidden']), (False, False))
        self.assertEqual([slot['visible'] for slot in seen['players'][1]], [True, True, False, False, False, False])
        self.assertNotIn('fog', seen['players'][1][0])
```

The engine names used are real (`GolfGame.opening_reveal(player, index)`, `draw()`, `swap(index)`, `discard()`, `preview(...)`; `POST /api/spectate/{room_id}`). If a helper's setup does not leave the game where a test needs it (whose turn it is after the opening flips, say), fix the setup, never the assertion.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `python -m unittest tests.test_fog_of_war -v`
Expected: FAIL with `ImportError: cannot import name 'fog_view' from 'server'`

- [ ] **Step 3: Implement the fog in `server.py`**

- `fog_view` as its interface says (`copy.copy(game)`, then new `players` and `angels_earned` lists). The masked places are new `Slot` objects: the copy shares the real game's slots, so setting `visible` on one would change the game.
- In `snapshot`: `fogged = room.fogged`; `shown = fog_view(game, None if watch else viewer) if fogged else game`. Read `players`, `scores`, `base_scores`, `score_view`, `rule_previews` and `near_rules` off `shown`; then blank every masked seat's entries as the interface lists. Keep `legal`, `table_refs`, the clock and `message` on the real `game`.
- The watch refusals, `friend_status` (no points and no room to watch for a fog table) and `preview_move`, each as its interface line says. The timeline kept on the room (`Room.track_scores`) and saved with the result stays the real one.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `python -m unittest discover -s tests`
Expected: PASS, the whole suite (every other table's snapshot is unchanged)

- [ ] **Step 5: Commit**

```bash
git add server.py tests/test_fog_of_war.py
git commit -m "Fog of War: a seat is sent nothing of another's hand until the scoring reveal"
```

---

### Task 5: The page: buttons, pills, intro sheets and labels for both modes

**Files:**
- Modify: `web/tabs.js` (`LTM_INTRO`, a new section beside Rule Draft's window code, `startGameHtml`, `modeIcon`)
- Modify: `web/app.js` (`QUEUE_NAMES`, `queueWaiting`, `renderHomeLive`, `queuePillHtml`, the entering toast near line 1344, `casualSizesSeen`, both `draftWindowTold` call sites, the `queueToggle` handler)
- Modify: `web/board.js` (the queue icon near line 2171, the requeue button near 3508, the match label near 3635)
- Modify: `web/ui.js` (preference defaults near line 361)
- Test: `web/frontend.test.cjs`

**Interfaces:**
- Consumes: Task 2's `ltm_windows`, `ltm_queue_sizes`, `state.ltm`, `match.ltm`, queue modes `"bonanza"` and `"fog"`.
- Produces (all in `tabs.js`, globals as the rest of the page's are):
  - `LTM_QUEUES`: `{bonanza: {...}, fog: {...}}`, each `{name, symbol, sub, lines, offer, toast, pref}` with the spec's copy; `bonanza.lines[1]` is built from `catalog.length` where the catalog is loaded, else says "Every rule".
  - `ltmWindowsTold(windows: object | undefined): void`
  - `ltmWindowNow(key: string): {open, over, opensIn, closesIn, days}`: as `draftWindowNow` (not told yet, or `released === false`: `{open: false, over: true, ...}`).
  - `ltmPillHtml(key: string): string`, `paintLtmPills(): void` (once a second, as `paintDraftPill`).
  - Start a Game buttons: `data-queue-toggle="<key>"`, classes `c-s5 race-mode ltm-mode`, pill `data-ltm-pill="<key>"`, count badge `id="<key>-count"`, sub line `id="<key>-sub"`.
  - `LTM_INTRO.bonanza` and `LTM_INTRO.fog` (prefs `bonanzaIntroHidden`, `fogIntroHidden`).

- [ ] **Step 1: Write the failing tests** (append to `web/frontend.test.cjs`)

```js
// Rule Bonanza and Fog of War: limited-time modes queued for as Quick Play is (limited_modes.py)
test('Rule Bonanza and Fog of War each have a button in Start a Game, locked until out, gone when not released',()=>{
  const h=harness();
  h.run('startOpen=true;presenceState.queue={status:"off"};presenceState.ltm_queue_sizes={bonanza:2,fog:1}');
  const open={open:true,opens_in:0,closes_in:3*86400+5,days:7,released:true};
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:open,fog:open})})`);
  const html=h.run('startGameHtml()');
  assert.match(html,/class="btn c-s5 race-mode ltm-mode start-mode" data-queue-toggle="bonanza">[^]*?Rule Bonanza<span class="sub" id="bonanza-sub">Every rule, all at once<\/span>[^]*?data-ltm-pill="bonanza"><span>4 days left<\/span>/);
  assert.match(html,/data-queue-toggle="fog">[^]*?Fog of War<span class="sub" id="fog-sub">Their cards stay hidden<\/span>[^]*?data-ltm-pill="fog"><span>4 days left<\/span>/);
  assert.equal(h.run('queueWaiting()'),3);
  // (before it is out: there, but locked, with the time to go)
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:{open:false,opens_in:3700,closes_in:3700+7*86400,days:7,released:true},fog:open})})`);
  assert.match(h.run('startGameHtml()'),/race-mode ltm-mode locked start-mode" data-queue-toggle="bonanza">[^]*?data-ltm-pill="bonanza"><svg[^]*?<span>01:01:40<\/span>/);
  // (not released: no sign of either, as before anything is told)
  const closed={open:false,opens_in:0,closes_in:0,days:7,released:false};
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:closed,fog:closed})})`);
  assert.doesNotMatch(h.run('startGameHtml()'),/Rule Bonanza|Fog of War/);
  assert.doesNotMatch(harness().run('startOpen=true;presenceState.queue={status:"off"};startGameHtml()'),/Rule Bonanza|Fog of War/);
});

test('their queue pills, offers, intro sheets and labels',()=>{
  const h=harness();
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"bonanza"})'),/^<div class="queue-pill race">[^]*<b>Rule Bonanza<\/b>/);
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"fog"})'),/^<div class="queue-pill race">[^]*<b>Fog of War<\/b>/);
  const offer=(mode,house)=>h.run(`queuePillHtml({status:"offer",mode:"${mode}",opponent:"Bo",accepted:false,lobby:{best_of:null,series_mode:"points",house_rules:${house}}})`);
  assert.match(offer('bonanza',false),/aria-label="Rule Bonanza match found"/);assert.match(offer('bonanza',false),/Casual games · every rule</);
  assert.match(offer('fog',true),/aria-label="Fog of War match found"/);assert.match(offer('fog',true),/Casual games · their cards hidden · House rules/);
  assert.match(offer('fog',true),/class="btn c-s5 queue-accept"/);
  // (what the page's own scripts return is compared as JSON: their arrays are another realm's)
  const json=(code)=>h.run(`JSON.stringify(${code})`);
  assert.equal(json('[modeIcon({quick:true,ltm:"bonanza"}),modeIcon({quick:true,ltm:"fog"}),modeIcon({quick:true})]'),
    JSON.stringify([['wand.and.stars','Rule Bonanza'],['questionmark.circle.fill','Fog of War'],['bolt.fill','Quick Play']]));
  assert.equal(json('[ltmIntroWanted("bonanza"),ltmIntroWanted("fog")]'),'[true,true]');
  assert.equal(json('[LTM_INTRO.bonanza.pref,LTM_INTRO.fog.pref,prefs.bonanzaIntroHidden,prefs.fogIntroHidden]'),'["bonanzaIntroHidden","fogIntroHidden",false,false]');
  assert.equal(h.run('LTM_INTRO.fog.lines[0]'),'Casual games against another player, on House rules, with one twist: you never see their cards.');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test web/frontend.test.cjs`
Expected: FAIL with `ReferenceError: ltmWindowsTold is not defined`

- [ ] **Step 3: Implement the page's shared piece**

Each helper is Rule Draft's, taking the mode's key (`draftWindowNow` → `ltmWindowNow(key)`, and so on); Rule Draft's own functions stay. Wherever `app.js` or `board.js` tests `mode === "draft"` or `state.rule_draft` to choose a name, color, icon, offer line, toast or requeue mode, add the general case first: `LTM_QUEUES[mode]` (or `LTM_QUEUES[state.ltm]`). The `queueToggle` handler asks `ltmWindowNow(mode)` for these modes exactly as it asks `draftWindowNow()` for `"draft"`, with the toast `"<Name> has ended."`. `casualSizesSeen` gains each mode's count so `casualJoinedToast` covers them.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test web/frontend.test.cjs` and `for file in web/*.js; do node --check "$file"; done`
Expected: PASS, with no syntax error reported

- [ ] **Step 5: Commit**

```bash
git add web/tabs.js web/app.js web/board.js web/ui.js web/frontend.test.cjs
git commit -m "Rule Bonanza and Fog of War on the page: buttons, pills, intro sheets, labels"
```

---

### Task 6: The fog on the table

**Files:**
- Modify: `web/board.js` (`boardView`, `applySlot`, the score tag near line 1841, `rulesSheet` near line 4689)
- Modify: `web/style.css` (a new section beside Rule Draft's)
- Test: `web/frontend.test.cjs`

**Interfaces:**
- Consumes: Task 4's `game.fog`, fogged places (`{visible: false, card: null, fog: true}`), `null` scores, `held_hidden`.
- Produces:
  - `boardView()`: a fogged place keeps a face-down card's `key: "X"` (so it stays a live pick for a bonus swap, and everything that asks for a face-down card still finds one), with `card: null` and `fog: true`; a place not fogged has `fog: false`. With `held_hidden`, `table["held:"]` has `key: "X"` (a card back).
  - `applySlot`: a place with `fog` has the class `fog`, and its label reads `"<Name>'s hidden card, row R, column C"`.
  - `fogScore(value)`, used by the score tag: `"?"` for `null`, the value itself otherwise.
  - `rulesSheet(player)` for a seat whose `effect_totals` entry is `null`: the rules in play are listed, with no tally and no rules marked as in play.
  - CSS: `.card-slot.fog` (use the slot's real class name) draws the smoke over a card back; `.fog-lifting` clears it; both still under `prefers-reduced-motion: reduce`.

- [ ] **Step 1: Write the failing tests** (append to `web/frontend.test.cjs`)

```js
test('Fog of War: the other hand is six fogged places, their drawn card a card back, their score a question mark',()=>{
  const h=harness();
  const up={visible:true,card:{rank:7,label:"7",suit:"S",points:7}}, down={visible:false,card:null}, fog={visible:false,card:null,fog:true};
  h.run(`state={id:"r",round:1,viewer:0,names:["A","B"],avatars:[null,null],skins:[{},{}],ltm:"fog",quick:true,
    game:{fog:true,phase:"choose",current:1,players:[[${JSON.stringify(up)},${Array(5).fill(JSON.stringify(down)).join()}],[${Array(6).fill(JSON.stringify(fog)).join()}]],
      discard:{rank:3,label:"3",suit:"H",points:3},held:null,held_hidden:true,draw_count:30,scores:[7,null],effect_totals:[7,null]}}`);
  const view=h.run('boardView()');
  assert.deepEqual([0,1,2,3,4,5].map(i=>[view.table[`1:${i}`].key,view.table[`1:${i}`].fog]),Array(6).fill(['X',true]));
  // (your own face-down cards are card backs with no fog)
  assert.deepEqual([view.table['0:1'].key,view.table['0:1'].fog,view.table['0:0'].fog],['X',false,false]);
  assert.equal(view.table['held:'].key,'X');
  assert.equal(h.run('JSON.stringify([fogScore(null),fogScore(12),fogScore(0)])'),'["?",12,0]');
  // (no fog: the drawn card as it always was)
  h.run('state.game.fog=false;state.game.held_hidden=false;state.game.held={rank:9,label:"9",suit:"C",points:9}');
  assert.notEqual(h.run('boardView().table["held:"].key'),'X');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test web/frontend.test.cjs`
Expected: FAIL, the new test on the first `deepEqual` (`fog` is `undefined`)

- [ ] **Step 3: Implement the fogged places, the score tag and the smoke**

The smoke: two or three soft, pale, blurred shapes over the card back, drifting slowly on different periods, in the palette's flat colors with the cards' ink line kept around the place. When `game.fog` goes from true to false the board adds `fog-lifting` to the opponent's hand for the length of the clearing, then draws the faces. An opponent's discard, which can no longer fly from a known place, comes from the middle of their hand.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test web/frontend.test.cjs` and `for file in web/*.js; do node --check "$file"; done`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add web/board.js web/style.css web/frontend.test.cjs
git commit -m "Fog of War: the other hand under smoke, cleared at the scoring reveal"
```

---

### Task 7: Both modes played through on a debug server

**Files:**
- Modify: none expected (fixes go to the task that owns the code, with a test)

**Interfaces:**
- Consumes: everything above.
- Produces: nothing new.

- [ ] **Step 1: Run every suite**

Run: `python -m unittest discover -s tests`, `node --test web/frontend.test.cjs`, `for file in web/*.js; do node --check "$file"; done`
Expected: PASS, all three

- [ ] **Step 2: Start a debug server and open it**

Run: `python launch.py --port 8003 --no-browser --debug` (the `golf-8003` preview in `.claude/launch.json`), then open `http://localhost:8003`.
Expected: Start a Game lists Rule Bonanza and Fog of War, each with a "7 days left" pill.

- [ ] **Step 3: Play a Rule Bonanza game against Golfbot to its results, then a second**

Expected: the intro sheet first; the toast "Rule Bonanza · every rule is in play."; the rules tag lists all 22 rules in both games; the results offer another game.

- [ ] **Step 4: Play a Fog of War game against Golfbot to its results**

Expected: Golfbot's six places stay under smoke through its opening flips, draws and swaps; its score tag reads "?" and its rules sheet opens with no tally; the move line never names a card in its hand; in the browser's network panel the table messages carry no card for seat 1; a bonus swap (use the debug tools to make a pair of Jacks) can pick a smoked place; at the last card the smoke clears and both hands, scores and the results graph show.

- [ ] **Step 5: Check the page with the modes unreleased**

Run: `python launch.py --port 8003 --no-browser` (no `--debug`), and open it.
Expected: no Rule Bonanza or Fog of War button, and `POST /api/queue/join` with `{"username": "x", "mode": "fog"}` answers 409.
