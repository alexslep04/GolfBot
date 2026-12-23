"""Rule Draft: a limited-time mode where the rules are drafted before each game.

Two players from its queue play casual games one after another, as in Quick Play. Each
game is dealt with no rules; before anyone turns a card up, each player is shown eight
rules of their own, two at a time, and keeps one of each two: four picks each. The two
pools never share a rule, so no rule is drafted by both. Once both have picked, the game
is played with all eight drafted rules, and the opening flips begin.

The draft is on the clock (DRAFT_SECONDS, for all four picks): once it runs out, any
pick still to make is made for that player, one of the two at random. A player who is done
waits for the other.

Released (RELEASED): held back, only a debug server would have it, and nobody is told it is out.
"""
import secrets
from datetime import date, timedelta

import splits
from game import RULE_OPTIONS

RELEASED = True  # False holds it back: a debug server has it, every other has no sign of it
# A limited-time mode: it is released at midnight (Eastern, as a Ranked split turns) at the
# start of OPENS, and is gone DAYS days later. (A debug server has it at any time.)
OPENS = date(2026, 12, 21)
DAYS = 7
OPENS_AT = splits._midnight(OPENS)
CLOSES_AT = splits._midnight(OPENS + timedelta(days=DAYS))

# The rules drafted: every rule there is, but J-J / Q-Q is two, each pair a rule of its own
# (see Rules.royal_only): "royal_jacks" and "royal_queens".
SPLIT = {"royal_pairs": ("royal_jacks", "royal_queens")}
KEYS = [part for key, _ in RULE_OPTIONS for part in SPLIT.get(key, (key,))]
ROYAL_ONLY = {"royal_jacks": "J", "royal_queens": "Q"}

POOL = 8  # rules shown to each player
PICKS = POOL // 2  # one of each two: rules each player drafts
DRAFT_SECONDS = 60  # how long the players have to draft all their rules


def window(now, always=False):
    """Where the mode stands at `now`, as puzzle_race.window has it: {"open", "opens_in",
    "closes_in", "days", "released"}. `always`: a debug server's, open whatever the time.
    Not released, it is closed and gone to everyone else ("released" False: no button)."""
    if not RELEASED and not always:
        return {"open": False, "opens_in": 0, "closes_in": 0, "days": DAYS, "released": False}
    return {"released": True, "open": bool(always or OPENS_AT <= now < CLOSES_AT),
            "opens_in": 0 if always else max(0.0, round(OPENS_AT - now, 1)),
            "closes_in": max(0.0, round(CLOSES_AT - now, 1)) if not always or now < CLOSES_AT else float(DAYS * 86400),
            "days": DAYS}


class Draft:
    """One game's draft: each seat's eight rules (in the pairs they are shown in) and the
    rules each has picked so far."""

    def __init__(self, seats=2, rng=None):
        rng = rng or secrets.SystemRandom()
        keys = list(KEYS)
        if len(keys) < POOL * seats:
            raise ValueError("Not enough rules for every player to have a pool of their own.")
        rng.shuffle(keys)
        # (no rule in two pools: each seat's eight are dealt from the one shuffled list)
        self.pools = [keys[seat * POOL:(seat + 1) * POOL] for seat in range(seats)]
        self.picks = [[] for _ in range(seats)]
        self.rng = rng

    def pair(self, seat):
        """The two rules this seat chooses between now, or None once it has picked them all."""
        step = len(self.picks[seat])
        if step >= PICKS:
            return None
        return self.pools[seat][step * 2:step * 2 + 2]

    def pick(self, seat, key):
        """Keep `key`, one of the two in front of this seat."""
        pair = self.pair(seat)
        if pair is None:
            raise ValueError("You have drafted all your rules.")
        if key not in pair:
            raise ValueError("Pick one of the two rules in front of you.")
        self.picks[seat].append(key)

    def pick_for(self, seat):
        """Time is up: every pick still to make is made for this seat (one of each two, at random)."""
        while (pair := self.pair(seat)) is not None:
            self.picks[seat].append(self.rng.choice(pair))

    @property
    def step(self):
        """The pair the slowest seat is on (0 to PICKS): the one the clock runs for."""
        return min(len(picks) for picks in self.picks)

    def waiting_on(self):
        """The seats the draft waits for: those with picks still to make (none once it is done)."""
        return [seat for seat, picks in enumerate(self.picks) if len(picks) < PICKS]

    @property
    def done(self):
        return all(len(picks) >= PICKS for picks in self.picks)

    def rules(self):
        """Every drafted rule, as draft keys (each seat's picks in turn)."""
        return [key for picks in self.picks for key in picks]

    def settings(self):
        """The rules the game is played with, as Rules fields: each drafted rule on, and J-J /
        Q-Q on for whichever of its pairs were drafted (both: the rule as it is everywhere)."""
        drafted = self.rules()
        values = {key: True for key in drafted if key not in ROYAL_ONLY}
        pairs = [ROYAL_ONLY[key] for key in drafted if key in ROYAL_ONLY]
        if pairs:
            values["royal_pairs"] = True
            values["royal_only"] = pairs[0] if len(pairs) == 1 else ""
        return values

    def view(self, seat):
        """The draft as `seat` sees it: the pair in front of them, what they have picked, and
        what the others have (a spectator, seat None, sees the first seat's)."""
        seat = 0 if seat is None or seat >= len(self.picks) else seat
        return {"pair": self.pair(seat), "step": len(self.picks[seat]), "steps": PICKS,
                "picks": [list(picks) for picks in self.picks], "done": self.done}
