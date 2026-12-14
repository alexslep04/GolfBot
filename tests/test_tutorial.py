"""The Tutorial: one plain game against Golfbot with its first turns set up for the lessons the
page gives over it (see board.js); nothing about it is saved, counted or put up to watch."""
import unittest
from fastapi.testclient import TestClient

from game import GolfGame
from server import Store, create_app, bot_reaction, tutorial_deal, tutorial_match_discard


def all_cards(game):
    return [slot.card for layout in game.players for slot in layout] + game.draw_pile + game.discard_pile


class TutorialDealTests(unittest.TestCase):
    def dealt(self, seed=0):
        game = GolfGame(seed=seed, first_player=0)
        tutorial_deal(game)
        return game

    def test_the_deal_is_the_same_every_time_and_still_one_deck(self):
        first, second = self.dealt(1), self.dealt(2)
        labels = lambda cards: [card.label + card.suit for card in cards]
        self.assertEqual(labels(slot.card for slot in first.players[0]), ["6S", "3H", "AC", "4D", "5S", "2H"])
        self.assertEqual(labels(slot.card for slot in first.players[1]), ["QS", "JD", "10C", "9S", "8D", "7C"])
        self.assertEqual(labels(first.discard_pile), ["6D"])
        # Golfbot's draw, then yours (a King), then Golfbot's, then yours again
        self.assertEqual(labels(reversed(first.draw_pile))[:4], ["JH", "KS", "QD", "KH"])
        self.assertEqual(labels(first.draw_pile), labels(second.draw_pile))
        cards = all_cards(first)
        self.assertEqual((len(cards), len({(card.rank, card.suit) for card in cards})), (52, 52))
        # (and the hands make the end a win for you: Golfbot keeps its high hand)
        self.assertLess(sum(slot.card.base_points for slot in first.players[0]), sum(slot.card.base_points for slot in first.players[1]))

    def test_the_discard_is_made_to_pair_a_face_up_card_whose_partner_is_face_down(self):
        for flips, pair in (((0, 1), 6), ((1, 2), 3), ((2, 5), 1), ((0, 3), 6), ((4, 5), 5)):
            game = self.dealt()
            for index in flips:
                game.opening_reveal(0, index)
            self.assertEqual(game.phase, "choose")
            tutorial_match_discard(game)
            self.assertEqual(game.discard_pile[-1].rank, pair, str(flips))
            # the draws scripted at the top of the pile are untouched, and it is still one deck
            self.assertEqual([card.label for card in game.draw_pile[-2:]], ["K", "J"])
            self.assertEqual(len(all_cards(game)), 52)
        # Golfbot's opening flips are the same each time too
        self.assertEqual([slot.visible for slot in game.players[1]], [slot.visible for slot in self.flipped().players[1]])

    def flipped(self):
        game = self.dealt()
        game.opening_reveal(0, 4)
        game.opening_reveal(0, 5)
        return game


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
        state = self.flip(self.flip(self.start(), 1), 2)
        game = state['game']
        self.assertEqual((game['phase'], game['decision_player']), ('choose', 0))
        self.assertEqual([slot['card']['label'] for slot in game['players'][0] if slot['visible']], ['3', 'A'])
        self.assertEqual(game['discard']['label'], '3')
        self.assertEqual(sum(slot['visible'] for slot in game['players'][1]), 2)

    def test_the_first_discard_is_not_shown_until_the_opening_flips_are_in(self):
        # (it is chosen to pair one of them, so until then it stays on the go-fish pile:
        # the table sees it turned over to start play, never one card become another)
        state = self.start()
        self.assertIsNone(state['game']['discard'])
        pile = state['game']['draw_count']
        state = self.flip(state, 1)
        self.assertIsNone(state['game']['discard'])
        self.assertEqual(state['game']['draw_count'], pile)
        state = self.flip(state, 2)
        self.assertEqual(state['game']['discard']['label'], '3')
        self.assertEqual(state['game']['draw_count'], pile - 1)

    def test_golfbot_keeps_quiet_at_the_tutorial(self):
        state = self.start()
        room = self.store.rooms[state['id']]
        room.game.phase = 'choose'
        self.assertIsNone(bot_reaction(room, room.game, [30, 0]))

    def test_nothing_about_the_tutorial_is_saved(self):
        state = self.start()
        room = self.store.rooms[state['id']]
        room.game.phase = 'over'
        room.record_result()
        self.assertEqual(room.status, 'finished')
        self.assertEqual(self.store.history.results(), [])
        self.assertEqual(self.client.get('/api/matches').json() if self.client.get('/api/matches').status_code == 200 else [], [])
        # (nor once the finished game is left behind, which writes down other solo games)
        self.assertEqual(self.client.post(f"/api/lobbies/{state['id']}/leave", json={}).status_code, 200)
        self.assertEqual(self.store.history.results(), [])

    def test_starting_again_from_the_tutorials_table_deals_a_fresh_game_there(self):
        state = self.flip(self.start(), 0)
        again = self.start()
        self.assertEqual(again['id'], state['id'])
        self.assertEqual((again['game']['phase'], again['round']), ('setup', 1))
        self.assertGreater(again['version'], state['version'])
        self.assertFalse(any(slot['visible'] for slot in again['game']['players'][0]))

    def test_a_finished_tutorial_awards_flags_without_saving_a_match(self):
        from flags import TUTORIAL_COMPLETE, TUTORIAL_LOSS
        from unittest.mock import patch

        self.assertNotIn(TUTORIAL_COMPLETE, self.client.get('/api/flags').json()['earned'])
        room = self.store.rooms[self.start()['id']]
        room.game.phase = 'over'
        with patch.object(GolfGame, 'score', side_effect=lambda seat: [20, 10][seat]):
            room.record_result()
        result = self.client.get('/api/flags').json()
        self.assertEqual(set(result['earned']), {TUTORIAL_COMPLETE, TUTORIAL_LOSS})
        self.assertEqual(set(result['unclaimed']), {TUTORIAL_COMPLETE, TUTORIAL_LOSS})
        claimed = self.client.post('/api/flags/claim', json={'flags': [TUTORIAL_LOSS]}).json()
        self.assertEqual(claimed['unclaimed'], [TUTORIAL_COMPLETE])
        self.assertEqual(self.store.history.results(), [])

    def test_leaving_the_tutorial_closes_it_with_nothing_lost(self):
        state = self.start()
        response = self.client.post(f"/api/lobbies/{state['id']}/leave", json={})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.store.history.results(), [])
        self.assertEqual(self.client.post('/api/tutorial', json={'username': 'Learner'}).status_code, 200)


if __name__ == '__main__':
    unittest.main()
