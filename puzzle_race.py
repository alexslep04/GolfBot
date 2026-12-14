"""Puzzle Rush: a limited-time mode where two or more players race each other at rule puzzles.

Everyone in a race is dealt the same puzzles in the same order, each at a table of their
own, and plays them at their own pace for DURATION seconds. A puzzle is one move, marked
as any rule puzzle is: the best move scores BEST points, another of the best three OTHER,
anything else none. Whoever has the most points when the time is up wins (of two with as
many, whoever got there first).

A race gathers players in the open: the first to join waits in its queue, and once
there are MIN_PLAYERS everyone is sat at their table and a countdown of GATHER seconds
runs there, in which more may join (up to MAX_PLAYERS); should it be left with too few
again, whoever is still there waits at their table for another. This module is the race
itself, with no clock or tables of its own: the server says what time it is, deals the
tables and tells the players (see server.py).
"""
import secrets
from datetime import date, timedelta

import rule_puzzles
import splits

# A limited-time mode: it is released at midnight (Eastern, as a Ranked split turns) at the
# start of OPENS, and is gone DAYS days later. (A debug server has it at any time.)
OPENS = date(2026, 12, 14)
DAYS = 7
OPENS_AT = splits._midnight(OPENS)
CLOSES_AT = splits._midnight(OPENS + timedelta(days=DAYS))


def window(now, always=False):
    """Where the mode stands at `now`: {"open": whether a race can be joined, "opens_in":
    seconds until it is released (0 once it has been), "closes_in": seconds until it goes
    (0 once it has), "days": how long it is out for}. `always`: a debug server's, open
    whatever the time."""
    return {"open": bool(always or OPENS_AT <= now < CLOSES_AT),
            "opens_in": 0 if always else max(0.0, round(OPENS_AT - now, 1)),
            "closes_in": max(0.0, round(CLOSES_AT - now, 1)) if not always or now < CLOSES_AT else float(DAYS * 86400),
            "days": DAYS}

DURATION = 60  # seconds of play
GATHER = 5  # seconds from there being enough players to the start
AWAY = 8  # seconds without a word from a player waiting in the queue before they are taken to have gone
MIN_PLAYERS, MAX_PLAYERS = 2, 8
KEEP = 600  # seconds a finished race is kept, for its players to look at

BEST, OTHER = rule_puzzles.BEST_MOVE_POINTS, rule_puzzles.OTHER_TOP_THREE_POINTS


