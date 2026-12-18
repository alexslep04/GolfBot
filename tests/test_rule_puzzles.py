"""Rule puzzles: one move, one rule, judged on the margin over PuzzleBot a move gives on average."""
import asyncio
import random
import time
import unittest
import unittest.mock
from collections import Counter
from contextlib import ExitStack

from fastapi.testclient import TestClient

import rule_puzzles as rp
from match_history import MatchHistory
from server import RulePuzzleMaker, Store, create_app

S, H, D, C = "SHDC"


def deal(rule, hand, up, discard, opp=None, deck=None):
    """A table set out by hand: the rest of the pack is PuzzleBot's hand and the go-fish pile."""
    used = set(hand) | {discard}
    rest = [card for card in rp.DECK if card not in used]
    opp = opp or rest[:6]
    deck = deck or [card for card in rest if card not in opp]
    return {"rule": rule, "hand": list(hand), "up": list(up), "opp": list(opp), "discard": discard, "deck": list(deck), "seed": 1}


class ScoringTests(unittest.TestCase):
    def test_the_solvers_scores_are_the_games_scores(self):
        rng = random.Random(4)
        for rule in rp.RULES + ("royal_pairs", None):
            for n in range(600):
                deck = list(rp.DECK)
                rng.shuffle(deck)
                if n % 2:  # (hands the rules bite on: few ranks, few suits)
                    ranks, suits = rng.sample(range(1, 14), 4), rng.sample("SHDC", 2)
                    head = [card for card in deck if card[0] in ranks or card[1] in suits][:14]
                    rng.shuffle(head)
                    deck = head + [card for card in deck if card not in head]
                hand, opp = deck[:6], deck[6:12]
                game = rp.new_game(deal(rule or "none", hand, range(6), deck[12], opp))
                game._update_combos()
                # (each hand's score with what the other does to it: a row of 6s, a red row, a hand all red)
                self.assertEqual(rp.hand_score(hand, rule, (), rp.attack(opp, rule)), game.score(0), (rule, hand, opp))
                self.assertEqual(rp.hand_score(opp, rule, (), rp.attack(hand, rule)), game.score(1), (rule, hand, opp))
                self.assertEqual(rp.margin(hand, opp, rule), game.score(0) - game.score(1), (rule, hand, opp))
                self.assertEqual(rp._quiet(opp, rule), rp.hand_score(hand, rule) == game.score(0) or rp.attack(opp, rule) == (0, 1))

    def test_what_a_hand_does_to_the_other_is_the_rules_own(self):
        low = [(2, S), (5, C), (9, S), (4, C), (3, S), (10, C)]
        # a row of 8s: the other's score times 8 (and a 6 earned on a flip stays when the card goes)
        self.assertEqual(rp.attack([(8, S), (8, H), (8, C)] + low[3:], "angel_numbers"), (0, 8))
        self.assertEqual(rp.attack(low, "angel_numbers", (6,)), (0, 6))
        self.assertEqual(rp.attack([(7, S), (7, H), (7, C)] + low[3:], "angel_numbers"), (0, 1))
        # a row running up: its last card's points to the other; a red suited row: its middle card's
        self.assertEqual(rp.attack([(4, S), (5, H), (6, C)] + low[3:], "tricky_straights"), (6, 1))
        self.assertEqual(rp.attack([(6, S), (5, H), (4, C)] + low[3:], "tricky_straights"), (0, 1))
        self.assertEqual(rp.attack([(4, H), (9, H), (6, H)] + low[3:], "suited_rows"), (9, 1))
        self.assertEqual(rp.attack([(4, S), (9, S), (6, S)] + low[3:], "suited_rows"), (0, 1))
        # a hand all red: the other's score doubled
        self.assertEqual(rp.attack([(card[0], H) for card in low], "all_in_color"), (0, 2))
        self.assertEqual(rp.attack(low, "all_in_color"), (0, 1))
        # (and only under its own rule)
        self.assertEqual(rp.attack([(8, S), (8, H), (8, C)] + low[3:], "holdem"), (0, 1))
        self.assertEqual(rp.hand_score(low, None, (), (9, 2)), (sum(rp.BP[card[0]] for card in low) + 9) * 2)

    def test_an_angel_number_earned_on_a_flip_stays_when_the_card_goes(self):
        hand = [(7, S), (7, H), (2, C), (13, S), (13, H), (3, D)]
        self.assertEqual(rp.hand_score(hand, "angel_numbers"), 15)
        self.assertEqual(rp.hand_score(hand, "angel_numbers", (7,)), 3)  # 15 / 7, rounded up
        hand[2] = (9, C)
        self.assertEqual(rp.hand_score(hand, "angel_numbers", (7,)), 4)  # 26 / 7, rounded up


class GameTests(unittest.TestCase):
    def test_a_rule_puzzle_is_one_move_of_yours_and_none_of_puzzlebots(self):
        spec = deal("king_queen", [(13, S), (4, H), (9, D), (8, C), (6, S), (5, H)], [0, 3], (12, C))
        game = rp.new_game(spec)
        self.assertEqual((game.phase, game.decision_player, game.visible_count(0), game.visible_count(1)), ("choose", 0, 2, 6))
        self.assertTrue(game.rules.king_queen and not game.rules.royal_pairs)
        self.assertIsNone(game.puzzle_moves_left)
        game.swap(3)  # the Queen of clubs under the King of spades: 5 for the column
        self.assertEqual((game.phase, game.turns), ("over", 1))
        self.assertTrue(all(slot.visible for slot in game.players[0]))
        self.assertEqual(game.score(0), 5 + 4 + 6 + 9 + 5)

    def test_going_fish_and_flipping_are_moves_too(self):
        spec = deal("holdem", [(13, S), (4, H), (9, D), (8, C), (6, S), (5, H)], [0, 3], (12, C))
        game = rp.new_game(spec)
        game.draw()
        game.reveal(1)
        self.assertEqual(game.phase, "drawn_revealed")
        game.discard()
        self.assertEqual(game.phase, "over")

    def test_a_pair_of_jacks_earns_your_swap_but_never_puzzlebots(self):
        opp = [(11, H), (2, S), (3, S), (11, D), (4, S), (6, C)]  # (a Jack-Jack column of its own)
        spec = deal("royal_pairs", [(11, S), (4, H), (9, D), (8, C), (6, S), (5, H)], range(6), (11, C), opp)
        game = rp.new_game(spec)
        game.swap(3)
        self.assertEqual((game.phase, game.decision_player, game.bonus_remaining), ("bonus", 0, 1))
        game.bonus_swap((0, 2), (1, 1))  # your 9 for its 2
        self.assertEqual(game.phase, "over")
        self.assertEqual(game.score(0), 4 + 6 - 2 + 5)


