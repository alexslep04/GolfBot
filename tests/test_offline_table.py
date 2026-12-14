"""A solo game with no server: the table the browser plays by itself (offline_table)."""
import json
import os
from hashlib import sha256
from pathlib import Path
import random
import re
import subprocess
import sys
import textwrap
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from fastapi.testclient import TestClient

import bot
import offline_bundle
import offline_table as table
from patches import PATCH_VERSION
from server import Store, create_app

WHO = json.dumps({"username": "Spence", "avatar": "", "deck": {"5D": "ripped-5d"}})


def a_move(view, rng):
    """A move the player may make at the table as it stands (None: it is not theirs to make)."""
    if view["status"] == "round_over":
        return {"action": "next_round"}
    game = view["game"]
    legal = game["legal"]
    if game["phase"] == "bonus":
        refs = rng.sample(game["table_refs"], 2)
        return {"action": "swap", "refs": [list(ref) for ref in refs]}
    if game["phase"] == "guess_trade":
        own, other = legal["trade"]
        return {"action": "swap", "refs": [list(rng.choice(own)), list(rng.choice(other))]} if own and other else None
    options = [{"action": "flip", "index": i} for i in legal["flip"]] + [{"action": "swap", "index": i} for i in legal["swap"]]
    options += [{"action": name} for name in ("draw", "discard", "end_turn") if legal[name]]
    if legal["guess"]:
        options += [{"action": "guess", "rank": rng.randint(1, 13)}, {"action": "guess", "rank": None}]
    if legal["keep_layout"]:
        options += [{"action": "arrange", "columns": None}] + [{"action": "arrange", "columns": columns} for columns in legal["arrange"]]
    return rng.choice(options) if options else None


