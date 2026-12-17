"""Games with no server: the browser plays them by itself.

When the site cannot be reached, the page runs this module in the browser (in Pyodide, a
Python built to run there: see web/offline-worker.js). Three kinds of table can be played
so: Play Solo's run against Golfbot (`start`), Pass & Play on the one device (`pass_play`)
and rule puzzles (`puzzle`). Each is the server's own table, rules and bot (server.py,
game.py, bot.py, rule_puzzles.py), so a game played offline is the game played online,
move for move; there is no second copy of the rules to keep in step.

What a table needs of the site is not there, and is not missed: no accounts, no match
history, no streak, XP or puzzle level (nothing an offline game does is saved to the
server), no spectators. There is one table at a time. A game against Golfbot, or a Pass &
Play one, is kept by the page between visits (see `saved` and `resume`); a puzzle, which
is one move long, is not.

The web framework the server is written with is not in the browser either. The names
server.py takes from it are stood in for here (see `_stand_in`), and server.py is told
not to build its site (GOLFBOT_OFFLINE): its Room, snapshot and apply_move are all that
is used. tests/test_offline_table.py loads it that way, as the browser does.
"""
import json
import os
import random
import sys
import time
import types

SCHEMA = 1  # of what `saved` keeps: a save of another schema, or another patch, is not resumed
TOKEN = "offline"  # the one player's seat (a server's is a session's token)
PREFIX = "offline-"  # every offline table's id starts so: the page tells them by it
BOT_PAUSE, GUESS_PAUSE = 0.45, 0.1  # seconds Golfbot waits before a move, as on the server (see bot_loop)


class _Missing(types.ModuleType):
    """A package the browser has no copy of: any name asked of it is a class that does nothing."""
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        value = type(name, (), {"__init__": lambda self, *args, **kwargs: None})
        setattr(self, name, value)
        return value


class _Model:
    """What server.py asks of pydantic.BaseModel here: a move made from its fields, each with its default."""
    def __init__(self, **values):
        for klass in reversed(type(self).__mro__):
            for key, value in vars(klass).items():
                if not key.startswith("_") and not callable(value) and not isinstance(value, (classmethod, staticmethod, property)):
                    setattr(self, key, value)
        for key, value in values.items():
            setattr(self, key, value)

    def model_copy(self, update=None):
        return type(self)(**{**vars(self), **(update or {})})


class _HTTPException(Exception):
    def __init__(self, status_code=500, detail=None):
        super().__init__(detail)
        self.status_code, self.detail = status_code, detail


def _stand_in():
    """Stand in for the packages the server has and a browser does not."""
    os.environ["GOLFBOT_OFFLINE"] = "1"

    def module(name, **names):
        mod = _Missing(name)
        mod.__dict__.update(names)
        mod.__path__ = []
        sys.modules[name] = mod

    decorator = lambda *args, **kwargs: (lambda function: function)
    field = lambda default=None, **options: options["default_factory"]() if "default_factory" in options else default
    module("fastapi", HTTPException=_HTTPException, Query=lambda default=None, **options: default)
    for name in ("responses", "staticfiles", "middleware", "middleware.gzip"):
        module("fastapi." + name)
    module("pydantic", BaseModel=_Model, ConfigDict=dict, Field=field, StrictInt=int, field_validator=decorator, model_validator=decorator)
    # (and whatever else of the server's is not there to be imported: each only named, never used)
    for name in ("google", "google.oauth2", "google.oauth2.id_token", "google.auth", "google.auth.transport",
                 "google.auth.transport.requests", "pywebpush", "sqlite3", "multiprocessing", "subprocess",
                 "concurrent.futures.process"):
        try:
            __import__(name)
        except Exception:
            module(name, **({"BrokenProcessPool": type("BrokenProcessPool", (Exception,), {})} if name.endswith(".process") else {}))


try:
    import fastapi  # noqa: F401 (the server's own machine, or a test's: nothing to stand in for)
except ModuleNotFoundError:
    _stand_in()

import practice_save  # noqa: E402
import rule_puzzles  # noqa: E402
import server  # noqa: E402
from avatars import AVATARS, BOT_AVATAR, PUZZLE_BOT_AVATAR, clean_avatar  # noqa: E402
from bot import choose_action, fallback_action, legal_actions, play_action, public_position  # noqa: E402
from game import rules_from  # noqa: E402
from match_settings import HOUSE_VERSION, house_rules  # noqa: E402
from patches import PATCH_VERSION  # noqa: E402

