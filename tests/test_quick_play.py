"""Quick Play: casual games from a queue of their own, and the Rain check flag (a voided series)."""
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import flags
from player_stats import build_stats
from records import build_records, player_card
from server import Store, create_app


class QuickPlayQueueTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.one, self.two, self.three = self.player(), self.player(), self.player()

    def player(self):
        client = TestClient(self.app)
        client.get('/api/session')
        self.addCleanup(client.close)
        return client

    def join(self, client, name, mode='quick'):
        response = client.post('/api/queue/join', json={'username': name, 'mode': mode})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def presence(self, client, name='P'):
        return client.post('/api/presence', json={'username': name}).json()

    def quick_match(self):
        """Two players matched through the Quick Play queue: (their clients, the table)."""
        self.join(self.one, 'One')
        offer = self.join(self.two, 'Two')
        self.assertEqual(offer['status'], 'offer')
        self.one.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).raise_for_status()
        matched = self.two.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        self.assertEqual(matched['status'], 'matched')
        return self.store.rooms[matched['room_id']]

    def finish(self, room, scores):
        room.game.phase = 'over'
        with patch.object(room.game, 'score', side_effect=lambda seat, *args: scores[seat]):
            room.record_result()

    def test_quick_play_has_a_queue_of_its_own_beside_ranked(self):
        waiting = self.join(self.one, 'One')
        self.assertEqual((waiting['status'], waiting['mode']), ('waiting', 'quick'))
        # a Ranked player is not offered to a Quick Play one
        ranked = self.join(self.two, 'Two', mode='ranked')
        self.assertEqual((ranked['status'], ranked['mode']), ('waiting', 'ranked'))
        self.assertFalse(self.store.queue_offers)
        # the next Quick Play player is: the offer says which queue it came from, and what is played
        offer = self.join(self.three, 'Three')
        self.assertEqual((offer['status'], offer['mode'], offer['opponent']), ('offer', 'quick', 'One'))
        self.assertEqual((offer['lobby']['name'], offer['lobby']['best_of'], offer['lobby']['series_mode'], offer['lobby']['house_rules']),
                         ('Quick Play', None, 'points', True))
        # each queue's count, for the buttons (an offer keeps both in their queue until it is taken)
        seen = self.presence(self.two, 'Two')
        self.assertEqual((seen['queue_size'], seen['quick_queue_size']), (1, 2))
        self.assertEqual(seen['queue'], {'status': 'waiting', 'mode': 'ranked', 'notice': None})

    def test_joining_and_leaving_answer_with_the_counts_as_they_are_now(self):
        # (so the buttons' badges move at once, not with the next presence update)
        self.assertEqual(self.join(self.one, 'One')['counts'], {'queue_size': 0, 'quick_queue_size': 1, 'draft_queue_size': 0, 'ltm_queue_sizes': {'bonanza': 0, 'fog': 0}, 'race_waiting': 0})
        self.assertEqual(self.join(self.two, 'Two', mode='ranked')['counts']['queue_size'], 1)
        left = self.one.post('/api/queue/leave').json()
        self.assertEqual(left, {'status': 'off', 'counts': {'queue_size': 1, 'quick_queue_size': 0, 'draft_queue_size': 0, 'ltm_queue_sizes': {'bonanza': 0, 'fog': 0}, 'race_waiting': 0}})

    def test_one_queue_at_a_time(self):
        self.join(self.one, 'One', mode='ranked')
        self.assertEqual(self.join(self.one, 'One', mode='quick')['mode'], 'quick')
        self.assertEqual(len(self.store.queue), 1)
        self.assertEqual(self.store.queue_modes[self.one.cookies.get('golf_session')], 'quick')
        # (back again, the other way: a Quick Play offer under way is called off)
        offer = self.join(self.two, 'Two')
        self.assertEqual(offer['status'], 'offer')
        self.assertEqual(self.join(self.one, 'One', mode='ranked')['mode'], 'ranked')
        self.assertFalse(self.store.queue_offers)
        self.assertIn('called off', self.presence(self.two, 'Two')['queue']['notice'])

    def test_a_quick_play_table_is_casual_games_one_after_another(self):
        room = self.quick_match()
        self.assertTrue(room.quick)
        self.assertFalse(room.rated)
        self.assertEqual((room.name, room.best_of, room.series_mode, room.house_rules, room.first), ('Quick Play', None, 'points', True, 'random'))
        state = self.one.post('/api/queue/enter').json()
        self.assertTrue(state['quick'])
        self.assertNotIn('ratings', state)
        self.assertNotIn('forfeit_mmr_loss', state)
        # each game's score and the running total, with the next game once both ask for it
        self.finish(room, [7, 12])
        self.assertEqual((room.status, room.wins, room.points), ('round_over', [1, 0], [7, 12]))
        seen = room.version
        self.one.post(f'/api/lobbies/{room.id}/action', json={'action': 'next_round', 'version': seen}).raise_for_status()
        self.assertEqual((room.status, room.ready), ('round_over', [True, False]))
        # (the other asks from the results as they last saw them: the first one readying up moved the
        # table's version on, and that does not turn their answer away)
        self.assertNotEqual(room.version, seen)
        self.two.post(f'/api/lobbies/{room.id}/action', json={'action': 'next_round', 'version': seen}).raise_for_status()
        self.assertEqual((room.status, len(room.history)), ('playing', 1))
        # (once the next game is dealt, a late ask is turned away by what the table is doing)
        self.assertEqual(self.two.post(f'/api/lobbies/{room.id}/action', json={'action': 'next_round', 'version': seen}).status_code, 409)
        self.finish(room, [3, 9])
        self.assertEqual((room.points, room.wins), ([10, 21], [2, 0]))
        # there is no series to start over
        self.assertEqual(self.one.post(f'/api/lobbies/{room.id}/action', json={'action': 'rematch', 'version': room.version}).status_code, 409)
        # nothing was rated, and nothing can be voided
        self.assertEqual(self.store.progression.leaderboard()['pvp'], [])
        self.assertEqual(self.one.post(f'/api/lobbies/{room.id}/void-offer').status_code, 409)
        saved = self.store.history.results()[0]
        self.assertEqual((saved['quick'], saved['rated'], saved['status'], len(saved['rounds'])), (True, False, 'in_progress', 2))

    def test_leaving_quick_play_costs_nothing_and_closes_the_table_for_the_other(self):
        room = self.quick_match()
        self.finish(room, [5, 8])
        room.start_round()
        self.assertEqual(self.one.post(f'/api/lobbies/{room.id}/leave').json(), {'left': True})
        self.assertEqual((room.status, room.forfeited, room.departed), ('closed', None, [True, False]))
        self.assertEqual(len(room.history), 1)  # the game in play is simply dropped
        self.assertFalse(any(game.get('forfeit') for game in room.history))
        self.assertEqual(self.store.progression.leaderboard()['pvp'], [])
        state = self.two.get(f'/api/lobbies/{room.id}/state').json()
        self.assertEqual(state['status'], 'closed')
        self.assertIn('Your opponent left', state['message'])
        self.assertEqual(self.store.history.results()[0]['status'], 'abandoned')
        # and the other is free to queue again at once, from the closed table
        self.assertEqual(self.join(self.two, 'Two')['status'], 'waiting')
        offer = self.join(self.three, 'Three')
        self.two.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).raise_for_status()
        matched = self.three.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        self.assertEqual(matched['status'], 'matched')
        self.assertNotEqual(matched['room_id'], room.id)

    def test_a_player_gone_three_minutes_closes_the_table_with_no_forfeit(self):
        with TestClient(self.app):
            room = self.quick_match()
            from server import RATED_GRACE
            room.disconnected = [time.time() - RATED_GRACE - 1, None]
            time.sleep(1.1)
            self.assertEqual((room.status, room.forfeited, room.departed), ('closed', None, [True, False]))
            self.assertEqual(room.history, [])
            self.assertEqual(self.store.progression.leaderboard()['pvp'], [])

    def test_quick_play_games_count_in_stats_but_not_records_or_streaks(self):
        room = self.quick_match()
        room.participants = [{'id': 'account:one', 'kind': 'account', 'unique_name': 'one'},
                             {'id': 'account:two', 'kind': 'account', 'unique_name': 'two'}]
        for scores in ([5, 9], [4, 8], [6, 7]):
            self.finish(room, scores)
            room.start_round()
        results = self.store.history.results()
        stats = build_stats(results, 'account:one')['player']['overall']
        self.assertEqual((stats['rounds'], stats['round_wins']), (3, 3))
        self.assertIsNone(build_records(results)['pvp_streak'])
        self.assertIsNone(build_records(results)['lowest'])
        card = player_card(results, [], 'account:one')
        self.assertEqual((card['pvp_streak'], card['current_pvp_streak'], card['seconds_played']), (0, 0, 0))
        # flags are earned in Quick Play, those that need a Ranked game aside
        self.assertEqual(flags.standing(results, 'account:one')["No longer a casual"], (None, 0))
        room.history[-1]['long_waits'] = [True, False]
        self.store.history.save(room)
        self.assertIn("Give me a min", flags.earned(self.store.history.results(), 'account:one'))

    def test_quick_play_is_on_watch_as_what_it_is(self):
        room = self.quick_match()
        listed = self.three.get('/api/spectate').json()
        self.assertEqual([(game['id'], game['quick'], game['rated'], game['best_of']) for game in listed], [(room.id, True, False, None)])