class OfflineTableTests(unittest.TestCase):
    def setUp(self):
        table.room, table.marks = None, table._Marks()
        self.addCleanup(setattr, table, "room", None)
        # (Golfbot's search takes a second a move: here it plays the quick legal move)
        quick = mock.patch.object(table, "choose_action", lambda position: bot.fallback_action(position._root_actions))
        quick.start()
        self.addCleanup(quick.stop)

    def play(self, view, rng, moves=600, until=("round_over",)):
        """Play on from `view`, the player's moves at random and Golfbot's its own, until the game is over."""
        for _ in range(moves):
            if view["status"] in until:
                return view
            if json.loads(table.bot_wait()) is not None:
                after = json.loads(table.bot_move())
                self.assertNotIn("error", after or {})
                self.assertIsNotNone(after)
                self.assertGreater(after["version"], view["version"])
                view = after
                continue
            move = a_move(view, rng)
            self.assertIsNotNone(move, view["game"])
            after = json.loads(table.act(json.dumps({**move, "version": view["version"]})))
            if "error" in after:
                self.assertEqual(after["status"], 422, after)  # (a move the rules turn away, as the server would)
                continue
            view = after
        self.fail("the game never ended")

    def test_a_solo_game_is_dealt_played_to_its_end_and_dealt_again_with_no_server(self):
        view = json.loads(table.start(WHO))
        self.assertTrue(view["id"].startswith(table.PREFIX))
        self.assertEqual((view["offline"], view["solo"], view["practice"], view["house_rules"], view["status"]), (True, True, True, True, "playing"))
        self.assertEqual((view["names"], view["viewer"], view["patch"]), (["Spence", "Golfbot"], 0, PATCH_VERSION))
        self.assertEqual(view["skins"], [{"5D": "ripped-5d"}, {}])
        self.assertEqual((view["connected"], view["game"]["phase"]), ([True, True], "setup"))
        rng = random.Random(7)
        over = self.play(view, rng)
        self.assertEqual((over["status"], over["game"]["phase"], len(over["history"])), ("round_over", "over", 1))
        self.assertEqual(sum(over["wins"]), 0 if over["history"][0]["winner"] is None else 1)
        # the next game is dealt at the same table, as Play solo's run goes on
        again = json.loads(table.act(json.dumps({"action": "next_round", "version": over["version"]})))
        self.assertEqual((again["status"], again["round"], again["game"]["phase"]), ("playing", 2, "setup"))

    def test_what_the_server_would_refuse_is_refused_the_same_way(self):
        self.assertEqual(json.loads(table.state()), {"error": "That table is not being played any more.", "status": 404})
        view = json.loads(table.start(WHO))
        stale = json.loads(table.act(json.dumps({"action": "flip", "index": 0, "version": view["version"] + 5})))
        self.assertEqual(stale, {"error": "The table changed. Please try your action again.", "status": 409})
        early = json.loads(table.act(json.dumps({"action": "draw", "version": view["version"]})))
        # (drawing before the opening cards are flipped: not your decision, or not a move yet, by who goes first)
        self.assertIn(early["status"], (403, 422))
        self.assertTrue(early["error"])
        self.assertEqual(json.loads(table.bot_wait()), None)  # (nobody's move but the player's, while the opening cards are flipped)
        self.assertEqual(json.loads(table.bot_move()), None)

    def test_the_table_is_kept_and_sat_back_down_at_as_it_was(self):
        self.assertEqual(table.saved(), "")
        view = json.loads(table.start(WHO))
        rng = random.Random(3)
        for _ in range(12):  # (a few moves in)
            if json.loads(table.bot_wait()) is not None:
                view = json.loads(table.bot_move())
            else:
                after = json.loads(table.act(json.dumps({**a_move(view, rng), "version": view["version"]})))
                view = view if "error" in after else after
        kept = table.saved()
        self.assertEqual(json.loads(kept)["patch"], PATCH_VERSION)
        table.room = None
        back = json.loads(table.resume(kept, json.dumps({"username": "Spencer", "avatar": ""})))
        self.assertEqual((back["id"], back["round"], back["status"], back["names"]), (view["id"], view["round"], view["status"], ["Spencer", "Golfbot"]))
        self.assertEqual(back["game"]["players"], view["game"]["players"])
        self.assertEqual((back["game"]["phase"], back["game"]["discard"], back["game"]["scores"]), (view["game"]["phase"], view["game"]["discard"], view["game"]["scores"]))
        self.assertEqual(back["timeline"], view["timeline"])
        self.assertEqual(self.play(back, rng)["status"], "round_over")  # (and it plays on to its end)
        # a table kept on another patch (its rules may have changed), or one that cannot be read, is gone
        table.room = None
        self.assertIsNone(json.loads(table.resume(json.dumps({**json.loads(kept), "patch": "0.0.1"}), WHO)))
        self.assertIsNone(json.loads(table.resume("not a table", WHO)))
        self.assertIsNone(table.room)

    def test_emotes_previews_and_getting_up(self):
        view = json.loads(table.start(WHO))
        said = json.loads(table.emote("gg"))
        self.assertEqual([(emote["id"], emote["player"]) for emote in said["emotes"]], [("gg", 0)])
        self.assertEqual(said["version"], view["version"])  # (an emote is no move)
        answered = json.loads(table.bot_react("laughing"))
        self.assertEqual(sorted((emote["id"], emote["player"]) for emote in answered["emotes"]), [("gg", 0), ("laughing", 1)])
        for index in view["game"]["legal"]["flip"][:2]:
            view = json.loads(table.act(json.dumps({"action": "flip", "index": index, "version": view["version"]})))
        if view["game"]["decision_player"] == 1:
            view = json.loads(table.bot_move())
            while json.loads(table.bot_wait()) is not None:
                view = json.loads(table.bot_move())
        preview = json.loads(table.preview(json.dumps({"action": "swap", "index": 0, "version": view["version"]})))
        self.assertNotIn("error", preview)
        self.assertEqual(json.loads(table.leave()), {"ok": True})
        self.assertEqual(json.loads(table.state())["status"], 404)

    def test_pass_and_play_is_dealt_for_everyone_on_the_one_device_and_kept(self):
        asked = {"names": ["Ann", "Bo", "Cy"], "avatars": [], "house_rules": True, "first": "host", "rules": {}}
        view = json.loads(table.pass_play(json.dumps(asked)))
        self.assertTrue(view["id"].startswith(table.PREFIX))
        self.assertEqual((view["local"], view["solo"], view["offline"], view["names"], view["game_type"]), (True, False, True, ["Ann", "Bo", "Cy"], "many"))
        self.assertEqual((len(set(view["avatars"])), view["status"], view["first"]), (3, "playing", "random"))
        self.assertIsNone(json.loads(table.bot_wait()))  # (every seat is a person's: Golfbot never moves here)
        rng, seats = random.Random(11), set()
        for _ in range(40):  # (the device plays for whoever is up: the opening flips go round the table)
            seats.add(view["viewer"])
            after = json.loads(table.act(json.dumps({**a_move(view, rng), "version": view["version"]})))
            view = view if "error" in after else after
        self.assertEqual(seats, {0, 1, 2})
        self.assertIsNone(json.loads(table.bot_move()))
        kept = table.saved()
        self.assertEqual(json.loads(kept)["kind"], "passplay")
        table.room = None
        back = json.loads(table.resume(kept, WHO))
        self.assertEqual((back["id"], back["local"], back["names"], back["viewer"]), (view["id"], True, ["Ann", "Bo", "Cy"], view["viewer"]))
        self.assertEqual((back["game"]["players"], back["game"]["phase"], back["avatars"]), (view["game"]["players"], view["game"]["phase"], view["avatars"]))
        self.assertEqual(self.play(back, rng)["status"], "round_over")
        # two players may choose who goes first; a table of one, or of nine, is not Pass & Play's
        two = json.loads(table.pass_play(json.dumps({"names": ["Ann", "Bo"], "house_rules": False, "first": "host", "rules": {"royal_pairs": True}})))
        self.assertEqual((two["first"], two["house_rules"], two["game_type"], two["rules"]["royal_pairs"], two["rules"]["holdem"]), ("host", False, "1v1", True, False))
        for names in (["Ann"], [f"P{n}" for n in range(9)]):
            self.assertEqual(json.loads(table.pass_play(json.dumps({"names": names})))["status"], 422)

    def test_rule_puzzles_are_made_and_marked_here_and_count_toward_nothing(self):
        view = json.loads(table.puzzle(WHO))
        self.assertTrue(view["id"].startswith(table.PREFIX))
        self.assertEqual((view["puzzle"]["kind"], view["puzzle"]["count"], view["names"], view["status"]), ("move", 1, ["Spence", "PuzzleBot"], "playing"))
        self.assertEqual(sum(view["rules"].values()), 1)  # (one rule in play: the one the puzzle is about)
        self.assertEqual(table.saved(), "")  # (one move long: not kept between visits)
        rng = random.Random(2)
        done = self.play(view, rng, moves=30, until=("finished",))
        last = done["puzzle"]["last"]
        self.assertIn(last["best"], (True, False))
        self.assertEqual((last["stats"]["all"]["puzzles"], last["stats"]["all"]["best_score"]), (1, 100.0 if last["best"] else 0.0))
        self.assertNotIn("progress", last)  # (nothing is earned toward the level the server keeps)
        self.assertTrue(last["top"])
        # the next is dealt at the same table, about another rule
        again = json.loads(table.puzzle(WHO))
        self.assertEqual((again["id"], again["puzzle"]["count"], again["status"], again["puzzle"]["last"]), (done["id"], 2, "playing", None))
        self.assertGreater(again["version"], done["version"])
        self.assertNotEqual(again["puzzle"]["rule"], view["puzzle"]["rule"])
        self.assertEqual(self.play(again, rng, moves=30, until=("finished",))["puzzle"]["last"]["stats"]["all"]["puzzles"], 2)

    def test_it_loads_as_the_browser_loads_it_with_none_of_the_servers_packages(self):
        """The browser has no web framework: the module stands in for what server.py names of
        it (and server.py builds no site). Any new name the server takes from a package that
        is not there shows up here, before it breaks offline play."""
        script = textwrap.dedent("""
            import importlib.abc, json, sys
            BLOCKED = ("fastapi", "pydantic", "pydantic_core", "starlette", "uvicorn", "google", "pywebpush", "websockets", "anyio")
            class Blocker(importlib.abc.MetaPathFinder):
                def find_spec(self, name, path, target=None):
                    if name.split(".")[0] in BLOCKED and name not in sys.modules:
                        raise ModuleNotFoundError("not in a browser: " + name)
            sys.meta_path.insert(0, Blocker())
            sys.path.insert(0, sys.argv[1])
            import offline_table as table, server
            assert server.app is None
            view = json.loads(table.start(json.dumps({"username": "Spence"})))
            for index in view["game"]["legal"]["flip"][:2]:
                view = json.loads(table.act(json.dumps({"action": "flip", "index": index, "version": view["version"]})))
                assert "error" not in view, view
            moves = 0
            while json.loads(table.bot_wait()) is not None and moves < 8:
                view = json.loads(table.bot_move()); moves += 1
            kept = table.saved()
            assert json.loads(table.resume(kept, "{}"))["id"] == view["id"]
            assert json.loads(table.pass_play(json.dumps({"names": ["Ann", "Bo"]})))["local"] is True
            assert json.loads(table.puzzle("{}"))["puzzle"]["kind"] == "move"
            print(json.dumps([view["status"], view["game"]["phase"] != "setup", view["offline"]]))
        """)
        done = subprocess.run([sys.executable, "-c", script, ROOT], capture_output=True, text=True, timeout=120,
                              env={**os.environ, "GOLFBOT_HISTORY_DB": ":memory:"})
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        self.assertEqual(json.loads(done.stdout.strip().splitlines()[-1]), ["playing", True, True])