room = None  # the table being played, if any
ROOM_FIELDS = tuple(key for key in practice_save.ROOM_FIELDS if key != "id")


def _error(error):
    """What the server would have answered with: the page shows it as it does the server's."""
    if isinstance(error, server.HTTPException):
        return {"error": error.detail if isinstance(error.detail, str) else "Check the form fields and try again.", "status": error.status_code}
    if isinstance(error, (ValueError, TypeError, IndexError, KeyError)):
        return {"error": str(error) or "That move cannot be made.", "status": 422}
    raise error


def _answer(call):
    """Run `call` and say what it returned, as JSON; what it refused, as {"error", "status"}."""
    try:
        return json.dumps(call())
    except Exception as error:  # noqa: BLE001 (told to the page, as the server tells it)
        return json.dumps(_error(error))


def _view():
    if room is None:
        raise server.HTTPException(404, "That table is not being played any more.")
    return {**server.snapshot(room, TOKEN), "offline": True}


def _profile(who):
    return {"id": "offline:player", "kind": "guest", "display_name": who.get("username") or "Player"}


def _seat(table, who):
    """Sit `who` (this device's name and look) at `table`, across from Golfbot."""
    table.seats = [TOKEN, None]
    table.names = [who.get("username") or "Player", "Golfbot"]
    table.participants = [_profile(who), {"id": "bot:golfbot", "kind": "bot", "display_name": "Golfbot"}]
    table.avatars = [who.get("avatar") or server.DEFAULT_AVATAR, BOT_AVATAR]
    server.DECK_SKINS[_profile(who)["id"]] = dict(who.get("deck") or {})  # (the designs your cards wear)
    _present(table)  # (Golfbot plays only while the page is there)


class _Marks:
    """How the rule puzzles played with no connection have gone: counted while the page is
    open, for the result screen's scores, and kept nowhere (see rule_puzzles.PuzzleResults,
    which this stands in for)."""
    def __init__(self):
        self.puzzles = self.best = self.top3 = 0

    def record(self, player, rule, best, top3, loss, now=None, got=None, difficulty=None):
        self.puzzles += 1
        self.best += bool(best)
        self.top3 += bool(best or top3)

    def level(self, player):
        # (no level is kept here: what a puzzle earns is taken off the result, see play)
        return {"level": 1, "points": 0, **rule_puzzles.LEVEL_CURVE}

    def stats(self, player, now=None):
        share = lambda count: round(100 * count / self.puzzles, 1) if self.puzzles else None
        marks = {"puzzles": self.puzzles, "best": self.best, "best_score": share(self.best),
                 "top3": self.top3, "top3_of": self.puzzles, "top3_score": share(self.top3)}
        return {"all": marks, "week": dict(marks)}


marks = _Marks()
rule_bag = []  # the rules still to come round, each once before any comes again (as the server's RulePuzzleMaker deals them)


def _present(table):
    """The page is at the table (there is nowhere else to be), and nobody has left it."""
    table.clients = {TOKEN: {object()}}
    table.disconnected, table.departed = [None] * len(table.seats), [False] * len(table.seats)


def pass_play(settings):
    """Pass & Play: 2 to 8 players taking turns on this one device (`settings` is JSON, as
    the page sends the server: {"names", "avatars", "house_rules", "rules", "first"})."""
    def deal():
        global room
        asked = json.loads(settings or "{}")
        names = [server.clean_display_name(name) for name in asked.get("names") or []]
        if not 2 <= len(names) <= 8:
            raise server.HTTPException(422, "Pass & Play is for 2 to 8 players.")
        chosen = [clean_avatar(avatar) for avatar in asked.get("avatars") or []][:len(names)]
        house, many = asked.get("house_rules", True), len(names) > 2
        # (a bigger table always shuffles its turn order; House rules pick a random first player)
        first = "random" if house or many else asked.get("first") or "random"
        if first not in server.START_POLICIES:
            raise server.HTTPException(422, "Choose who goes first.")
        table = server.Room(PREFIX + server.secrets.token_urlsafe(6), "Pass & play",
                            server.parse_rules(house_rules() if house else asked.get("rules") or {}), None, first, False,
                            [TOKEN] + [f"local:{seat}" for seat in range(1, len(names))], names, house_rules=house,
                            house_version=HOUSE_VERSION if house else None, game_type="many" if many else "1v1")
        table.local = True
        table.resize_seats()
        # (anyone who did not pick an avatar gets one nobody else has)
        spare = [avatar.id for avatar in AVATARS if avatar.selectable and avatar.id not in chosen]
        table.avatars = [chosen[seat] if seat < len(chosen) else spare.pop(0) for seat in range(len(names))]
        table.participants = [{"id": f"local:{seat}", "kind": "guest", "display_name": name} for seat, name in enumerate(names)]
        _present(table)
        table.start_round()
        room = table
        return _view()
    return _answer(deal)


