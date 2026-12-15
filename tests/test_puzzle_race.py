"""Puzzle Rush: two or more players, the same rule puzzles, the most points when the time is up."""
import time
import unittest
from contextlib import ExitStack
from unittest import mock

from fastapi.testclient import TestClient

import puzzle_race
import server
from puzzle_race import Race
from server import Store, create_app


class RaceTests(unittest.TestCase):
    def test_a_race_gathers_counts_down_runs_and_ends(self):
        race = Race()
        race.join("a", "browser:a", "Ann", "fork", now=100)
        self.assertEqual((race.status, race.open), ("gathering", True))
        self.assertFalse(race.due(1000))  # (one player is no race, however long they wait)
        race.join("b", "browser:b", "Bo", "cat", now=105)
        self.assertEqual((race.status, race.starts_at), ("countdown", 105 + puzzle_race.GATHER))
        # (more may join while it counts down, and the countdown is not started again)
        race.join("c", "browser:c", "Cy", "dog", now=108)
        self.assertEqual(race.starts_at, 105 + puzzle_race.GATHER)
        self.assertEqual(race.view("a", 107)["starts_in"], puzzle_race.GATHER - 2.0)
        # someone leaving before the start is simply gone; with too few left, it waits again
        # (a player waiting who has not been heard from for a while is taken to have gone)
        race.here("a", 112)
        race.here("b", 112)
        self.assertEqual(race.away(108 + puzzle_race.AWAY + 1), ["c"])
        race.leave("c")
        race.leave("b")
        self.assertEqual((race.status, race.starts_at, list(race.players)), ("gathering", None, ["a"]))
        race.join("b", "browser:b", "Bo", "cat", now=120)
        self.assertFalse(race.due(120 + puzzle_race.GATHER - 1))
        self.assertTrue(race.due(120 + puzzle_race.GATHER))
        race.begin(130)
        self.assertEqual((race.status, race.ends_at, race.open), ("running", 130 + puzzle_race.DURATION, False))
        with self.assertRaises(ValueError):
            race.join("z", "browser:z", "Zed", None, now=131)
        self.assertEqual(race.view("a", 140)["remaining"], puzzle_race.DURATION - 10.0)
        self.assertFalse(race.tick(130 + puzzle_race.DURATION - 0.1))
        self.assertTrue(race.tick(130 + puzzle_race.DURATION))
        self.assertEqual(race.status, "over")
        self.assertFalse(race.tick(131 + puzzle_race.DURATION))  # (it ends once)

    def test_points_are_a_rule_puzzles_and_the_most_wins_the_earlier_of_two_level(self):
        race = Race()
        for token, at in (("a", 0), ("b", 1), ("c", 2)):
            race.join(token, "browser:" + token, token.upper(), None, now=at)
        race.begin(10)
        self.assertEqual(race.score("a", True, True, 12), 3)   # the best move
        self.assertEqual(race.score("b", False, True, 13), 1)  # one of the best three
        self.assertEqual(race.score("b", False, False, 14), 0)  # neither
        self.assertEqual(race.score("b", True, True, 20), 3)
        self.assertEqual(race.score("a", False, True, 25), 1)  # a and b both on 4: b got there first
        self.assertEqual([(token, player["points"], player["solved"], player["best"]) for token, player in race.standings()],
                         [("b", 4, 3, 1), ("a", 4, 2, 1), ("c", 0, 0, 0)])
        self.assertEqual([race.place(token) for token in "abc"], [2, 1, 3])
        seen = race.view("a", 30)
        self.assertEqual([(row["name"], row["points"], row["you"]) for row in seen["players"]], [("B", 4, False), ("A", 4, True), ("C", 0, False)])
        # a player who leaves a race under way keeps their points, marked as left
        race.leave("b")
        self.assertTrue(race.players["b"]["left"])
        # nothing scores once the time is up
        self.assertEqual(race.score("c", True, True, 10 + puzzle_race.DURATION), 0)
        self.assertEqual((race.status, race.players["c"]["points"]), ("over", 0))
        self.assertEqual(race.view("b", 500)["place"], 1)


class RaceServerTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.context = ExitStack()
        self.addCleanup(self.context.close)
        self.ann = self.context.enter_context(TestClient(self.app))
        self.bo = TestClient(self.app)
        self.addCleanup(self.bo.close)
        for client in (self.ann, self.bo):
            client.get('/api/session')
        self.clock = time.time()
        patcher = mock.patch.object(server.time, 'time', lambda: self.clock)
        patcher.start()
        self.addCleanup(patcher.stop)
        # (the mode is out, whatever day these are run on: its window is tested on its own)
        for name, at in (('OPENS_AT', self.clock - 3600), ('CLOSES_AT', self.clock + 6 * 86400)):
            released = mock.patch.object(puzzle_race, name, at)
            released.start()
            self.addCleanup(released.stop)

    def test_the_mode_is_out_for_a_week_from_its_release_and_a_debug_server_has_it_always(self):
        opens, closes = puzzle_race.OPENS_AT, puzzle_race.CLOSES_AT
        self.assertEqual(puzzle_race.window(opens - 600), {'open': False, 'opens_in': 600.0, 'closes_in': closes - opens + 600.0, 'days': 7})
        self.assertEqual(puzzle_race.window(opens)['open'], True)
        self.assertEqual(puzzle_race.window(closes - 1), {'open': True, 'opens_in': 0.0, 'closes_in': 1.0, 'days': 7})
        self.assertEqual(puzzle_race.window(closes), {'open': False, 'opens_in': 0.0, 'closes_in': 0.0, 'days': 7})
        self.assertEqual(puzzle_race.window(opens - 600, always=True)['open'], True)
        self.assertEqual(puzzle_race.window(closes + 600, always=True), {'open': True, 'opens_in': 0, 'closes_in': 7 * 86400.0, 'days': 7})
        # before it is released nobody can join; the page is told how long there is to go
        self.clock = opens - 600
        refused = self.ann.post('/api/race/join', json={'username': 'Ann'})
        self.assertEqual((refused.status_code, refused.json()['detail']), (403, 'Puzzle Rush is not out yet.'))
        told = self.ann.post('/api/presence', json={'username': 'Ann'}).json()['race_window']
        self.assertEqual((told['open'], told['opens_in']), (False, 600.0))
        self.assertEqual(self.ann.get('/api/session').json()['race_window']['open'], False)
        # out: joined as ever
        self.clock = opens + 5
        self.assertEqual(self.ann.post('/api/race/join', json={'username': 'Ann'}).status_code, 200)
        self.ann.post('/api/race/leave')
        # gone: refused again
        self.clock = closes + 5
        gone = self.ann.post('/api/race/join', json={'username': 'Ann'})
        self.assertEqual((gone.status_code, gone.json()['detail']), (403, 'Puzzle Rush has ended.'))
        # (a debug server has it at any time, with a bot to race: nobody else need be there. The
        # bot has no table; the player is sat at theirs at once, and the countdown is on)
        with mock.patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            # (tried before the release, not a week on: a table is made by the real clock, and
            # one a week old by this test's would be put away as idle whenever the server tidied up)
            self.clock = opens - 600
            joined = self.ann.post('/api/race/join', json={'username': 'Ann'})
            self.assertEqual(joined.status_code, 200)
            seen = joined.json()
            self.assertEqual((seen['status'], [row['name'] for row in seen['players']]), ('countdown', ['Ann', 'PuzzleBot']))
            self.assertIn(seen['room_id'], self.store.rooms)
            race = next(iter(self.store.races.values()))
            bot = next(token for token, player in race.players.items() if player.get('bot'))
            self.assertIsNone(race.players[bot]['room'])
            # (it is not taken to have gone away for saying nothing, and scores as anyone does once the race is on)
            self.clock += puzzle_race.AWAY + 1
            self.assertEqual(len(self.ann.get('/api/race').json()['players']), 2)
            race.begin(self.clock)
            self.assertEqual(race.score(bot, True, True, self.clock + 1), 3)
            # the player leaving leaves only the bot: the race is forgotten
            self.ann.post(f"/api/lobbies/{seen['room_id']}/leave")
            self.ann.get('/api/race')
            self.assertEqual(self.store.races, {})

    def best_move(self, client, state):
        """Play the best move of the puzzle at `state` (as its solver has it), to its end."""
        room = self.store.rooms[state['id']]
        while room.status == 'playing':
            node, options = room.puzzle['solver'].options(room.game)
            move = min(options, key=options.get)
            body = {'action': {'end': 'end_turn', 'bonus': 'swap', 'pass': 'swap'}.get(move[0], move[0]), 'version': room.version}
            if move[0] == 'bonus':
                body['refs'] = [list(ref) for ref in move[1]]
            elif move[0] == 'pass':
                body['refs'] = [[1, 0], [1, 1]]
            elif len(move) > 1:
                body['index'] = move[1]
            reply = client.post(f"/api/lobbies/{room.id}/action", json=body)
            self.assertEqual(reply.status_code, 200, reply.text)
        return client.get(f"/api/lobbies/{room.id}/state").json()

    def test_two_players_race_at_the_same_puzzles_and_the_time_ends_it(self):
        self.assertEqual(self.ann.get('/api/race').json(), {'status': 'off'})
        first = self.ann.post('/api/race/join', json={'username': 'Ann'}).json()
        self.assertEqual((first['status'], [row['name'] for row in first['players']]), ('gathering', ['Ann']))
        # (waiting in its queue: no table yet)
        self.assertNotIn('room_id', first)
        self.assertEqual(self.store.rooms, {})
        self.assertEqual(self.bo.post('/api/presence', json={'username': 'Bo'}).json()['race_waiting'], 1)
        # a second player: both are sat at tables of their own at once, with the same puzzle on
        # them, and the countdown is there
        second = self.bo.post('/api/race/join', json={'username': 'Bo'}).json()
        self.assertEqual((second['status'], second['starts_in']), ('countdown', float(puzzle_race.GATHER)))
        self.assertEqual(second['id'], first['id'])
        seen = [client.get('/api/race').json() for client in (self.ann, self.bo)]
        self.assertEqual([view['status'] for view in seen], ['countdown', 'countdown'])
        rooms = [self.store.rooms[view['room_id']] for view in seen]
        self.assertIsNot(rooms[0], rooms[1])
        self.assertIs(rooms[0].puzzle['spec'], rooms[1].puzzle['spec'])
        states = [client.get(f"/api/lobbies/{room.id}/state").json() for client, room in zip((self.ann, self.bo), rooms)]
        self.assertEqual(states[0]['puzzle']['race']['status'], 'countdown')
        self.assertEqual([(row['you'], row['seat']) for row in states[0]['puzzle']['race']['players']], [(True, 0), (False, 1)])
        # (nothing is played before it starts)
        early = self.ann.post(f"/api/lobbies/{rooms[0].id}/action", json={'action': 'draw', 'version': rooms[0].version})
        self.assertEqual((early.status_code, early.json()['detail']), (409, 'The race has not started yet.'))
        self.clock += puzzle_race.GATHER - 1
        self.assertEqual(self.ann.get('/api/race').json()['status'], 'countdown')
        # the countdown runs out: it is running, with its 90 seconds ahead
        self.clock += 1
        running = self.ann.get('/api/race').json()
        self.assertEqual((running['status'], running['remaining']), ('running', float(puzzle_race.DURATION)))
        states = [client.get(f"/api/lobbies/{room.id}/state").json() for client, room in zip((self.ann, self.bo), rooms)]
        self.assertEqual(states[1]['puzzle']['race']['status'], 'running')
        # (the next puzzle is not dealt until this one is played: nothing to skip)
        skipped = self.ann.post('/api/rule-puzzle', json={}).json()
        self.assertEqual((skipped['puzzle']['count'], skipped['status']), (1, 'playing'))
        # Ann plays the best move: three points, seen from both tables, and kept out of her own puzzle record
        done = self.best_move(self.ann, states[0])
        self.assertEqual((done['status'], done['puzzle']['last']['best'], done['puzzle']['last']['race_points']), ('finished', True, 3))
        self.assertNotIn('progress', done['puzzle']['last'])
        self.assertEqual(self.store.rule_puzzles.board(), [])
        other = self.bo.get(f"/api/lobbies/{rooms[1].id}/state").json()['puzzle']['race']
        self.assertEqual([(row['name'], row['points'], row['you']) for row in other['players']], [('Ann', 3, False), ('Bo', 0, True)])
        # her next puzzle is the race's second; Bo, when he gets there, is dealt the same one
        after = self.ann.post('/api/rule-puzzle', json={}).json()
        self.assertEqual((after['puzzle']['count'], after['status']), (2, 'playing'))
        self.clock += 2
        self.best_move(self.bo, states[1])  # (as many points as Ann, but later: she is ahead)
        self.bo.post('/api/rule-puzzle', json={})
        self.assertIs(rooms[0].puzzle['spec'], rooms[1].puzzle['spec'])
        # an emote is said to everyone in the race: its sender sees it from their own seat, the others from theirs in the race
        said = self.ann.post(f"/api/lobbies/{rooms[0].id}/emote", json={'emote': 'laughing'})
        self.assertEqual(said.status_code, 200, said.text)
        self.assertEqual([(item['id'], item['player']) for item in said.json()['emotes']], [('laughing', 0)])
        heard = self.bo.get(f"/api/lobbies/{rooms[1].id}/state").json()['emotes']
        self.assertEqual([(item['id'], item['player']) for item in heard], [('laughing', 100)])
        # the time is up: the race is over, nothing more is played or dealt, and the places are told
        self.clock += puzzle_race.DURATION
        over = self.ann.get(f"/api/lobbies/{rooms[0].id}/state").json()['puzzle']['race']
        self.assertEqual((over['status'], over['place']), ('over', 1))
        self.assertEqual(self.bo.get('/api/race').json()['place'], 2)
        room = rooms[0]
        refused = self.ann.post(f"/api/lobbies/{room.id}/action", json={'action': 'draw', 'version': room.version})
        self.assertEqual((refused.status_code, refused.json()['detail']), (409, 'The race is over.'))
        self.assertEqual(self.ann.post('/api/rule-puzzle', json={}).json()['puzzle']['count'], 2)
        # leaving its table puts the race behind a player; once both have, it is forgotten
        self.assertEqual(self.ann.post(f"/api/lobbies/{rooms[0].id}/leave").json(), {'left': True})
        self.assertEqual(self.ann.get('/api/race').json(), {'status': 'off'})
        self.bo.post(f"/api/lobbies/{rooms[1].id}/leave")
        self.bo.get('/api/race')
        self.assertEqual(self.store.races, {})

    def test_a_player_in_the_queue_who_leaves_or_goes_away_is_not_waited_for(self):
        self.ann.post('/api/race/join', json={'username': 'Ann'})
        # (with how many are waiting now, so the badges drop at once)
        left = self.ann.post('/api/race/leave').json()
        self.assertEqual(left['status'], 'off')
        self.assertEqual(left['counts']['race_waiting'], 0)
        self.assertEqual(self.store.races, {})
        # Ann waits again, then goes away (asks nothing more): by the time Bo joins, she is gone, and he waits alone
        self.ann.post('/api/race/join', json={'username': 'Ann'})
        self.clock += puzzle_race.AWAY + 1
        waiting = self.bo.post('/api/race/join', json={'username': 'Bo'}).json()
        self.assertEqual((waiting['status'], [row['name'] for row in waiting['players']]), ('gathering', ['Bo']))
        self.assertEqual(self.store.rooms, {})
        # and a player at a table of their own cannot join one
        self.ann.post('/api/rule-puzzle', json={})
        self.assertEqual(self.ann.post('/api/race/join', json={'username': 'Ann'}).status_code, 409)

    def test_a_countdown_left_with_one_player_waits_at_their_table_for_another(self):
        self.ann.post('/api/race/join', json={'username': 'Ann'})
        self.bo.post('/api/race/join', json={'username': 'Bo'})
        views = [client.get('/api/race').json() for client in (self.ann, self.bo)]
        self.assertEqual(views[0]['status'], 'countdown')
        # Bo leaves his table while it counts down: Ann is still at hers, waiting again, and is not started alone
        self.assertEqual(self.bo.post(f"/api/lobbies/{views[1]['room_id']}/leave").json(), {'left': True})
        self.assertEqual(self.bo.get('/api/race').json(), {'status': 'off'})
        self.clock += puzzle_race.GATHER + 5
        waiting = self.ann.get('/api/race').json()
        self.assertEqual((waiting['status'], [row['name'] for row in waiting['players']], waiting['room_id']), ('gathering', ['Ann'], views[0]['room_id']))
        # another joins: a fresh countdown, the newcomer at a table of their own, Ann where she was
        again = self.bo.post('/api/race/join', json={'username': 'Bo'}).json()
        self.assertEqual((again['status'], again['starts_in']), ('countdown', float(puzzle_race.GATHER)))
        self.assertIn(again['room_id'], self.store.rooms)
        self.assertEqual(self.ann.get('/api/race').json()['room_id'], views[0]['room_id'])
        self.clock += puzzle_race.GATHER
        self.assertEqual(self.ann.get('/api/race').json()['status'], 'running')


if __name__ == '__main__':
    unittest.main()