class SolverTests(unittest.TestCase):
    def test_with_every_card_face_up_a_move_is_worth_exactly_its_score(self):
        hand = [(7, S), (7, H), (10, C), (13, S), (3, H), (2, D)]
        solver = rp.solver_for(deal("angel_numbers", hand, range(6), (7, C)))
        root = solver.root()
        # (a move's worth is your points over PuzzleBot's: its hand only sits there, here)
        theirs = rp.hand_score(solver.opp, "angel_numbers")
        # the third 7 makes 777: (7+0) + (7+3) + (7-2) = 22, divided by 7 and rounded up
        self.assertEqual(root[("swap", 2)], 4 - theirs)
        self.assertEqual(root[("swap", 0)], rp.hand_score([(7, C)] + hand[1:], "angel_numbers") - theirs)
        self.assertEqual(min(root, key=root.get), ("swap", 2))
        # going fish is the average over every unseen card of the best that can be done with it
        draws = [min([rp.hand_score(hand, "angel_numbers")] + [rp.hand_score(hand[:i] + [card] + hand[i + 1:], "angel_numbers")
                                                              for i in range(6)]) for card in solver.unseen]
        self.assertAlmostEqual(root[("draw",)], sum(draws) / len(draws) - theirs)

    def test_a_move_that_costs_puzzlebot_points_is_worth_them(self):
        # two 8s face up and a third on the discard: 888 leaves your own score higher than
        # taking the 8 over your 10 would, but PuzzleBot's is then eight times what it was
        hand = [(8, S), (8, H), (2, C), (13, S), (13, H), (10, D)]
        opp = [(4, S), (9, C), (3, D), (5, C), (6, H), (1, S)]
        solver = rp.solver_for(deal("angel_numbers", hand, range(6), (8, C), opp))
        root = solver.root()
        theirs = rp.hand_score(opp, "angel_numbers")
        self.assertEqual(theirs, 28)
        self.assertEqual(root[("swap", 2)], (8 + 8 + 8 + 10) - 8 * theirs)
        self.assertEqual(root[("swap", 5)], (8 + 8 - 2 + 8) - theirs)  # (a 2 is worth -2)
        self.assertEqual(min(root, key=root.get), ("swap", 2))
        # (the same table with 7s for its own sake is unchanged by PuzzleBot's hand, but for the constant)
        self.assertEqual(rp.margin([(8, S), (8, H), (8, C)] + hand[3:], opp, "angel_numbers"), root[("swap", 2)])
        # a 6 turned up to finish 666 is kept when the card is swapped away at once
        solver = rp.solver_for(deal("angel_numbers", [(6, S), (6, H), (6, C), (13, S), (13, H), (10, D)], [0, 1, 3, 4, 5], (2, C), opp))
        after = solver.after_flip(2, (6, C))
        self.assertEqual(after[("swap", 2)], (6 + 6 - 2 + 10) - 6 * theirs)
        self.assertEqual(after[("end",)], (6 + 6 + 6 + 10) - 6 * theirs)

    def test_a_hidden_card_is_any_unseen_card_never_the_one_dealt(self):
        hand = [(13, S), (13, H), (10, C), (4, S), (3, H), (2, D)]
        first = rp.solver_for(deal("holdem", hand, [0, 1, 2, 3, 4], (9, C))).root()
        hand[5] = (12, D)  # (the same table to look at: only the face-down card differs)
        second = rp.solver_for(deal("holdem", hand, [0, 1, 2, 3, 4], (9, C), opp=[c for c in rp.DECK if c not in set(hand) | {(9, C), (2, D)}][:6])).root()
        self.assertEqual(set(first), set(second))
        self.assertIn(("flip", 5), first)

    def test_flipping_first_is_never_worse_than_swapping_blind(self):
        hand = [(13, S), (9, H), (10, C), (4, S), (3, H), (2, D)]
        root = rp.solver_for(deal("roman_fives", hand, [0, 1, 3], (5, C))).root()
        for slot in (2, 4, 5):
            self.assertLessEqual(root[("flip", slot)], root[("swap", slot)] + 1e-9)

    def test_the_worst_play_is_no_better_than_the_best(self):
        solver = rp.solver_for(deal("suited_rows", [(13, S), (9, S), (10, C), (4, S), (3, H), (2, D)], [0, 1, 3], (5, S)))
        self.assertGreater(max(solver.root(max).values()), min(solver.root().values()))

    def test_a_jack_pair_is_worth_the_best_swap_it_earns(self):
        opp = [(2, H), (9, S), (3, S), (9, D), (12, S), (7, C)]
        hand = [(11, S), (4, H), (10, D), (8, C), (6, S), (5, H)]
        solver = rp.solver_for(deal("royal_pairs", hand, range(6), (11, C), opp))
        root = solver.root()
        # the Jack under the Jack, then your 10 for PuzzleBot's 2: (0) + (4+6) + (-2+5) for you,
        # and for PuzzleBot (10+9) + (9+10) + (3+7) where it had 36
        self.assertEqual(root[("swap", 3)], 13 - 48)
        self.assertEqual(min(root, key=root.get), ("swap", 3))
        game = rp.new_game(deal("royal_pairs", hand, range(6), (11, C), opp))
        game.swap(3)
        node, options = solver.options(game)
        self.assertEqual(node, "bonus")
        self.assertEqual(options[rp.action_key("swap", refs=[(1, 0), (0, 2)])], 13 - 48)
        # (your 10 for the discard, your 8, leaves PuzzleBot's hand as it was: worth less)
        self.assertEqual(options[rp.action_key("swap", refs=[("discard", None), (0, 2)])], (4 + 6 + 8 + 5) - 36)
        # only the two piles leave both hands alone
        self.assertEqual(rp.action_key("swap", refs=[("draw", None), ("discard", None)]), ("pass",))
        self.assertEqual(rp.action_key("swap", refs=[(1, 2), (1, 0)]), ("bonus", ((1, 0), (1, 2))))
        self.assertEqual(rp.action_key("swap", refs=[("draw", None), (1, 4)]), ("bonus", ((1, 4), ("draw", None))))

    def test_a_swap_among_puzzlebots_own_cards_counts(self):
        # PuzzleBot has a pair of 9s in a column: with your hand as good as it gets, the swap
        # is best spent breaking them up (18 points to it), or putting your 10 in its hand
        opp = [(9, H), (2, S), (3, S), (9, D), (4, S), (7, C)]
        hand = [(11, S), (1, H), (2, D), (8, C), (1, S), (2, H)]
        solver = rp.solver_for(deal("royal_pairs", hand, range(6), (11, C), opp))
        game = rp.new_game(deal("royal_pairs", hand, range(6), (11, C), opp))
        game.swap(3)
        node, options = solver.options(game)
        own = rp.hand_score([(11, S), (1, H), (2, D), (11, C), (1, S), (2, H)])
        self.assertEqual(own, 0)
        self.assertEqual(options[("pass",)], own - rp.hand_score(opp))
        broken = options[rp.action_key("swap", refs=[(1, 0), (1, 1)])]
        self.assertEqual(broken, own - rp.hand_score([(2, S), (9, H), (3, S), (9, D), (4, S), (7, C)]))
        self.assertLess(broken, options[("pass",)])
        self.assertEqual(options[rp.action_key("swap", refs=[(1, 1), ("discard", None)])], own - rp.hand_score([(9, H), (8, C), (3, S), (9, D), (4, S), (7, C)]))
        self.assertIn(("bonus", ((1, 5), ("draw", None))), options)
        marked = rp.step(solver, game, "swap", refs=[(1, 0), (1, 1)])
        # (told with each card named, and in pieces: the cards it means set apart from the words)
        self.assertEqual(marked["chosen"], "Bonus swap: PuzzleBot's top left card (9♥) with PuzzleBot's top middle card (2♠)")
        self.assertEqual(marked["parts"], ["Bonus swap: ", "PuzzleBot's ", {"owner": 1, "slot": 0, "card": "9♥"},
                                           " with ", "PuzzleBot's ", {"owner": 1, "slot": 1, "card": "2♠"}])

    def test_a_move_names_each_card_it_means_unless_it_is_face_down(self):
        hands = [[(13, H), (2, S), (3, S), (9, D), (4, S), (7, C)], [(5, C)] * 6]
        tell = lambda *move, **more: rp.describe(move, more.pop("node", "choose"), (7, C), hidden=(1, 4), hands=hands, **more)
        self.assertEqual(tell("swap", 0), "Swap discard (7♣) with top left card (K♥)")
        # a turn that turns a face-down card up is told whole: the flip, and what is done after it.
        # The discard put straight on a face-down card comes to flipping it and then swapping
        self.assertEqual(tell("swap", 1), "Flip top middle card then swap with discard (7♣)")
        self.assertEqual(tell("flip", 1, plan="swap"), tell("swap", 1))
        self.assertEqual(tell("flip", 4, plan="keep"), "Flip bottom middle card and don't swap")
        self.assertEqual(tell("flip", 4, plan="draw"), "Flip bottom middle card then go fish")
        self.assertEqual(tell("flip", 4), "Flip bottom middle card, then decide")  # (it depends on the card)
        # (where a flip would earn something before the swap, the two are not the same move)
        self.assertEqual(tell("swap", 1, plan="blind"), "Swap discard (7♣) with face-down top middle card")
        # (a card turned up this move shows: it is named from then on)
        self.assertEqual(tell("swap", 4, node="revealed", flipped=4), "Flip bottom middle card (4♠) then swap with discard (7♣)")
        self.assertEqual(tell("end", node="revealed", flipped=4), "Flip bottom middle card (4♠) and don't swap")
        self.assertEqual(tell("draw", node="revealed", flipped=4), "Flip bottom middle card (4♠) then go fish")
        # (the same with a draw in hand)
        self.assertEqual(tell("swap", 0, node="drawn", held=(1, S)), "Swap draw (A♠) with top left card (K♥)")
        self.assertEqual(tell("swap", 1, node="drawn", held=(1, S)), "Flip top middle card then swap with draw (A♠)")
        self.assertEqual(tell("flip", 1, node="drawn", held=(1, S), plan="keep"), "Flip top middle card and discard draw (A♠)")
        self.assertEqual(tell("flip", 1, node="drawn", held=(1, S)), "Flip top middle card, then decide")
        self.assertEqual(tell("swap", 4, node="drawn_revealed", held=(1, S), flipped=4), "Flip bottom middle card (4♠) then swap with draw (A♠)")
        self.assertEqual(tell("discard", node="drawn_revealed", held=(1, S), flipped=4), "Flip bottom middle card (4♠) and discard draw (A♠)")
        self.assertEqual(tell("discard", node="drawn", held=(1, S)), "Discard draw (A♠)")
        # (a bonus swap: your own cards go unnamed, PuzzleBot's are said to be its; the piles in short)
        swap = lambda *refs: rp.describe(("bonus", refs), "bonus", (7, C), hands=hands)
        self.assertEqual(swap((0, 0), (1, 2)), "Bonus swap: top left card (K♥) with PuzzleBot's top right card (5♣)")
        self.assertEqual(swap((1, 2), ("discard", None)), "Bonus swap: PuzzleBot's top right card (5♣) with discard")
        self.assertEqual(swap((0, 0), ("draw", None)), "Bonus swap: top left card (K♥) with top of go-fish pile")
        # (told short: never "your" or "the")
        for told in (tell("swap", 0), tell("swap", 1), tell("flip", 4), tell("swap", 4, node="revealed", flipped=4),
                     tell("draw", node="revealed", flipped=4), tell("flip", 4, node="drawn", held=(1, S)), swap((0, 0), ("discard", None))):
            self.assertNotRegex(told, r"(?i)\b(your|the)\b")
        self.assertEqual(rp.parts(("swap", 0), "choose", (7, C), hidden=(1, 4), hands=hands),
                         ["Swap discard (", {"card": "7♣"}, ")", " with ", {"owner": 0, "slot": 0, "card": "K♥"}])
        self.assertEqual(rp.parts(("discard",), "drawn", (7, C), held=(1, S), hidden=(1, 4), hands=hands),
                         ["Discard draw (", {"card": "A♠"}, ")"])
        self.assertEqual(rp.parts(("flip", 4), "choose", (7, C), hidden=(1, 4), hands=hands, plan="swap"),
                         ["Flip ", {"owner": 0, "slot": 4, "card": None}, " then swap with discard (", {"card": "7♣"}, ")"])

    def test_a_flip_and_a_swap_unseen_that_come_to_the_same_are_told_as_one_move(self):
        # moves as they are gathered: a flip and the swap of the same face-down card, worth the same, are one
        options = {("swap", 0): 5.0, ("swap", 1): 3.0, ("flip", 1): 3.0, ("swap", 4): 6.0, ("flip", 4): 4.5, ("draw",): 4.0}
        self.assertEqual(rp.gather(options, down=(1, 4)),
                         [((("flip", 1), ("swap", 1)), 3.0), ((("draw",),), 4.0), ((("flip", 4),), 4.5), ((("swap", 0),), 5.0), ((("swap", 4),), 6.0)])
        # (slot 0 is face up: nothing to merge it with; and with no card face down, nothing is)
        self.assertEqual(len(rp.gather(options)), 6)
        # at a table: a 2 on the discard, which nothing a face-down card could be is better than
        # where the 10 over it is. So a flip there is best followed by the swap whatever it
        # shows: flipping first and swapping unseen are the one move, told once
        hand = [(13, S), (13, H), (5, C), (10, S), (3, H), (12, D)]
        spec = deal("holdem", hand, (0, 1, 2, 4), (2, C))
        solver, game = rp.solver_for(spec), rp.new_game(spec)
        node, options = solver.options(game)
        told = rp.gather(options, solver.hidden)
        self.assertEqual(told[0][0], (("flip", 3), ("swap", 3)))
        self.assertEqual(len(told), len(options) - 1)
        for move in ("flip", "swap"):
            marked = rp.step(solver, game, move, 3)
            self.assertEqual((marked["chosen"], marked["place"], marked["moves"], round(marked["loss"], 6)),
                             ("Flip bottom left card then swap with discard (2♣)", 1, len(options) - 1, 0.0))
            self.assertEqual([row["yours"] for row in marked["top"]], [True, False, False])
        # the other face-down card is worth a look first (it may be worth keeping): its flip and
        # its swap are two moves, the flip the better, and the next two places are theirs
        self.assertEqual([(row["text"], row["place"]) for row in marked["top"][1:]],
                         [("Flip bottom right card, then decide", 2), ("Flip bottom right card then swap with discard (2♣)", 3)])
        self.assertEqual(rp.step(solver, game, "swap", 5)["place"], 3)

    def test_a_move_is_marked_with_the_best_three_and_its_place_among_them(self):
        hand = [(7, S), (7, H), (10, C), (13, S), (3, H), (2, D)]
        spec = deal("angel_numbers", hand, range(6), (7, C))
        solver, game = rp.solver_for(spec), rp.new_game(spec)
        root = solver.root()
        ranked = sorted(root, key=root.get)
        best = rp.step(solver, game, "swap", 2)
        self.assertEqual((best["place"], best["loss"], best["moves"]), (1, 0.0, len(root)))
        self.assertEqual(len(best["top"]), rp.TOP)
        self.assertEqual([row["yours"] for row in best["top"]], [True, False, False])
        self.assertEqual(best["top"][0]["text"], best["chosen"])
        # told as margins against PuzzleBot (your score less its), the best first: lower is better
        self.assertEqual([row["value"] for row in best["top"]], [round(root[move], 1) for move in ranked[:3]])
        self.assertEqual(best["value"], best["top"][0]["value"])
        self.assertLessEqual(best["top"][0]["value"], best["top"][1]["value"])
        self.assertEqual(best["top"][0]["place"], 1)
        # the third best is among them; the worst is not, and is told its place
        third = rp.step(solver, game, *((ranked[2][0], ranked[2][1]) if len(ranked[2]) > 1 else (ranked[2][0],)))
        self.assertEqual([row["yours"] for row in third["top"]].count(True), 1)
        self.assertEqual(third["place"], third["top"][[row["yours"] for row in third["top"]].index(True)]["place"])
        worst = rp.step(solver, game, "swap", ranked[-1][1])
        self.assertFalse(any(row["yours"] for row in worst["top"]))
        self.assertGreater(worst["place"], 3)
        self.assertGreater(worst["loss"], 0)
        self.assertEqual(worst["best"], best["chosen"])
        # (moves as good as each other share a place)
        self.assertEqual(rp.told(0.04), 0.0)
        self.assertEqual(str(rp.told(0.0)), "0.0")
        self.assertEqual(str(rp.told(-0.04)), "0.0")
        self.assertEqual((rp.told(-3.26), rp.told(3.26)), (-3.3, 3.3))


