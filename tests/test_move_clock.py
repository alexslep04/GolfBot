"""People playing each other have 90 seconds for a move; then it is made for them."""
from contextlib import ExitStack
from types import SimpleNamespace
import time
import unittest

from fastapi.testclient import TestClient

import server
from server import MOVE_SECONDS, Store, create_app, enforce_clock, snapshot, timeout_action


class Socket:
    """Someone with the table open: what is sent to them goes nowhere."""
    async def send_json(self, state):
        pass


class MoveClockTests(unittest.TestCase):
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
        self.id = self.host.post('/api/lobbies', json={'username': 'Alex', 'name': 'Test table'}).json()['id']
        self.room = self.store.rooms[self.id]
        self.assertEqual(self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'}).status_code, 200)
        self.clients = (self.host, self.guest)
        self.sit(0, 1)

    def sit(self, *seats):
        """Who has the table open (these tests have no sockets of their own)."""
        self.room.clients = {self.room.seats[seat]: {Socket()} for seat in seats}

    def move(self, client, action, **extra):
        response = client.post(f'/api/lobbies/{self.id}/action', json={'action': action, 'version': self.room.version, **extra})
        self.assertEqual(response.status_code, 200, response.text)

    def open_up(self):
        for client in self.clients:
            for index in (0, 1):
                self.move(client, 'flip', index=index)

    def run_out(self):
        """The clock's time gone by: what the table's monitor does on its next tick."""
        clock = self.room.clock()
        return enforce_clock(self.room, now=clock["deadline"] + 0.01)

    def test_a_turn_nobody_takes_in_time_draws_a_card_and_discards_it(self):
        self.open_up()
        room, game = self.room, self.room.game
        seat = game.current
        clock = room.clock()
        self.assertEqual(clock["seats"], [seat])
        self.assertAlmostEqual(clock["deadline"] - time.time(), MOVE_SECONDS, delta=2)
        # (in time, nothing is done)
        self.assertFalse(enforce_clock(room, now=clock["deadline"] - 1))
        self.assertEqual((game.current, game.phase, game.turns), (seat, "choose", 0))
        hand = [(slot.card, slot.visible) for slot in game.players[seat]]
        top, pile, version = game.draw_pile[-1], len(game.discard_pile), room.version
        self.assertTrue(self.run_out())
        self.assertEqual((game.current, game.phase, game.turns), (1 - seat, "choose", 1))
        self.assertEqual([(slot.card, slot.visible) for slot in game.players[seat]], hand)
        self.assertIs(game.discard_pile[-1], top)
        self.assertEqual(len(game.discard_pile), pile + 1)
        self.assertEqual(room.version, version + 1)
        self.assertEqual(room.forced, {"seats": [seat], "version": room.version})
        # (a move made for you is no move of yours: the flags' log has none)
        self.assertEqual(room.move_log, [[], []])
        # the other player's clock starts from there, afresh
        was, clock = clock["deadline"], room.clock()
        self.assertEqual(clock["seats"], [1 - seat])
        self.assertAlmostEqual(clock["deadline"] - was, MOVE_SECONDS, delta=0.1)

    def test_one_clock_runs_through_every_step_of_a_turn_and_ends_it_where_it_stands(self):
        self.open_up()
        room, game = self.room, self.room.game
        seat = game.current
        deadline = room.clock()["deadline"]
        # a card drawn: the same clock, and out of time the card is discarded
        self.move(self.clients[seat], 'draw')
        self.assertEqual(room.clock()["deadline"], deadline)
        held = game.held_card
        self.assertTrue(self.run_out())
        self.assertIs(game.discard_pile[-1], held)
        self.assertEqual((game.current, game.phase), (1 - seat, "choose"))
        # a card flipped: out of time the turn ends as it is, nothing drawn
        seat = game.current
        hidden = next(i for i, slot in enumerate(game.players[seat]) if not slot.visible)
        self.move(self.clients[seat], 'flip', index=hidden)
        self.assertEqual(game.phase, "revealed")
        cards = len(game.draw_pile)
        self.assertTrue(self.run_out())
        self.assertEqual((game.current, game.phase, len(game.draw_pile)), (1 - seat, "choose", cards))

    def test_opening_flips_not_made_in_time_turn_up_the_first_cards(self):
        room, game = self.room, self.room.game
        self.assertEqual(game.phase, "setup")
        self.assertEqual(room.clock()["seats"], [0, 1])
        deadline = room.clock()["deadline"]
        # (one player done: the clock is still the one the deal started, on whoever is left)
        for index in (4, 5):
            self.move(self.host, 'flip', index=index)
        self.assertEqual((room.clock()["seats"], room.clock()["deadline"]), ([1], deadline))
        self.move(self.guest, 'flip', index=3)
        self.assertTrue(self.run_out())
        self.assertEqual(game.phase, "choose")
        self.assertEqual([[slot.visible for slot in hand] for hand in game.players],
                         [[False, False, False, False, True, True], [True, False, False, True, False, False]])
        self.assertEqual(room.forced["seats"], [1])

    def test_the_clock_only_runs_while_someone_is_kept_waiting(self):
        self.open_up()
        room, game = self.room, self.room.game
        seat = game.current
        # only the player whose turn it is has the table open: nobody waits, nothing is forced
        self.sit(seat)
        self.assertIsNone(room.clock())
        self.assertFalse(enforce_clock(room, now=time.time() + 10 * MOVE_SECONDS))
        self.assertEqual((game.current, game.turns), (seat, 0))
        # nobody there at all
        self.sit()
        self.assertIsNone(room.clock())
        # the other player comes back: the whole time, from then
        self.sit(1 - seat)
        clock = room.clock(now=1000.0)
        self.assertEqual((clock["seats"], clock["deadline"]), ([seat], 1000.0 + MOVE_SECONDS))

    def test_the_clock_stands_still_while_a_void_offer_waits(self):
        self.open_up()
        room = self.room
        deadline = room.clock()["deadline"]
        room.void_offer = {'by': 0, 'expires_at': time.time() + 30}
        self.assertFalse(enforce_clock(room, tick=1.5, now=deadline + 5))
        self.assertEqual(room.clock()["deadline"], deadline + 1.5)
        self.assertTrue(snapshot(room, room.seats[0])["clock"]["paused"])
        self.assertEqual(room.game.turns, 0)

    def test_each_player_is_told_the_clock(self):
        self.open_up()
        room = self.room
        seat = room.game.current
        for token in room.seats:
            state = snapshot(room, token)
            self.assertEqual(state["move_seconds"], MOVE_SECONDS)
            self.assertEqual((state["clock"]["seats"], state["clock"]["paused"]), ([seat], False))
            self.assertAlmostEqual(state["clock"]["left"], MOVE_SECONDS, delta=2)
            self.assertIsNone(state["forced"])
        self.assertEqual(snapshot(room, None, watch=True)["clock"]["seats"], [seat])
        self.assertTrue(self.run_out())
        state = snapshot(room, room.seats[0])
        self.assertEqual(state["forced"], {"seats": [seat], "version": state["version"]})
        self.assertEqual(state["clock"]["seats"], [1 - seat])
        # a new game: nothing of the last one's
        room.start_round()
        self.assertIsNone(room.forced)

    def test_a_game_run_out_of_time_to_its_end_is_recorded(self):
        self.open_up()
        room, game = self.room, self.room.game
        # (every card but one turned up: the last flip goes out, and the other player's final turn follows)
        seat = game.current
        for slot in game.players[seat][:5]:
            slot.visible = True
        hidden = 5
        self.assertFalse(game.players[seat][hidden].visible)
        self.move(self.clients[seat], 'flip', index=hidden)
        self.move(self.clients[seat], 'end_turn')
        self.assertEqual(room.status, "playing")
        self.assertTrue(self.run_out())
        self.assertIn(room.status, ("round_over", "finished"))
        self.assertEqual(len(room.history), 1)
        self.assertIsNone(room.clock())

    def test_only_people_playing_each_other_are_on_the_clock(self):
        self.assertTrue(self.room.timed)
        for flag in ("solo", "local", "demo", "ai_match"):
            setattr(self.room, flag, True)
            self.assertFalse(self.room.timed, flag)
            self.assertIsNone(self.room.clock())
            self.assertIsNone(snapshot(self.room, self.room.seats[0])["move_seconds"])
            setattr(self.room, flag, False)
        self.room.puzzle = {"spec": {}}
        self.assertFalse(self.room.timed)
        self.room.puzzle = None
        # a seat the server plays is never waited on
        self.open_up()
        self.room.bot_seats = [self.room.game.current]
        self.assertIsNone(self.room.clock())

    def test_what_is_done_for_a_player_out_of_time_at_each_step(self):
        self.open_up()
        game = self.room.game
        seat = game.current
        self.assertEqual(timeout_action(game), ("draw",))
        game.draw()
        self.assertEqual(timeout_action(game), ("discard",))
        # a guess left unmade is made at random (there is no passing)
        kind, rank = timeout_action(SimpleNamespace(phase="guess", decision_player=1))
        self.assertEqual(kind, "guess")
        self.assertIn(rank, range(1, 14))
        # a bonus swap has to be made: two of their own cards, face down while they have two
        game.discard()
        seat = game.current
        game.phase, game.bonus_remaining = "bonus", 1
        hidden = [i for i, slot in enumerate(game.players[seat]) if not slot.visible]
        self.assertEqual(timeout_action(game), ("bonus", (seat, hidden[0]), (seat, hidden[1])))
        for slot in game.players[seat]:
            slot.visible = True
        self.assertEqual(timeout_action(game), ("bonus", (seat, 0), (seat, 1)))
        before = [[slot.card for slot in hand] for hand in game.players]
        self.sit(0, 1)
        self.assertTrue(self.run_out())
        after = [[slot.card for slot in hand] for hand in game.players]
        self.assertEqual(after[1 - seat], before[1 - seat])
        self.assertEqual(after[seat], [before[seat][1], before[seat][0], *before[seat][2:]])

    def test_a_move_that_cannot_be_made_is_not_tried_every_second(self):
        self.open_up()
        room = self.room
        def broken():
            raise RuntimeError("no")
        room.force_move = broken
        deadline = room.clock()["deadline"]
        with self.assertLogs(server.log, level="ERROR"):
            self.assertFalse(enforce_clock(room, now=deadline + 1))
        self.assertEqual(room.clock()["deadline"], deadline + 1 + MOVE_SECONDS)


if __name__ == "__main__":
    unittest.main()
