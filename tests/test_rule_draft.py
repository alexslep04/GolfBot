"""Rule Draft: a limited-time mode where each game's rules are drafted, two at a time, before it is played."""
import asyncio
import random
import time
import unittest
from datetime import datetime
from unittest.mock import patch

from fastapi.testclient import TestClient

import drops
import rule_draft
import splits
from game import RULE_OPTIONS
from server import Store, create_app


class DraftTests(unittest.TestCase):
    def test_each_player_has_eight_rules_of_their_own_and_keeps_one_of_each_two(self):
        draft = rule_draft.Draft(2, random.Random(4))
        self.assertEqual([len(pool) for pool in draft.pools], [8, 8])
        # (no rule is in both pools, so none can be drafted by both)
        self.assertFalse(set(draft.pools[0]) & set(draft.pools[1]))
        self.assertTrue(set(draft.pools[0]) | set(draft.pools[1]) <= set(rule_draft.KEYS))
        self.assertEqual(draft.pair(0), draft.pools[0][:2])
        with self.assertRaises(ValueError):
            draft.pick(0, draft.pools[0][2])  # (not one of the two in front of them)
        draft.pick(0, draft.pools[0][1])
        self.assertEqual((draft.pair(0), draft.step, draft.waiting_on()), (draft.pools[0][2:4], 0, [0, 1]))
        draft.pick(0, draft.pools[0][2])
        draft.pick(0, draft.pools[0][5])
        draft.pick(0, draft.pools[0][6])
        self.assertIsNone(draft.pair(0))
        with self.assertRaises(ValueError):
            draft.pick(0, draft.pools[0][7])
        self.assertFalse(draft.done)
        self.assertEqual(draft.waiting_on(), [1])
        draft.pick_for(1)  # (out of time: every pick still to make is made at once)
        self.assertTrue(draft.done)
        self.assertEqual(len(draft.rules()), 8)
        self.assertEqual(draft.waiting_on(), [])
        view = draft.view(1)
        self.assertEqual((view['pair'], view['step'], view['steps'], view['done']), (None, 4, 4, True))
        self.assertEqual(view['picks'][0], [draft.pools[0][1], draft.pools[0][2], draft.pools[0][5], draft.pools[0][6]])

    def test_it_is_released_and_held_back_only_a_debug_server_would_have_it(self):
        self.assertTrue(rule_draft.RELEASED)
        self.assertTrue(rule_draft.window(rule_draft.OPENS_AT + 60)['released'])
        with patch('rule_draft.RELEASED', False):
            for now in (rule_draft.OPENS_AT - 60, rule_draft.OPENS_AT + 60):
                self.assertEqual(rule_draft.window(now), {'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7, 'released': False})
            self.assertTrue(rule_draft.window(rule_draft.OPENS_AT - 60, always=True)['open'])
            # (and nobody is told it is out)
            self.assertFalse([key for key in drops.due(rule_draft.OPENS_AT + 60) if 'rule_draft' in key])

    @patch('rule_draft.RELEASED', True)
    def test_it_is_out_for_a_week_from_its_release(self):
        self.assertFalse(rule_draft.window(rule_draft.OPENS_AT - 1)['open'])
        self.assertEqual(rule_draft.window(rule_draft.OPENS_AT - 60)['opens_in'], 60)
        self.assertTrue(rule_draft.window(rule_draft.OPENS_AT)['open'])
        self.assertFalse(rule_draft.window(rule_draft.CLOSES_AT)['open'])
        self.assertEqual(rule_draft.CLOSES_AT - rule_draft.OPENS_AT, 7 * 86400)
        self.assertTrue(rule_draft.window(rule_draft.OPENS_AT - 1, always=True)['open'])


class RuleDraftTableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.one, self.two, self.three = self.player(), self.player(), self.player()
        out = patch('rule_draft.window', side_effect=lambda now, always=False: {'open': True, 'opens_in': 0, 'closes_in': 3600, 'days': 7})
        out.start()
        self.addCleanup(out.stop)

    def player(self):
        client = TestClient(self.app)
        client.get('/api/session')
        self.addCleanup(client.close)
        return client

    def join(self, client, name, mode='draft'):
        response = client.post('/api/queue/join', json={'username': name, 'mode': mode})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def match(self):
        self.join(self.one, 'One')
        offer = self.join(self.two, 'Two')
        self.assertEqual((offer['status'], offer['mode'], offer['lobby']['name']), ('offer', 'draft', 'Rule Draft'))
        self.one.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).raise_for_status()
        matched = self.two.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        return self.store.rooms[matched['room_id']]

    def act(self, client, room, **move):
        return client.post(f'/api/lobbies/{room.id}/action', json={'version': room.version, **move})

    def test_a_debug_server_seats_you_against_golfbot_which_drafts_and_plays(self):
        with TestClient(self.app) as client, patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            client.get('/api/session')
            matched = self.join(client, 'Me')
            self.assertEqual(matched['status'], 'matched')
            room = self.store.rooms[matched['room_id']]
            self.assertEqual((room.names, room.bot_seats, room.rule_draft, room.quick), (['Me', 'Golfbot'], [1], True, True))
            self.assertIsNone(room.history_store)  # (nothing saved)
            self.assertNotIn(client.cookies.get('golf_session'), self.store.queue)
            # Golfbot drafts its four on its own; nobody turns a card up until you have drafted yours
            for _ in range(80):
                if room.draft.pair(1) is None:
                    break
                time.sleep(0.1)
            self.assertEqual(len(room.draft.picks[1]), rule_draft.PICKS)
            self.assertEqual(room.game.visible_count(1), 0)
            for _ in range(rule_draft.PICKS):
                self.act(client, room, action='draft_pick', rule=room.draft.pair(0)[0]).raise_for_status()
            self.assertTrue(room.draft.done)
            for _ in range(40):
                if room.game.visible_count(1) == 2:
                    break
                time.sleep(0.1)
            self.assertEqual(room.game.visible_count(1), 2)
        # (with someone else waiting, a debug server pairs you with them as ever)
        self.join(self.one, 'One')
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            self.assertEqual(self.join(self.two, 'Two')['status'], 'offer')

    def test_its_queue_is_its_own_and_each_game_is_drafted_before_the_cards_are_turned_up(self):
        # (a Quick Play player is not offered to a Rule Draft one)
        self.join(self.three, 'Three', mode='quick')
        room = self.match()
        self.assertTrue(room.rule_draft and room.quick)
        self.assertFalse(room.rated)
        self.assertEqual(room.game.phase, 'setup')
        self.assertFalse(any(vars(room.game.rules).values()))  # (dealt with no rules)
        state = self.one.post('/api/queue/enter').json()
        self.assertTrue(state['rule_draft'])
        self.assertEqual((state['draft']['step'], len(state['draft']['pair']), state['draft']['done']), (0, 2, False))
        self.assertEqual(state['message'], 'Draft your rules: keep one of the two.')
        # nobody turns a card up until both have drafted
        self.assertEqual(self.act(self.one, room, action='flip', index=0).status_code, 409)
        self.assertEqual(self.act(self.one, room, action='draft_pick', rule=room.draft.pools[1][0]).status_code, 409)
        seats = [self.one, self.two] if room.seats[0] == self.one.cookies.get('golf_session') else [self.two, self.one]
        kept = [[], []]
        for step in range(4):
            for seat, client in enumerate(seats):
                rule = room.draft.pair(seat)[step % 2]
                kept[seat].append(rule)
                self.act(client, room, action='draft_pick', rule=rule).raise_for_status()
                # (each sees what the other has drafted so far)
                seen = client.get(f'/api/lobbies/{room.id}/state').json()['draft']
                self.assertEqual(seen['picks'], kept)
        self.assertTrue(room.draft.done)
        played = {key for key, on in room.draft.settings().items() if on is True}
        self.assertEqual({key for key, on in vars(room.game.rules).items() if on is True}, played)
        self.assertEqual(len(kept[0] + kept[1]), 8)
        self.assertEqual(room.rules, room.game.rules)
        self.assertTrue(seats[0].get(f'/api/lobbies/{room.id}/state').json()['draft']['done'])
        # now the opening flips
        self.act(seats[0], room, action='flip', index=0).raise_for_status()
        # the game saved says who drafted what; the next is drafted afresh
        room.game.phase = 'over'
        with patch.object(room.game, 'score', side_effect=lambda seat, *args: [4, 9][seat]):
            room.record_result()
        self.assertEqual(room.history[-1]['drafted'], kept)
        self.assertEqual(set(k for k, on in room.history[-1]['rules'].items() if on is True), played)
        for client in seats:
            self.act(client, room, action='next_round').raise_for_status()
        self.assertFalse(room.draft.done)
        self.assertFalse(any(vars(room.game.rules).values()))  # (royal_only too: dealt afresh, with no rules)
        saved = self.store.history.results()[0]
        self.assertTrue(saved['rule_draft'] and saved['quick'])

    def test_the_players_have_sixty_seconds_to_draft_then_their_picks_are_made_for_them(self):
        room = self.match()
        room.clients = {token: {object()} for token in room.seats}  # (both at the table)
        clock = room.clock()
        self.assertEqual(sorted(clock['seats']), [0, 1])
        self.assertEqual(rule_draft.DRAFT_SECONDS, 60)
        self.assertAlmostEqual(clock['deadline'] - time.time(), 60, delta=1)
        # (one clock for the whole draft: a pick does not start it over)
        deadline = clock['deadline']
        for _ in range(4):
            room.draft_pick(0, room.draft.pair(0)[0])
        self.assertEqual((room.clock()['seats'], room.clock()['deadline']), ([1], deadline))
        from server import enforce_clock
        self.assertFalse(enforce_clock(room, now=deadline - 1))
        self.assertTrue(enforce_clock(room, now=deadline + 0.1))
        self.assertEqual([len(picks) for picks in room.draft.picks], [4, 4])
        self.assertTrue(room.draft.done)
        self.assertEqual(room.rules, room.game.rules)
        self.assertTrue(all(getattr(room.game.rules, key) for key in room.draft.settings() if key != 'royal_only'))
        # (then the opening flips' own clock)
        self.assertGreater(room.clock()['deadline'] - time.time(), 61)

    def test_it_cannot_be_queued_for_once_it_has_gone(self):
        with patch('rule_draft.window', return_value={'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7}):
            response = self.one.post('/api/queue/join', json={'username': 'One', 'mode': 'draft'})
            self.assertEqual(response.status_code, 409)
            seen = self.one.post('/api/presence', json={'username': 'One'}).json()
            self.assertFalse(seen['draft_window']['open'])


@patch('rule_draft.RELEASED', True)
class DropTests(unittest.TestCase):
    def test_a_new_split_and_each_limited_time_mode_are_announced_once(self):
        before = rule_draft.OPENS_AT - 3600
        self.assertNotIn('ltm:rule_draft:2026-12-21', drops.due(before))
        self.assertIn('ltm:rule_draft:2026-12-21', drops.due(rule_draft.OPENS_AT + 1))
        self.assertEqual(drops.due(rule_draft.OPENS_AT + 1)['ltm:rule_draft:2026-12-21']['title'], 'Rule Draft is out now!')
        # (Rule Draft's release falls on no split's first day; split 3 begins December 28)
        split3 = splits._midnight(datetime(2026, 12, 28).date())
        self.assertIn('split:3', drops.due(split3 + 1))
        self.assertEqual(drops.due(split3 + 1)['split:3']['title'], 'Split 3 has started!')
        # nothing is told the first time it is looked at; after that, only what is new
        self.assertEqual(drops.fresh(rule_draft.OPENS_AT + 1, None), {})
        seen = set(drops.due(before))
        self.assertEqual(list(drops.fresh(rule_draft.OPENS_AT + 1, seen)), ['ltm:rule_draft:2026-12-21'])

    def test_the_server_sends_each_drop_to_those_who_asked_for_them(self):
        store = Store()
        app = create_app(store)
        store.push_subscriptions = {'a': {'endpoint': 'https://push.example/a', 'keys': {}, 'drops': True},
                                    'b': {'endpoint': 'https://push.example/b', 'keys': {}, 'drops': False},
                                    'c': {'endpoint': 'https://push.example/c', 'keys': {}}}
        sent = []

        async def run(now):
            with patch('server.time.time', return_value=now):
                told = app.state.announce_drops(now)
            await asyncio.sleep(0.05)
            return told

        with patch('pywebpush.webpush', side_effect=lambda subscription_info, **kwargs: sent.append(subscription_info['endpoint'])), \
                patch.object(store, 'push_keys', {'private': '', 'public': ''}), patch('py_vapid.Vapid.from_pem', return_value=None):
            self.assertEqual(asyncio.run(run(rule_draft.OPENS_AT - 10)), [])  # (the first look only takes in what is on)
            self.assertEqual(asyncio.run(run(rule_draft.OPENS_AT + 5)), ['ltm:rule_draft:2026-12-21'])
            self.assertEqual(asyncio.run(run(rule_draft.OPENS_AT + 65)), [])
        self.assertEqual(sent, ['https://push.example/a'])

    def test_a_subscription_says_whether_it_wants_them(self):
        store = Store()
        app = create_app(store)
        with TestClient(app) as client, patch.object(store, 'push_file', None):
            client.get('/api/session')
            client.post('/api/push/subscribe', json={'subscription': {'endpoint': 'https://push.example/x', 'keys': {}}, 'drops': True}).raise_for_status()
            self.assertTrue(next(iter(store.push_subscriptions.values()))['drops'])


if __name__ == '__main__':
    unittest.main()


class SplitRoyalPairsTests(unittest.TestCase):
    """J-J / Q-Q is two rules in Rule Draft: each pair is drafted as a rule of its own."""

    def test_the_draft_deals_jacks_and_queens_as_two_rules(self):
        self.assertNotIn('royal_pairs', rule_draft.KEYS)
        self.assertIn('royal_jacks', rule_draft.KEYS)
        self.assertIn('royal_queens', rule_draft.KEYS)
        self.assertEqual(len(rule_draft.KEYS), len(RULE_OPTIONS) + 1)
        # (each pool still has six of its own: never a pair in both)
        for seed in range(40):
            draft = rule_draft.Draft(2, random.Random(seed))
            self.assertFalse(set(draft.pools[0]) & set(draft.pools[1]))

    def test_drafting_one_pair_plays_that_pair_alone_and_both_play_the_rule_whole(self):
        draft = rule_draft.Draft(2, random.Random(1))
        draft.picks = [['royal_jacks', 'holdem', 'v10'], ['suited_rows', 'beggars', 'four_kind']]
        self.assertEqual(draft.settings(), {'holdem': True, 'v10': True, 'suited_rows': True, 'beggars': True,
                                            'four_kind': True, 'royal_pairs': True, 'royal_only': 'J'})
        draft.picks = [['royal_jacks', 'holdem', 'v10'], ['royal_queens', 'beggars', 'four_kind']]
        settings = draft.settings()
        self.assertEqual((settings['royal_pairs'], settings['royal_only']), (True, ''))
        draft.picks = [['holdem', 'v10', 'king_queen'], ['beggars', 'four_kind', 'suited_rows']]
        self.assertNotIn('royal_pairs', draft.settings())

    def test_a_pair_of_the_other_rank_earns_no_bonus_swap(self):
        from game import Card, GolfGame, Rules
        from scoring import final_hand_keys, royal_ranks
        self.assertEqual(royal_ranks(Rules(royal_pairs=True)), (11, 12))
        self.assertEqual(royal_ranks(Rules(royal_pairs=True, royal_only='J')), (11,))
        self.assertEqual(royal_ranks(Rules(royal_pairs=True, royal_only='Q')), (12,))
        self.assertEqual(royal_ranks(Rules(royal_only='J')), ())
        for only, rank, earns in (('J', 11, 1), ('J', 12, 0), ('Q', 12, 1), ('Q', 11, 0), ('', 11, 1), ('', 12, 1)):
            with self.subTest(only=only, rank=rank):
                game = GolfGame(seed=3, rules=Rules(royal_pairs=True, royal_only=only))
                game.players[0][0].card, game.players[0][3].card = Card(rank, 'S'), Card(rank, 'H')
                game.players[0][0].visible = game.players[0][3].visible = True
                self.assertEqual(game._new_bonuses(0), earns)
                if earns:
                    self.assertIn(f"royal_pairs:{'jacks' if rank == 11 else 'queens'}", game.activated_subrules[0])
        # (Silly Goose's Queen held counts only where a pair of Queens could have been made)
        from game import Slot
        hand = [Slot(Card(rank, 'S'), True) for rank in (12, 2, 3, 4, 5, 6)]
        self.assertIn('royal_pairs:queen_kept', final_hand_keys(hand, Rules(royal_pairs=True, royal_only='Q')))
        self.assertNotIn('royal_pairs:queen_kept', final_hand_keys(hand, Rules(royal_pairs=True, royal_only='J')))

    def test_house_rules_are_the_rules_alone_and_unchanged(self):
        from match_settings import house_rules
        self.assertNotIn('royal_only', house_rules())
        from game import Rules
        self.assertEqual(Rules(**house_rules()).royal_only, '')

    def test_a_table_that_drafted_jacks_alone_plays_them_alone(self):
        store = Store()
        app = create_app(store)
        from server import Room
        room = Room('r', 'Rule Draft', __import__('game').Rules(), None, 'random', False, ['a', 'b'], ['A', 'B'],
                    quick=True, rule_draft=True)
        room.start_round()
        room.draft.picks = [['royal_jacks', 'holdem', 'v3'], ['v10', 'beggars', 'four_kind', 'colorblind']]
        room.draft.pools[0][6:8] = ['suited_rows', 'all_in_color']
        room.draft_pick(0, 'suited_rows')
        self.assertTrue(room.draft.done)
        self.assertEqual((room.game.rules.royal_pairs, room.game.rules.royal_only), (True, 'J'))
        self.assertEqual(room.rules.royal_only, 'J')
