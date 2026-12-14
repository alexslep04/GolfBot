import json
from pathlib import Path
import secrets
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from game import Rules
from match_history import MatchHistory, browser_key
from server import COOKIE, Move, Room, Store, apply_move, create_app


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.addCleanup(self.store.history.close)
        self.room = Room('room', 'Friends table', Rules(poisoned_card=True), 3, 'alternate', False,
                         ['host-token', 'guest-token'], ['Alex', 'Guest'], history_store=self.store.history)

    def finish(self, scores):
        self.room.start_round()
        self.room.game.phase = 'over'
        with patch.object(self.room.game, 'score', side_effect=lambda player: scores[player]):
            self.room.record_result()
            self.room.record_result()  # Repeated delivery cannot duplicate a game.

    def test_series_contains_each_game_ties_winner_and_summed_points(self):
        for scores in ([10, 1], [2, 2], [-4, 5], [3, -2]):
            self.finish(scores)
        records = self.store.history.for_browser('host-token')
        self.assertEqual(len(records), 1)
        match = records[0]
        self.assertEqual(match['points'], [11, 6])
        self.assertEqual(match['wins'], [1, 2])
        self.assertEqual(match['winner'], 1)
        self.assertEqual(match['status'], 'finished')
        self.assertEqual([r['scores'] for r in match['rounds']], [[10, 1], [2, 2], [-4, 5], [3, -2]])
        self.assertIsNone(match['rounds'][1]['winner'])
        self.assertEqual(match['viewer'], 0)
        guest = self.store.history.for_browser('guest-token')[0]
        self.assertEqual(guest['viewer'], 1)
        self.assertEqual(guest['points'], match['points'])

    def test_series_winner_uses_wins_not_total_points(self):
        for scores in ([-30, 0], [3, 2], [3, 2]):
            self.finish(scores)
        match = self.store.history.for_browser('host-token')[0]
        self.assertEqual(match['points'], [-24, 4])
        self.assertEqual(match['winner'], 1)

    def test_rematch_retains_old_results_and_gets_new_match_id(self):
        for scores in ([0, 10], [-2, 1]):
            self.finish(scores)
        old = self.store.history.for_browser('host-token')[0]
        apply_move(self.room, 'host-token', Move(action='rematch', version=self.room.version))
        self.assertNotEqual(self.room.match_id, old['id'])
        self.assertEqual(self.room.history, [])
        self.finish([4, 9])
        matches = self.store.history.for_browser('host-token')
        self.assertEqual(len(matches), 2)
        self.assertEqual(matches[0]['status'], 'in_progress')
        self.assertEqual(matches[0]['points'], [4, 9])
        self.assertEqual(matches[1]['points'], [-2, 11])
        self.assertEqual(matches[1]['rounds'], old['rounds'])

    def test_your_matches_are_your_accounts_whichever_browser_they_were_played_in(self):
        """Signed in, a match played on another device (or in the browser, and looked at from
        the Home Screen app) is yours: it is listed with your own, and your seat is marked."""
        self.room.participants = [{'id': 'account:alex', 'kind': 'account', 'display_name': 'Alex', 'unique_name': 'alex'},
                                  {'id': 'browser:' + browser_key('guest-token')[:32], 'kind': 'guest', 'display_name': 'Guest'}]
        self.finish([4, 10])
        mine = lambda token, player=None: self.store.history.for_browser(token, mine=True, player=player)
        # the browser it was played in, as ever; another browser of the same account's, by the account
        self.assertEqual([match['viewer'] for match in mine('host-token')], [0])
        self.assertEqual([match['viewer'] for match in mine('guest-token')], [1])
        self.assertEqual(mine('alexs-phone'), [])
        self.assertEqual([(match['names'], match['viewer']) for match in mine('alexs-phone', 'account:alex')], [(['Alex', 'Guest'], 0)])
        # (the seat this browser sat in comes first: two accounts at one device are not mixed up)
        self.assertEqual(mine('guest-token', 'account:alex')[0]['viewer'], 1)
        # nobody else's: another account, or a signed-in stranger looking from their own browser
        self.assertEqual(mine('outsider', 'account:someone-else'), [])
        # everyone's list marks the account's seat too, and nobody's for a stranger
        self.assertEqual(self.store.history.for_browser('alexs-phone', player='account:alex')[0]['viewer'], 0)
        self.assertIsNone(self.store.history.for_browser('outsider', player='account:someone-else')[0]['viewer'])
        payload = json.dumps(mine('alexs-phone', 'account:alex'))
        for forbidden in ('host-token', 'guest-token', browser_key('host-token')):
            self.assertNotIn(forbidden, payload)

    def test_shared_history_viewer_labels_and_no_card_or_session_secrets(self):
        self.finish([4, 10])
        others = self.store.history.for_browser('outsider')
        self.assertEqual(len(others), 1)
        self.assertIsNone(others[0]['viewer'])
        self.assertEqual(others[0]['names'], ['Alex', 'Guest'])
        payload = json.dumps(self.store.history.for_browser('host-token'))
        for forbidden in ('host-token', 'guest-token', browser_key('host-token'), browser_key('guest-token'), 'draw_pile', 'held_card', 'golf_session'):
            self.assertNotIn(forbidden, payload)
        self.assertEqual(len(browser_key('host-token')), 64)

    def test_leaving_or_cleanup_records_unfinished_series(self):
        self.finish([4, 10])
        self.store.history.save(self.room, abandoned=True)
        match = self.store.history.for_browser('host-token')[0]
        self.assertEqual(match['status'], 'abandoned')
        self.assertIsNone(match['winner'])
        self.assertEqual(match['points'], [4, 10])

    def test_other_players_see_solo_and_multiplayer_matches_with_correct_viewer(self):
        self.finish([4, 10])
        multiplayer_id = self.room.match_id
        self.room.match_id = 'another-players-solo'
        self.room.solo, self.room.best_of = True, 1
        self.room.seats, self.room.names = ['third-token', None], ['Another player', 'GolfBot']
        self.room.history, self.room.wins = [], [0, 0]
        self.finish([9, 2])
        for token, expected in (
            ('host-token', {multiplayer_id: 0, self.room.match_id: None}),
            ('guest-token', {multiplayer_id: 1, self.room.match_id: None}),
            ('third-token', {multiplayer_id: None, self.room.match_id: 0}),
            (None, {multiplayer_id: None, self.room.match_id: None}),
        ):
            matches = self.store.history.for_browser(token)
            self.assertEqual({match['id']: match['viewer'] for match in matches}, expected)
            self.assertEqual({match['solo'] for match in matches}, {False, True})

    def test_solo_results_are_saved_and_keep_completed_status_after_leaving(self):
        self.room.solo, self.room.best_of = True, 1
        self.room.seats[1], self.room.names[1] = None, 'GolfBot'
        self.finish([2, 7])
        self.store.history.save(self.room, abandoned=True)
        match = self.store.history.for_browser('host-token')[0]
        self.assertTrue(match['solo'])
        self.assertEqual(match['names'], ['Alex', 'GolfBot'])
        self.assertEqual(match['status'], 'finished')
        self.assertEqual(match['winner'], 0)
        self.assertEqual(match['points'], [2, 7])
        self.assertEqual(match['viewer'], 0)
        self.assertIsNone(self.store.history.for_browser('outsider')[0]['viewer'])
        self.assertIsNone(self.store.history.for_browser(None)[0]['viewer'])

    def test_completed_multiplayer_match_survives_abandon_save(self):
        self.room.best_of = 1
        self.finish([2, 7])
        self.store.history.save(self.room, abandoned=True)
        match = self.store.history.for_browser('host-token')[0]
        self.assertFalse(match['solo'])
        self.assertEqual(match['status'], 'finished')
        self.assertEqual(match['winner'], 0)

    def test_bot_series_records_bot_winner_ties_and_total_points(self):
        self.room.solo = True
        self.room.seats[1], self.room.names[1] = None, 'GolfBot'
        for scores in ([6, 1], [2, 2], [5, -2]):
            self.finish(scores)
        match = self.store.history.for_browser('host-token')[0]
        self.assertTrue(match['solo'])
        self.assertEqual(match['best_of'], 3)
        self.assertEqual(match['status'], 'finished')
        self.assertEqual(match['winner'], 1)
        self.assertEqual(match['wins'], [0, 2])
        self.assertEqual(match['points'], [13, 1])
        self.assertEqual(len(match['rounds']), 3)
        self.assertIsNone(match['rounds'][1]['winner'])

    def test_old_solo_records_are_included_in_mixed_history_pagination(self):
        self.finish([2, 7])
        match = self.store.history.for_browser('host-token')[0]
        for index in range(60):
            legacy = {**match, 'id': f'solo-{index}', 'solo': True}
            with self.store.history.connection:
                self.store.history.connection.execute('INSERT INTO matches VALUES (?, ?, ?, ?, ?)',
                    (legacy['id'], browser_key('host-token'), None, 9999999999 + index, json.dumps(legacy)))
        visible = self.store.history.for_browser('host-token', limit=1)
        self.assertEqual(len(visible), 1)
        self.assertEqual(visible[0]['id'], 'solo-59')
        self.assertTrue(visible[0]['solo'])
        older = self.store.history.for_browser('host-token', limit=1, offset=60)
        self.assertEqual(older[0]['id'], match['id'])
        self.assertFalse(older[0]['solo'])

    def test_api_pages_old_matches_and_rejects_unauthenticated_access(self):
        with TestClient(create_app(self.store)) as client:
            self.assertEqual(client.get('/api/history').status_code, 401)
            client.get('/api/session')
            self.room.seats[0] = client.cookies.get(COOKIE)
            self.room.history, self.room.wins, self.room.champion = [{'round': 1, 'scores': [2, 3], 'winner': 0}], [1, 0], 0
            for index in range(51):
                self.room.match_id = f'match-{index}'
                self.store.history.save(self.room)
            first = client.get('/api/history').json()
            second = client.get('/api/history?offset=50').json()
            self.assertEqual((len(first['matches']), len(second['matches'])), (50, 1))
            self.assertEqual(first['next_offset'], 50)
            self.assertIsNone(second['next_offset'])
            self.assertEqual(len({m['id'] for m in first['matches'] + second['matches']}), 51)
            self.assertEqual(client.get('/api/history?offset=-1').status_code, 422)
            stranger = TestClient(create_app(self.store))
            stranger.get('/api/session')
            shared = stranger.get('/api/history').json()
            self.assertEqual([m['id'] for m in shared['matches']], [m['id'] for m in first['matches']])
            self.assertEqual(shared['next_offset'], 50)
            self.assertTrue(all(m['viewer'] is None for m in shared['matches']))
            self.assertEqual(len(stranger.get('/api/history?offset=50').json()['matches']), 1)
            stranger.close()

    def test_history_page_reload_and_rule_catalog(self):
        with TestClient(create_app(self.store)) as client:
            self.assertEqual(client.get('/history').status_code, 200)
            catalog = {r['key']: r['description'] for r in client.get('/api/rules').json()}
            self.assertIn('poisoned_card', catalog)
            self.assertIn('10, J and Q on either V', catalog['v10'])
            self.assertIn('no repeats', catalog['v10'])
            self.assertIn("rightmost card's base points", catalog['tricky_straights'])


