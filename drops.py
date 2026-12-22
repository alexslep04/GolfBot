"""Drops: a new Ranked split, or a limited-time mode released, announced once each.

Players who have turned on "New splits and limited-time modes" in Notifications are sent
a push notification as each of these begins. What has been announced is written down
(see due and fresh) so a restart neither repeats one nor sends ones from before it was
first started.
"""
import limited_modes
import puzzle_race
import rule_draft
import splits

# the limited-time modes: (key, what has its OPENS, OPENS_AT and CLOSES_AT, name, what it is)
LTMS = (
    ("puzzle_rush", puzzle_race, "Puzzle Rush", "Race others to the most puzzle points in a minute."),
    ("rule_draft", rule_draft, "Rule Draft", "Draft your rules before every game, two at a time."),
    ("rule_bonanza", limited_modes.MODES["bonanza"], "Rule Bonanza", limited_modes.MODES["bonanza"].blurb),
    ("fog_of_war", limited_modes.MODES["fog"], "Fog of War", limited_modes.MODES["fog"].blurb),
)


def due(now):
    """Every drop that has begun and is still on at `now`: {key: push notification}."""
    found = {}
    split = splits.number(now)
    if split > 1:
        found[f"split:{split}"] = {"title": f"{splits.label(split)} has started!",
                                   "body": "Ranked MMR has reset. Play Ranked to climb the new leaderboard.",
                                   "tag": "golf-split", "url": ""}
    for key, module, name, body in LTMS:
        if getattr(module, "RELEASED", True) and module.OPENS_AT <= now < module.CLOSES_AT:
            found[f"ltm:{key}:{module.OPENS.isoformat()}"] = {
                "title": f"{name} is out now!", "body": f"A limited-time mode: {body}", "tag": f"golf-ltm-{key}", "url": ""}
    return found


def fresh(now, announced):
    """The drops at `now` not yet announced: {key: push notification}. `announced` is the set
    of keys already told (None: nothing has ever been looked at, so nothing is told)."""
    current = due(now)
    if announced is None:
        return {}
    return {key: payload for key, payload in current.items() if key not in announced}