class PoisonedCardTests(unittest.TestCase):
    """The Poisoned Card's puzzles: one card of yours face down, and a move that turns it up
    goes out, for a point more."""
    HAND = [(2, S), (13, H), (7, D), (6, S), (1, D), (13, D)]

    def test_going_out_costs_a_point_and_staying_in_does_not(self):
        spec = deal("poisoned_card", self.HAND, [0, 1, 3, 4, 5], (3, D))
        poisoned, plain = rp.solver_for(spec), rp.solver_for({**spec, "rule": None})
        root, vanilla = poisoned.root(), plain.root()
        # (the face-down card, swapped or flipped: out; the discard on a card showing, or a draw thrown away: in)
        for move in (("swap", 2), ("flip", 2)):
            self.assertAlmostEqual(root[move], vanilla[move] + rp.POISON, msg=move)
        for move in (("swap", 1), ("swap", 5)):
            self.assertAlmostEqual(root[move], vanilla[move], msg=move)
        self.assertTrue(poisoned.goes_out(((2, None),)))
        self.assertFalse(poisoned.goes_out(((1, None),)))
        # (with two cards face down, no one move goes out)
        self.assertFalse(rp.solver_for(deal("poisoned_card", self.HAND, [0, 1, 3, 4], (3, D))).goes_out(((2, None),)))

    def test_the_table_poisons_the_move_that_goes_out(self):
        spec = deal("poisoned_card", self.HAND, [0, 1, 3, 4, 5], (3, D))
        game = rp.new_game(spec)
        self.assertTrue(game.rules.poisoned_card)
        game.swap(2)  # (the 3 of diamonds on the face-down card: every card up, out)
        self.assertEqual((game.phase, game.finisher), ("over", 0))
        cards = list(self.HAND)
        cards[2] = (3, D)
        self.assertEqual(game.score(0), rp.hand_score(cards) + rp.POISON)
        self.assertIn("poisoned_card", game.activated_rules[0])
        # staying in: the discard on a King showing, the face-down card turned up at the end, unpoisoned
        game = rp.new_game(spec)
        game.swap(1)
        cards = list(self.HAND)
        cards[1] = (3, D)
        self.assertEqual((game.phase, game.finisher, game.score(0)), ("over", None, rp.hand_score(cards)))

    def test_its_puzzles_ask_whether_to_go_out(self):
        for seed in range(4):
            puzzle = rp.generate("poisoned_card", seed=seed, samples=80)
            self.assertIsNotNone(puzzle, seed)
            self.assertEqual(len(puzzle["up"]), 5)
            solver = rp.solver_for(puzzle)
            out = {move for move in puzzle["root"] if move[0] in ("swap", "flip") and solver.goes_out(((move[1], None),))}
            stays = [value for move, value in puzzle["root"].items() if move not in out]
            vanilla = rp.solver_for({**puzzle, "rule": None, "samples": 80}, {}).root()
            # (the point either turns the answer from going out to staying in, or going out is
            # still best with staying in close behind)
            turned = min(vanilla, key=vanilla.get) in out and not set(puzzle["best"]) & out
            close = set(puzzle["best"]) <= out and min(stays) - puzzle["best_value"] < rp.POISON_CLOSE
            self.assertTrue(turned or close, seed)


