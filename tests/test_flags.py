"""Flags: earned from saved games, and what they unlock."""
from contextlib import ExitStack
import unittest

from fastapi.testclient import TestClient

import flags
from claims import FlagClaims
from server import Store, create_app

ME, THEM = {'id': 'account:me', 'kind': 'account'}, {'id': 'account:them', 'kind': 'account'}
BOT = {'id': 'bot:golfbot', 'kind': 'bot'}


def match(rounds, seats=(ME, THEM), **extra):
    return {'participants': list(seats), 'rounds': rounds, **extra}


def game(moves, ended_at=1, **extra):
    return {'moves': moves, 'ended_at': ended_at, **extra}


class FlagTests(unittest.TestCase):
    def test_only_flipping_your_own_cards_earns_the_cue(self):
        earned = flags.earned([match([game(['fefefefe', 'dxdx'], 7, winner=0)])], 'account:me')
        self.assertEqual(earned, {"Wait for my cue...": 7})
        # (a single draw, swap or discard and it is not that game)
        for moves in ('fefedx', 'fs', 'fefe' 'ds', ''):
            self.assertNotIn("Wait for my cue...", flags.earned([match([game([moves, ''], winner=0)])], 'account:me'))
        # (and it has to be won: lost or drawn, it does not count)
        for winner in (1, None):
            self.assertNotIn("Wait for my cue...", flags.earned([match([game(['fefefefe', 'dxdx'], winner=winner)])], 'account:me'))

    def test_five_draws_thrown_away_in_a_row_and_nothing_else_earns_the_tempo(self):
        tempo = "Here we go..."
        self.assertIn(tempo, flags.earned([match([game(['dx' * 5, 'fe'], winner=0)])], 'account:me'))
        # (someone's guess along the way is not a move of your hand)
        self.assertIn(tempo, flags.earned([match([game(['dxdxgdxdxdx', 'fe'], winner=0)])], 'account:me'))
        for moves in ('dx' * 4, 'dx' * 5 + 'ds', 'fe' + 'dx' * 5, 'dxdxdxdxds' + 'dx'):
            self.assertNotIn(tempo, flags.earned([match([game([moves, 'fe'], winner=0)])], 'account:me'))
        # (and it has to be won)
        self.assertNotIn(tempo, flags.earned([match([game(['dx' * 5, 'fe'], winner=1)])], 'account:me'))

    def test_the_move_flags_need_a_game_against_people(self):
        moves = [game(['fefefe', 'fefefe'])]
        for other in (match(moves, (ME, BOT), solo=True), match(moves, local=True), match(moves, (ME, BOT))):
            self.assertEqual(flags.earned([other], 'account:me'), {})
        self.assertEqual(flags.earned([match(moves)], 'account:nobody'), {})

    def test_777s_in_any_game_earn_lets_go_gambling(self):
        solo = match([game(['', ''], 3, subrule_activations=[['angel_numbers:777'], []])], (ME, BOT), solo=True)
        self.assertEqual(flags.earned([solo], 'account:me'), {"Let's go gambling!": 3})
        self.assertEqual(flags.earned([solo], 'bot:golfbot'), {})
        other = match([game(['', ''], subrule_activations=[['angel_numbers:666'], ['angel_numbers:777']])])
        self.assertEqual(flags.earned([other], 'account:me'), {})

    def test_fifty_solo_games_in_a_row_earn_adult_swim(self):
        solo = lambda start, count: match([{'ended_at': start + i} for i in range(count)], (ME, BOT), solo=True)
        self.assertEqual(flags.earned([solo(0, 50)], 'account:me'), {"Adult swim": 49})
        self.assertEqual(flags.earned([solo(0, 49)], 'account:me'), {})
        # (a game against people in between starts the count again)
        broken = [solo(0, 30), match([{'ended_at': 30.5}]), solo(31, 30)]
        self.assertEqual(flags.earned(broken, 'account:me'), {})
        self.assertEqual(flags.earned(broken + [solo(100, 20)], 'account:me'), {"Adult swim": 119})

    def test_ten_hands_of_black_suited_rows_all_in_black_earn_back_in_black(self):
        black = lambda at: game(['', ''], at, subrule_activations=[['all_in_color:black', 'suited_rows:black'], []])
        solo = lambda hands: match(hands, (ME, BOT), solo=True)
        self.assertEqual(flags.earned([solo([black(i) for i in range(10)])], 'account:me'), {"Black out!": 9})
        nine = flags.standing([solo([black(i) for i in range(9)])], 'account:me')["Black out!"]
        self.assertEqual(nine, (None, 0.9))
        # (both in the same hand: one without the other is not counted)
        apart = [game(['', ''], i, subrule_activations=[[part], []]) for i, part in
                 enumerate(['all_in_color:black', 'suited_rows:black'] * 10)]
        self.assertEqual(flags.standing([solo(apart)], 'account:me')["Black out!"], (None, 0))
        red = [game(['', ''], i, subrule_activations=[['all_in_color:red', 'suited_rows:red'], []]) for i in range(10)]
        self.assertEqual(flags.earned([solo(red)], 'account:me'), {})

    def test_ten_games_ended_with_a_heart_flush_earn_heartthrob(self):
        hearts = lambda at: game(['', ''], at, subrule_activations=[['holdem:flush', 'holdem:flush_hearts'], []])
        people = match([hearts(i) for i in range(10)])
        self.assertEqual(flags.earned([people], 'account:me')["Cupid's porcelain throne"], 9)
        self.assertEqual(flags.standing([match([hearts(i) for i in range(4)])], 'account:me')["Cupid's porcelain throne"], (None, 0.4))
        # (any flush is not enough: it has to be hearts)
        spades = [game(['', ''], i, subrule_activations=[['holdem:flush'], []]) for i in range(10)]
        self.assertNotIn("Cupid's porcelain throne", flags.earned([match(spades)], 'account:me'))

    def test_ten_games_with_the_ripped_five_earn_rip_it_up(self):
        torn = lambda at, mine=True: game(['', ''], at, activations=[['ripped_five'] if mine else [], ['ripped_five']])
        self.assertEqual(flags.earned([match([torn(i) for i in range(3)])], 'account:me')["Tear it up!"], 2)
        self.assertEqual(flags.standing([match([torn(i) for i in range(2)])], 'account:me')["Tear it up!"], (None, 2 / 3))
        # (the opponent's ripped 5 is theirs, not yours)
        self.assertNotIn("Tear it up!", flags.earned([match([torn(i, False) for i in range(10)])], 'account:me'))
        self.assertEqual(flags.unlocked(["Tear it up!"], 'card'), ['ripped-5d'])

    def test_twenty_pvp_games_ended_holding_a_queen_with_no_pair_made_earn_silly_goose(self):
        name = "Silly Goose"
        held = lambda at, parts=('royal_pairs:queen_kept',): game(['', ''], at, subrule_activations=[list(parts), []])
        self.assertEqual(flags.earned([match([held(i) for i in range(20)])], 'account:me')[name], 19)
        self.assertEqual(flags.standing([match([held(i) for i in range(5)])], 'account:me')[name], (None, 5 / 20))
        # (a pair of Queens made in the game: not one; nor a game with no Queen left in the hand)
        paired = [held(i, ('royal_pairs:queen_kept', 'royal_pairs:queens')) for i in range(30)]
        self.assertEqual(flags.standing([match(paired)], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([held(i, ('royal_pairs:queens',)) for i in range(30)])], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([held(i, ()) for i in range(30)])], 'account:me')[name], (None, 0))
        # (the other seat's Queen is theirs; and games against Golfbot do not count)
        theirs = [game(['', ''], i, subrule_activations=[[], ['royal_pairs:queen_kept']]) for i in range(30)]
        self.assertEqual(flags.standing([match(theirs)], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([held(i) for i in range(30)], solo=True)], 'account:me')[name], (None, 0))
        # it unlocks all four of the Queens' goose designs together
        self.assertEqual(flags.unlocked([name], 'card'), ['goose-qc', 'goose-qd', 'goose-qh', 'goose-qs'])
        self.assertEqual(flags.unlocked([name, "Tear it up!"], 'card'), ['goose-qc', 'goose-qd', 'goose-qh', 'goose-qs', 'ripped-5d'])
        self.assertEqual({design for design, flag in flags.FLAG_CARDS.items() if flag == name}, {'goose-qs', 'goose-qc', 'goose-qh', 'goose-qd'})
        self.assertEqual(flags.FLAG_CARDS['ripped-5d'], "Tear it up!")

    def test_thirty_pvp_games_with_a_pair_of_jacks_earn_masked_bandit(self):
        name = "Masked Bandit"
        pair = lambda at, parts=('royal_pairs:jacks',), patch='1.6.0': game(['', ''], at, subrule_activations=[list(parts), []], patch=patch)
        self.assertEqual(flags.FLAGS[name][0], "Activate J-J 30 times in PvP games.")
        # (only games from 1.6.0 on, when it came out, count: not those before, nor any with no patch)
        self.assertEqual(flags.standing([match([pair(i, patch='1.5.4') for i in range(60)])], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([pair(i, patch=None) for i in range(60)])], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([pair(i, patch=None) for i in range(10)], patch='1.6.1')], 'account:me')[name], (None, 10 / 30))
        self.assertEqual(flags.earned([match([pair(i) for i in range(30)])], 'account:me')[name], 29)
        self.assertNotIn(name, flags.earned([match([pair(i) for i in range(29)])], 'account:me'))
        self.assertEqual(flags.standing([match([pair(i) for i in range(10)])], 'account:me')[name], (None, 10 / 30))
        # (a pair of Queens is not one; a game with both pairs counts once, for its Jacks)
        queens = [pair(i, ('royal_pairs:queens', 'royal_pairs:queen_kept')) for i in range(60)]
        self.assertEqual(flags.standing([match(queens)], 'account:me')[name], (None, 0))
        both = [pair(i, ('royal_pairs:jacks', 'royal_pairs:queens')) for i in range(10)]
        self.assertEqual(flags.standing([match(both)], 'account:me')[name], (None, 10 / 30))
        # (the other seat's pair is theirs; and games against Golfbot do not count)
        theirs = [game(['', ''], i, subrule_activations=[[], ['royal_pairs:jacks']]) for i in range(60)]
        self.assertEqual(flags.standing([match(theirs)], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([pair(i) for i in range(60)], solo=True)], 'account:me')[name], (None, 0))
        # it unlocks all four of the Jacks' raccoon designs together
        self.assertEqual(flags.unlocked([name], 'card'), ['raccoon-jc', 'raccoon-jd', 'raccoon-jh', 'raccoon-js'])
        self.assertEqual({design for design, flag in flags.FLAG_CARDS.items() if flag == name},
                         {'raccoon-js', 'raccoon-jc', 'raccoon-jh', 'raccoon-jd'})
        import server
        self.assertTrue(set(flags.FLAG_CARDS) <= server.PUBLIC_DECK_SKINS)

    def test_thirty_pvp_games_ended_with_a_king_on_a_two_earn_a_buck_or_two(self):
        name = "A buck or two"
        stacked = lambda at, patch='1.6.0': game(['', ''], at, subrule_activations=[['hand:king_two'], []], patch=patch)
        self.assertEqual(flags.standing([match([stacked(i, '1.5.4') for i in range(60)])], 'account:me')[name], (None, 0))
        self.assertEqual(flags.FLAGS[name][0], "Stack a King and a 2 in the same column 30 times in PvP games.")
        self.assertEqual(flags.earned([match([stacked(i) for i in range(30)])], 'account:me')[name], 29)
        self.assertNotIn(name, flags.earned([match([stacked(i) for i in range(29)])], 'account:me'))
        self.assertEqual(flags.standing([match([stacked(i) for i in range(10)])], 'account:me')[name], (None, 10 / 30))
        # (the other seat's column is theirs; and games against Golfbot do not count)
        theirs = [game(['', ''], i, subrule_activations=[[], ['hand:king_two']]) for i in range(60)]
        self.assertEqual(flags.standing([match(theirs)], 'account:me')[name], (None, 0))
        self.assertEqual(flags.standing([match([stacked(i) for i in range(60)], solo=True)], 'account:me')[name], (None, 0))
        # it unlocks all four of the Kings' buck designs together
        self.assertEqual(flags.unlocked([name], 'card'), ['buck-kc', 'buck-kd', 'buck-kh', 'buck-ks'])
        import server
        self.assertTrue(set(flags.FLAG_CARDS) <= server.PUBLIC_DECK_SKINS)

    def test_three_games_ended_with_a_fantastic_four_earn_the_flag(self):
        four = lambda at: game(['', ''], at, subrule_activations=[['four_kind:final', 'four_kind:kept'], []])
        name = "1, 2, 3 Fantastic 4s"
        self.assertEqual(flags.FLAGS[name][0], "Finish 3 games with Fantastic 4 active in your final hand.")
        self.assertNotIn("5 Fantastic 4s", flags.FLAGS)
        self.assertEqual(flags.earned([match([four(i) for i in range(5)])], 'account:me')[name], 2)
        self.assertEqual(flags.earned([match([four(i) for i in range(3)])], 'account:me')[name], 2)
        self.assertEqual(flags.standing([match([four(i) for i in range(2)])], 'account:me')[name], (None, 2 / 3))
        # (offered during the game, but not in the hand it ended with: not counted)
        offered = [game(['', ''], i, subrule_activations=[['four_kind:moved'], []]) for i in range(5)]
        self.assertNotIn(name, flags.earned([match(offered)], 'account:me'))

    def test_a_game_finished_between_eleven_and_six_earns_just_one_more_game(self):
        name = "Just one more game"
        at = lambda hours: match([game(['', ''], 8, local_hours=hours)], (ME, BOT), solo=True)
        for hour in (23, 0, 3, 5):
            self.assertEqual(flags.earned([at([hour, None])], 'account:me').get(name), 8)
        # (six o'clock, ten at night, the other seat's hour, or an hour not known: no)
        for hours in ([6, None], [22, None], [12, 2], [None, 2], None):
            self.assertNotIn(name, flags.earned([at(hours)], 'account:me'))

    def test_a_hundred_pvp_games_lost_earn_washed(self):
        lost = lambda at, winner=1: game(['', ''], at, winner=winner)
        self.assertEqual(flags.earned([match([lost(i) for i in range(100)])], 'account:me')["Washed?"], 99)
        self.assertEqual(flags.standing([match([lost(i) for i in range(25)])], 'account:me')["Washed?"], (None, 0.25))
        # (won, drawn, or lost to Golfbot: not counted)
        others = [match([lost(i, 0) for i in range(50)] + [lost(i, None) for i in range(50)]),
                  match([lost(i) for i in range(100)], (ME, BOT), solo=True)]
        self.assertEqual(flags.standing(others, 'account:me')["Washed?"], (None, 0))

    def test_spamming_an_emote_in_a_game_earns_chat_disabled(self):
        name = "Chat disabled for 3s."
        self.assertEqual(flags.earned([match([game(['', ''], 6, emote_spam=[True, False])])], 'account:me'), {name: 6})
        for spam in ([False, True], None):
            self.assertNotIn(name, flags.earned([match([game(['', ''], 6, emote_spam=spam)])], 'account:me'))

    def test_three_ranked_matches_earn_ranked_up(self):
        ranked = lambda end, rated=True: match([game(['', ''], end - 1), game(['', ''], end)], rated=rated)
        self.assertEqual(flags.earned([ranked(10), ranked(20), ranked(30)], 'account:me')["No longer a casual"], 30)
        # (each match once, however many games in it; casual ones not at all)
        self.assertEqual(flags.standing([ranked(10), ranked(20, False), ranked(30, False)], 'account:me')["No longer a casual"], (None, 1 / 3))
        self.assertEqual(flags.standing([match([], rated=True)], 'account:me')["No longer a casual"], (None, 0))

    def test_five_rules_in_play_in_a_final_hand_earn_take_five(self):
        five = {'holdem': 1, 'suited_rows': 2, 'all_in_color': 1, 'king_queen': 1, 'v10': 1}
        hand = lambda counts: match([game(['', ''], 7, modifier_counts=[counts, five])])
        self.assertEqual(flags.earned([hand(five)], 'account:me').get("Take 5!"), 7)
        # (four rules, however many times each, or the opponent's five: no)
        four = {'holdem': 1, 'suited_rows': 3, 'all_in_color': 1, 'king_queen': 2}
        for counts in (four, {}, None):
            self.assertNotIn("Take 5!", flags.earned([hand(counts)], 'account:me'))

    def test_three_wins_with_someone_watching_earn_is_it(self):
        won = lambda at, watching=1, winner=0: game(['', ''], at, winner=winner, spectators=watching)
        self.assertEqual(flags.earned([match([won(i) for i in range(3)])], 'account:me')["Under Pressure"], 2)
        # (a win nobody watched, or a watched loss: not counted)
        others = [won(0, 0), won(1, 2, 1), won(2), won(3, None)]
        self.assertEqual(flags.standing([match(others)], 'account:me')["Under Pressure"], (None, 1 / 3))

    def test_five_minutes_of_play_earn_good_sport(self):
        timed = lambda start, end: {'started_at': start, 'ended_at': end}
        # two minutes, then four: the five come in the second game
        self.assertEqual(flags.earned([match([timed(0, 120), timed(200, 440)], (ME, BOT), solo=True)], 'account:me')["Good Sport"], 440)
        self.assertEqual(flags.standing([match([timed(0, 150)])], 'account:me')["Good Sport"], (None, 0.5))
        # (a game left open for hours counts for half an hour at most; pass & play not at all)
        self.assertEqual(flags.standing([match([timed(0, 99999)], local=True)], 'account:me')["Good Sport"], (None, 0))

    def test_fifty_hours_of_play_earn_the_ace_of_clubs(self):
        name = "Ace of Clubs"
        self.assertEqual(flags.FLAGS[name][0], "Play 50 hours of Golf.")
        self.assertEqual(flags.FLAGS[name][3], ('card', 'club-ac'))
        self.assertEqual(flags.FLAG_CARDS['club-ac'], name)
        # games of 20 minutes: 150 of them are 50 hours, against people and Golfbot alike
        games = [{'started_at': i * 3600, 'ended_at': i * 3600 + 1200} for i in range(150)]
        self.assertEqual(flags.standing([match(games[:75]), match(games[75:], (ME, BOT), solo=True)], 'account:me')[name],
                         (149 * 3600 + 1200, 1))
        self.assertEqual(flags.standing([match(games[:75])], 'account:me')[name], (None, 0.5))
        # (a game left open for hours counts for half an hour at most, as Most hours played counts it)
        self.assertEqual(flags.standing([match([{'started_at': 0, 'ended_at': 99999}])], 'account:me')[name], (None, 0.01))
        self.assertEqual(flags.unlocked([name], 'card'), ['club-ac'])

    def test_running_out_of_time_or_keeping_golfbot_waiting_earns_give_me_a_min(self):
        brb = "Give me a min"
        self.assertEqual(flags.FLAGS[brb][3], ('emote', 'brb'))
        self.assertEqual(flags.FLAG_EMOTES['brb'], brb)
        waited = match([game(['', ''], 4, long_waits=[True, False])])
        self.assertEqual(flags.earned([waited], 'account:me'), {brb: 4})
        self.assertEqual(flags.earned([waited], 'account:them'), {})
        # (against Golfbot too; not in pass & play, nor in a game saved before waits were noted)
        self.assertIn(brb, flags.earned([match([game(['', ''], long_waits=[True, False])], (ME, BOT), solo=True)], 'account:me'))
        self.assertEqual(flags.earned([match([game(['', ''], long_waits=[True, True])], local=True)], 'account:me'), {})
        self.assertEqual(flags.earned([match([game(['', ''])])], 'account:me'), {})

    def test_fifty_royal_pairs_earn_good_swap(self):
        swap = "Good swap"
        jacks = lambda at: game(['', ''], at, subrule_activations=[['royal_pairs:jacks'], []])
        both = lambda at: game(['', ''], at, subrule_activations=[['royal_pairs:jacks', 'royal_pairs:queens'], ['royal_pairs:queens']])
        # (a solo game counts as well as one against people; JJ and QQ in one game count twice)
        solo = match([jacks(i) for i in range(50)], (ME, BOT), solo=True)
        self.assertEqual(flags.earned([solo], 'account:me')[swap], 49)
        self.assertEqual(flags.standing([match([both(i) for i in range(25)])], 'account:me')[swap], (24, 1))
        self.assertEqual(flags.standing([match([both(i) for i in range(10)])], 'account:me')[swap], (None, 0.4))
        self.assertEqual(flags.standing([match([both(i) for i in range(10)])], 'account:them')[swap], (None, 0.2))
        # (pass & play is nobody's)
        self.assertEqual(flags.earned([match([both(i) for i in range(30)], local=True)], 'account:me'), {})

    def test_a_ranked_series_without_an_emote_earns_im_locked(self):
        locked = "I'm locked"
        quiet = lambda emotes, **extra: match([game(['', ''], i, scores=[10, 20], emotes=emotes, patch='1.5.1') for i in range(1, 6)],
                                              rated=True, winner=0, patch='1.5.1', **extra)
        self.assertEqual(flags.earned([quiet(None)], 'account:me'), {locked: 5})
        self.assertEqual(flags.earned([quiet([0, 3])], 'account:me'), {locked: 5})
        self.assertEqual(flags.earned([quiet([0, 3])], 'account:them'), {})
        self.assertEqual(flags.earned([quiet([1, 0])], 'account:me'), {})
        # a casual series, or one that was not finished (given up), is not a full Ranked series
        casual = match([game(['', ''], i, scores=[10, 20], patch='1.5.1') for i in range(1, 6)], winner=0, patch='1.5.1')
        self.assertEqual(flags.earned([casual], 'account:me'), {})
        rounds = [game(['', ''], i, scores=[10, 20], patch='1.5.1') for i in range(1, 3)]
        rounds[-1].update(series_winner=0, series_forfeit=1)
        self.assertEqual(flags.earned([match(rounds, rated=True, winner=None, patch='1.5.1')], 'account:me'), {})
        # (a series from before emotes were saved with each game cannot say)
        self.assertEqual(flags.earned([quiet(None, old=True) | {'patch': '1.3.0', 'rounds': [game(['', ''], 1, scores=[10, 20], patch='1.3.0')]}], 'account:me'), {})

    def test_ten_series_won_from_behind_earn_do_you_know(self):
        know = "Do you know?"
        # a 3-game series: 12 points down after two games, then a 20-point swing in the last
        comeback = lambda at: match([game(['', ''], at, scores=[20, 10]), game(['', ''], at + 0.1, scores=[12, 10]),
                                     game(['', ''], at + 0.2, scores=[5, 25])], winner=0)
        self.assertEqual(flags.earned([comeback(i) for i in range(10)], 'account:me'), {know: 9.2})
        self.assertEqual(flags.standing([comeback(i) for i in range(4)], 'account:me')[know], (None, 0.4))
        self.assertEqual(flags.earned([comeback(i) for i in range(10)], 'account:them'), {})
        # ahead (fewer points) going into the last game: not from behind. Level is not behind either.
        ahead = match([game(['', ''], 1, scores=[8, 10]), game(['', ''], 2, scores=[5, 25])], winner=0)
        level = match([game(['', ''], 1, scores=[10, 10]), game(['', ''], 2, scores=[5, 25])], winner=0)
        self.assertEqual(flags.standing([ahead] * 10 + [level] * 10, 'account:me')[know], (None, 0))
        # one game is no series, nor is a series lost, and Golfbot's series are not PvP
        one = match([game(['', ''], 1, scores=[5, 25])], winner=0)
        lost = match([game(['', ''], 1, scores=[20, 10]), game(['', ''], 2, scores=[15, 10])], winner=1)
        solo = match([game(['', ''], 1, scores=[20, 10]), game(['', ''], 2, scores=[5, 25])], (ME, BOT), solo=True, winner=0)
        self.assertEqual(flags.standing([one, lost, solo] * 10, 'account:me')[know], (None, 0))
        # (a Ranked series says who won it on its last game)
        rounds = [game(['', ''], 1, scores=[20, 10]), game(['', ''], 2, scores=[5, 25], series_winner=0)]
        self.assertEqual(flags.standing([match(rounds, rated=True, winner=None)], 'account:me')[know], (None, 0.1))

    def test_ten_pvp_losses_from_behind_unlock_the_emote(self):
        name = "I should've known"
        rounds = [game(['', ''], 1, scores=[20, 10]), game(['', ''], 2, scores=[4, 10])]
        lost = match(rounds, winner=1)
        self.assertEqual(flags.standing([lost] * 9, 'account:me')[name], (None, 0.9))
        self.assertEqual(flags.earned([lost] * 10, 'account:me')[name], 2)
        self.assertEqual(flags.unlocked_emotes([name]), ['shouldveknown'])
        self.assertNotIn(name, flags.earned([lost] * 10, 'account:them'))
        exclusions = [
            match(rounds[-1:], winner=1),
            match([rounds[0] | {'scores': [10, 10]}, rounds[1]], winner=1),
            match([rounds[0], rounds[1] | {'series_forfeit': 0}], winner=1),
            match(rounds, winner=None),
            match(rounds, (ME, BOT), solo=True, winner=1),
        ]
        self.assertEqual(flags.standing(exclusions, 'account:me')[name], (None, 0))

    def test_tournament_flag_counts_the_first_game_played(self):
        name = "On the bracket"
        rounds = [game(['', ''], 3), game(['', ''], 7)]
        self.assertNotIn(name, flags.earned([match(rounds)], 'account:me'))
        cup = match(rounds, tournament={'id': 'cup'})
        self.assertEqual(flags.earned([cup], 'account:me')[name], 3)
        self.assertEqual(flags.unlocked_emotes([name]), [])

    def test_how_many_of_the_players_have_each_flag(self):
        cue = game(['fefefefe', 'dxdx'], 7, winner=0)
        results = [match([cue]),  # me (earns Wait for my cue...) against them
                   match([game(['', ''], 9, long_waits=[True, True])], (THEM, {'id': 'browser:abc', 'kind': 'guest'})),
                   match([game(['', ''], 9, long_waits=[True, False])], (ME, BOT), solo=True),
                   match([game(['', ''], long_waits=[True, True])], ({'id': 'account:pass', 'kind': 'account'}, THEM), local=True),
                   match([], ({'id': 'account:none', 'kind': 'account'}, THEM))]
        share, players = flags.completion(results)
        # (three players: Golfbot is not one, nor someone with only pass & play or no finished game)
        self.assertEqual(players, 3)
        self.assertEqual(share["Wait for my cue..."], 1 / 3)
        self.assertEqual(share["Give me a min"], 1)
        self.assertEqual(share["Adult swim"], 0)
        self.assertEqual(set(share), set(flags.FLAGS))
        self.assertEqual(flags.completion([]), ({name: 0 for name in flags.FLAGS}, 0))

    def test_how_far_along_each_flag_is(self):
        standing = flags.standing([match([game(['dxdxdxfe', 'fe'], 1, winner=0), game(['dxdxdx', 'fe'], 2, winner=0)])], 'account:me')
        self.assertEqual(standing["Here we go..."], (None, 0.6))  # three in a row (the game with a flip is not counted)
        self.assertEqual(standing["Wait for my cue..."], (None, 0))
        self.assertEqual(standing["Adult swim"], (None, 0))
        solo = match([{'ended_at': i} for i in range(20)], (ME, BOT), solo=True)
        self.assertEqual(flags.standing([solo], 'account:me')["Adult swim"], (None, 0.4))
        self.assertEqual(flags.standing([match([game(['fefe', ''], 4, winner=0)])], 'account:me')["Wait for my cue..."], (4, 1))
        self.assertEqual(set(flags.standing([], None)), set(flags.FLAGS))

    def test_what_each_flag_unlocks(self):
        names = list(flags.FLAGS)
        self.assertEqual(flags.unlocked_emotes(names), ['brb', 'crocscreech', 'crystalball', 'doyouknow', 'dragging', 'gg',
                                                        'giveheart', 'goat', 'goodswap', 'gtg', 'isit', 'locked', 'pencil',
                                                        'pogcat', 'poop', 'popcorn', 'ranked', 'rushing', 'save',
                                                        'shouldveknown', 'study', 'tv'])
        self.assertEqual(flags.unlocked(names, 'theme'), ['focus', 'night', 'poker', 'pool'])
        self.assertEqual(flags.FLAG_THEMES, {'poker': "Let's go gambling!", 'pool': 'Adult swim', 'focus': 'Black out!',
                                             'night': 'Just one more game'})


