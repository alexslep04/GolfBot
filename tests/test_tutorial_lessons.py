"""The Tutorial's house-rule lessons: offered once its game is over, one rule each, at a
table dealt so that one move (the one the page lets you make) brings the rule into play."""
import time
import unittest

from fastapi.testclient import TestClient

from bot import play_action
from game import RULE_OPTIONS
from match_settings import HOUSE_KEYS
from server import RULE_LESSONS, Store, TUTORIAL_LESSONS, create_app, tutorial_lesson_deal


def all_cards(game):
    return [slot.card for layout in game.players for slot in layout] + game.draw_pile + game.discard_pile


class LessonDealTests(unittest.TestCase):
    def test_every_house_rule_has_a_lesson_in_the_order_the_rules_are_listed(self):
        """Only the House rules are taught (the other lessons wait for their rule to be one again)."""
        self.assertEqual([lesson["rule"] for lesson in TUTORIAL_LESSONS], [key for key, _ in RULE_OPTIONS if key in HOUSE_KEYS])
        self.assertEqual(len(TUTORIAL_LESSONS), 9)

    def test_each_table_is_one_deck_with_its_rule_alone_and_not_yet_in_play(self):
        for lesson in RULE_LESSONS:
            with self.subTest(lesson["rule"]):
                game = tutorial_lesson_deal(lesson)
                cards = all_cards(game)
                self.assertEqual((len(cards), len({(card.rank, card.suit) for card in cards})), (52, 52))
                self.assertEqual([key for key, _ in RULE_OPTIONS if getattr(game.rules, key)], [lesson["rule"]])
                self.assertEqual(game.activated_rules, [set(), set()])
                self.assertEqual(game.phase, "choose")
                self.assertEqual(game.current, lesson.get("first", 0))
                # (nobody has gone out, and the cards the coach points at first are yours)
                self.assertIsNone(game.finisher)
                self.assertTrue(set(lesson["setup"]) <= set(range(6)))

    def test_the_lessons_move_brings_its_rule_into_play(self):
        for lesson in RULE_LESSONS:
            if lesson.get("move") is None:
                continue
            with self.subTest(lesson["rule"]):
                game = tutorial_lesson_deal(lesson)
                self.assertFalse(game.players[0][lesson["move"]].visible)  # (a card face down, or one that becomes the rule's)
                game.swap(lesson["move"])
                self.assertIn(lesson["rule"], game.activated_rules[0])
                self.assertEqual(game.activated_rules[1], set())

    def test_what_follows_each_move(self):
        lessons = {lesson["rule"]: lesson for lesson in RULE_LESSONS}
        played = lambda rule: (game := tutorial_lesson_deal(lessons[rule]), game.swap(lessons[rule]["move"]))[0]
        # J-J: a bonus swap of yours to make, then Golfbot's turn
        game = played("royal_pairs")
        self.assertEqual((game.phase, game.decision_player), ("bonus", 0))
        game.bonus_swap((0, 4), (1, 0))
        self.assertEqual(game.players[0][4].card.label, "K")
        self.assertEqual((game.phase, game.current), ("choose", 1))
        # 666: Golfbot's score times 6
        self.assertEqual(played("angel_numbers").angels_earned[0], {6})
        # Fantastic 4: your four 9s, to be put in two columns (where they cancel out)
        game = played("four_kind")
        self.assertEqual((game.phase, game.decision_player, game.arrange_pending["rank"]), ("arrange", 0, 9))
        game.arrange_four([0, 2])
        self.assertEqual([game.players[0][i].card.rank for i in (0, 3, 2, 5)], [9, 9, 9, 9])
        self.assertEqual(game.score(0, visible_only=True), 0)  # (the 9s cancel out, the King is 0, the Ace face down)
        # going out first: the poisoned point, and Golfbot's final turn
        game = played("poisoned_card")
        self.assertEqual((game.finisher, game.current, game.is_final_turn), (0, 1, True))
        # the scoring rules, as the score has them
        self.assertEqual(played("king_queen").score(0, visible_only=True), 5 + 3 + 1)
        self.assertEqual(played("holdem").score(0, visible_only=True), -2 + 5 + 9 + 7 + 10 - 5)
        self.assertEqual(played("tricky_straights").score(1, visible_only=True), 0 + 10 + 5)
        self.assertEqual(played("ripped_five").score(0, visible_only=True), -2 + 0 + 1)  # (the 2, the King and the Ace: both 5s are ripped)
        self.assertEqual(played("suited_rows").score(1, visible_only=True), 0 + 10 + 8)
        for rule, divisor in (("v10", 5), ("roman_fives", 2), ("all_in_color", 2)):
            game = played(rule)
            for slot in game.players[0]:
                slot.visible = True
            self.assertEqual(game.score_divisor(0), divisor, rule)

    def test_beggars_golfbot_flips_and_you_guess_then_trade(self):
        lesson = next(lesson for lesson in RULE_LESSONS if lesson["rule"] == "beggars")
        game = tutorial_lesson_deal(lesson)
        self.assertEqual(game.beggar_leader, 0)  # (your Queen is the highest card showing)
        script = list(lesson["script"])
        play_action(game, tuple(script.pop(0)))
        self.assertEqual((game.phase, game.decision_player, game.guess_pending["target"]), ("guess", 0, 2))
        game.submit_guess(13)  # (a King, as the coach says it is)
        self.assertEqual((game.phase, game.decision_player), ("guess_trade", 0))
        self.assertEqual(game.guess_trade_targets(), ([(0, 0)], [(1, 3)]))
        game.guess_trade((0, 0), (1, 3))
        self.assertEqual((game.players[0][0].card.label, game.players[1][3].card.label), ("2", "Q"))
        play_action(game, tuple(script.pop(0)))
        self.assertEqual((game.phase, game.current), ("choose", 0))
        # a wrong guess: the card is turned up all the same, and Golfbot's turn goes on
        game = tutorial_lesson_deal(lesson)
        play_action(game, ("flip", 2))
        game.submit_guess(4)
        self.assertEqual((game.phase, game.current, game.players[1][2].visible), ("revealed", 1, True))
        play_action(game, ("end",))
        self.assertEqual((game.phase, game.current), ("choose", 0))


class LessonTableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)

    def over(self, client):
        """A Tutorial whose game has just been played out (its last cards turned up by hand)."""
        state = client.post('/api/tutorial', json={'username': 'Learner'}).json()
        room = self.store.rooms[state['id']]
        for layout in room.game.players:
            for slot in layout:
                slot.visible = True
        room.game.scoring_reveal = True
        room.game._resolve_scoring_reveal()
        room.record_result()
        room.version += 1
        return room, client.get(f"/api/lobbies/{room.id}/state").json()

    def test_offered_once_the_game_is_over_then_taught_and_back_to_the_results(self):
        with TestClient(self.app) as client:
            client.get('/api/session')
            start = client.post('/api/tutorial', json={'username': 'Learner'}).json()
            self.assertEqual((start['tutorial_offer'], start['tutorial_lesson']), (False, None))
            go = lambda lesson: client.post(f"/api/lobbies/{start['id']}/tutorial-lesson", json={'lesson': lesson})
            # (not before the game is over)
            self.assertEqual(go(0).status_code, 409)
            room, state = self.over(client)
            self.assertEqual((state['status'], state['tutorial_offer']), ('finished', True))
            finished, history = room.game, list(room.history)
            # the first lesson: its own table, its rule alone, your move to make
            state = go(0).json()
            self.assertEqual(state['status'], 'playing')
            self.assertFalse(state['tutorial_offer'])
            self.assertEqual(state['tutorial_lesson'], {'index': 0, 'count': len(TUTORIAL_LESSONS), 'rule': 'royal_pairs', 'move': 3, 'setup': [0, 3]})
            self.assertTrue(state['rules']['royal_pairs'])
            self.assertEqual((state['game']['phase'], state['game']['decision_player']), ('choose', 0))
            # its move is played as any other is, and Golfbot makes none of its own
            state = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'swap', 'index': 3, 'version': state['version']}).json()
            self.assertEqual(state['game']['phase'], 'bonus')
            state = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'swap', 'refs': [[0, 4], [1, 0]], 'version': state['version']}).json()
            self.assertEqual((state['game']['phase'], state['game']['decision_player']), ('choose', 1))
            client.post(f"/api/lobbies/{room.id}/tutorial-hold", json={'hold': False})
            time.sleep(1.4)
            self.assertEqual(client.get(f"/api/lobbies/{room.id}/state").json()['version'], state['version'])
            # the next lesson, and so on; then out of them: the game as it ended, its results shown
            self.assertEqual(go(1).json()['tutorial_lesson']['rule'], 'angel_numbers')
            state = go(None).json()
            self.assertEqual((state['status'], state['tutorial_offer'], state['tutorial_lesson']), ('finished', False, None))
            self.assertIs(room.game, finished)
            self.assertEqual(room.history, history)
            self.assertFalse(state['rules']['royal_pairs'])
            # (offered once: not again, until the next game is over)
            self.assertEqual(go(0).status_code, 409)

    def test_beggars_golfbot_plays_its_script_once_let_go(self):
        """(Beggars is not a House rule, so it is not taught; its lesson, kept for when it is,
        still works: taught here as if it were)"""
        from unittest.mock import patch
        with patch('server.TUTORIAL_LESSONS', RULE_LESSONS), TestClient(self.app) as client:
            client.get('/api/session')
            room, _ = self.over(client)
            index = next(i for i, lesson in enumerate(RULE_LESSONS) if lesson['rule'] == 'beggars')
            state = client.post(f"/api/lobbies/{room.id}/tutorial-lesson", json={'lesson': index}).json()
            self.assertEqual(state['game']['decision_player'], 1)
            self.assertIsNone(state['tutorial_lesson']['move'])
            time.sleep(1.4)  # (held: the coach is read first)
            self.assertEqual(client.get(f"/api/lobbies/{room.id}/state").json()['version'], state['version'])
            client.post(f"/api/lobbies/{room.id}/tutorial-hold", json={'hold': False})
            for _ in range(40):
                state = client.get(f"/api/lobbies/{room.id}/state").json()
                if state['game']['phase'] == 'guess':
                    break
                time.sleep(0.1)
            self.assertEqual((state['game']['phase'], state['game']['decision_player']), ('guess', 0))
            state = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'guess', 'rank': 13, 'version': state['version']}).json()
            self.assertEqual(state['game']['phase'], 'guess_trade')
            state = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'swap', 'refs': [[0, 0], [1, 3]], 'version': state['version']}).json()
            for _ in range(40):
                state = client.get(f"/api/lobbies/{room.id}/state").json()
                if state['game']['decision_player'] == 0:
                    break
                time.sleep(0.1)
            self.assertEqual((state['game']['phase'], state['game']['current']), ('choose', 0))

    def test_a_lesson_left_part_way_is_gone_back_to_as_it_was(self):
        """The leave door on a lesson's card: out to the game's results, and View there goes
        back to the lesson, its table as it was left."""
        with TestClient(self.app) as client:
            client.get('/api/session')
            room, _ = self.over(client)
            finished = room.game
            go = lambda **body: client.post(f"/api/lobbies/{room.id}/tutorial-lesson", json=body)
            self.assertEqual(go(resume=True).status_code, 409)  # (nothing left to go back to)
            state = go(lesson=2).json()
            state = client.post(f"/api/lobbies/{room.id}/action", json={'action': 'swap', 'index': 3, 'version': state['version']}).json()
            lesson_game = room.game
            state = go(lesson=None, pause=True).json()
            self.assertEqual((state['status'], state['tutorial_lesson'], state['tutorial_paused']), ('finished', None, 2))
            self.assertIs(room.game, finished)
            state = go(resume=True).json()
            self.assertEqual((state['status'], state['tutorial_lesson']['index'], state['tutorial_paused']), ('playing', 2, None))
            self.assertIs(room.game, lesson_game)  # (the move made there still made)
            self.assertTrue(state['game']['players'][0][3]['visible'])
            # (done with the lessons: nothing kept to go back to)
            state = go(lesson=None).json()
            self.assertEqual((state['status'], state['tutorial_paused']), ('finished', None))
            self.assertIs(room.game, finished)

    def test_turned_down_the_results_are_shown_and_a_new_game_is_offered_again(self):
        with TestClient(self.app) as client:
            client.get('/api/session')
            room, state = self.over(client)
            state = client.post(f"/api/lobbies/{room.id}/tutorial-lesson", json={'lesson': None}).json()
            self.assertEqual((state['status'], state['tutorial_offer']), ('finished', False))
            # started again at its table: a fresh game, offered again once it is over
            room, state = self.over(client)
            self.assertTrue(state['tutorial_offer'])

    def test_only_the_tutorials_own_table_has_lessons(self):
        with TestClient(self.app) as client:
            client.get('/api/session')
            solo = client.post('/api/solo', json={'practice': True, 'best_of': None, 'username': 'Learner', 'house_rules': True}).json()
            refused = client.post(f"/api/lobbies/{solo['id']}/tutorial-lesson", json={'lesson': 0})
            self.assertEqual(refused.status_code, 403)
            client.post(f"/api/lobbies/{solo['id']}/leave", json={})
            room, _ = self.over(client)
            self.assertEqual(client.post(f"/api/lobbies/{room.id}/tutorial-lesson", json={'lesson': 99}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
