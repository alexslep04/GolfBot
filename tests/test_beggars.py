"""Beggars Will be Choosers: who has the guess at a tie, no passing, and a guess saved for the rest of the game."""
import unittest

from game import Card, GolfGame, Rules, Slot


def table(first, second, current=1):
    """Two players, mid-game: each hand's face-up cards (rank, index), the rest face down."""
    game = GolfGame(seed=7, rules=Rules(beggars=True), multiplayer=True)
    for player, shown in enumerate((first, second)):
        game.players[player] = [Slot(Card(3, "D")) for _ in range(6)]
        for index, rank in shown.items():
            game.players[player][index] = Slot(Card(rank, "S"), True)
    game.phase, game.current = "choose", current
    return game


class BeggarsTieTests(unittest.TestCase):
    def test_tied_highest_cards_give_the_guess_to_whoever_showed_it_first(self):
        # player 0 shows a Queen (10 points) alone: the highest card, and first
        game = table({0: 12}, {0: 5})
        game._track_beggar_leader()
        self.assertEqual(game.beggar_leader, 0)
        # player 1 turns up a Queen of their own: tied, but player 0 was there first
        game.players[1][1] = Slot(Card(12, "H"), True)
        game._settle()
        self.assertEqual(game.beggar_leader, 0)
        game.current = 1
        game.reveal(4)
        self.assertEqual((game.phase, game.decision_player), ("guess", 0))
        # and the other way round: the one there first, tied by the other, still has it
        game = table({0: 5}, {0: 12}, current=0)
        game._track_beggar_leader()
        game.players[0][1] = Slot(Card(12, "H"), True)
        game._settle()
        game.reveal(4)
        self.assertEqual((game.phase, game.decision_player), ("guess", 1))

    def test_a_tie_from_the_opening_flips_means_no_guess_until_one_is_alone_at_the_top(self):
        game = GolfGame(seed=7, rules=Rules(beggars=True), multiplayer=True)
        for player in range(2):
            game.players[player][0].card, game.players[player][1].card = Card(12, "S" if player else "H"), Card(4, "C")
        for player in range(2):
            for index in (0, 1):
                game.opening_reveal(player, index)
        self.assertEqual(game.phase, "choose")
        self.assertIsNone(game.beggar_leader)
        game.current = 0
        game.reveal(4)
        self.assertEqual(game.phase, "revealed")  # (no guess: the card just turns over)
        # once one of them is alone at the top, they have it
        game.players[1][2] = Slot(Card(11, "S"), True)  # (a Jack: 10 points, as a Queen)
        game.players[0][0] = Slot(Card(13, "S"), True)  # (player 0's Queen gone for a King: 0 points)
        game._settle()
        self.assertEqual(game.beggar_leader, 1)

    def test_a_leader_whose_card_goes_leaves_a_tie_between_the_others_without_one(self):
        game = GolfGame(seed=7, rules=Rules(beggars=True), multiplayer=True, player_count=3)
        for player in range(3):
            game.players[player] = [Slot(Card(3, "D")) for _ in range(6)]
            game.players[player][0] = Slot(Card(4, "S"), True)
        game.players[0][0] = Slot(Card(12, "S"), True)
        game.phase, game.current = "choose", 2
        game._settle()
        self.assertEqual(game.beggar_leader, 0)
        game.players[0][0] = Slot(Card(2, "S"), True)  # (its Queen swapped away)
        game._settle()
        self.assertIsNone(game.beggar_leader)


class BeggarsGuessTests(unittest.TestCase):
    def guessing(self):
        game = table({0: 12}, {0: 5})
        game.players[1][4] = Slot(Card(9, "C"))
        game._track_beggar_leader()
        game.reveal(4)
        self.assertEqual((game.phase, game.decision_player), ("guess", 0))
        return game

    def test_a_guess_has_to_be_made(self):
        game = self.guessing()
        with self.assertRaises(ValueError):
            game.submit_guess(None)
        with self.assertRaises(ValueError):
            game.submit_guess(14)
        game.submit_guess(2)
        self.assertEqual(game.phase, "revealed")

    def test_a_saved_guess_is_made_again_without_asking_for_the_rest_of_the_game(self):
        game = self.guessing()
        game.submit_guess(7, save=True)
        self.assertEqual(game.saved_guess, [7, None])
        self.assertFalse(game.last_guess["saved"])
        # player 1's next flip: player 0's guess is made for them at once, and said to be so
        game.phase, game.current, game.flipped = "choose", 1, None
        game.players[1][5] = Slot(Card(7, "H"))
        game.reveal(5)
        self.assertEqual((game.last_guess["rank"], game.last_guess["saved"], game.last_guess["correct"]), (7, True, True))
        self.assertTrue(game.players[1][5].visible)
        self.assertEqual(game.phase, "guess_trade")  # (right: the trade is still theirs to make)
        # a new game asks again
        self.assertEqual(GolfGame(seed=8, rules=Rules(beggars=True), multiplayer=True).saved_guess, [None, None])


if __name__ == "__main__":
    unittest.main()
