"""The nine rules added in 1.7: Socialism, Capitalism, Colorblind, Interlocking 10s, Peeking 9s,
Burn a card, V3, Royal rows and V-Color (see RULES.md)."""
import unittest

from fastapi.testclient import TestClient

from game import BURNED, Card, GolfGame, Rules, Slot
from scoring import active_rule_effects, column_score, score_adjustments, opponent_adjustment


def hand(text, up=range(6)):
    """A hand from "6S 3H AC / 4D 5S 2H" (top row, then bottom), the cards in `up` face up."""
    cards = [Card({"A": 1, "J": 11, "Q": 12, "K": 13}.get(t[:-1]) or int(t[:-1]), t[-1]) for t in text.replace("/", " ").split()]
    return [Slot(card, i in up) for i, card in enumerate(cards)]


def table(rules, mine, theirs, mine_up=range(6), theirs_up=range(6), discard="4C"):
    """A two-player game in play, your turn, with these hands; the rest of the deck under them."""
    game = GolfGame(seed=1, rules=rules)
    game.players = [hand(mine, mine_up), hand(theirs, theirs_up)]
    used = {(slot.card.rank, slot.card.suit) for layout in game.players for slot in layout}
    top = hand(discard)[0].card
    used.add((top.rank, top.suit))
    game.draw_pile = [Card(r, s) for s in "SHDC" for r in range(1, 14) if (r, s) not in used]
    game.discard_pile = [top]
    game.phase, game.current = "choose", 0
    return game


class ScoringRuleTests(unittest.TestCase):
    def test_colorblind_takes_four_off_a_hand_of_all_four_suits(self):
        rules = Rules(colorblind=True)
        self.assertEqual(score_adjustments(hand("2S 3H 4D / 5C 6S 7S"), rules), (-4, 1))
        self.assertEqual(score_adjustments(hand("2S 3H 4D / 5S 6S 7S"), rules), (0, 1))
        # (as cards show: the face-down ones count only at the end)
        self.assertEqual(score_adjustments(hand("2S 3H 4D / 5C 6S 7S", up=(0, 1, 2)), rules, True), (0, 1))
        self.assertEqual(score_adjustments(hand("2S 3H 4D / 5C 6S 7S"), Rules()), (0, 1))

    def test_v3_a_v_of_one_rank_is_worth_nothing(self):
        layout = hand("8S 3H 8D / KC 8C 2S")  # (top left, bottom middle, top right: one V)
        self.assertEqual(column_score(layout, Rules(v3=True)), 0 + 3 + 0 + 0 + 0 - 2)
        self.assertEqual(column_score(layout, Rules()), 8 + 3 + 8 + 0 + 8 - 2)
        self.assertIn("V3: 0 (-24)", active_rule_effects(layout, Rules(v3=True)))
        # (the other V, upside down)
        self.assertEqual(column_score(hand("AS 7H 2D / 7C 4S 7D"), Rules(v3=True)), 1 + 0 - 2 + 0 + 4 + 0)

    def test_royal_rows_red_cards_cost_the_opponent_and_black_ones_help_you(self):
        rules = Rules(royal_rows=True)
        layout = hand("QH JS KD / 3C 4C 5C")  # (two red, one black: any order)
        self.assertEqual(score_adjustments(layout, rules)[0], -2)
        self.assertEqual(opponent_adjustment(layout, rules), 4)
        # (one of each only: two Kings and a Jack is not one)
        self.assertEqual(opponent_adjustment(hand("KH JS KD / 3C 4C 5C"), rules), 0)

    def test_v_color_moves_the_lowest_card_of_a_one_color_v(self):
        rules = Rules(v_color=True)
        red = hand("8H 3S 5D / KC 9H 2D")  # (8, 9 and 5, all red, on a V: the 5; the other V is mixed)
        self.assertEqual((score_adjustments(red, rules)[0], opponent_adjustment(red, rules)), (0, 5))
        black = hand("8S 3H 5C / KD 9S 2C")
        self.assertEqual((score_adjustments(black, rules)[0], opponent_adjustment(black, rules)), (-5, 0))
        # (the lowest is by base points: a 2, worth -2, taken off a black V's owner adds 2)
        self.assertEqual(score_adjustments(hand("8S 3S 2C / KD 9S 4H"), rules)[0], 2)

    def test_a_game_scores_them_into_each_players_total(self):
        game = table(Rules(royal_rows=True), "QH JS KD / 3C 4C 5C", "2S 3S 4S / 6D 7D 8D")
        # (you: Q 10 + J 10 + K 0 + 3 + 4 + 5 = 32, less 2 for the black Jack; Golfbot: 2..8 plus your 2 red cards' 4)
        self.assertEqual(game.score(0), 30)
        self.assertEqual(game.score(1), -2 + 3 + 4 + 6 + 7 + 8 + 4)