class Race:
    def __init__(self):
        self.id = secrets.token_urlsafe(8)
        # token -> {"id", "name", "avatar", "points", "solved", "best", "at", "left", "room", "seen"}, in the order joined
        self.players = {}
        self.status = "gathering"  # then "countdown", "running", "over"
        self.starts_at = self.ends_at = None
        # the puzzles, in the order everyone is dealt them (made as the fastest player needs them)
        self.specs = []
        # what each player last said with an emote: token -> {"id", "sequence", "expires_at"}
        # (the racers are at tables of their own, so what one says is the race's to pass on)
        self.emotes = {}
        self.emote_sequence = 0
        # a friend's challenge (see server.py): its two players only, nobody joins from the queue
        self.private = False

    @property
    def open(self):
        """Whether another player may still join."""
        return not self.private and self.status in ("gathering", "countdown") and len(self.players) < MAX_PLAYERS

    def join(self, token, player_id, name, avatar, now):
        if token not in self.players:
            if not self.open:
                raise ValueError("This race has started.")
            self.players[token] = {"id": player_id, "name": name, "avatar": avatar, "points": 0, "solved": 0,
                                   "best": 0, "at": None, "left": False, "room": None, "seen": now}
        else:
            self.players[token].update(name=name, avatar=avatar, seen=now)
        if self.status == "gathering" and len(self.players) >= MIN_PLAYERS:
            self.status, self.starts_at = "countdown", now + GATHER

    def leave(self, token):
        """A player goes: before the start they are simply gone (and the countdown stops
        if too few are left); in a race under way they keep their points, marked as left."""
        if token not in self.players:
            return
        if self.status in ("gathering", "countdown"):
            del self.players[token]
            if len(self.players) < MIN_PLAYERS:
                # (left alone before the start, even by a friend challenged to it: anyone may join now)
                self.status, self.starts_at, self.private = "gathering", None, False
        else:
            self.players[token]["left"] = True

    def here(self, token, now):
        """A player waiting for the start has asked after the race: they are still here."""
        if token in self.players:
            self.players[token]["seen"] = now

    def away(self, now):
        """The players waiting in the queue (not yet at a table) who have not been heard
        from for AWAY seconds."""
        if self.status not in ("gathering", "countdown"):
            return []
        return [token for token, player in self.players.items()
                if not player["room"] and not player.get("bot") and now - player["seen"] > AWAY]

    def add_bot(self, name, avatar, now):
        """A bot to race against (a debug server's: see server.py), which has no table and
        makes no moves: the server scores for it as the race goes. Says its token."""
        token = "bot:" + secrets.token_urlsafe(6)
        self.join(token, "bot:puzzlebot", name, avatar, now)
        self.players[token]["bot"] = True
        return token

    @property
    def people(self):
        """The players who are not bots."""
        return [token for token, player in self.players.items() if not player.get("bot")]

    def due(self, now):
        """Whether the countdown has run out: time for the server to call begin()."""
        return self.status == "countdown" and now >= self.starts_at

    def begin(self, now):
        self.status, self.starts_at, self.ends_at = "running", now, now + DURATION

    def tick(self, now):
        """Time passing: a race whose time is up is over. Says whether that just happened."""
        if self.status == "running" and now >= self.ends_at:
            self.status = "over"
            return True
        return False

    def score(self, token, best, top3, now):
        """A puzzle played by `token`: the points it earns (none once the time is up)."""
        self.tick(now)
        player = self.players.get(token)
        if not player or self.status != "running":
            return 0
        earned = BEST if best else OTHER if top3 else 0
        player["solved"] += 1
        player["best"] += bool(best)
        if earned:
            player["points"] += earned
            player["at"] = now
        return earned

    def emote(self, token, emote, until):
        """A player says something with an emote, shown to everyone in the race until `until`."""
        if token in self.players:
            self.emote_sequence += 1
            self.emotes[token] = {"id": emote, "sequence": self.emote_sequence, "expires_at": until}

    def emotes_for(self, token, now):
        """The emotes showing, as `token`'s table lists them: their own as seat 0 (the seat
        they sit in at their table), anyone else's as 100 and their seat in the race."""
        order = list(self.players)
        return [{"id": said["id"], "player": 0 if other == token else 100 + order.index(other), "sequence": said["sequence"],
                 "remaining_ms": int((said["expires_at"] - now) * 1000)}
                for other, said in self.emotes.items() if said["expires_at"] > now and other in self.players]

    def standings(self):
        """The players, most points first; of two with as many, whoever reached them first."""
        order = list(self.players)
        return sorted(self.players.items(),
                      key=lambda item: (-item[1]["points"], item[1]["at"] if item[1]["at"] is not None else float("inf"),
                                        order.index(item[0])))

    def place(self, token):
        """A player's place, from 1: one more than the players ahead of them (two level on
        points and on when they reached them share a place, as those with no points do)."""
        mine = self.players.get(token)
        if not mine:
            return None
        key = lambda player: (-player["points"], player["at"] if player["at"] is not None else float("inf"))
        return 1 + sum(key(other) < key(mine) for other in self.players.values() if other is not mine)

    def view(self, token, now):
        """The race as one of its players is shown it."""
        self.tick(now)
        seen = {"id": self.id, "status": self.status, "duration": DURATION, "min_players": MIN_PLAYERS,
                "max_players": MAX_PLAYERS,
                # (each with their seat: where they came in the order joined, which is theirs for the race)
                "players": [{"name": player["name"], "avatar": player["avatar"], "points": player["points"],
                             "solved": player["solved"], "best": player["best"], "left": player["left"],
                             "you": other == token, "seat": list(self.players).index(other)}
                            for other, player in self.standings()]}
        if self.status == "countdown":
            seen["starts_in"] = max(0.0, round(self.starts_at - now, 2))
        if self.status == "running":
            seen["remaining"] = max(0.0, round(self.ends_at - now, 2))
        if self.status == "over":
            seen["place"] = self.place(token)
        mine = self.players.get(token)
        if mine and mine["room"]:
            seen["room_id"] = mine["room"]
        return seen