class OfflineBundleTests(unittest.TestCase):
    """What a browser is told to keep, so that solo games can be played with no connection (offline_bundle)."""
    def setUp(self):
        self.client = TestClient(create_app(Store()))
        self.addCleanup(self.client.close)

    def test_the_games_code_is_bundled_whole_under_a_version_that_follows_it(self):
        modules = offline_bundle.python_modules()
        for needed in ("offline_table", "server", "game", "scoring", "bot", "practice_save", "match_settings", "rule_help"):
            self.assertIn(needed, modules)
        self.assertNotIn("launch", modules)  # (nothing the table does not import)
        bundle = self.client.get("/api/offline/python").json()
        self.assertEqual((bundle["entry"], sorted(bundle["files"])), ("offline_table", sorted([f"{name}.py" for name in modules] + ["RULES.md"])))
        self.assertEqual(bundle["files"]["game.py"], (Path(ROOT) / "game.py").read_text(encoding="utf-8"))
        self.assertEqual(bundle["version"], sha256(json.dumps(bundle["files"], sort_keys=True).encode()).hexdigest()[:16])
        # (the page asks for it by its version, and keeps it under that address)
        self.assertEqual(self.client.get(f"/api/offline/python?v={bundle['version']}").json()["version"], bundle["version"])

    def test_what_is_kept_is_what_the_page_asks_for(self):
        manifest = self.client.get("/api/offline").json()
        self.assertEqual(manifest["python"], "api/offline/python?v=" + offline_bundle.python_bundle()["version"])
        self.assertTrue(manifest["engine"].startswith("https://") and manifest["engine"].endswith("/"))
        self.assertIn("pyodide.asm.wasm", manifest["engine_files"])
        static = manifest["static"]
        # every script and stylesheet the page loads, by the very address the page names it with
        page = self.client.get("/").text
        asked = re.findall(r'"(static/[\w./-]+\.(?:js|css)\?v=\w+)"', page)
        self.assertGreaterEqual(len(asked), 9)
        for address in asked:
            self.assertIn(address, static)
        self.assertIn('"static/offline.js?v=', page)
        # emotes as app.js asks for them (by the versions the page is told), the worker by its plain name
        versions = json.loads(re.search(r'<script id="boot-data" type="application/json">(.*?)</script>', page, re.S)[1])["emoteVersions"]
        self.assertIn(f"static/emotes/laughing.png?v={versions['laughing']}", static)
        self.assertTrue(any(name.startswith("static/offline-worker.js?k=") for name in static))
        # every file is there to be fetched, each named with a version, and nothing that is no part of the page
        for name in static:
            path, _, version = name.partition("?")
            self.assertTrue(version[:2] in ("v=", "k=") and len(version) > 6, name)
            self.assertEqual(self.client.get("/" + name).status_code, 200, name)
            self.assertFalse(path.endswith((".html", ".cjs")) or path == "static/sw.js", name)
        for needed in ("static/fonts/seurat-pro-b.woff2", "static/assets/card-back.png", "static/assets/fairway.svg"):
            self.assertTrue(any(name.startswith(needed + "?k=") for name in static), needed)
        # the version changes when anything kept does
        with mock.patch.object(offline_bundle, "ENGINE", offline_bundle.ENGINE + "newer/"):
            self.assertNotEqual(self.client.get("/api/offline").json()["version"], manifest["version"])
        self.assertEqual(self.client.get("/api/offline").json()["version"], manifest["version"])


if __name__ == "__main__":
    unittest.main()
