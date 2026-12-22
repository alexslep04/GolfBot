"""The limited-time modes played as Quick Play is, described as data: one Mode each.

Rule Bonanza is casual games with every rule in the game switched on. Fog of War is casual
games on the House rules where neither player sees the other's cards. Each has a window as
Rule Draft's does, and drops.py announces it the same way.

Neither is released yet (RELEASED): only a debug server has them, and nobody is told they
are out.
"""
from dataclasses import dataclass
from datetime import date, timedelta

import game
import splits
from match_settings import house_rules


@dataclass  # (not frozen: the tests release a mode by patching it)
class Mode:
    key: str
    name: str
    blurb: str  # the line its announcement uses
    house_rules: bool  # whether its tables are dealt, and counted as, the House rules
    RELEASED: bool = False  # not out yet: a debug server has it, every other has no sign of it
    # released at midnight (Eastern) at the start of OPENS, gone DAYS days later
    # (the date is a placeholder until a release is chosen)
    OPENS: date = date(2027, 1, 4)
    DAYS: int = 7

    @property
    def OPENS_AT(self):
        return splits._midnight(self.OPENS)

    @property
    def CLOSES_AT(self):
        return splits._midnight(self.OPENS + timedelta(days=self.DAYS))

    def window(self, now, always=False):
        """Where the mode stands at `now`, as rule_draft.window has it: {"open", "opens_in",
        "closes_in", "days", "released"}. `always`: a debug server's, open whatever the time.
        Not released, it is closed and gone to everyone else ("released" False: no button)."""
        if not self.RELEASED and not always:
            return {"open": False, "opens_in": 0, "closes_in": 0, "days": self.DAYS, "released": False}
        return {"released": True, "open": bool(always or self.OPENS_AT <= now < self.CLOSES_AT),
                "opens_in": 0 if always else max(0.0, round(self.OPENS_AT - now, 1)),
                "closes_in": max(0.0, round(self.CLOSES_AT - now, 1)) if not always or now < self.CLOSES_AT else float(self.DAYS * 86400),
                "days": self.DAYS}

    def rules(self):
        """The rules a game of this mode is dealt with."""
        if self.house_rules:
            return game.Rules(**house_rules())
        # (every rule there is, read at each deal, so one added later joins on its own)
        return game.Rules(**{key: True for key, _ in game.RULE_OPTIONS})


MODES = {mode.key: mode for mode in (
    Mode("bonanza", "Rule Bonanza", "Every rule in the game, all at once.", house_rules=False),
    Mode("fog", "Fog of War", "Play without ever seeing your opponent's cards.", house_rules=True),
)}


def windows(now, always=False):
    """Every mode's window at `now`, by key."""
    return {key: mode.window(now, always) for key, mode in MODES.items()}