class FinalHandTests(unittest.TestCase):
    def test_a_heart_flush_in_the_final_hand_is_recorded_at_the_end_only(self):
        from game import Card, Rules, Slot
        import scoring
        hand = lambda suits: [Slot(Card(rank, suit), True) for rank, suit in zip((2, 4, 6, 8, 10, 12), suits)]
        holdem = Rules(holdem=True)
        self.assertEqual(scoring.final_hand_keys(hand("HHHHHS"), holdem), {'holdem:flush_hearts'})
        self.assertEqual(scoring.final_hand_keys(hand("HHHHSS"), holdem), set())
        self.assertEqual(scoring.final_hand_keys(hand("SSSSSS"), holdem), set())
        self.assertEqual(scoring.final_hand_keys(hand("HHHHHH"), Rules()), set())
        quads = [Slot(Card(rank, suit), True) for rank, suit in zip((7, 7, 7, 7, 2, 3), "SHDCSH")]
        self.assertEqual(scoring.final_hand_keys(quads, Rules(four_kind=True)), {'four_kind:final'})
        self.assertEqual(scoring.final_hand_keys(quads, Rules()), set())
        # a King and a 2 in one column (top and bottom), whatever the rules; not side by side
        column = lambda ranks: [Slot(Card(rank, "S"), True) for rank in ranks]
        self.assertEqual(scoring.final_hand_keys(column((4, 13, 6, 8, 2, 10)), Rules()), {'hand:king_two'})
        self.assertEqual(scoring.final_hand_keys(column((2, 5, 6, 13, 9, 10)), Rules()), {'hand:king_two'})
        self.assertEqual(scoring.final_hand_keys(column((13, 2, 6, 8, 9, 10)), Rules()), set())
        # a Queen in the final hand with J-J / Q-Q on (Silly Goose counts those with no pair made)
        royal = Rules(royal_pairs=True)
        self.assertEqual(scoring.final_hand_keys(hand("SSSSSS"), royal), {'royal_pairs:queen_kept'})
        self.assertEqual(scoring.final_hand_keys(hand("SSSSSS"), Rules()), set())
        self.assertEqual(scoring.final_hand_keys(quads, royal), set())


