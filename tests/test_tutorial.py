"""The Tutorial: one plain game against Golfbot with its first turns set up for the lessons the
page gives over it (see board.js); nothing about it is saved, counted or put up to watch."""
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from game import GolfGame
from server import Store, create_app, tutorial_deal


def all_cards(game):
    return [slot.card for layout in game.players for slot in layout] + game.draw_pile + game.discard_pile


class TutorialDealTests(unittest.TestCase):
    def test_the_discard_is_made_to_pair_a_face_up_card_whose_partner_is_face_down(self):
        for seed in range(12):
            game = GolfGame(seed=seed, first_player=0)
            game.opening_reveal(0, 0)
            game.opening_reveal(0, 1)  # (the top row: the cards under them, 3 and 4, stay face down)
            self.assertEqual(game.phase, "choose")
            tutorial_deal(game)
            hand = game.players[0]
            ranks = [hand[0].card.rank, hand[1].card.rank]
            in_pile = [rank for rank in ranks if any(card.rank == rank for card in game.draw_pile + game.discard_pile)]
            if in_pile:
                self.assertEqual(game.discard_pile[-1].rank, in_pile[0], f"seed {seed}")
            # the same 52 cards, one discard, and the Kings left in the pile on its top
            cards = all_cards(game)
            self.assertEqual((len(cards), len({(card.rank, card.suit) for card in cards}), len(game.discard_pile)), (52, 52, 1))
            kings = sum(card.rank == 13 for card in game.draw_pile)
            self.assertTrue(all(card.rank == 13 for card in game.draw_pile[len(game.draw_pile) - min(2, kings):]))

    def test_two_cards_of_one_column_face_up_still_get_a_discard_to_match(self):
        game = GolfGame(seed=4, first_player=0)
        game.opening_reveal(0, 0)
        game.opening_reveal(0, 3)
        tutorial_deal(game)
        hand = game.players[0]
        self.assertIn(game.discard_pile[-1].rank, {hand[0].card.rank, hand[3].card.rank})
        self.assertEqual(len(all_cards(game)), 52)


class TutorialTableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.client = TestClient(self.app)
        self.client.get('/api/session')
        self.addCleanup(self.client.close)

    def start(self):
        response = self.client.post('/api/tutorial', json={'username': 'Learner'})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def flip(self, state, index):
        response = self.client.post(f"/api/lobbies/{state['id']}/action", json={'action': 'flip', 'index': index, 'version': state['version']})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_the_tutorial_is_a_plain_game_against_golfbot_that_you_start(self):
        state = self.start()
        self.assertTrue(state['tutorial'])
        self.assertTrue(state['solo'])
        self.assertFalse(state['practice'])
        self.assertEqual((state['name'], state['best_of'], state['names']), ('Tutorial', 1, ['Learner', 'Golfbot']))
        self.assertFalse(any(state['rules'].values()))  # (the base rules only)
        self.assertEqual((state['game']['phase'], state['game']['first_player']), ('setup', 0))
        self.assertIsNone(state['streak'])
        room = self.store.rooms[state['id']]
        self.assertIsNone(room.history_store)
        self.assertIsNone(room.progression)
        # nobody can watch it
        self.assertEqual(self.client.get('/api/spectate').json(), [])

    def test_after_the_opening_flips_the_discard_pairs_one_of_your_cards(self):
        with patch('server.GolfGame', lambda **kw: GolfGame(seed=5, **kw)):
            state = self.start()
        state = self.flip(state, 0)
        state = self.flip(state, 1)
        game = state['game']
        self.assertEqual((game['phase'], game['decision_player']), ('choose', 0))
        up = [slot['card']['label'] for slot in game['players'][0] if slot['visible']]
        self.assertIn(game['discard']['label'], up)
        self.assertEqual(sum(slot['visible'] for slot in game['players'][1]), 2)

    def test_nothing_about_the_tutorial_is_saved(self):
        state = self.start()
        room = self.store.rooms[state['id']]
        room.game.phase = 'over'
        room.record_result()
        self.assertEqual(room.status, 'finished')
        self.assertEqual(self.store.history.results(), [])
        self.assertEqual(self.client.get('/api/matches').json() if self.client.get('/api/matches').status_code == 200 else [], [])

    def test_starting_again_from_the_tutorials_table_deals_a_fresh_game_there(self):
        state = self.flip(self.start(), 0)
        again = self.start()
        self.assertEqual(again['id'], state['id'])
        self.assertEqual((again['game']['phase'], again['round']), ('setup', 1))
        self.assertGreater(again['version'], state['version'])
        self.assertFalse(any(slot['visible'] for slot in again['game']['players'][0]))

    def test_leaving_the_tutorial_closes_it_with_nothing_lost(self):
        state = self.start()
        response = self.client.post(f"/api/lobbies/{state['id']}/leave", json={})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.store.history.results(), [])
        self.assertEqual(self.client.post('/api/tutorial', json={'username': 'Learner'}).status_code, 200)


if __name__ == '__main__':
    unittest.main()