class PersistenceTests(unittest.TestCase):
    def test_opening_database_does_not_interrupt_live_series(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'history.sqlite3'
            history = MatchHistory(path)
            self.addCleanup(history.close)
            room = Room('room', 'Table', Rules(), 3, 'host', False,
                        ['host', 'guest'], ['Host', 'Guest'], history_store=history)
            room.history = [{'round': 1, 'scores': [2, 3], 'winner': 0}]
            history.save(room)
            observer = MatchHistory(path)
            try:
                self.assertEqual(observer.for_browser('host')[0]['status'], 'in_progress')
            finally:
                observer.close()
                history.close()

    def test_disk_history_and_browser_cookie_survive_server_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'history.sqlite3'
            store = Store(path)
            with TestClient(create_app(store)) as client:
                client.get('/api/session')
                token = client.cookies.get(COOKIE)
                room = Room('room', 'Persistent series', Rules(), 3, 'host', False,
                            [token, secrets.token_urlsafe(32)], ['Alex', 'Guest'], history_store=store.history)
                room.history, room.wins = [{'round': 1, 'scores': [-4, 7], 'winner': 0}], [1, 0]
                store.history.save(room)
            restarted = Store(path)
            with TestClient(create_app(restarted)) as client:
                client.cookies.set(COOKIE, token, domain='testserver.local', path='/')
                self.assertIsNone(client.get('/api/session').json()['room_id'])
                self.assertEqual(client.cookies.get(COOKIE), token)
                match = client.get('/api/history').json()['matches'][0]
                self.assertEqual(match['status'], 'interrupted')
                self.assertEqual(match['points'], [-4, 7])
                self.assertEqual(match['names'], ['Alex', 'Guest'])
                client.cookies.clear()
                client.cookies.set(COOKIE, 'invalid', domain='testserver.local', path='/')
                client.get('/api/session')
                self.assertNotEqual(client.cookies.get(COOKIE), 'invalid')
                shared = client.get('/api/history').json()['matches']
                self.assertEqual(len(shared), 1)
                self.assertIsNone(shared[0]['viewer'])
                self.assertEqual(shared[0]['points'], [-4, 7])


if __name__ == '__main__':
    unittest.main()