class NewRuleTests(unittest.TestCase):
    """Colorblind, V3, Royal rows and Burn a card, as puzzles."""

    def test_colorblind_v3_and_royal_rows_score_as_the_game_does(self):
        cases = {
            "colorblind": [(13, S), (4, H), (9, D), (2, C), (6, S), (5, H)],  # (all four suits: -4)
            "v3": [(7, S), (4, H), (7, D), (2, C), (7, H), (5, H)],  # (a V of 7s: 0 each)
            "royal_rows": [(13, S), (12, H), (11, D), (2, C), (6, S), (5, H)],  # (K-Q-J: two red, one black)
        }
        for rule, hand in cases.items():
            used = set(hand)
            opp = [card for card in rp.DECK if card not in used and card[0] in (1, 3, 4)][:6]
            game = rp.new_game(deal(rule, hand, range(6), next(card for card in rp.DECK if card not in used and card not in opp), opp))
            game._update_combos()
            self.assertEqual((rp.hand_score(hand, rule, (), rp.attack(opp, rule)), rp.hand_score(opp, rule, (), rp.attack(hand, rule))),
                             (game.score(0), game.score(1)), rule)
        hand = cases["royal_rows"]
        self.assertEqual(rp.hand_score(hand, "royal_rows"), rp.hand_score(hand) - 2)
        self.assertEqual(rp.attack(hand, "royal_rows"), (4, 1))
        self.assertEqual(rp.hand_score(cases["colorblind"], "colorblind"), rp.hand_score(cases["colorblind"]) - 4)
        self.assertEqual(rp.hand_score(cases["v3"], "v3"), 4 + (-2) + 5)

    HAND = [(12, S), (4, H), (3, D), (2, C), (6, S), (5, H)]  # (showing 26)
    OPP = [(8, C), (1, S), (10, C), (8, D), (1, H), (9, C)]  # (19: a column of 8s, one of Aces)

    def test_a_move_that_brings_the_score_showing_to_thirty_earns_a_burn(self):
        spec = deal("burn_card", self.HAND, range(6), (9, H), self.OPP)
        solver = rp.solver_for(spec)
        self.assertEqual(solver.showing(), 26)
        self.assertEqual(solver.showing(((3, (9, H)),)), 37)
        # (the 9 on the 2 of clubs: 37 showing, a burn earned; the best of it is your Queen,
        # worth more than breaking PuzzleBot's column of 8s)
        after = solver.burn_options(((3, (9, H)),))
        self.assertEqual(after[("burn", (0, 0))], 27 - 19)
        self.assertEqual(after[("burn", (1, 0))], 37 - 27)
        self.assertEqual(after[("burn", ("discard", None))], 37 - 19)
        self.assertEqual(solver.place(3, (9, H)), 8)
        # (a move that stays under 30 earns none: the 9 on the 6 of spades, 29 showing)
        self.assertEqual(solver.showing(((4, (9, H)),)), 29)
        self.assertEqual(solver.place(4, (9, H)), 29 - 19)

    def test_the_table_hands_you_the_burn_and_marks_it(self):
        spec = deal("burn_card", self.HAND, range(6), (9, H), self.OPP)
        solver, game = rp.solver_for(spec), rp.new_game(spec)
        self.assertIsNotNone(rp.step(solver, game, "swap", 3))
        game.swap(3)
        self.assertEqual((game.phase, game.decision_player), ("burn", 0))
        marked = rp.step(solver, game, "pick", None, [(1, 0)])
        self.assertEqual((marked["node"], marked["place"], marked["value"], marked["best_value"]), ("burn", 3, 10.0, 8.0))
        self.assertEqual(marked["chosen"], "Burn PuzzleBot's top left card (8♣)")
        game.use_ability((1, 0))
        self.assertEqual(game.phase, "over")
        self.assertEqual(game.score(0) - game.score(1), 10)
        # (PuzzleBot earns no burn of its own, and a move short of 30 earns you none)
        game = rp.new_game(spec)
        game.swap(4)
        self.assertEqual(game.phase, "over")


