import unittest
from itertools import product
from game import Card, GolfGame, Rules, Slot
from scoring import modifier_data


def place_cards(game, player, placements):
    """Arrange real cards by exchanging positions, preserving the full deck."""
    for index, desired in placements.items():
        outgoing = game.players[player][index].card
        found = False
        for layout in game.players:
            for slot in layout:
                if slot.card == desired:
                    slot.card = outgoing
                    found = True
                    break
            if found:
                break
        if not found:
            for pile in (game.draw_pile, game.discard_pile):
                if desired in pile:
                    pile[pile.index(desired)] = outgoing
                    found = True
                    break
        assert found, desired
        game.players[player][index].card = desired


class GolfTests(unittest.TestCase):
    def start(self, seed=1, rules=None):
        game = GolfGame(seed, rules)
        game.reveal(0)
        game.reveal(1)
        return game

    def assert_conservation(self, game):
        # (a burned card is out of the game: counted where it was put aside, not its empty place)
        cards = (game.draw_pile + game.discard_pile + [slot.card for hand in game.players for slot in hand if not slot.card.burned]
                 + getattr(game, "burned_cards", []))
        if game.held_card is not None:
            cards.append(game.held_card)
        self.assertEqual(len(cards), 52)
        self.assertEqual(len(set(cards)), 52)

    def prepare_pair(self, rank=12, rules=None):
        game = self.start(rules=rules or Rules(royal_pairs=True))
        place_cards(game, 0, {0: Card(rank, "H"), 3: Card(rank, "S")})
        game.players[0][3].visible = True
        return game

    def test_opening_and_rules_configuration(self):
        rules = Rules()
        game = GolfGame(4, rules)
        self.assertEqual(len(game.draw_pile), 39)
        self.assertEqual(game.visible_count(0), 0)
        game.set_rule("royal_pairs", True)
        self.assertFalse(rules.royal_pairs)
        for action in (game.draw, game.end_turn, game.discard, lambda: game.swap(0)):
            with self.assertRaises(ValueError):
                action()
        game.reveal(5)
        game.reveal(2)
        self.assertEqual(game.visible_count(1), 2)
        self.assertEqual(game.phase, "choose")
        with self.assertRaises(ValueError):
            game.set_rule("royal_pairs", False)
        self.assert_conservation(game)

    def test_flip_then_end(self):
        game = self.start()
        before = len(game.draw_pile)
        game.reveal(3)
        game.end_turn()
        self.assertEqual(game.current, 1)
        self.assertEqual(game.visible_count(0), 3)
        self.assertEqual(len(game.draw_pile), before)

    def test_flip_then_discard_swap_restricts_target(self):
        game = self.start()
        top = game.discard_pile[-1]
        old = game.players[0][3].card
        game.reveal(3)
        self.assertEqual(game.targets(), [3])
        with self.assertRaises(ValueError):
            game.swap(0)
        game.swap(3)
        self.assertEqual(game.players[0][3], Slot(top, True))
        self.assertEqual(game.discard_pile[-1], old)
        self.assert_conservation(game)

    def test_initial_discard_swap_accepts_hidden_or_visible_target(self):
        for index in (0, 4):
            game = self.start()
            top = game.discard_pile[-1]
            old = game.players[0][index].card
            game.swap(index)
            self.assertEqual(game.players[0][index], Slot(top, True))
            self.assertEqual(game.discard_pile[-1], old)
            self.assertEqual(game.turns, 1)
            self.assert_conservation(game)

    def test_flip_then_draw_keep_or_discard(self):
        for keep in (False, True):
            game = self.start()
            game.reveal(4)
            own = game.players[0][4].card
            drawn = game.draw_pile[-1]
            game.draw()
            self.assertEqual(game.phase, "drawn_revealed")
            self.assertEqual(game.targets(), [4])
            if keep:
                game.swap(4)
                self.assertEqual(game.players[0][4].card, drawn)
                self.assertEqual(game.discard_pile[-1], own)
            else:
                game.discard()
                self.assertEqual(game.players[0][4], Slot(own, True))
                self.assertEqual(game.discard_pile[-1], drawn)
            self.assert_conservation(game)

    def test_draw_first_can_immediately_swap_visible_own_card(self):
        for index in (0, 1):
            game = self.start()
            drawn, old = game.draw_pile[-1], game.players[0][index].card
            game.draw()
            self.assertEqual(game.current, 0)
            self.assertEqual(game.turns, 0)
            self.assert_conservation(game)
            with self.assertRaises(ValueError):
                game.draw()
            game.swap(index)
            self.assertEqual(game.players[0][index], Slot(drawn, True))
            self.assertEqual(game.discard_pile[-1], old)
            self.assertIsNone(game.held_card)
            self.assert_conservation(game)

    def test_draw_first_can_replace_a_hidden_card_without_revealing_it(self):
        game = self.start()
        hidden = game.players[0][5].card
        self.assertFalse(game.players[0][5].visible)
        game.draw()
        drawn = game.held_card
        self.assertEqual(game.targets(), [0, 1, 2, 3, 4, 5])
        game.swap(5)
        self.assertEqual(game.players[0][5], Slot(drawn, True))
        self.assertEqual(game.discard_pile[-1], hidden)
        self.assertIsNone(game.held_card)
        self.assertEqual(game.current, 1)
        self.assert_conservation(game)

    def test_draw_then_flip_keep_or_discard(self):
        for keep in (False, True):
            game = self.start()
            own = game.players[0][5].card
            game.draw()
            drawn, size = game.held_card, len(game.draw_pile)
            game.reveal(5)
            self.assertEqual(game.targets(), [5])
            with self.assertRaises(ValueError):
                game.swap(0)
            with self.assertRaises(ValueError):
                game.end_turn()
            if keep:
                game.swap(5)
                self.assertEqual(game.players[0][5].card, drawn)
                self.assertEqual(game.discard_pile[-1], own)
            else:
                game.discard()
                self.assertEqual(game.players[0][5], Slot(own, True))
                self.assertEqual(game.discard_pile[-1], drawn)
            self.assertEqual(len(game.draw_pile), size)
            self.assert_conservation(game)

    def test_draw_first_discard_ends_turn_and_preserves_layout(self):
        game = self.start()
        before = [(slot.card, slot.visible) for slot in game.players[0]]
        size = len(game.draw_pile)
        drawn = game.draw_pile[-1]
        with self.assertRaises(ValueError):
            game.discard()
        game.draw()
        game.discard()
        self.assertEqual([(slot.card, slot.visible) for slot in game.players[0]], before)
        self.assertEqual(game.discard_pile[-1], drawn)
        self.assertEqual(len(game.draw_pile), size - 1)
        self.assertIsNone(game.held_card)
        self.assertEqual(game.turns, 1)
        self.assertEqual(game.current, 1)
        self.assertEqual(game.phase, "choose")
        self.assert_conservation(game)

    def test_draw_first_discard_still_resolves_bonus_and_final_turn(self):
        game = self.prepare_pair()
        game.draw()
        game.discard()
        self.assertEqual(game.phase, "bonus")
        self.assertEqual(game.current, 0)
        game.bonus_swap(("draw", None), ("discard", None))
        self.assertEqual(game.current, 1)
        self.assertEqual(game.turns, 1)
        self.assert_conservation(game)
        game = self.start()
        game.current, game.final_player, game.finisher, game.is_final_turn = 0, 0, 1, True
        game.draw()
        game.discard()
        self.assertEqual(game.phase, "over")
        self.assertEqual(game.visible_count(0), 6)
        self.assertEqual(game.visible_count(1), 6)
        self.assert_conservation(game)

    def test_rank_matching_negative_twos_and_visible_subtotals(self):
        game = GolfGame(1)
        game.players[0] = [Slot(Card(r, s), True) for r, s in [(2, "H"), (11, "H"), (9, "H"), (2, "S"), (12, "S"), (9, "S")]]
        self.assertEqual(game.score(0), 20)
        game.players[0][3] = Slot(Card(13, "S"), True)
        self.assertEqual(game.score(0), 18)
        game.players[0][5].visible = False
        self.assertEqual(game.score(0, True), 27)
        self.assertEqual(game.score(0), 18)

    def test_final_turn_waits_for_action(self):
        game = self.start()
        for slot in game.players[0][:5]:
            slot.visible = True
        game.reveal(5)
        self.assertEqual(game.final_player, 1)
        self.assertEqual(game.turns, 0)
        self.assertEqual(game.phase, "revealed")
        game.end_turn()
        game.opponent_turn()
        self.assertEqual(game.phase, "over")
        self.assertEqual(game.turns, 2)
        self.assertEqual(game.visible_count(1), 6)
        self.assert_conservation(game)

    def test_empty_draw_pile_refill(self):
        game = self.start()
        game.discard_pile = game.draw_pile + game.discard_pile
        game.draw_pile = []
        top = game.discard_pile[-1]
        game.draw()
        self.assertEqual(game.discard_pile, [top])
        self.assertEqual(len(game.draw_pile), 38)
        self.assert_conservation(game)

    def test_final_reveal_reserves_both_players_bonus_swaps_before_scoring(self):
        game = self.start(rules=Rules(royal_pairs=True))
        place_cards(game, 0, {0: Card(12, 'H'), 1: Card(3, 'H'), 2: Card(4, 'H'),
                              3: Card(12, 'S'), 4: Card(5, 'H'), 5: Card(6, 'H')})
        place_cards(game, 1, {0: Card(11, 'H'), 1: Card(7, 'H'), 2: Card(8, 'H'),
                              3: Card(11, 'S'), 4: Card(9, 'H'), 5: Card(10, 'H')})
        game.players[0][3].visible = False
        game.players[1][3].visible = False
        game.current, game.finisher, game.final_player, game.is_final_turn = 1, 0, 1, True
        game.draw()
        game.discard()
        self.assertEqual((game.phase, game.current, game.turns), ('bonus', 1, 1))
        self.assertEqual(game.final_bonus_queue, [0])
        # Breaking the other player's pair must not cancel their earned swap.
        game.bonus_swap((0, 0), (0, 1))
        self.assertEqual((game.phase, game.current), ('bonus', 0))
        game.bonus_swap((0, 0), (0, 1))  # Restore the same physical pair.
        self.assertEqual(game.phase, 'over')
        self.assertEqual(len(game.used_pairs), 2)
        self.assertEqual(game.turns, 1)
        self.assertEqual(game.finisher, 0)
        self.assert_conservation(game)

    def test_scoring_bonus_reveals_incoming_hidden_cards_and_new_pairs_once(self):
        game = self.prepare_pair()
        for layout in game.players:
            for slot in layout:
                slot.visible = True
        game.players[0][3].visible = False
        # A second Q pair is earned only after moving the draw's Q into place.
        place_cards(game, 0, {1: Card(12, 'D')})
        queen = Card(12, 'C')
        if queen not in game.draw_pile:
            # Put this physical card on the pile without duplicating the deck.
            for layout in game.players:
                for slot in layout:
                    if slot.card == queen:
                        slot.card, game.draw_pile[-1] = game.draw_pile[-1], slot.card
            if queen in game.discard_pile:
                index = game.discard_pile.index(queen)
                game.discard_pile[index], game.draw_pile[-1] = game.draw_pile[-1], queen
        else:
            index = game.draw_pile.index(queen)
            game.draw_pile[index], game.draw_pile[-1] = game.draw_pile[-1], queen
        game.current, game.finisher, game.final_player, game.is_final_turn = 1, 0, 1, True
        game._complete_turn()
        self.assertEqual((game.phase, game.current), ('bonus', 0))
        game.bonus_swap(('draw', None), (0, 4))
        self.assertTrue(game.players[0][4].visible)
        self.assertEqual(game.phase, 'bonus')
        game.bonus_swap((0, 2), (0, 5))
        self.assertEqual(game.phase, 'over')
        self.assertEqual(len(game.used_pairs), 2)
        self.assert_conservation(game)

    def test_final_reveal_does_not_activate_disabled_pairs_or_other_reveal_rewards(self):
        game = self.start(rules=Rules(angel_numbers=True, poisoned_card=True))
        place_cards(game, 0, {0: Card(7, 'H'), 1: Card(7, 'D'), 2: Card(7, 'S'),
                              3: Card(12, 'H'), 4: Card(4, 'H'), 5: Card(12, 'S')})
        game.players[0][2].visible = False
        game.current, game.finisher, game.final_player, game.is_final_turn = 0, 1, 0, True
        game._complete_turn()
        self.assertEqual(game.phase, 'over')
        self.assertEqual(game.angels_earned, [set(), set()])
        self.assertEqual(game.finisher, 1)
        self.assertEqual(game.used_pairs, set())

    def final_swap_table(self):
        """The final reveal with a bonus swap of yours pending: two 6s over a third, beside the
        Queens the reveal paired (Golfbot's 17 points sit across the table)."""
        game = self.start(rules=Rules(royal_pairs=True, angel_numbers=True))
        place_cards(game, 0, {0: Card(6, 'C'), 1: Card(6, 'S'), 2: Card(12, 'H'),
                              3: Card(3, 'D'), 4: Card(6, 'D'), 5: Card(12, 'D')})
        place_cards(game, 1, {0: Card(1, 'D'), 1: Card(5, 'C'), 2: Card(8, 'D'),
                              3: Card(13, 'C'), 4: Card(3, 'S'), 5: Card(13, 'S')})
        for slot in game.players[0][:5] + game.players[1]:
            slot.visible = True
        game.players[0][5].visible = False
        game.current, game.finisher, game.final_player, game.is_final_turn = 0, 1, 0, True
        game._complete_turn()
        self.assertEqual((game.phase, game.current, game.scoring_reveal), ('bonus', 0, True))
        self.assertEqual(game.angels_earned, [set(), set()])
        return game

    def test_a_final_bonus_swap_that_lines_up_a_row_earns_its_angel_number(self):
        game = self.final_swap_table()
        self.assertEqual(game.score(1), 17)
        # the swap is previewed as it will be played: 666, Golfbot's 17 points times 6
        after = game.preview(refs=[(0, 2), (0, 4)])
        self.assertEqual(after.angels_earned, [{6}, set()])
        self.assertEqual(game.angels_earned, [set(), set()])  # (a preview plays nothing)
        game.bonus_swap((0, 2), (0, 4))
        self.assertEqual(game.phase, 'over')
        self.assertEqual([slot.card.rank for slot in game.players[0]], [6, 6, 6, 3, 12, 12])
        self.assertEqual(game.angels_earned, [{6}, set()])
        self.assertIn('angel_numbers', game.activated_rules[0])
        self.assertIn('angel_numbers:666', game.activated_subrules[0])
        self.assertEqual(game.score(1), 17 * 6)
        self.assertEqual(game.finisher, 1)  # (nobody goes out at the reveal)

    def test_a_row_the_final_reveal_turned_up_earns_nothing_from_a_swap_elsewhere(self):
        game = self.final_swap_table()
        # Golfbot's 8s were completed by the reveal alone: a swap that leaves that row be
        # earns it nothing, in the preview as in the play
        place_cards(game, 1, {0: Card(8, 'H'), 1: Card(8, 'C'), 2: Card(8, 'D')})
        after = game.preview(refs=[(0, 3), ("discard", None)])
        self.assertEqual(after.angels_earned, [set(), set()])
        game.bonus_swap((0, 3), ("discard", None))
        self.assertEqual(game.phase, 'over')
        self.assertEqual(game.angels_earned, [set(), set()])
        # (but a card swapped into that row is a move made: its number is earned by its owner)
        game = self.final_swap_table()
        place_cards(game, 1, {0: Card(8, 'H'), 1: Card(8, 'C'), 2: Card(8, 'D')})
        game.bonus_swap((1, 0), (1, 1))
        self.assertEqual(game.angels_earned, [set(), {8}])

    def test_a_previewed_move_earns_and_shows_what_the_move_played_does(self):
        """Any swap, discard or trade, at any point of many games played at random with every
        rule on: the preview's Angel numbers, finisher and (while no new card has turned up)
        score tags are the ones the move leaves once played."""
        import random
        from dataclasses import fields
        from bot import copy_world, legal_actions, play_action
        from scoring import visible_effect_total
        rules = Rules(**{field.name: True for field in fields(Rules)})
        # (a pack rich in 6s to 9s, Jacks and Queens, so rows and pairs come up often;
        # each card's old rank is its deck number, which keeps all 52 distinct)
        ranks = (6, 6, 6, 8, 8, 7, 9, 12, 12, 12, 11, 11, 11)
        rig = lambda card: Card(ranks[card.rank - 1], card.suit, card.rank)
        tags = lambda game: [visible_effect_total(
            game.players[p], game.rules, game.angels_earned[p], poisoned=game.finisher == p,
            opponent_layouts=[game.players[q] for q in game.opponents(p)],
            incoming_angels=[game.angels_earned[q] for q in game.opponents(p)]) for p in range(game.player_count)]
        faces = lambda game: [[(slot.card, slot.visible) for slot in hand] for hand in game.players]
        checked = finals = earned = 0
        for seed in range(1000):
            rng = random.Random(seed)
            game = GolfGame(seed, rules, multiplayer=True)
            game.draw_pile, game.discard_pile = [rig(card) for card in game.draw_pile], [rig(card) for card in game.discard_pile]
            for hand in game.players:
                for slot in hand:
                    slot.card = rig(slot.card)
            for player in (0, 1):
                for index in rng.sample(range(6), 2):
                    game.opening_reveal(player, index)
            for _ in range(400):
                if game.phase == 'choose' and rng.random() < 0.08:
                    # (the hand called here, every card turned up: final bonus swaps on all kinds of table)
                    game.scoring_reveal = True
                    game._resolve_scoring_reveal()
                actions = legal_actions(game)
                if not actions:
                    break
                action = rng.choice(actions)
                kind = action[0]
                after = (game.preview(index=action[1]) if kind == 'swap' else game.preview() if kind == 'discard'
                         else game.preview(refs=action[1:]) if kind in ('bonus', 'trade') else None)
                was_final, before = game.scoring_reveal, [set(ranks) for ranks in game.angels_earned]
                play_action(game, action)
                if after is None:
                    continue
                checked += 1
                finals += was_final
                earned += after.angels_earned != before
                self.assertEqual(after.angels_earned, game.angels_earned, (seed, action))
                self.assertEqual(after.finisher, game.finisher, (seed, action))
                if faces(after) == faces(game):
                    self.assertEqual(tags(after), tags(game), (seed, action))
        self.assertGreater(checked, 1000)
        self.assertGreater(finals, 20)  # (bonus swaps at the final reveal among them)
        self.assertGreater(earned, 10)  # (and Angel numbers earned by the moves previewed)

    def test_queen_and_jack_share_one_toggle(self):
        for rank, enabled in product((11, 12), (False, True)):
            rule = Rules(royal_pairs=enabled)
            game = self.prepare_pair(rank, rule)
            game.reveal(2)
            game.end_turn()
            self.assertEqual(game.phase == "bonus", enabled)
            if enabled:
                self.assertEqual(game.current, 0)
                self.assertEqual(game.turns, 0)
            self.assert_conservation(game)
        for rank, rule in ((11, Rules(royal_pairs=False)), (12, Rules(royal_pairs=False))):
            game = self.prepare_pair(rank, rule)
            game.reveal(2)
            game.end_turn()
            self.assertEqual(game.current, 1)

    def test_hidden_pair_does_not_trigger(self):
        game = self.prepare_pair()
        game.players[0][3].visible = False
        game.reveal(2)
        game.end_turn()
        self.assertNotEqual(game.phase, "bonus")

    def test_used_jacks_and_queens_cannot_retrigger_with_a_third_card(self):
        for rank in (11, 12):
            with self.subTest(rank=rank):
                game = self.prepare_pair(rank)
                place_cards(game, 1, {0: Card(rank, 'D')})
                game.players[1][0].visible = True
                game.reveal(2)
                game.end_turn()
                self.assertEqual(game.phase, 'bonus')
                game.bonus_swap((0, 0), (1, 0))
                self.assertEqual(game.phase, 'choose')
                self.assertEqual(game._new_bonuses(0), 0)
                self.assertEqual(len(game.used_bonus_cards), 2)
                place_cards(game, 0, {3: Card(rank, 'C')})
                game.players[0][3].visible = True
                self.assertEqual(game._new_bonuses(0), 1)
                self.assertEqual(len(game.used_bonus_cards), 4)
                self.assert_conservation(game)

    def test_angels_persists_and_multiplies_opponents_score_before_rounding(self):
        game = self.start(rules=Rules(angel_numbers=True, v10=True, roman_fives=True))
        game.players = [
            [Slot(Card(rank, suit), True) for rank, suit in zip([9, 9, 9, 3, 4, 5], 'SHDCSH')],
            [Slot(Card(rank, suit), True) for rank, suit in zip([10, 4, 11, 5, 12, 1], 'SHDCSH')],
        ]
        game.players[0][2].visible = False
        game._update_combos()
        self.assertEqual(game.angels_earned[0], set())
        self.assertEqual(game.score(1), 4)  # 40 / 10.
        game.players[0][2].visible = True
        game._update_combos()
        self.assertEqual(game.angels_earned[0], {9})
        # 999 now divides its owner's score; it no longer touches the opponent
        self.assertEqual(game.score(1), 4)
        self.assertEqual(game.score(0), 5)  # 9 + 9 + 9 + 3 + 4 + 5 = 39, /9 rounded up
        self.assertIn('angel_numbers', game.activated_rules[0])
        game.players[0][2] = Slot(Card(13, 'C'), True)
        game._update_combos()
        self.assertEqual(game.angels_earned[0], {9})
        self.assertEqual(game.score(0), 4)  # 30 / 9 rounded up: the row broke, 999 stays

    def test_angel_666_and_888_multiply_every_opponent_and_stack(self):
        game = GolfGame(rules=Rules(angel_numbers=True), multiplayer=True, player_count=3)
        game.players[0] = [Slot(Card(rank, suit), True) for rank, suit in zip([6, 6, 6, 8, 8, 8], 'SHDSHD')]
        game.players[1] = [Slot(Card(rank, suit), True) for rank, suit in zip([1, 3, 4, 13, 13, 13], 'SHDCSH')]
        game.players[2] = [Slot(Card(rank, suit), True) for rank, suit in zip([1, 1, 3, 4, 4, 13], 'CDSCDH')]
        game._update_combos()
        self.assertEqual(game.angels_earned[0], {6, 8})
        self.assertEqual(game.score(1), 8 * 48)  # 1 + 3 + 4 = 8, times 6 times 8
        self.assertEqual(game.score(2), 13 * 48)  # every opponent, not just one
        self.assertEqual(game.score(0), 42)  # multipliers never touch their owner
        game.players[0][0] = Slot(Card(13, 'C'), True)
        game._update_combos()
        self.assertEqual(game.score(1), 8 * 48)  # broken rows keep their numbers

    def test_angel_777_and_999_divide_their_owner_and_stack(self):
        game = self.start(rules=Rules(angel_numbers=True))
        game.players[0] = [Slot(Card(rank, suit), True) for rank, suit in zip([7, 7, 7, 9, 9, 9], 'SHDSHD')]
        game._update_combos()
        self.assertEqual(game.angels_earned[0], {7, 9})
        self.assertEqual(game.score(0), 1)  # 48 / 63 rounded up
        self.assertEqual(modifier_data(game)['modifier_counts'][0], {'angel_numbers': 2})

    def test_final_forced_reveal_does_not_earn_angels(self):
        game = self.start(rules=Rules(angel_numbers=True))
        place_cards(game, 0, {0: Card(9, 'S'), 1: Card(9, 'H'), 2: Card(9, 'D')})
        game.players[0][2].visible = False
        game.is_final_turn = True
        game._complete_turn()
        self.assertEqual(game.phase, 'over')
        self.assertEqual(game.angels_earned, [set(), set()])
        self.assertNotIn('angel_numbers', game.activated_rules[0])

    def test_activation_log_keeps_rules_that_triggered_before_layout_changed(self):
        game = self.prepare_pair()
        game.reveal(2)
        game.end_turn()
        game.bonus_swap((0, 0), (1, 1))
        self.assertIn('royal_pairs', game.activated_rules[0])
        place_cards(game, 0, {0: Card(6, 'H'), 1: Card(6, 'S'), 2: Card(6, 'D')})
        game.rules.angel_numbers = True
        for slot in game.players[0][:3]:
            slot.visible = True
        game._update_combos()
        game.players[0][2].visible = False
        self.assertIn('angel_numbers', game.activated_rules[0])

    def test_bonus_swaps_opponent_and_piles_without_peeking(self):
        pairs = [((0, 1), (1, 5)), (("draw", None), (1, 5)), (("discard", None), (1, 5)), (("draw", None), ("discard", None))]
        for first, second in pairs:
            game = self.prepare_pair()
            game.reveal(2)
            game.end_turn()
            a, b = game.table_slot(first), game.table_slot(second)
            game.bonus_swap(first, second)
            self.assertEqual(game.table_slot(first).card, b.card)
            self.assertEqual(game.table_slot(second).card, a.card)
            if isinstance(first[0], int):
                self.assertEqual(game.table_slot(first).visible, b.visible)
            if isinstance(second[0], int):
                self.assertEqual(game.table_slot(second).visible, a.visible)
            self.assertEqual(game.current, 1)
            self.assert_conservation(game)

    def test_same_pair_cannot_farm_repeated_bonus(self):
        game = self.prepare_pair()
        game.reveal(2)
        game.end_turn()
        game.bonus_swap((0, 1), (1, 1))
        game.opponent_turn()
        game.reveal(4)
        game.end_turn()
        self.assertEqual(game.current, 1)
        self.assertNotEqual(game.phase, "bonus")

    def test_bonus_does_not_cancel_final_turn(self):
        game = self.prepare_pair()
        for slot in game.players[0]:
            slot.visible = True
        game.draw()
        game.swap(2)
        self.assertEqual(game.phase, "bonus")
        hidden = next(i for i, slot in enumerate(game.players[1]) if not slot.visible)
        game.bonus_swap((0, 1), (1, hidden))
        self.assertEqual(game.visible_count(0), 5)
        self.assertEqual(game.final_player, 1)
        game.opponent_turn()
        while game.phase == "bonus":
            game.opponent_turn()
        self.assertEqual(game.phase, "over")
        self.assert_conservation(game)

    def test_multiple_pairs_queue_separate_bonus_swaps(self):
        game = self.prepare_pair()
        place_cards(game, 0, {1: Card(11, "H"), 4: Card(11, "S")})
        game.players[0][4].visible = True
        game.reveal(2)
        game.end_turn()
        self.assertEqual(game.bonus_remaining, 2)
        game.bonus_swap((0, 2), (1, 0))
        self.assertEqual(game.phase, "bonus")
        self.assertEqual(game.bonus_remaining, 1)
        game.bonus_swap((0, 2), (1, 0))
        self.assertEqual(game.current, 1)
        self.assert_conservation(game)

    def test_bonus_revealing_opponents_last_card_schedules_own_final_turn(self):
        game = self.prepare_pair()
        for slot in game.players[1][:5]:
            slot.visible = True
        game.players[1][5].visible = False
        game.reveal(2)
        game.end_turn()
        game.bonus_swap((0, 1), (1, 5))
        self.assertEqual(game.finisher, 1)
        self.assertEqual(game.final_player, 0)
        self.assertEqual(game.current, 0)
        self.assertEqual(game.phase, "choose")
        self.assertTrue(game.is_final_turn)
        self.assertEqual(game.turns, 1)
        game.reveal(4)
        game.end_turn()
        self.assertEqual(game.phase, "over")
        self.assertEqual(game.turns, 2)
        self.assert_conservation(game)

    def test_angel_666_row_does_not_lock_its_cards(self):
        game = self.prepare_pair(rules=Rules(royal_pairs=True, angel_numbers=True))
        place_cards(game, 1, {0: Card(6, "H"), 1: Card(6, "S"), 2: Card(6, "D")})
        for slot in game.players[1][:3]:
            slot.visible = True
        game.reveal(2)
        self.assertEqual(game.angels_earned[1], {6})
        game.end_turn()
        six = game.players[1][0].card
        game.bonus_swap((1, 0), (0, 1))
        self.assertEqual(game.players[0][1].card, six)
        game.opponent_turn()
        self.assertIn(1, game.targets())
        self.assert_conservation(game)

    def test_777_earned_once_persists_and_rounds_up(self):
        game = self.start(rules=Rules(angel_numbers=True))
        place_cards(game, 0, {0: Card(7, "H"), 1: Card(7, "S"), 2: Card(7, "D"), 3: Card(13, "H"), 4: Card(13, "S"), 5: Card(13, "D")})
        self.assertEqual(game.angels_earned[0], set())
        game.reveal(2)
        self.assertEqual(game.angels_earned[0], {7})
        self.assertEqual(game.score(0), 3)
        self.assertEqual(game.score(0, True), 21)
        game.draw()
        game.swap(2)
        self.assertEqual(game.angels_earned[0], {7})
        self.assertEqual(game.score(0), (game.score(0, True) + 6) // 7)

    def test_king_queen_color_scores_and_disabled_baseline(self):
        game = GolfGame(1, Rules(king_queen=True))
        game.players[0] = [Slot(Card(r, s), True) for r, s in [(13, "H"), (13, "S"), (2, "H"), (12, "D"), (12, "D"), (2, "S")]]
        self.assertEqual(game.score(0), 20)
        game.rules.king_queen = False
        self.assertEqual(game.score(0), 20)
        game.players[0][4].card = Card(12, "C")
        game.rules.king_queen = True
        self.assertEqual(game.score(0), 10)

    def test_five_hundred_rounds_with_rules_and_every_path(self):
        for seed in range(500):
            # this driver plays no guess or arrange phases, so Beggars and Fantastic 4 stay off
            keys = [key for key in Rules.__dataclass_fields__ if key not in ('beggars', 'four_kind')]
            game = self.start(seed, Rules(**{key: bool(seed & (1 << i)) for i, key in enumerate(keys)}))
            for step in range(100):
                if game.phase == "over":
                    break
                if game.current == 1:
                    game.opponent_turn()
                elif game.phase == "bonus":
                    game.bonus_swap(*game.rng.sample(game.table_refs(), 2))
                else:
                    hidden = [i for i, slot in enumerate(game.players[0]) if not slot.visible]
                    path = game.rng.randrange(3)
                    if path == 0 and hidden:
                        game.reveal(game.rng.choice(hidden))
                        if game.rng.randrange(2):
                            game.end_turn()
                        else:
                            game.draw()
                            if game.targets() and game.rng.randrange(2):
                                game.swap(game.targets()[0])
                            else:
                                game.discard()
                    elif path == 1 or not game.targets():
                        game.draw()
                        if hidden and (not game.targets() or game.rng.randrange(2)):
                            game.reveal(game.rng.choice(hidden))
                            if game.targets() and game.rng.randrange(2):
                                game.swap(game.targets()[0])
                            else:
                                game.discard()
                        else:
                            game.swap(game.rng.choice(game.targets()))
                    else:
                        game.swap(game.rng.choice(game.targets()))
                self.assert_conservation(game)
            self.assertEqual(game.phase, "over", f"seed {seed}, phase {game.phase}")
            self.assertEqual(game.visible_count(0), 6)
            self.assertEqual(game.visible_count(1), 6)


if __name__ == "__main__":
    unittest.main()