class AbilityTests(unittest.TestCase):
    def opened(self, rules, mine, theirs, mine_up=(0, 1), theirs_up=(0, 1)):
        """A game whose opening flips have just gone in (with these hands)."""
        game = table(rules, mine, theirs, (), ())
        game.phase = "setup"
        for index in mine_up:
            game.players[0][index].visible = True
        game.rng.sample = lambda population, k: list(theirs_up)  # (Golfbot's opening flips)
        game.players[0][mine_up[0]].visible = False
        game.opening_reveal(0, mine_up[0])
        return game

    def test_socialism_the_highest_swaps_with_the_lowest_after_the_opening_flips(self):
        game = self.opened(Rules(socialism=True), "QS JH 3C / 4D 5S 6H", "2S AD 7C / 8D 9S 10H")
        self.assertEqual((game.phase, game.decision_player, game.ability["target"]), ("socialism", 0, 1))
        own, other = game.ability_refs()
        self.assertEqual((own, other), ([(0, 0), (0, 1)], [(1, 0), (1, 1)]))
        game.use_ability((0, 0), (1, 0))  # (your Queen for Golfbot's 2)
        self.assertEqual((game.players[0][0].card.label, game.players[1][0].card.label), ("2", "Q"))
        self.assertEqual((game.phase, game.current), ("choose", 0))
        self.assertIn("socialism", game.activated_rules[0])
        # (no skipping it: nothing else can be played while it waits)
        game = self.opened(Rules(socialism=True), "QS JH 3C / 4D 5S 6H", "2S AD 7C / 8D 9S 10H")
        with self.assertRaises(ValueError):
            game.draw()
        # (tied at the top: no swap)
        game = self.opened(Rules(socialism=True), "QS 3H 3C / 4D 5S 6H", "QD 3D 7C / 8D 9S 10H")
        self.assertEqual(game.phase, "choose")

    def test_capitalism_the_lowest_peeks_and_only_they_see_it(self):
        game = self.opened(Rules(capitalism=True), "QS JH 3C / 4D 5S 6H", "2S AD 7C / 8D 9S 10H")
        self.assertEqual((game.phase, game.decision_player, game.ability["left"]), ("peek", 1, 1))
        refs = game.ability_refs()[0]
        self.assertNotIn((1, 0), refs)  # (face up already: nothing to peek at)
        game.use_ability((0, 5))
        self.assertEqual(game.peeked[1], {Card(6, "H")})
        self.assertEqual(game.phase, "choose")
        # (tied at the bottom: no peek)
        game = self.opened(Rules(capitalism=True), "2S 3H 3C / 4D 5S 6H", "2D 3D 7C / 8D 9S 10H")
        self.assertEqual(game.phase, "choose")

    def test_interlocking_tens_lock_a_card_for_good(self):
        game = table(Rules(interlocking_tens=True), "10S 4H 9C / 3D 5S 6H", "KS 8D 7C / QD 2S AH",
                     mine_up=(0, 1, 2), theirs_up=(0, 1), discard="10D")
        game.swap(3)  # (the 10 of diamonds under your 10 of spades)
        self.assertEqual((game.phase, game.decision_player), ("lock", 0))
        refs = game.ability_refs()[0]
        self.assertIn(("discard", None), refs)
        self.assertNotIn(("draw", None), refs)  # (never the go-fish pile)
        game.use_ability((1, 0))  # (Golfbot's King, locked in place)
        self.assertEqual((game.phase, game.current), ("choose", 1))
        self.assertIn("interlocking_tens", game.activated_rules[0])
        # it can't be swapped away, by its owner or a bonus swap, nor burned
        self.assertNotIn(0, game.targets())
        self.assertFalse(game.movable((1, 0)))
        game.rules.royal_pairs, game.phase, game.bonus_remaining = True, "bonus", 1
        with self.assertRaises(ValueError):
            game.bonus_swap((1, 0), (0, 1))
        # (each pair of 10s locks once)
        game.phase = "choose"
        self.assertEqual(game._earned_abilities(), [])

    def test_a_locked_discard_cannot_be_taken_until_it_is_covered(self):
        game = table(Rules(interlocking_tens=True), "10S 4H 9C / 3D 5S 6H", "KS 8D 7C / QD 2S AH",
                     mine_up=(0, 1, 2), theirs_up=(0, 1), discard="10D")
        game.swap(3)
        game.use_ability(("discard", None))  # (the 3 of diamonds you just threw away)
        self.assertEqual(game.targets(), [])  # (Golfbot can't take it)
        game.draw()
        game.discard()
        self.assertNotIn(("discard", None), game.locked)  # (covered: free again)
        self.assertTrue(game.targets())

    def test_peeking_nines_two_peeks(self):
        game = table(Rules(peeking_nines=True), "9S 4H KC / 3D 5S 6H", "KS 8D 7C / QD 2S AH",
                     mine_up=(0, 1), theirs_up=(0, 1), discard="9D")
        game.swap(3)
        self.assertEqual((game.phase, game.ability["left"]), ("peek", 2))
        game.use_ability((1, 2))
        self.assertEqual(game.phase, "peek")  # (one more)
        self.assertNotIn((1, 2), game.ability_refs()[0])  # (one already seen is not offered again)
        game.use_ability((0, 2))
        self.assertEqual(game.peeked[0], {Card(7, "C"), Card(13, "C")})
        self.assertEqual(game.phase, "choose")

    def test_burn_a_card_at_thirty_leaves_an_empty_place(self):
        game = table(Rules(burn_card=True), "QS JH 10C / 9D 2S 6H", "KS 8D 7C / QD 2D AH",
                     mine_up=(0, 1, 2, 4), theirs_up=(0, 1), discard="8C")
        # (showing: 10 + 10 + 10 - 2 = 28; the 8 onto the face-down 9 makes it 36)
        game.swap(3)
        self.assertEqual((game.phase, game.decision_player), ("burn", 0))
        game.use_ability((0, 0))  # (your Queen, out of the game)
        self.assertTrue(game.players[0][0].card.burned)
        self.assertTrue(game.players[0][0].visible)
        self.assertEqual(game.burned_cards, [Card(12, "S")])
        self.assertEqual(game.score(0, visible_only=True), 26)
        self.assertEqual((game.phase, game.current), ("choose", 1))
        # once a game: 30 again earns no second burn
        self.assertEqual(game._earned_abilities(), [])
        # the empty place: filled by a swap, which puts nothing on the discard pile
        game.current, game.phase = 0, "choose"
        top = game.discard_pile[-1]
        game.swap(0)
        self.assertEqual(game.players[0][0].card, top)
        self.assertNotIn(BURNED, game.discard_pile)

    def test_burning_the_top_discard_brings_back_the_one_under_it(self):
        game = table(Rules(burn_card=True), "QS JH 10C / 9D 2S 6H", "KS 8D 7C / QD 2D AH",
                     mine_up=(0, 1, 2, 4), theirs_up=(0, 1), discard="8C")
        game.discard_pile.insert(0, Card(3, "H"))  # (the card under the 8)
        game.swap(3)  # (the 8 taken; your 9 of diamonds goes on top, over the 3; showing 36 now)
        self.assertEqual(game.phase, "burn")
        self.assertIn(("discard", None), game.ability_refs()[0])
        game.use_ability(("discard", None))
        self.assertEqual(game.burned_cards, [Card(9, "D")])
        self.assertEqual(game.discard_pile, [Card(3, "H")])  # (the 3 is back on top)
        self.assertEqual(game.last_burn, {"ref": ["discard", None], "count": 1})
        # (a locked discard can't be burned)
        game = table(Rules(burn_card=True), "QS JH 10C / 9D 2S 6H", "KS 8D 7C / QD 2D AH",
                     mine_up=(0, 1, 2, 4), theirs_up=(0, 1), discard="8C")
        game.locked.add(("discard", None))
        game.ability_queue.append({"kind": "burn", "player": 0, "left": 1, "rule": "burn_card"})
        game._next_ability("choose", False)
        self.assertEqual(game.phase, "burn")
        self.assertNotIn(("discard", None), game.ability_refs()[0])

    def test_an_empty_place_counts_as_face_up_for_going_out(self):
        game = table(Rules(burn_card=True), "QS JH 10C / 9D 2S 6H", "KS 8D 7C / QD 2D AH",
                     mine_up=(0, 1, 2, 3, 4), theirs_up=(0, 1), discard="8C")
        game.burns_used.add(0)
        game.players[0][5] = Slot(BURNED, True)
        game._settle()
        self.assertEqual(game.finisher, 0)