class RecordPushTests(unittest.TestCase):
    def test_a_record_changing_hands_tells_both_players_by_push(self):
        import asyncio
        from unittest import mock
        import server
        app = server.create_app(Store())
        held = {'lowest': {'id': 'account:b', 'label': 'Bea'}, 'comeback': {'id': 'account:a', 'label': 'Al'},
                'most_modifier': {'name': 'Hold em'}}
        with mock.patch.object(server, 'build_records', side_effect=lambda *args: held):
            # (the first look only takes the holders in)
            self.assertEqual(asyncio.run(app.state.check_records()), [])
            held = {**held, 'lowest': {'id': 'account:a', 'label': 'Al'}}
            told = asyncio.run(app.state.check_records())
        self.assertEqual(told, [('account:a', True, 'Lowest score'), ('account:b', False, 'Lowest score')])


class ShutdownTests(unittest.TestCase):
    def test_closing_the_history_waits_for_a_query_still_running(self):
        import threading
        import time as clock
        from match_history import MatchHistory
        history = MatchHistory()
        done = []

        def slow_query():
            with history.lock:
                clock.sleep(0.2)  # (a query running in a worker thread)
                done.append(history.connection.execute('SELECT 1').fetchone())

        worker = threading.Thread(target=slow_query)
        worker.start()
        clock.sleep(0.05)
        history.close()  # (must wait for it, not close the connection out from under it)
        worker.join()
        self.assertEqual(done, [(1,)])