class RainCheckTests(unittest.TestCase):
    """Rain check: a Ranked series both players agreed to void unlocks "gtg!"."""
    ME, THEM = {'id': 'account:me', 'kind': 'account'}, {'id': 'account:them', 'kind': 'account'}

    def match(self, rounds, **extra):
        return {'participants': [self.ME, self.THEM], 'rated': True, 'rounds': rounds, **extra}

    def test_a_voided_series_earns_rain_check_for_both_players(self):
        voided = self.match([{'ended_at': 5, 'scores': [3, 9], 'winner': 0}], status='abandoned', voided=True, voided_at=9)
        for player in ('account:me', 'account:them'):
            self.assertEqual(flags.earned([voided], player)["Rain check"], 5)
        self.assertEqual(flags.FLAGS["Rain check"][0], "Void a Ranked series.")
        self.assertEqual(flags.FLAGS["Rain check"][3], ('emote', 'gtg'))
        self.assertEqual(flags.FLAG_EMOTES['gtg'], "Rain check")

    def test_a_series_voided_before_a_game_was_finished_counts_from_when_it_was_voided(self):
        voided = self.match([], status='abandoned', voided=True, voided_at=42)
        self.assertEqual(flags.earned([voided], 'account:me')["Rain check"], 42)
        shares, players = flags.completion([voided])
        self.assertEqual((shares["Rain check"], players), (1, 2))
        self.assertEqual(set(flags.everyone_earned([voided])), {'account:me', 'account:them'})

    def test_voids_from_before_they_were_written_down_are_recognised(self):
        # a Ranked series saved abandoned with no forfeit was voided (the one other way it ends undecided)
        legacy = self.match([{'ended_at': 5, 'scores': [3, 9], 'winner': 0, 'game_rating': []}], status='abandoned')
        self.assertEqual(flags.earned([legacy], 'account:me')["Rain check"], 5)
        forfeited = self.match([{'ended_at': 5, 'scores': [1, 0], 'winner': 1, 'forfeit': True, 'series_forfeit': 0, 'series_winner': 1}], status='abandoned')
        self.assertNotIn("Rain check", flags.earned([forfeited], 'account:me'))
        finished = self.match([{'ended_at': 5, 'scores': [3, 9], 'winner': 0, 'series_winner': 0}], status='finished', winner=0)
        self.assertNotIn("Rain check", flags.earned([finished], 'account:me'))
        casual = {**self.match([{'ended_at': 5, 'scores': [3, 9], 'winner': 0}], status='abandoned'), 'rated': False}
        self.assertNotIn("Rain check", flags.earned([casual], 'account:me'))
        interrupted = self.match([{'ended_at': 5, 'scores': [3, 9], 'winner': 0}], status='interrupted')
        self.assertNotIn("Rain check", flags.earned([interrupted], 'account:me'))

    def test_what_the_flags_unlock_includes_gtg(self):
        self.assertIn('gtg', flags.unlocked_emotes(list(flags.FLAGS)))


class VoidMarkerTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.client = self.player()

    def player(self):
        client = TestClient(self.app)
        client.get('/api/session')
        self.addCleanup(client.close)
        return client

    def rated(self):
        other = self.player()
        self.client.post('/api/queue/join', json={'username': 'One'})
        other.post('/api/queue/join', json={'username': 'Two'})
        offer = self.client.post('/api/presence', json={'username': 'One'}).json()['queue']['id']
        self.client.post(f'/api/queue/offers/{offer}/respond', json={'accept': True})
        result = other.post(f'/api/queue/offers/{offer}/respond', json={'accept': True}).json()
        return other, self.store.rooms[result['room_id']]

    def test_a_void_before_any_game_is_saved_as_the_void_and_unlocks_gtg(self):
        other, room = self.rated()
        self.client.post(f'/api/lobbies/{room.id}/void-offer').raise_for_status()
        other.post(f'/api/lobbies/{room.id}/void-reply', json={'accept': True}).raise_for_status()
        self.assertTrue(room.voided)
        saved = self.store.history.results()
        self.assertEqual(len(saved), 1)
        self.assertEqual((saved[0]['voided'], saved[0]['status'], saved[0]['rounds'], saved[0]['rated']), (True, 'abandoned', [], True))
        self.assertAlmostEqual(saved[0]['voided_at'], room.voided_at)
        # (a match with no games is nothing for Match history to list)
        self.assertEqual(self.store.history.for_browser(self.client.cookies.get('golf_session'), mine=True), [])
        self.assertEqual(self.client.get('/api/history?mine=true').json()['matches'], [])
        for client in (self.client, other):
            mine = client.get('/api/flags').json()
            self.assertIn("Rain check", mine['earned'])
            self.assertIn('gtg', mine['emotes'])
        # and the emote is one the table takes
        from server import Emote
        self.assertEqual(Emote(emote='gtg').emote, 'gtg')


if __name__ == '__main__':
    unittest.main()