class AbilityTableTests(unittest.TestCase):
    def test_a_peek_is_shown_only_to_whoever_made_it_and_locks_to_everyone(self):
        from server import Store, create_app, snapshot
        store = Store()
        with TestClient(create_app(store)) as client:
            client.get('/api/session')
            state = client.post('/api/solo', json={'practice': False, 'best_of': 1, 'username': 'Me', 'house_rules': False}).json()
            room = store.rooms[state['id']]
            game = table(Rules(peeking_nines=True, interlocking_tens=True), "9S 4H KC / 3D 5S 6H", "KS 8D 7C / QD 2S AH",
                         mine_up=(0, 1), theirs_up=(0, 1), discard="9D")
            room.game, room.status = game, "playing"
            game.locked.add((1, 1))
            game.swap(3)
            view = snapshot(room, room.seats[0])['game']
            self.assertEqual(view['ability'], {'kind': 'peek', 'player': 0, 'left': 2})
            self.assertIn([1, 2], [list(ref) for ref in view['legal']['pick']])
            game.use_ability((1, 2))
            view = snapshot(room, room.seats[0])['game']
            self.assertEqual(view['players'][1][2], {'visible': False, 'card': None, 'peeked': {'rank': 7, 'label': '7', 'suit': 'C', 'points': 7}})
            self.assertTrue(view['players'][1][1]['locked'])
            # (watching: no peeks shown)
            watched = snapshot(room, None, watch=True)['game']
            self.assertNotIn('peeked', watched['players'][1][2])
            # the pick, as the page sends it
            state = client.get(f"/api/lobbies/{room.id}/state").json()
            done = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'pick', 'refs': [[0, 2]], 'version': state['version']})
            self.assertEqual(done.status_code, 200, done.text)
            self.assertEqual(done.json()['game']['players'][0][2]['peeked']['label'], 'K')


    def test_the_debug_menu_burns_and_locks_any_card(self):
        from unittest.mock import patch
        from server import Store, create_app
        store = Store()
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}), TestClient(create_app(store)) as client:
            client.get('/api/session')
            state = client.post('/api/solo', json={'practice': True, 'best_of': None, 'username': 'Me'}).json()
            room = store.rooms[state['id']]
            url = f"/api/debug/practice/{room.id}"
            edit = lambda **body: client.post(url, json=body)
            # a lock, on a card in a hand and on the top discard; again, and it is let go
            self.assertTrue(edit(op='lock', ref=[1, 2]).json()['game']['players'][1][2]['locked'])
            self.assertTrue(edit(op='lock', ref=['discard', None]).json()['game']['discard_locked'])
            self.assertNotIn('locked', edit(op='lock', ref=[1, 2]).json()['game']['players'][1][2])
            # a locked card can't be burned; any other can, and the top discard too
            self.assertEqual(edit(op='burn', ref=['discard', None]).status_code, 409)
            edit(op='lock', ref=['discard', None])
            under = room.game.discard_pile[-2] if len(room.game.discard_pile) > 1 else None
            view = edit(op='burn', ref=[0, 4]).json()['game']
            self.assertTrue(view['players'][0][4]['burned'])
            self.assertEqual(view['last_burn'], {'ref': [0, 4], 'count': 1})
            view = edit(op='burn', ref=['discard', None]).json()['game']
            self.assertEqual(view['last_burn']['count'], 2)
            self.assertEqual(room.game.discard_pile[-1] if room.game.discard_pile else None, under)
            self.assertEqual(len(room.game.burned_cards), 2)
            # (nor twice the same empty place)
            self.assertEqual(edit(op='burn', ref=[0, 4]).status_code, 409)
            self.assertTrue(room.debug_edited)  # (and the game is kept off the record)


if __name__ == "__main__":
    unittest.main()