class NameTests(unittest.TestCase):
    def test_display_names_take_emoji_and_stop_at_twelve_characters(self):
        import server
        self.assertEqual(server.clean_display_name("  Golfer 🏌️‍♀️  "), "Golfer 🏌️‍♀️")
        self.assertEqual(len(server.name_characters("👍🏽🇺🇸👨‍👩‍👧")), 3)
        self.assertEqual(server.clean_display_name("abcdefghijklmnop"), "abcdefghijkl")
        self.assertEqual(server.name_characters(server.clean_display_name("🎉" * 20)), ["🎉"] * 12)

    def test_unique_names_are_letters_numbers_and_underscores_up_to_twelve(self):
        import accounts
        for good in ("abc", "golf_fan_123"):
            self.assertTrue(accounts.UNIQUE_NAME.fullmatch(good))
        for bad in ("ab", "golf_fan_1234", "golf🏌️", "golfé"):
            self.assertIsNone(accounts.UNIQUE_NAME.fullmatch(bad))


class ClockTests(unittest.TestCase):
    def test_the_hour_a_game_ends_is_where_each_player_is(self):
        import server
        self.addCleanup(server.PLAYER_ZONES.clear)
        client = TestClient(create_app(Store()))
        self.addCleanup(client.close)
        client.get('/api/session')
        self.assertEqual(client.post('/api/clock', json={'zone': 'Not/AZone'}).status_code, 422)
        self.assertEqual(client.post('/api/clock', json={'zone': 'America/New_York'}).status_code, 200)
        [(player, zone)] = server.PLAYER_ZONES.items()
        self.assertEqual(zone, 'America/New_York')
        # (half past three in the morning there: 08:30 UTC in January)
        self.assertEqual(server.local_hour(player, 1736497800), 3)
        self.assertIsNone(server.local_hour('account:nobody', 1736497800))


class FlagServerTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.context = ExitStack()
        self.addCleanup(self.context.close)
        self.host = self.context.enter_context(TestClient(self.app))
        self.guest = TestClient(self.app)
        self.addCleanup(self.guest.close)
        for client in (self.host, self.guest):
            client.get('/api/session')
        response = self.host.post('/api/lobbies', json={'username': 'Alex', 'name': 'Test table'})
        self.id = response.json()['id']
        self.room = self.store.rooms[self.id]
        self.assertEqual(self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'}).status_code, 200)
        self.clients = (self.host, self.guest)
        for client in self.clients:
            for index in (0, 1):
                self.move(client, 'flip', index=index)

    def move(self, client, action, **extra):
        response = client.post(f'/api/lobbies/{self.id}/action', json={'action': action, 'version': self.room.version, **extra})
        self.assertEqual(response.status_code, 200, response.text)

    def test_each_seats_moves_are_logged_for_the_flags_and_saved_with_the_game(self):
        # (the opening reveal is not counted)
        self.assertEqual(self.room.move_log, [[], []])
        seat = self.room.game.current
        client = self.clients[seat]
        hidden = next(i for i, slot in enumerate(self.room.game.players[seat]) if not slot.visible)
        self.move(client, 'flip', index=hidden)
        self.move(client, 'end_turn')
        self.assertEqual(self.room.move_log[seat], ['f', 'e'])
        other = 1 - seat
        self.move(self.clients[other], 'draw')
        self.move(self.clients[other], 'discard')
        self.assertEqual(self.room.move_log[other], ['d', 'x'])

    def test_running_out_of_time_against_another_player_is_saved_with_the_game(self):
        from server import enforce_clock

        class Socket:
            async def send_json(self, state):
                pass
        self.assertEqual(self.room.long_waits, [False, False])
        seat = self.room.game.current
        client, other = self.clients[seat], self.clients[1 - seat]
        # (the last move, and the deal, that many seconds further back)
        def earlier(seconds):
            self.room.moved_at -= seconds
            self.room.round_started_at -= seconds
        # Where moves are on the clock, a long wait is not what counts: with nobody else at the
        # table no clock runs, and a move made after any wait is only a move
        earlier(flags.IDLE_SECONDS + 5)
        self.move(client, 'draw')
        self.assertEqual(self.room.long_waits, [False, False])
        # with the other player there the clock runs; in time, nothing
        self.room.clients = {token: {Socket()} for token in self.room.seats}
        deadline = self.room.clock()["deadline"]
        self.assertFalse(enforce_clock(self.room, now=deadline - 1))
        self.assertEqual(self.room.long_waits, [False, False])
        # out of time: the move is made for them, and it is noted for whoever ran out
        self.assertTrue(enforce_clock(self.room, now=deadline + 0.01))
        self.assertEqual(self.room.long_waits, [seat == 0, seat == 1])
        # (the other player, moving in time after that, is not marked)
        self.move(other, 'draw')
        self.assertEqual(self.room.long_waits, [seat == 0, seat == 1])
        # it is saved with the game, and a new deal starts with nobody marked
        self.room.game.phase = 'over'
        self.room.record_result()
        self.assertEqual(self.room.history[-1]['long_waits'], [seat == 0, seat == 1])
        self.room.start_round()
        self.assertEqual(self.room.long_waits, [False, False])
        # opening flips left to the clock count as well, for each player who left them
        self.move(self.host, 'flip', index=0)
        self.move(self.host, 'flip', index=1)
        self.assertTrue(enforce_clock(self.room, now=self.room.clock()["deadline"] + 0.01))
        self.assertEqual(self.room.long_waits, [False, True])
        self.room.long_waits = [False, False]
        # and with that game saved the flag is theirs, and its emote with it (not the other player's)
        path = f'/api/lobbies/{self.id}/emote'
        self.assertEqual(client.get('/api/flags').json()['earned'], ["Give me a min"])
        self.assertEqual(client.post(path, json={'emote': 'brb'}).status_code, 200)
        self.assertEqual(other.post(path, json={'emote': 'brb'}).status_code, 403)

    def test_ninety_seconds_without_a_move_against_golfbot_is_saved_with_the_game(self):
        self.assertEqual(flags.IDLE_SECONDS, 90)
        solo = TestClient(self.app)
        self.addCleanup(solo.close)
        solo.get('/api/session')
        state = solo.post('/api/solo', json={}).json()
        room = self.store.rooms[state['id']]
        self.assertFalse(room.timed)
        move = lambda action, **extra: self.assertEqual(solo.post(
            f"/api/lobbies/{room.id}/action", json={'action': action, 'version': room.version, **extra}).status_code, 200)
        for index in (0, 1):
            move('flip', index=index)
        if room.game.current != 0:
            room.game.current, room.game.phase = 0, "choose"
        def earlier(seconds):
            room.moved_at -= seconds
            room.round_started_at -= seconds
        # a move made in good time is nothing
        earlier(flags.IDLE_SECONDS - 5)
        move('draw')
        self.assertEqual(room.long_waits, [False, False])
        # Golfbot then waits 90 seconds for the next one: noted for the player
        earlier(flags.IDLE_SECONDS)
        move('discard')
        self.assertEqual(room.long_waits, [True, False])
        # (a game picked up with no move or deal timed yet does not count its first move)
        room.long_waits = [False, False]
        room.game.current, room.game.phase = 0, "choose"
        room.moved_at, room.round_started_at = 0, None
        move('draw')
        self.assertEqual(room.long_waits, [False, False])

    def test_the_same_emote_three_times_in_two_seconds_while_playing_is_saved_as_spam(self):
        from unittest import mock
        import server
        path = f'/api/lobbies/{self.id}/emote'
        seat = 0  # (the host)
        now = [100.0]

        def send(emote, at):
            now[0] = at
            self.assertEqual(self.host.post(path, json={'emote': emote}).status_code, 200)

        with mock.patch.object(server.time, 'time', lambda: now[0]):
            for emote, at in (('wow', 100.0), ('oops', 100.5), ('wow', 101.0)):  # (not three of one)
                send(emote, at)
            self.assertFalse(self.room.emote_spam[seat])
            for at in (200.0, 201.0, 203.0):  # (three of one, but over three seconds)
                send('luck', at)
            self.assertFalse(self.room.emote_spam[seat])
            for at in (300.0, 300.6, 301.2):
                send('luck', at)
            self.assertTrue(self.room.emote_spam[seat])
            # (on the results screen it does not count)
            self.room.emote_spam[seat] = False
            self.room.status = 'round_over'
            for at in (400.0, 400.1, 400.2):
                send('luck', at)
            self.assertFalse(self.room.emote_spam[seat])

    def test_a_flags_emote_is_sent_only_once_it_is_earned(self):
        path = f'/api/lobbies/{self.id}/emote'
        mine = self.host.get('/api/flags').json()
        self.assertRegex(mine.pop('puzzle_card'), r'^puzzle-')  # (which card is theirs, earned or not)
        self.assertEqual(mine, {'earned': [], 'emotes': [], 'themes': [], 'cards': [],
                                                              'progress': {name: 0 for name in flags.FLAGS},
                                                              'share': {name: 0 for name in flags.FLAGS}, 'unclaimed': []})
        self.assertEqual(self.host.post(path, json={'emote': 'rushing'}).status_code, 403)
        self.assertEqual(self.host.post(path, json={'emote': 'luck'}).status_code, 200)
        # a finished game of nothing but flips, saved
        self.room.history = [game(['fefefefe', 'dxdxdx'], 5, scores=[10, 20], winner=0)]
        self.store.history.save(self.room)
        mine = self.host.get('/api/flags').json()
        self.assertEqual(mine['earned'], ["Wait for my cue..."])
        self.assertEqual(mine['emotes'], ['rushing'])
        self.assertEqual(mine['progress']["Wait for my cue..."], 100)
        self.assertEqual(mine['progress']["Here we go..."], 0)
        # (one of the two players has it: half of them)
        self.assertEqual(mine['share']["Wait for my cue..."], 50.0)
        self.assertEqual(mine['share']["Here we go..."], 0)
        self.assertEqual(self.host.post(path, json={'emote': 'rushing'}).status_code, 200)
        self.assertEqual(self.guest.post(path, json={'emote': 'rushing'}).status_code, 403)
        profile = self.guest.get('/api/profile', params={'player': self.room.participants[0]['id']}).json()
        self.assertEqual(profile['flags'], ["Wait for my cue..."])
        # the flag waits to be claimed (its popup seen), on every device, until it is; the
        # reward was there all along. A flag not earned cannot be claimed.
        self.assertEqual(mine['unclaimed'], ["Wait for my cue..."])
        self.assertEqual(self.guest.get('/api/flags').json()['unclaimed'], [])
        claimed = self.host.post('/api/flags/claim', json={'flags': ["Wait for my cue...", "Washed?"]}).json()
        self.assertEqual(claimed, {'claimed': ["Wait for my cue..."], 'unclaimed': []})
        self.assertEqual(self.host.get('/api/flags').json()['unclaimed'], [])
        self.assertEqual(self.host.post(path, json={'emote': 'rushing'}).status_code, 200)

    def test_flags_earned_before_claims_were_kept_are_taken_as_claimed(self):
        # a flag earned, saved on a server from before claims
        self.room.history = [game(['fefefefe', 'dxdxdx'], 5, scores=[10, 20], winner=0)]
        self.store.history.save(self.room)
        with self.store.history.lock, self.store.history.connection:
            self.store.history.connection.execute('DROP TABLE flag_claims')
        # the next server start makes the table, claiming everything earned so far
        store = Store.__new__(Store)
        store.history = self.store.history
        claims = FlagClaims(store.history)
        self.assertTrue(claims.fresh)
        claims.claim_many(flags.everyone_earned(store.history.stats_results()))
        self.assertEqual(claims.claimed(self.room.participants[0]['id']), {"Wait for my cue..."})
        self.assertEqual(claims.claimed(self.room.participants[1]['id']), set())
        self.assertFalse(FlagClaims(store.history).fresh)

    def test_study_emote_unlocks_at_rule_puzzle_level_ten(self):
        player = self.room.participants[0]['id']
        path = f'/api/lobbies/{self.id}/emote'
        name = flags.RULE_PUZZLE_STUDY
        for at in range(29):
            self.store.rule_puzzles.record(player, 'royal_pairs', True, True, 0, now=at)
        for at in (29, 30):
            self.store.rule_puzzles.record(player, 'royal_pairs', False, True, 1, now=at)
        self.assertEqual(self.host.get('/api/flags').json()['progress'][name], 98)
        self.store.rule_puzzles.record(player, 'royal_pairs', False, False, 1, now=31)
        self.assertEqual(self.host.get('/api/flags').json()['progress'][name], 98)
        self.assertEqual(self.host.post(path, json={'emote': 'study'}).status_code, 403)
        self.store.rule_puzzles.record(player, 'royal_pairs', False, True, 1, now=32)
        result = self.host.get('/api/flags').json()
        self.assertEqual(result['progress'][name], 100)
        self.assertIn(name, result['unclaimed'])
        self.assertIn('study', result['emotes'])
        self.assertEqual(self.host.post(path, json={'emote': 'study'}).status_code, 200)
        self.assertNotIn('study', self.guest.get('/api/flags').json()['emotes'])
        self.store.rule_puzzles.record(player, 'royal_pairs', True, True, 0, now=33)
        self.assertEqual(self.store.rule_puzzles.level_standing(10)[player], (32, 1))


if __name__ == '__main__':
    unittest.main()


class UnderParTests(unittest.TestCase):
    def series(self, scores, **extra):
        rounds = [game(['', ''], n + 1, scores=list(points), winner=0) for n, points in enumerate(scores)]
        return match(rounds, rated=True, status='finished', winner=0, **extra)

    def test_a_ranked_series_finished_below_zero_earns_under_par(self):
        self.assertEqual(flags.earned([self.series([(-4, 9), (2, 7)])], 'account:me').get("Under par"), 2)
        self.assertNotIn("Under par", flags.earned([self.series([(-4, 9), (2, 7)])], 'account:them'))
        # a total of zero or more, a casual series, one not played to its end, one given up: none of them
        self.assertNotIn("Under par", flags.earned([self.series([(-4, 9), (4, 7)])], 'account:me'))
        self.assertNotIn("Under par", flags.earned([{**self.series([(-4, 9)]), 'rated': False}], 'account:me'))
        self.assertNotIn("Under par", flags.earned([{**self.series([(-4, 9)]), 'status': 'abandoned'}], 'account:me'))
        forfeited = self.series([(-4, 9)])
        forfeited['rounds'][-1]['forfeit'] = 1
        self.assertNotIn("Under par", flags.earned([forfeited], 'account:me'))
        self.assertEqual(flags.FLAGS["Under par"][3], ('emote', 'goat'))
        self.assertEqual(flags.FLAG_EMOTES['goat'], "Under par")


class WatchingAndPuzzleFlagTests(unittest.TestCase):
    """The flags earned by what is not a saved game of your own: games watched, puzzles solved."""

    def test_early_bird_is_a_game_finished_from_5am_until_8am(self):
        game = lambda hour: {'participants': [{'id': 'p1'}, {'id': 'p2'}],
                             'rounds': [{'ended_at': 10, 'winner': 0, 'scores': [1, 2], 'local_hours': [hour, None]}]}
        for hour, earned in ((4, False), (5, True), (7, True), (8, False), (None, False)):
            with self.subTest(hour=hour):
                self.assertEqual(flags.standing([game(hour)], 'p1')['Early bird'][0] is not None, earned)
        self.assertIsNone(flags.standing([game(6)], 'p2')['Early bird'][0])
        self.assertEqual(flags.FLAGS['Early bird'][3], ('flag', None))

    def test_front_row_seat_counts_each_game_watched_once(self):
        from match_history import MatchHistory
        history = MatchHistory()
        for game in range(24):
            history.save_spectated({'fan'}, 'match', game, 100 + game)
        history.save_spectated({'fan'}, 'match', 0, 999)  # (the same game again: not counted twice)
        times = history.spectated('fan')['fan']
        self.assertEqual(flags.counted_standing(times, flags.GAMES_WATCHED), (None, 24 / 25))
        before = history.spectate_saves
        history.save_spectated({'fan', 'other'}, 'next', 1, 500)
        self.assertEqual(history.spectate_saves, before + 1)
        self.assertEqual(flags.counted_standing(history.spectated('fan')['fan'], flags.GAMES_WATCHED), (500, 1))
        self.assertEqual(set(history.spectated()), {'fan', 'other'})
        standing = flags.standing([], 'fan', {flags.FRONT_ROW: (500, 1)})
        self.assertEqual(standing[flags.FRONT_ROW], (500, 1))
        self.assertEqual(flags.FLAGS[flags.FRONT_ROW][3], ('emote', 'popcorn'))
        self.assertEqual(flags.FLAGS[flags.BINGE_WATCHER][3], ('emote', 'tv'))

    def test_called_it_is_ten_best_moves_in_a_row(self):
        import rule_puzzles
        from match_history import MatchHistory
        results = rule_puzzles.PuzzleResults(MatchHistory())
        for at in range(9):
            results.record('solver', 'rule', True, True, 0, now=at)
        results.record('solver', 'rule', False, True, 1, now=9)  # (a top-three move is not the best one)
        self.assertEqual(results.best_runs(10, 'solver'), {'solver': (None, 0.9)})
        for at in range(10, 21):
            results.record('solver', 'rule', True, True, 0, now=at)
        results.record('other', 'rule', True, True, 0, now=5)
        self.assertEqual(results.best_runs(10), {'solver': (19, 1), 'other': (None, 0.1)})
        self.assertEqual(flags.FLAGS[flags.CALLED_IT][3], ('emote', 'crystalball'))

    def test_daily_grind_is_seven_days_of_the_daily_puzzle_in_a_row(self):
        from datetime import date, timedelta
        import puzzle
        from match_history import MatchHistory
        scores = puzzle.PuzzleScores(MatchHistory())
        first = date(2026, 12, 1)
        for day in (0, 1, 2, 4, 5, 6, 7, 8, 9, 10):  # (the 4th of December missed)
            scores.attempt(first + timedelta(days=day), 'solver', 'Ann', None)
            scores.finish(first + timedelta(days=day), 'solver', 'Ann', None, 3, now=1000 + day)
        scores.attempt(first, 'starter', 'Bob', None)  # (started, never finished: no day of a streak)
        self.assertEqual(scores.saves, 10)
        scores.finish(first, 'solver', 'Ann', None, -2, now=5000)  # (a better score the same day: no new day)
        self.assertEqual(scores.saves, 10)
        found = scores.streaks(7)
        self.assertEqual(found, {'solver': {'count': 7, 'at': 1010, 'label': 'Ann', 'reached': 1010}})
        self.assertEqual(scores.streaks(8, 'solver')['solver']['reached'], None)
        self.assertEqual(flags.FLAGS[flags.DAILY_GRIND][3], ('emote', 'pencil'))

    def test_puzzle_master_is_first_or_tied_first_on_three_daily_puzzles(self):
        from datetime import date, timedelta
        import puzzle
        from match_history import MatchHistory
        scores = puzzle.PuzzleScores(MatchHistory())
        first = date(2026, 12, 1)
        finish = lambda day, who, margin: scores.finish(first + timedelta(days=day), who, who.title(), None, margin, now=day)
        finish(0, 'ann', -5); finish(0, 'bo', -3)   # Ann first
        finish(1, 'ann', -2); finish(1, 'bo', -2)   # tied first: both
        finish(2, 'ann', 1); finish(2, 'bo', -4)    # Bo first
        finish(3, 'ann', -6)                        # Ann alone: first
        finish(4, 'ann', -9)                        # today's: not over, so not counted
        today = first + timedelta(days=4)
        days = scores.top_days(today)
        self.assertEqual(days['ann'], [first, first + timedelta(days=1), first + timedelta(days=3)])
        self.assertEqual(days['bo'], [first + timedelta(days=1), first + timedelta(days=2)])
        self.assertEqual(scores.top_days(today, 'bo'), {'bo': days['bo']})
        # a better margin the same day takes first place from whoever had it
        finish(2, 'ann', -7)
        self.assertNotIn(first + timedelta(days=2), scores.top_days(today)['bo'])
        name = flags.PUZZLE_MASTER
        self.assertEqual(flags.FLAGS[name][0], "Get or tie for first place on the Daily Puzzle on 3 different days.")
        self.assertEqual(flags.FLAGS[name][3], ('card', 'puzzle'))

    def test_the_puzzle_card_is_one_card_of_each_players_own(self):
        cards = flags.PUZZLE_CARDS
        self.assertEqual(len(cards), 39)  # (A to 10 of each suit, but the 5 of diamonds)
        self.assertNotIn('5D', cards)
        self.assertFalse([card for card in cards if card[:-1] in ('J', 'Q', 'K')])
        # the same card for a player always; different players spread over them all
        self.assertEqual(flags.puzzle_design('account:ann'), flags.puzzle_design('account:ann'))
        picked = {flags.puzzle_design(f'account:{n}') for n in range(400)}
        self.assertEqual(picked, set(flags.CARD_SETS['puzzle']))
        # earned, it unlocks that one card alone
        self.assertEqual(flags.unlocked([flags.PUZZLE_MASTER], 'card', 'account:ann'), [flags.puzzle_design('account:ann')])
        self.assertEqual(flags.FLAG_CARDS[flags.puzzle_design('account:ann')], flags.PUZZLE_MASTER)

    def test_the_longest_daily_puzzle_streak_is_a_record(self):
        from records import build_records, personal_records
        streaks = [{'id': 'a', 'label': 'Ann', 'count': 7, 'at': 10}, {'id': 'b', 'label': 'Bob', 'count': 7, 'at': 20},
                   {'id': 'c', 'label': 'Cy', 'count': 2, 'at': 5}]
        self.assertEqual(build_records([], extras={'daily_streak': streaks})['daily_streak'], streaks[0])
        self.assertEqual(personal_records([], [], 'c', {'daily_streak': streaks})['daily_streak'], streaks[2])
        self.assertIsNone(personal_records([], [], 'z', {'daily_streak': streaks})['daily_streak'])