def puzzle(who):
    """A rule puzzle (one move, one rule: see rule_puzzles.py) at a table of your own; at
    one already, the next is dealt there. `who` is JSON, as for `start`."""
    def deal():
        global room
        spec = None
        # (about the House rules, and the add-ons chosen: see rule_puzzles.pool)
        allowed = rule_puzzles.pool(json.loads(who or "{}").get("addons"))
        for _ in range(5):
            rule = next((rule for rule in reversed(rule_bag) if rule in allowed), None)
            if rule is None:
                rule_bag[:] = list(allowed)
                random.shuffle(rule_bag)
                rule = rule_bag[-1]
            rule_bag.remove(rule)
            spec = rule_puzzles.generate(rule, random.getrandbits(48))
            if spec:
                break
        if not spec:
            raise server.HTTPException(503, "Could not make a puzzle just now. Try again.")
        if room is not None and room.rule_puzzle and room.status != "closed":
            room.start_puzzle(spec)
            room.version += 1
            return _view()
        player = json.loads(who or "{}")
        table = server.Room(PREFIX + server.secrets.token_urlsafe(6), "Puzzles", rule_puzzles.new_game(spec).rules, None, "host",
                            True, [TOKEN, None], [player.get("username") or "Player", "PuzzleBot"], ready=[False, True], wins=[0, 0],
                            participants=[None, {"id": "bot:puzzlebot", "kind": "bot", "display_name": "PuzzleBot"}],
                            avatars=[player.get("avatar") or server.DEFAULT_AVATAR, PUZZLE_BOT_AVATAR],
                            # (the puzzle is to work the score out yourself: no preview before you confirm)
                            house_rules=False, house_version=None, score_preview=False, show_odds=False,
                            puzzle={"kind": "move", "player": _profile(player)["id"], "spec": spec, "count": 0}, puzzle_store=marks)
        _present(table)
        table.start_puzzle(spec)
        room = table
        return _view()
    return _answer(deal)


def start(settings):
    """Deal a new game: Play solo's open-ended run on House rules (`settings` is JSON:
    {"username", "avatar", "deck": your card designs})."""
    def deal():
        global room
        who = json.loads(settings or "{}")
        table = server.Room(PREFIX + server.secrets.token_urlsafe(6), "Solo table", server.parse_rules(house_rules()), None, "random",
                            True, [TOKEN, None], ["Player", "Golfbot"], house_rules=True, house_version=HOUSE_VERSION,
                            series_mode="wins", practice=True)
        _seat(table, who)
        table.start_round()
        room = table
        return _view()
    return _answer(deal)


def saved():
    """The table as it stands, as JSON for the page to keep ("" with no table): see `resume`."""
    if room is None or room.game is None or room.puzzle:
        return ""
    kept = practice_save.save(room)
    return json.dumps({"schema": SCHEMA, "patch": PATCH_VERSION, "at": time.time(), "kind": "passplay" if room.local else "solo",
                       "timeline": room.timeline, "save": kept})


