"""A one-off repair of two players' Ranked ratings, run once when the store opens.

1.5.2 went out with the widening of every rating at a patch change still in (from 1.4.0: a
new patch made each rating less certain once, so it would re-settle on changed rules). Ranked
splits start ratings over now and that widening was taken out in the next deploy, but by then
one Ranked series had been rated under it: L9TPDCdoMn11mzHi, Nathan against Spence on
2026-12-04, moved their MMR from a deviation near 170 instead of their settled 75 and 91. The
series stands as it was played; its ratings are done again here from the players' numbers as
they stood before its first game. Those numbers come from replaying every Ranked event since
the Dec 3 backup with this code, each checked against the ratings the server recorded then.
"""
import json
import logging

log = logging.getLogger(__name__)

PATCH = '1.5.2'
MATCH = 'L9TPDCdoMn11mzHi'
MARK = ('repair', MATCH + ':rerate')  # the progression_events row left behind once this has run
NATHAN = 'account:3a355f9c880ec359bf96184f0b7cf392'
SPENCE = 'account:9dfdbe0604f9570a4a7975ba4e259e8e'
PLAYERS = [{'id': NATHAN, 'unique_name': 'nathan', 'display_name': 'Nathan', 'kind': 'account'},
           {'id': SPENCE, 'unique_name': 'spence', 'display_name': 'Spence', 'kind': 'account'}]
# each rating as it stood before game 1: rating, rd, volatility, wins, draws, losses, played_at
BEFORE = {
    (NATHAN, 'series'): (1153.1540347015928, 75.54739909814786, 0.06002104211133325, 36, 1, 28, 1796404738.919256),
    (NATHAN, 'game'): (989.6746916473556, 61.51339140850938, 0.060049571338615625, 171, 8, 145, 1796404738.919256),
    (SPENCE, 'series'): (1093.1471297982603, 90.90915963876563, 0.06001686432413708, 15, 0, 19, 1796420690.592191),
    (SPENCE, 'game'): (963.8319824018445, 62.79135008871631, 0.06002176734856832, 74, 2, 91, 1796420690.592191),
}
# the five games (the seat that won each, and when it ended), then the series, won by Spence (seat 1)
GAMES = [(0, 1796424849.8715453), (1, 1796424960.7960496), (1, 1796425043.0441854), (1, 1796425155.4001598), (0, 1796425329.2570114)]
SERIES = (1, 1796425329.2570114)
# the MMR the server recorded under the widening (after, rd): the repair runs only while that still stands
RECORDED = {NATHAN: (1083, 155), SPENCE: (1169, 161)}
EVENTS = [f'{MATCH}:{i}' for i in range(1, len(GAMES) + 1)] + [MATCH + ':series']


def run(service):
    """Rate the series again on `service` (a Progression), once; None when there is nothing to do."""
    db = service.db
    with service.lock, db:
        if db.execute("SELECT 1 FROM progression_events WHERE patch=? AND mode=? AND event_id=?", (PATCH, *MARK)).fetchone():
            return None
        event = db.execute("SELECT result FROM progression_events WHERE patch=? AND mode='glicko-series' AND event_id=?",
                           (PATCH, MATCH + ':series')).fetchone()
        if event is None:
            return None  # not the database the series was rated in
        shown = {entry['id']: (entry['after'], entry['rd']) for entry in json.loads(event[0])}
        rows = {key: db.execute("SELECT rating, played_at, patch FROM ratings WHERE id=? AND kind=?", key).fetchone() for key in BEFORE}
        # only while neither player has been rated since: a later result would have been built on these
        untouched = shown == RECORDED and all(
            row is not None and row[2] == PATCH and abs(row[1] - SERIES[1]) < 60
            and (kind == 'game' or round(row[0]) == RECORDED[player][0])
            for (player, kind), row in rows.items())
        if not untouched:
            log.warning("The ratings of %s were not redone: they have moved on since (%s)", MATCH, rows)
            return None
        for (player, kind), (rating, rd, volatility, wins, draws, losses, played_at) in BEFORE.items():
            db.execute("""UPDATE ratings SET rating=?, rd=?, volatility=?, wins=?, draws=?, losses=?, played_at=?, patch='1.5.1'
                WHERE id=? AND kind=?""", (rating, rd, volatility, wins, draws, losses, played_at, player, kind))
        db.execute(f"""DELETE FROM progression_events WHERE patch=? AND mode IN ('glicko-game', 'glicko-series')
            AND event_id IN ({','.join('?' * len(EVENTS))})""", (PATCH, *EVENTS))
        games = [service._rate_locked('game', event_id, PLAYERS, winner, PATCH, at)
                 for event_id, (winner, at) in zip(EVENTS, GAMES)]
        series = service._rate_locked('series', EVENTS[-1], PLAYERS, SERIES[0], PATCH, SERIES[1])
        # the match's own record of what each game and the series did, shown on the Play tab
        row = db.execute("SELECT payload FROM matches WHERE id=?", (MATCH,)).fetchone()
        if row:
            payload = json.loads(row[0])
            for rnd, result in zip(payload.get('rounds') or [], games):
                rnd['game_rating'] = result
            if payload.get('rounds'):
                payload['rounds'][-1]['mmr'] = series
            db.execute("UPDATE matches SET payload=? WHERE id=?", (json.dumps(payload), MATCH))
        db.execute("INSERT INTO progression_events(patch, mode, event_id, result) VALUES (?,?,?,?)",
                   (PATCH, *MARK, json.dumps({'games': games, 'series': series})))
    log.info("The ratings of %s were done again without the patch widening: %s", MATCH,
             [(entry['label'], entry['before'], entry['after']) for entry in series])
    return series