class PuzzleTests(unittest.TestCase):
    def test_every_rule_with_puzzles_is_dealt_the_royal_pairs_among_them(self):
        # (J-J / Q-Q is dealt again: picked by chance, and by the server's maker, as any rule is)
        self.assertIn("royal_pairs", rp.RULES)
        self.assertIn("royal_pairs", rp.HOUSE)
        self.assertEqual(len(rp.RULES), 15)
        maker = RulePuzzleMaker(ahead=0)
        self.assertTrue({maker.next_rule() for _ in range(300)} <= set(rp.RULES))
        # (the rule with the fewest made ahead is made next)
        maker.ready.extend({"rule": rule} for rule in rp.RULES if rule not in ("v3", "holdem"))
        self.assertEqual({maker.next_rule() for _ in range(60)}, {"v3", "holdem"})

    def test_burn_a_card_puzzles_often_deal_puzzlebot_a_hand_worth_burning_into(self):
        # a column of two high cards alike (worth nothing while they pair) or a -2: burned, PuzzleBot loses it
        rng, dealt = random.Random(6), Counter()
        for _ in range(200):
            spec = rp.make_deal("burn_card", rng)
            if not spec:
                continue
            opp = spec["opp"]
            paired = any(opp[c][0] == opp[c + 3][0] and rp.BP[opp[c][0]] >= 9 for c in range(3))
            dealt["pair" if paired else "two" if any(card[0] == 2 for card in opp) else "plain"] += 1
        self.assertGreater(dealt["pair"], 90)
        self.assertGreater(dealt["two"], 15)
        self.assertGreater(dealt["plain"], 10)
        # the solver weighs burning one of the pair: PuzzleBot has its points back
        hand = [(9, S), (8, H), (7, D), (3, C), (4, S), (5, H)]
        opp = [(12, S), (1, H), (4, D), (12, D), (6, C), (13, H)]
        solver = rp.solver_for(deal("burn_card", hand, [0, 1, 2], (10, C), opp))
        burns = solver.burn_options(((3, (10, C)),))
        self.assertLess(burns[("burn", (1, 0))], burns[("burn", (0, 0))])  # (a Queen of its, over your 9)
        self.assertEqual(burns[("burn", (1, 0))], burns[("burn", (1, 3))])

    def test_poisoned_card_puzzles_leave_some_of_puzzlebots_cards_face_down(self):
        rng, counts = random.Random(8), Counter()
        for _ in range(60):
            spec = rp.make_deal("poisoned_card", rng)
            if spec:
                self.assertTrue(set(spec["opp_up"]) < set(range(6)))
                counts[len(spec["opp_up"])] += 1
        self.assertTrue(set(counts) >= {2, 3, 4, 5}, counts)  # (as many as four of its face down, any of them)
        for rule in rp.RULES:
            if rule != "poisoned_card":
                self.assertNotIn("opp_up", rp.make_deal(rule, random.Random(3)) or {})
        # what its face-down cards may be is averaged over: the solver is not told them
        hand = [(9, S), (8, H), (7, D), (3, C), (4, S), (5, H)]
        opp = [(12, S), (1, H), (4, D), (12, D), (6, C), (13, H)]
        spec = {**deal("poisoned_card", hand, [0, 1, 2, 3, 4], (2, C), opp), "opp_up": [0, 1, 2]}
        solver = rp.solver_for(spec)
        self.assertEqual(solver.opp, ((12, S), (1, H), (4, D), None, None, None))
        self.assertIn((12, D), solver.unseen)
        other = rp.solver_for({**spec, "opp": [(12, S), (1, H), (4, D), (2, H), (2, D), (2, S)]})
        self.assertAlmostEqual(solver.opp_score, other.opp_score, delta=0.3)
        self.assertNotEqual(solver.opp_score, rp.hand_score(opp, "poisoned_card"))
        # (a rule whose hand does something to yours, or Burn a card, keeps all of PuzzleBot's face up)
        with self.assertRaises(ValueError):
            rp.Solver(hand, set(range(5)), opp, (2, C), "suited_rows", opp_up=[0, 1, 2])
        # at the table: those cards lie face down until every card is turned up and scored
        game = rp.new_game(spec)
        self.assertEqual([slot.visible for slot in game.players[1]], [True, True, True, False, False, False])
        game.swap(5)
        self.assertEqual(game.phase, "over")
        self.assertTrue(all(slot.visible for slot in game.players[1]))
        # (a move's words never name a face-down card of PuzzleBot's)
        state = rp.new_game(spec)
        marked = rp.step(rp.solver_for(spec), state, "swap", 5)
        self.assertNotIn("Q♦", str(marked))

    def test_a_puzzle_made_has_one_best_move_that_its_rule_makes(self):
        # (one about the royal pairs can still be made by name)
        for rule in rp.RULES + ("royal_pairs",):
            puzzle = rp.generate(rule, seed=11, samples=60)
            self.assertIsNotNone(puzzle, rule)
            self.assertEqual(puzzle["rule"], rule)
            self.assertGreaterEqual(len(puzzle["up"]), 2)
            self.assertEqual(len(set(puzzle["hand"]) | set(puzzle["opp"]) | {puzzle["discard"]} | set(puzzle["deck"])), 52)
            rest = [value for value in puzzle["root"].values() if value > puzzle["best_value"] + rp.TOLERANCE]
            self.assertGreaterEqual(min(rest) - puzzle["best_value"], rp.MIN_GAP)
            self.assertGreater(puzzle["worst_value"], puzzle["best_value"])
            self.assertEqual(rp.generate(rule, seed=11, samples=60)["hand"], puzzle["hand"])  # (the same seed, the same puzzle)

    def test_cards_that_set_up_a_rule_not_in_play_make_a_lookalike(self):
        # King-Queen is in play, yet a Jack and a Queen sit in a V with the 10 on the discard
        hand = [(5, H), (12, H), (4, D), (11, S), (13, S), (7, C)]
        table = lambda best, up=range(6): {**deal("king_queen", hand, up, (10, C)), "best": best}
        self.assertGreaterEqual(rp.lookalike(table([("swap", 1)])), rp.LOOKALIKE)  # (the 10 on the 7 would make a V10)
        # the best move makes that V too: it misleads nobody
        self.assertLess(rp.lookalike(table([("swap", 5)])), rp.LOOKALIKE)
        # with the Jack face down nothing shows for sure
        self.assertLess(rp.lookalike(table([("swap", 1)], [0, 1, 2, 4, 5])), rp.LOOKALIKE)
        # a rule that costs PuzzleBot points: two 6s in a row and a third on the discard
        sixes = {**deal("king_queen", [(6, S), (6, H), (2, D), (13, S), (12, H), (3, C)], range(6), (6, D)), "best": [("swap", 4)]}
        self.assertGreaterEqual(rp.lookalike(sixes), rp.LOOKALIKE)
        # nothing of another rule's on the table
        plain = {**deal("king_queen", [(2, S), (9, H), (4, D), (13, S), (12, H), (3, C)], range(6), (8, D)), "best": [("swap", 4)]}
        self.assertLess(rp.lookalike(plain), rp.LOOKALIKE)

    def test_a_deal_that_reads_as_another_rules_setup_is_mostly_thrown_back(self):
        kept, rp.LOOKALIKES_KEPT = rp.LOOKALIKES_KEPT, 0
        self.addCleanup(setattr, rp, "LOOKALIKES_KEPT", kept)
        for seed in range(6):
            puzzle = rp.generate(seed=seed, samples=60)
            self.assertLess(rp.lookalike(puzzle), rp.LOOKALIKE, seed)
        self.assertLess(kept, 0.5)

    def test_a_puzzle_is_correct_only_with_no_points_given_up_on_average(self):
        spec = {"best_value": 4.0, "worst_value": 24.0}
        self.assertTrue(rp.grade(spec, [{"loss": 0.0}, {"loss": 0.01}])["best"])
        self.assertNotIn("accuracy", rp.grade(spec, [{"loss": 0.0}]))
        self.assertTrue(rp.grade(spec, [{"loss": 0.0}])["best"])
        # (right or not: a move that gave points up is not correct, however few)
        off = rp.grade(spec, [{"loss": 6.0}, {"loss": 4.0}])
        # (told as margins over PuzzleBot: 4 points over it at best, 14 as played)
        self.assertEqual((off["best"], off["loss"], off["expected"], off["best_expected"]), (False, 10.0, 14.0, 4.0))
        self.assertFalse(rp.grade(spec, [{"loss": 0.5}])["best"])

    def test_a_puzzle_is_a_top_three_one_if_the_move_that_left_the_best_line_was_among_the_best_three(self):
        spec = {"best_value": 4.0, "worst_value": 24.0}
        top3 = lambda *steps: rp.grade(spec, [{"loss": loss, "place": place} for loss, place in steps])["top3"]
        self.assertTrue(top3((0.0, 1)))  # (the best move is one of the three)
        self.assertTrue(top3((2.0, 2)))
        self.assertTrue(top3((5.0, 3)))
        self.assertFalse(top3((6.0, 4)))
        # (a flip that was best, then the second best thing to do with the card it turned up)
        self.assertTrue(top3((0.0, 1), (3.0, 2)))
        self.assertFalse(top3((0.0, 1), (3.0, 4)))
        # (going fish the second best move, then the card it gave put in its best place: top three;
        # put anywhere else, it is not, however near the best that was)
        self.assertTrue(top3((2.0, 2), (0.0, 1)))
        self.assertFalse(top3((2.0, 2), (1.0, 2)))
        self.assertFalse(top3((3.0, 5), (0.0, 1)))

    def test_a_play_that_gave_points_up_twice_is_told_as_one_move(self):
        fish = {"action": "draw", "node": "choose", "parts": ["Go fish"]}
        put = {"node": "drawn", "parts": ["Discard draw (", {"card": "K♠"}, ")"]}
        self.assertEqual(rp.plain(rp.joined(fish, put)), "Go fish then discard draw (K♠)")
        # (a flip's own words say what was done once its card showed)
        flip = {"action": "flip", "node": "choose", "parts": ["Flip ", rp.spot(0, 4), ", then decide"]}
        kept = {"node": "revealed", "parts": ["Flip ", rp.spot(0, 4, (4, S)), " and don't swap"]}
        self.assertEqual(rp.joined(flip, kept), kept["parts"])
        # (and a burn after a swap follows it)
        swap = {"action": "swap", "node": "choose", "parts": ["Swap discard (", {"card": "7♣"}, ") with ", rp.spot(0, 0, (13, S))]}
        burn = {"node": "burn", "parts": ["Burn discard"]}
        self.assertEqual(rp.plain(rp.joined(swap, burn)), "Swap discard (7♣) with top left card (K♠) then burn discard")

    def test_the_best_move_and_top_three_scores_are_kept_for_all_time_and_for_the_last_seven_days(self):
        results = rp.PuzzleResults(MatchHistory(":memory:"))
        now = time.time()
        none = {"puzzles": 0, "best": 0, "best_score": None, "top3": 0, "top3_of": 0, "top3_score": None}
        self.assertEqual(results.stats("me", now), {"all": none, "week": none})
        # (player, rule, the best move?, among the best three?, points given up)
        results.record("me", "holdem", False, True, 3.0, now - 8 * 24 * 3600)
        results.record("me", "v10", True, True, 0.0, now - 3600)
        results.record("me", "v10", False, False, 1.0, now)
        results.record("me", "v10", False, True, 1.0, now)
        results.record("you", "v10", False, False, 9.0, now)
        stats = results.stats("me", now)
        self.assertEqual(stats["all"], {"puzzles": 4, "best": 1, "best_score": 25.0, "top3": 3, "top3_of": 4, "top3_score": 75.0})
        self.assertEqual(stats["week"], {"puzzles": 3, "best": 1, "best_score": 33.3, "top3": 2, "top3_of": 3, "top3_score": 66.7})
        self.assertEqual(results.level("me")["points"], 5)
        self.assertEqual(rp.level_progress(5, 1), {"total": 5, "earned": 1, "per_level": 10, "level_step": 2, "levels_per_step": 10})
        # (the best move is always one of the three, whatever it is recorded with)
        results.record("them", "v10", True, False, 0.0, now)
        self.assertEqual(results.stats("them", now)["all"]["top3_score"], 100.0)

    def test_the_board_ranks_everyone_with_points_by_them_and_a_level_is_a_point_total(self):
        results = rp.PuzzleResults(MatchHistory(":memory:"))
        self.assertEqual(results.board(), [])
        self.assertEqual(results.level("me"), {"level": 1, "points": 0, "per_level": 10, "level_step": 2, "levels_per_step": 10})
        # me: four best moves (12 points) and one among the best three (1): level 2
        for at in range(4):
            results.record("me", "v10", True, True, 0.0, 100 + at)
        results.record("me", "v10", False, True, 1.0, 110)
        results.record("me", "v10", False, False, 5.0, 120)  # (no points: it moves nothing)
        # you: one best move (3 points); them: as many, sooner; nobody: none at all
        results.record("you", "holdem", True, True, 0.0, 50)
        results.record("them", "holdem", True, True, 0.0, 40)
        results.record("nobody", "holdem", False, False, 9.0, 10)
        self.assertEqual(results.level("me"), {"level": 2, "points": 13, "per_level": 10, "level_step": 2, "levels_per_step": 10})
        self.assertEqual(results.level("you"), {"level": 1, "points": 3, "per_level": 10, "level_step": 2, "levels_per_step": 10})
        self.assertEqual(results.board(), [
            {"id": "me", "points": 13, "level": 2, "puzzles": 6, "best_score": 66.7, "top3_score": 83.3, "at": 110},
            {"id": "them", "points": 3, "level": 1, "puzzles": 1, "best_score": 100.0, "top3_score": 100.0, "at": 40},
            {"id": "you", "points": 3, "level": 1, "puzzles": 1, "best_score": 100.0, "top3_score": 100.0, "at": 50},
        ])
        self.assertEqual([rp.level_of(total) for total in (0, 9, 10, 19, 20, 99, 100, 111, 112, 219, 220, 234, 235)], [1, 1, 2, 2, 3, 10, 11, 11, 12, 20, 21, 22, 22])

    def test_a_puzzle_earns_as_its_difficulty_pays_for_the_best_2nd_and_3rd_best_move(self):
        pays = {name: tuple(rp.earned(name, best, top3, place) for best, top3, place in
                            ((True, True, 1), (False, True, 2), (False, True, 3), (False, False, 5)))
                for name in rp.DIFFICULTIES}
        self.assertEqual(pays, {"easy": (3, 1, 1, 0), "medium": (3, 1, 1, 0), "hard": (4, 2, 1, 0),
                                "expert": (5, 2, 1, 0), "impossible": (10, 3, 1, 0)})
        # (with no difficulty, a Puzzle Rush's or one from before: as a medium's)
        self.assertEqual((rp.earned(None, True, True), rp.earned(None, False, True, 3)), (3, 1))
        results = rp.PuzzleResults(MatchHistory(":memory:"))
        results.record("me", "v10", True, True, 0.0, 10, got=10, difficulty="impossible")
        results.record("me", "v10", False, True, 1.0, 20, got=2, difficulty="hard")
        results.record("me", "v10", False, False, 4.0, 30, got=0, difficulty="expert")
        self.assertEqual(results.level("me")["points"], 12)
        self.assertEqual((results.level("me")["level"], results.board()[0]["points"]), (2, 12))
        # (the level's first reached when the points add up to it)
        self.assertEqual(results.level_standing(2, "me"), {"me": (10, 1)})

    def test_a_puzzles_spread_is_how_far_its_best_move_stands_from_the_next_three(self):
        spec = {"up": [0, 1, 2, 3, 4, 5], "best": [("swap", 0)],
                "root": {("swap", 0): -4.0, ("swap", 1): -3.0, ("swap", 2): -2.0, ("swap", 3): 0.0, ("swap", 4): 20.0,
                         ("draw",): 30.0}}
        self.assertEqual(rp.spread(spec), 2.333)  # (1, 2 and 4 points behind: the rest are not rivals)
        # a face-down card flipped and then swapped, or swapped unseen, coming to the same, is one move
        spec = {"up": [0, 1, 2, 3, 4], "best": [("swap", 0)],
                "root": {("swap", 0): 0.0, ("flip", 5): 1.0, ("swap", 5): 1.0, ("swap", 1): 4.0, ("swap", 2): 7.0}}
        self.assertEqual(rp.spread(spec), 4.0)
        self.assertEqual(rp.spread({**spec, "spread": 1.5}), 1.5)  # (worked out once, when it is made)
        puzzle = rp.generate("v10", seed=3, samples=60)
        self.assertEqual(puzzle["spread"], rp.spread({key: value for key, value in puzzle.items() if key != "spread"}))
        self.assertGreater(puzzle["spread"], 0)

    def test_puzzles_get_harder_every_ten_levels_until_the_highest(self):
        pars = [rp.par(level) for level in (1, 10, 11, 20, 21, 71, 141, 150, 400)]
        self.assertEqual((pars[0], pars[1]), (rp.PAR_EASIEST, rp.PAR_EASIEST))  # (a step every ten levels)
        self.assertTrue(pars[1] > pars[2] == pars[3] > pars[4] > pars[5] > pars[6])
        self.assertAlmostEqual(pars[6], rp.PAR_HARDEST)
        self.assertEqual(pars[6], pars[7])  # (no harder past level 141)
        self.assertEqual(pars[7], pars[8])
        # the same puzzle is harder for a player at a lower level
        spec = {"spread": 2.5}
        self.assertEqual([rp.difficulty(spec, level) for level in (1, 41, 81, 141)], ["expert", "hard", "hard", "medium"])
        self.assertEqual([rp.difficulty({"spread": found}, 141) for found in (5.0, 2.5, 1.8, 1.2, 0.5)],
                         ["easy", "medium", "hard", "expert", "impossible"])
        # every difficulty's spreads follow on from the next's, with nothing between
        for level in (1, 75, 150):
            windows = [rp.difficulty_window(name, level) for name in rp.DIFFICULTIES]
            self.assertEqual(windows[0][1], float("inf"))
            self.assertEqual(windows[-1][0], 0.0)
            self.assertTrue(all(windows[n][0] == windows[n + 1][1] for n in range(len(windows) - 1)))
            for name, (low, high) in zip(rp.DIFFICULTIES, windows):
                self.assertEqual(rp.difficulty({"spread": low}, level), name)
        # the odds lean harder as the level climbs: no expert or impossible puzzle at the lowest
        low, mid, high = rp.difficulty_odds(1), rp.difficulty_odds(75), rp.difficulty_odds(150)
        self.assertEqual((low["expert"], low["impossible"]), (0, 0))
        share = lambda odds, names: sum(odds[name] for name in names) / sum(odds.values())
        hard = ("hard", "expert", "impossible")
        self.assertTrue(share(low, hard) < share(mid, hard) < share(high, hard))
        self.assertTrue(share(high, ("impossible",)) < share(high, ("easy", "medium")))

    def test_a_player_is_dealt_a_puzzle_picked_for_their_level(self):
        made = [{"rule": rule, "spread": found} for rule, found in
                (("v10", 20.0), ("v10", 9.0), ("holdem", 4.0), ("holdem", 2.8), ("suited_rows", 2.0), ("burn_card", 1.4), ("colorblind", 1.0), ("burn_card", 0.5))]
        rng = random.Random(4)
        dealt = lambda level: [rp.pick(made, level, rng) for _ in range(400)]
        low = dealt(1)
        self.assertTrue(all(fits for _, fits in low if _["spread"] >= 9.0) and sum(fits for _, fits in low) > 300)
        named = lambda picks, level: Counter(rp.difficulty(spec, level) for spec, _ in picks)
        self.assertEqual(set(named(low, 1)), {"easy", "medium", "hard"})
        # higher: the harder ones come up, and with them every difficulty there is
        self.assertEqual(set(named(dealt(150), 150)), set(rp.DIFFICULTIES))
        self.assertGreater(Counter(spec["spread"] for spec, _ in dealt(150))[0.5], Counter(spec["spread"] for spec, _ in low)[0.5])
        # (of a difficulty more than one rule has, the rule is chosen evenly: then the puzzle)
        two = [{"rule": "v10", "spread": 4.0}, {"rule": "v10", "spread": 4.1}, {"rule": "holdem", "spread": 4.2}]
        rng = random.Random(1)
        with unittest.mock.patch.object(rp, "difficulty_odds", return_value={**dict.fromkeys(rp.DIFFICULTIES, 0), "medium": 1}):
            rules = Counter(rp.pick(two, 75, rng)[0]["rule"] for _ in range(600))
        self.assertTrue(250 < rules["holdem"] < 350, rules)
        # (not the rule just played, while another is as hard: but it, if it alone is)
        with unittest.mock.patch.object(rp, "difficulty_odds", return_value={**dict.fromkeys(rp.DIFFICULTIES, 0), "medium": 1}):
            self.assertEqual({rp.pick(two, 75, rng, last="v10")[0]["rule"] for _ in range(50)}, {"holdem"})
            self.assertEqual({rp.pick(two[:2], 75, rng, last="v10")[0]["rule"] for _ in range(50)}, {"v10"})
        # none of the difficulty drawn: the nearest, as a share
        with unittest.mock.patch.object(rp, "difficulty_odds", return_value={**dict.fromkeys(rp.DIFFICULTIES, 0), "impossible": 1}):
            self.assertEqual(rp.pick(two, 1), (two[0], False))
        self.assertEqual(rp.pick([], 1), (None, False))

    def test_the_maker_deals_for_the_level_and_makes_way_when_nothing_fits(self):
        maker = RulePuzzleMaker(ahead=0)
        maker.ready.extend([{"rule": "v10", "spread": 0.3}, {"rule": "v3", "spread": 20.0}, {"rule": "holdem", "spread": 0.2}])
        with unittest.mock.patch.object(rp, "difficulty_odds", return_value={**dict.fromkeys(rp.DIFFICULTIES, 0), "easy": 1}):
            self.assertEqual(asyncio.run(maker.take(rp.pool(["v3"]), 1)), {"rule": "v3", "spread": 20.0, "difficulty": "easy"})
            # nothing easy is left: the nearest is dealt, as hard as it is, and the oldest of the rest goes
            self.assertEqual(asyncio.run(maker.take(rp.pool(["holdem"]), 1)), {"rule": "v10", "spread": 0.3, "difficulty": "impossible"})
        self.assertEqual(list(maker.ready), [])

    def test_puzzles_from_before_the_top_three_score_count_toward_it_only_where_it_is_known(self):
        history = MatchHistory(":memory:")
        with history.lock, history.connection as db:
            db.execute('CREATE TABLE rule_puzzle_results (id INTEGER PRIMARY KEY, player TEXT NOT NULL, at REAL NOT NULL, '
                       'rule TEXT NOT NULL, accuracy REAL NOT NULL, best INTEGER NOT NULL, loss REAL NOT NULL)')
            now = time.time()
            for best in (1, 0, 0):
                db.execute('INSERT INTO rule_puzzle_results (player, at, rule, accuracy, best, loss) VALUES (?, ?, ?, ?, ?, ?)',
                           ("me", now, "v10", 100.0 * best, best, 0.0 if best else 2.0))
        results = rp.PuzzleResults(history)
        # a best move was among the best three; where the others came is not known
        self.assertEqual(results.stats("me", now)["all"], {"puzzles": 3, "best": 1, "best_score": 33.3, "top3": 1, "top3_of": 1, "top3_score": 100.0})
        results.record("me", "v10", False, False, 2.0, now)
        self.assertEqual(results.stats("me", now)["all"], {"puzzles": 4, "best": 1, "best_score": 25.0, "top3": 1, "top3_of": 2, "top3_score": 50.0})
        rp.PuzzleResults(history)  # (opened again: nothing to change)
        self.assertEqual(results.stats("me", now)["all"]["top3_of"], 2)
        # (and one from before difficulties earned as a medium puzzle does)
        self.assertEqual(results.level("me")["points"], 3)
        results.record("me", "v10", True, True, 0.0, now, got=10, difficulty="impossible")
        self.assertEqual(results.level("me")["points"], 13)
        self.assertEqual(results.board()[0]["points"], 13)


class TableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.context = ExitStack()
        self.addCleanup(self.context.close)
        self.client = self.context.enter_context(TestClient(create_app(self.store, google_client_id='')))
        self.client.get('/api/session').raise_for_status()

    def play(self, state, action, **extra):
        reply = self.client.post(f"/api/lobbies/{state['id']}/action", json={"action": action, "version": state["version"], **extra})
        reply.raise_for_status()
        return reply.json()

    def test_puzzles_are_about_the_house_rules_and_the_add_ons_chosen(self):
        from match_settings import HOUSE_KEYS
        self.assertEqual(set(rp.HOUSE), set(rp.RULES) & set(HOUSE_KEYS))
        self.assertEqual(set(rp.ADDONS), {"holdem", "tricky_straights", "colorblind", "v3", "royal_rows", "burn_card"})
        self.assertEqual(rp.pool(), rp.HOUSE)
        self.assertEqual(rp.pool(["v3", "socialism", "angel_numbers"]), rp.HOUSE + ("v3",))  # (House rules are in anyway)
        state = self.client.post('/api/rule-puzzle').json()
        self.assertEqual((state["puzzle"]["house"], state["puzzle"]["addons"]), (list(rp.HOUSE), list(rp.ADDONS)))
        with unittest.mock.patch("server.random.choice", side_effect=lambda options: options[-1]):
            for addons, rule in (([], rp.HOUSE[-1]), (["v3", "colorblind"], "v3")):
                state = self.client.post('/api/rule-puzzle', json={"addons": addons}).json()
                self.assertEqual(state["puzzle"]["rule"], rule)

    def test_a_puzzle_made_ahead_is_taken_only_by_a_player_whose_rules_it_is_about(self):
        maker = RulePuzzleMaker(ahead=0)
        maker.ready.extend([{"rule": "v3"}, {"rule": "holdem"}, {"rule": "king_queen"}])
        self.assertEqual(asyncio.run(maker.take(rp.pool(["holdem"]))), {"rule": "holdem"})
        self.assertEqual(asyncio.run(maker.take(rp.HOUSE)), {"rule": "king_queen"})
        self.assertEqual(list(maker.ready), [{"rule": "v3"}])

    def test_a_puzzle_is_dealt_played_marked_and_followed_by_the_next(self):
        state = self.client.post('/api/rule-puzzle').json()
        puzzle, game = state["puzzle"], state["game"]
        self.assertEqual((puzzle["kind"], puzzle["count"], puzzle["last"]), ("move", 1, None))
        # how hard it is for the player, and what it pays (the best move, the 2nd best, the 3rd)
        self.assertIn(puzzle["difficulty"], rp.DIFFICULTIES)
        self.assertEqual(puzzle["paid"], list(rp.DIFFICULTY_POINTS[puzzle["difficulty"]]))
        self.assertIn(puzzle["rule"], rp.RULES)
        self.assertEqual(sum(slot["visible"] for slot in game["players"][0]), puzzle["face_up"])
        self.assertEqual([key for key, on in state["rules"].items() if on is True], [puzzle["rule"]])
        room = self.store.rooms[state["id"]]
        # PuzzleBot's cards face up, but for those a Poisoned Card puzzle leaves face down (opp_up)
        opp_up = room.puzzle["spec"].get("opp_up")
        self.assertEqual([slot["visible"] for slot in game["players"][1]], [opp_up is None or i in opp_up for i in range(6)])
        best = room.puzzle["spec"]["best"][0]
        state = self.play_best(state, room)
        last = state["puzzle"]["last"]
        self.assertEqual((state["status"], last["best"], last["top3"], last["loss"]), ("finished", True, True, 0.0))
        self.assertNotIn("accuracy", last)
        self.assertEqual(last["stats"]["all"], {"puzzles": 1, "best": 1, "best_score": 100.0, "top3": 1, "top3_of": 1, "top3_score": 100.0})
        self.assertEqual(last["stats"]["week"]["puzzles"], 1)
        # (dealt for the player's level, it pays its difficulty's points for the best move)
        difficulty = room.puzzle["spec"]["difficulty"]
        self.assertEqual(last["difficulty"], difficulty)
        paid = rp.DIFFICULTY_POINTS[difficulty][0]
        self.assertEqual(last["progress"], {"total": paid, "earned": paid, "per_level": 10, "level_step": 2, "levels_per_step": 10})
        self.assertIsNone(last["better"])
        self.assertTrue(last["played"])
        # the margin over PuzzleBot, and the best three moves with yours first among them
        self.assertEqual(last["margin"], last["score"] - last["bot"])
        self.assertEqual((last["place"], last["top"][0]["yours"], last["top"][0]["text"]), (1, True, last["played"]))
        self.assertLessEqual(len(last["top"]), rp.TOP)
        self.assertEqual(last["value"], last["top"][0]["value"])
        self.assertIn(best, room.puzzle["spec"]["best"])
        self.assertEqual(self.client.get('/api/rule-puzzle').json()["all"]["puzzles"], 1)
        # the next one, at the same table
        after = self.client.post('/api/rule-puzzle').json()
        self.assertEqual((after["id"], after["puzzle"]["count"], after["status"], after["puzzle"]["last"]), (state["id"], 2, "playing", None))
        # (a rule puzzle is not tried again: each is played once)
        retry = self.client.post(f"/api/lobbies/{after['id']}/action", json={"action": "retry", "version": after["version"]})
        self.assertEqual(retry.status_code, 409)

    def play_best(self, state, room):
        """The best first move, then the best at each point after it, to the end."""
        while state["game"]["phase"] != "over":
            node, options = room.puzzle["solver"].options(room.game)
            move = min(options, key=options.get)
            if move[0] == "bonus":
                state = self.play(state, "swap", refs=[list(ref) for ref in move[1]])
            elif move[0] == "pass":
                state = self.play(state, "swap", refs=[[1, 0], [1, 1]])
            elif move[0] == "burn":
                state = self.play(state, "pick", refs=[list(move[1])])
            else:
                state = self.play(state, {"end": "end_turn"}.get(move[0], move[0]), **({"index": move[1]} if len(move) > 1 else {}))
        return state

    def test_where_a_go_fish_draw_is_put_is_judged_too(self):
        # (a draw from the go-fish pile that was not the best move, then the card it gave put in its worst place)
        state = self.client.post('/api/rule-puzzle').json()
        room = self.store.rooms[state["id"]]
        state = self.play(state, "draw")
        node, options = room.puzzle["solver"].options(room.game)
        worst = max(options, key=options.get)
        state = self.play(state, {"end": "end_turn"}.get(worst[0], worst[0]), **({"index": worst[1]} if len(worst) > 1 else {}))
        if state["game"]["phase"] != "over":
            state = self.play_best(state, room)
        last = state["puzzle"]["last"]
        first, placed = room.puzzle["steps"][:2]
        self.assertEqual((first["node"], placed["node"]), ("choose", "drawn"))
        self.assertFalse(last["best"])
        self.assertFalse(last["top3"])  # (however good the draw was: its card was put where it did least good)
        if first["loss"] > rp.TOLERANCE:
            # told as one move, the draw and where its card went, on a line of its own under the best three
            # (no place among them), worth what the draw was less all given up after it
            words = placed["chosen"][0].lower() + placed["chosen"][1:]
            self.assertEqual(last["played"], f"Go fish then {words}")
            self.assertEqual(rp.plain(last["played_parts"]), last["played"])
            self.assertIsNone(last["place"])
            self.assertFalse(any(row["yours"] for row in last["top"]))
            given = sum(made["loss"] for made in room.puzzle["steps"][1:])
            self.assertEqual(last["value"], rp.told(first["value"] + given))
        else:
            # (the draw was the best move: where its card went is what is told, as it was)
            self.assertEqual(last["played"], placed["chosen"])
            self.assertGreater(last["place"], 1)
        self.assertEqual(last["progress"]["earned"], 0)

    def test_a_puzzle_about_every_rule_is_dealt_played_to_the_end_and_marked_correct(self):
        # (each rule's in turn, add-ons and all: the rule a puzzle is made about is the one picked)
        for rule in rp.RULES:
            with self.subTest(rule=rule), unittest.mock.patch(
                    "server.random.choice", side_effect=lambda options, rule=rule: rule if rule in options else list(options)[0]):
                state = self.client.post('/api/rule-puzzle', json={"addons": list(rp.ADDONS)}).json()
                self.assertEqual(state["puzzle"]["rule"], rule)
                room = self.store.rooms[state["id"]]
                state = self.play_best(state, room)
                last = state["puzzle"]["last"]
                self.assertEqual((state["status"], last["best"], last["loss"]), ("finished", True, 0.0))
                # (every card turned up and scored, PuzzleBot's face-down ones too: but a burned card's empty place)
                self.assertTrue(all(slot["visible"] or slot.get("burned") for hand in state["game"]["players"] for slot in hand),
                                state["game"]["players"])

    def test_a_poor_move_is_marked_down_and_told_what_was_better(self):
        state = self.client.post('/api/rule-puzzle').json()
        room = self.store.rooms[state["id"]]
        spec = room.puzzle["spec"]
        worst = max((move for move in spec["root"] if move[0] == "swap"), key=spec["root"].get)
        state = self.play(state, "swap", index=worst[1])
        while state["game"]["phase"] != "over":
            if state["game"]["phase"] == "burn":  # (a burn it earned: on the discard, which changes neither hand)
                state = self.play(state, "pick", refs=[["discard", None]])
            else:  # (a pair it happened to make: any swap ends it)
                state = self.play(state, "swap", refs=[[1, 0], [1, 1]])
        last = state["puzzle"]["last"]
        self.assertFalse(last["best"])
        self.assertEqual(last["top3"], last["place"] <= 3)
        self.assertGreater(last["loss"], rp.MIN_GAP - 0.01)
        self.assertTrue(last["better"])
        self.assertEqual(last["stats"]["all"]["best"], 0)
        paid = rp.DIFFICULTY_POINTS[spec["difficulty"]]
        self.assertEqual(last["progress"]["earned"], paid[1] if last["place"] == 2 else paid[2] if last["place"] == 3 else 0)
        # (the best move heads the list; yours is in it only if it was among the best three)
        self.assertEqual(last["top"][0]["text"], last["better"])
        self.assertGreater(last["place"], 1)
        self.assertEqual(any(row["yours"] for row in last["top"]), any(row["text"] == last["played"] for row in last["top"]))
        self.assertGreater(last["value"], last["top"][0]["value"])  # (a poorer move: a higher margin)

    def test_leaving_a_puzzle_puts_it_away(self):
        state = self.client.post('/api/rule-puzzle').json()
        self.client.post(f"/api/lobbies/{state['id']}/leave").raise_for_status()
        self.assertNotIn(state["id"], self.store.rooms)
        self.assertEqual(self.client.get('/api/rule-puzzle').json()["all"]["puzzles"], 0)


if __name__ == '__main__':
    unittest.main()