def resume(kept, who):
    """Sit back down at the table the page kept (`kept` is what `saved` gave it, `who` as
    for `start`). Says the table, or null when what was kept is of another patch (its rules
    may have changed since) or cannot be read."""
    def sit():
        global room
        try:
            was = json.loads(kept)
            if was.get("schema") != SCHEMA or was.get("patch") != PATCH_VERSION or was["save"].get("schema") != practice_save.SCHEMA:
                return None
            fields = dict(was["save"]["room"])
            local = was.get("kind") == "passplay"
            if local:
                seats = [TOKEN] + [f"local:{seat}" for seat in range(1, len(fields["names"]))]
                table = server.Room(rules=rules_from(was["save"]["rules"]), solo=False, seats=seats, **fields)
                table.local = True
            else:
                table = server.Room(rules=rules_from(was["save"]["rules"]), solo=True, seats=[TOKEN, None], practice=True, **fields)
            table.game = practice_save.restore_game(was["save"]["game"])
            table.timeline = list(was.get("timeline") or [])
        except Exception:  # noqa: BLE001 (a save that cannot be read is a table that is gone)
            return None
        if local:
            _present(table)
        else:
            _seat(table, json.loads(who or "{}"))
        if table.status in ("closed", "paused"):
            table.status = "round_over" if table.round_recorded else "playing"
        table.drop_turn_time()  # (the turn come back to was not timed from its start)
        table.version += 1
        room = table
        return _view()
    return _answer(sit)


def state():
    return _answer(_view)


def act(move):
    """A move of the player's (JSON, as the page sends the server: {"action", "version", ...})."""
    def play():
        if room is None:
            raise server.HTTPException(404, "That table is not being played any more.")
        server.apply_move(room, TOKEN, server.Move(**json.loads(move)))
        if room.rule_puzzle and room.puzzle.get("last"):
            # (a puzzle played here earns nothing toward the level kept on the server: no bar is filled)
            room.puzzle["last"].pop("progress", None)
        return _view()
    return _answer(play)


def preview(move):
    """What a move would score, before it is made (the page asks as cards are picked up)."""
    def look():
        if room is None:
            raise server.HTTPException(404, "That table is not being played any more.")
        return server.preview_move(room, TOKEN, server.Move(**json.loads(move)))
    return _answer(look)


def emote(which):
    """The player says something with an emote."""
    def say():
        if room is None or room.game is None:
            raise server.HTTPException(409, "Emotes are available in the lobby and at the game table.")
        room.emote_sequence += 1
        room.emotes[0] = {"id": str(which), "player": 0, "sequence": room.emote_sequence,
                          "expires_at": time.time() + server.EMOTE_SECONDS}
        return _view()
    return _answer(say)


def leave():
    """The player gets up: the table is gone (the page forgets what it kept of it)."""
    global room
    room = None
    return json.dumps({"ok": True})


def bot_wait():
    """How long Golfbot waits before its next move, in seconds: null when it is not its move
    (and at a Pass & Play table, where every seat is a person's)."""
    game = room.game if room else None
    if game is None or not room.solo or room.status != "playing" or game.phase == "setup" or game.decision_player != 1:
        return json.dumps(None)
    return json.dumps(GUESS_PAUSE if game.phase == "guess" else BOT_PAUSE)


def bot_move():
    """Golfbot makes one move, if it is its to make (as the server's bot_loop does, here and
    now and not in another process). Says the table after it, with "reaction": the emote it
    answers an upset with, if any, for the page to show a beat later (see `bot_react`)."""
    def play():
        game = room.game if room else None
        if game is None or not room.solo or room.status != "playing" or game.phase == "setup" or game.decision_player != 1:
            return None
        position = public_position(game)
        position._root_actions = set(legal_actions(game))
        before = server.showing_scores(game)
        try:
            action = choose_action(position)
        except Exception:  # noqa: BLE001 (as on the server: a search that fails is a quick legal move)
            action = None
        allowed = legal_actions(game)
        if action not in allowed:
            action = fallback_action(allowed)
        if action is None:
            return None
        play_action(game, action)
        room.track_scores()
        reaction = server.bot_reaction(room, game, before)
        room.record_result()
        room.version += 1
        return {**_view(), "reaction": reaction}
    return _answer(play)


def bot_react(which):
    """Golfbot's emote, a beat after the move that earned it."""
    def say():
        if room is None or room.status not in ("playing", "round_over", "finished"):
            return None
        room.emote_sequence += 1
        room.emotes[1] = {"id": str(which), "player": 1, "sequence": room.emote_sequence,
                          "expires_at": time.time() + server.EMOTE_SECONDS}
        return _view()
    return _answer(say)
