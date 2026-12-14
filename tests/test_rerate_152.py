"""The one-off repair of the Ranked series rated under 1.5.2's patch widening (rerate_152)."""
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import rerate_152 as repair
from match_history import MatchHistory
from progression import Progression

RECORDED = [{'id': repair.NATHAN, 'label': 'nathan', 'before': 1153, 'after': 1083, 'delta': -70, 'rd': 155},
            {'id': repair.SPENCE, 'label': 'spence', 'before': 1093, 'after': 1169, 'delta': 76, 'rd': 161}]
REDONE = [{'id': repair.NATHAN, 'label': 'nathan', 'before': 1153, 'after': 1135, 'delta': -18, 'rd': 75},
          {'id': repair.SPENCE, 'label': 'spence', 'before': 1093, 'after': 1119, 'delta': 26, 'rd': 89}]
GAME_ONE = [{'id': repair.NATHAN, 'label': 'nathan', 'before': 990, 'after': 1000, 'delta': 10, 'rd': 62},
            {'id': repair.SPENCE, 'label': 'spence', 'before': 964, 'after': 954, 'delta': -10, 'rd': 63}]


class Rerate152Tests(unittest.TestCase):
    def setUp(self):
        fd, self.path = tempfile.mkstemp(suffix='.sqlite3')
        os.close(fd)
        self.addCleanup(lambda: os.path.exists(self.path) and os.remove(self.path))
        self.history = MatchHistory(self.path)
        self.addCleanup(self.history.close)
        self.service = Progression(self.history)

    def seed(self, played_at=repair.SERIES[1]):
        """The live database as 1.5.2 left it: the series rated from widened deviations."""
        db = self.service.db
        widened = {(repair.NATHAN, 'series'): (1083.2, 155.3, 36, 1, 29), (repair.NATHAN, 'game'): (951.7, 120.9, 173, 8, 148),
                   (repair.SPENCE, 'series'): (1168.8, 160.6, 16, 0, 19), (repair.SPENCE, 'game'): (1001.9, 121.1, 77, 2, 93)}
        with db:
            for (player, kind), (rating, rd, wins, draws, losses) in widened.items():
                db.execute("""INSERT INTO ratings(id,kind,label,rating,rd,volatility,wins,draws,losses,played_at,patch,split)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,1)""", (player, kind, 'x', rating, rd, 0.06, wins, draws, losses, played_at, '1.5.2'))
            for event_id in repair.EVENTS:
                mode = 'glicko-series' if event_id.endswith(':series') else 'glicko-game'
                db.execute("INSERT INTO progression_events VALUES (?,?,?,?)", ('1.5.2', mode, event_id, json.dumps(RECORDED)))
            rounds = [{'round': i, 'winner': winner, 'ended_at': at, 'game_rating': RECORDED} for i, (winner, at) in enumerate(repair.GAMES, 1)]
            rounds[-1]['mmr'] = RECORDED
            db.execute("INSERT INTO matches(id,host,guest,updated,payload) VALUES (?,?,?,?,?)",
                       (repair.MATCH, 'h', 'g', played_at, json.dumps({'id': repair.MATCH, 'rounds': rounds})))

    def rows(self):
        return {(player, kind): (round(rating), round(rd), wins, draws, losses, patch) for player, kind, rating, rd, wins, draws, losses, patch
                in self.service.db.execute("SELECT id,kind,rating,rd,wins,draws,losses,patch FROM ratings ORDER BY id, kind")}

    def test_the_series_is_rated_again_from_the_numbers_before_it_when_the_store_opens(self):
        self.seed()
        Progression(self.history)  # opening the store runs it
        self.assertEqual(self.rows(), {
            (repair.NATHAN, 'game'): (977, 61, 173, 8, 148, '1.5.2'), (repair.NATHAN, 'series'): (1135, 75, 36, 1, 29, '1.5.2'),
            (repair.SPENCE, 'game'): (977, 62, 77, 2, 93, '1.5.2'), (repair.SPENCE, 'series'): (1119, 89, 16, 0, 19, '1.5.2')})
        events = {event_id: json.loads(result) for event_id, result in
                  self.service.db.execute("SELECT event_id, result FROM progression_events WHERE mode LIKE 'glicko-%'")}
        self.assertEqual(sorted(events), sorted(repair.EVENTS))
        self.assertEqual(events[repair.MATCH + ':1'], GAME_ONE)
        self.assertEqual(events[repair.MATCH + ':series'], REDONE)
        payload = json.loads(self.service.db.execute("SELECT payload FROM matches WHERE id=?", (repair.MATCH,)).fetchone()[0])
        self.assertEqual(payload['rounds'][0]['game_rating'], GAME_ONE)
        self.assertEqual(payload['rounds'][-1]['mmr'], REDONE)
        # (the board as it stood then, in split 1: a later split would have started everyone over)
        with patch('progression.time.time', return_value=repair.SERIES[1]):
            board = {row['id']: (row['mmr'], row['provisional'], row['wins'], row['losses']) for row in self.service.leaderboard()['pvp']}
        self.assertEqual(board, {repair.NATHAN: (1135, False, 36, 29), repair.SPENCE: (1119, False, 16, 19)})
        # once: the second opening finds its mark and leaves everything alone
        self.assertIsNone(repair.run(self.service))
        self.assertEqual(events[repair.MATCH + ':series'], REDONE)

    def test_nothing_is_touched_in_another_database_or_once_a_player_has_been_rated_since(self):
        self.assertIsNone(repair.run(self.service))
        self.assertEqual(self.service.db.execute("SELECT count(*) FROM progression_events").fetchone()[0], 0)
        self.seed(played_at=repair.SERIES[1] + 3600)  # a later result was built on the widened numbers
        self.assertIsNone(repair.run(self.service))
        self.assertEqual(self.rows()[(repair.NATHAN, 'series')], (1083, 155, 36, 1, 29, '1.5.2'))
        self.assertEqual(self.service.db.execute("SELECT count(*) FROM progression_events WHERE mode='repair'").fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
