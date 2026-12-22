"""Fog of War: a limited-time mode where the opponent's cards are never sent until the game is over."""
import random
import time
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import limited_modes
from accounts import ACCOUNT_COOKIE
from game import Card, Slot
from server import (Move, Room, Store, create_app, fog_view, legal_actions, play_action, preview_move,
                    showing_scores, snapshot)

FOGGED = {'visible': False, 'card': None, 'fog': True}


def fog_room():
    room = Room('r', 'Fog of War', limited_modes.MODES['fog'].rules(), None, 'random', False, ['a', 'b'], ['A', 'B'],
                house_rules=True, quick=True, ltm='fog')
    room.start_round()
    return room


def play(room):
    """Past the opening flips, seat 0 to move."""
    game = room.game
    for seat in (0, 1):
        for index in (0, 1):
            game.opening_reveal(seat, index)
    if game.current != 0:
        game.current = 0
    return game


class FogTests(unittest.TestCase):
    def test_the_other_hand_is_six_fogged_places_from_the_deal_to_the_reveal(self):
        room = fog_room()
        self.assertTrue(room.fog and room.fogged)
        dealt = snapshot(room, 'a')['game']
        self.assertEqual((dealt['fog'], dealt['players'][1]), (True, [FOGGED] * 6))
        game = play(room)
        seen = snapshot(room, 'a')['game']
        self.assertEqual(seen['players'][1], [FOGGED] * 6)  # (their opening flips change nothing)
        self.assertEqual([slot['visible'] for slot in seen['players'][0]], [True, True, False, False, False, False])
        self.assertEqual(snapshot(room, 'b')['game']['players'][0], [FOGGED] * 6)
        for key in ('scores', 'base_scores', 'effect_totals'):
            self.assertIsNone(seen[key][1], key)
            self.assertIsNotNone(seen[key][0], key)
        self.assertEqual((seen['effects'][1], seen['modifier_counts'][1], seen['rule_previews'][1]), ([], 0, {}))
        self.assertEqual(snapshot(room, 'a')['timeline'], [])
        # the fog lifts as the hands are turned up for scoring, before any final bonus swap
        game.scoring_reveal = True
        game._resolve_scoring_reveal()
        room.record_result()  # (as every move does once a game is over)
        self.assertFalse(room.fogged)
        after = snapshot(room, 'a')['game']
        self.assertFalse(after['fog'])
        self.assertTrue(all(slot['visible'] and slot['card'] for slot in after['players'][1]))
        self.assertIsNotNone(after['scores'][1])

    def test_your_own_score_counts_only_your_own_cards(self):
        room = fog_room()
        game = play(room)
        # their top row: three hearts, face up (a red suited row, which adds to YOUR score)
        for index, rank in enumerate((2, 5, 9)):
            game.players[1][index] = Slot(Card(rank, 'H'), True)
        fogged = snapshot(room, 'a')['game']['effect_totals'][0]
        self.assertNotEqual(showing_scores(game)[0], fogged)
        self.assertEqual(fogged, showing_scores(fog_view(game, 0))[0])
        # (and the copy the view is read off leaves the game as it was)
        self.assertTrue(all(slot.visible for slot in game.players[1][:3]))
        self.assertFalse(any(slot.visible for slot in fog_view(game, 0).players[1]))
        self.assertFalse(any(slot.visible for hand in fog_view(game, None).players for slot in hand))

    def test_a_card_they_draw_is_not_shown_and_the_move_line_names_no_card_of_theirs(self):
        room = fog_room()
        game = play(room)
        game.current = 1
        game.draw()
        mine, theirs = snapshot(room, 'a')['game'], snapshot(room, 'b')['game']
        self.assertEqual((mine['held'], mine['held_hidden']), (None, True))
        self.assertEqual((theirs['held']['rank'], theirs['held_hidden']), (game.held_card.rank, False))
        game.swap(2)
        self.assertEqual(snapshot(room, 'a')['game']['last_move'], 'B swapped a card.')
        self.assertRegex(snapshot(room, 'b')['game']['last_move'], r'^B swapped \S+ for \S+\.$')
        # (what they throw out is on the pile for all to see)
        self.assertIsNotNone(snapshot(room, 'a')['game']['discard'])

    def test_a_preview_is_of_your_own_cards_and_never_of_a_hidden_one(self):
        room = fog_room()
        game = play(room)
        game.draw()
        # (their top row: three hearts, face up, which add to YOUR score)
        for index, rank in enumerate((2, 5, 9)):
            game.players[1][index] = Slot(Card(rank, 'H'), True)
        seen = preview_move(room, 'a', Move(action='discard', version=room.version))
        self.assertEqual(seen['effect_totals'], [showing_scores(fog_view(game.preview(), 0))[0], None])
        self.assertNotEqual(seen['effect_totals'][0], showing_scores(game.preview())[0])
        self.assertFalse([effect for effect in seen['effects'][0] if 'Incoming' in effect])
        self.assertIsNone(seen['face_values'][1])
        self.assertEqual((seen['effects'][1], seen['modifier_counts'][1]), ([], 0))
        # a bonus swap that would take one of their cards is not previewed; one among your own is
        game.discard()
        game.current, game.phase, game.bonus_remaining = 0, 'bonus', 1
        # (their fogged places can still be picked, blind)
        self.assertIn((1, 0), [tuple(ref) for ref in snapshot(room, 'a')['game']['table_refs']])
        with self.assertRaises(HTTPException) as refused:
            preview_move(room, 'a', Move(action='swap', version=room.version, refs=[[0, 0], [1, 0]]))
        self.assertEqual((refused.exception.status_code, refused.exception.detail), (403, "A swap with a hidden card can't be previewed."))
        self.assertIsNone(preview_move(room, 'a', Move(action='swap', version=room.version, refs=[[0, 0], [0, 1]]))['effect_totals'][1])

    def test_nobody_watches(self):
        room = fog_room()
        play(room)
        # (a watcher's view, were one ever asked for, fogs every hand)
        watched = snapshot(room, None, watch=True)['game']
        self.assertEqual(watched['players'], [[FOGGED] * 6, [FOGGED] * 6])
        store = Store()
        app = create_app(store)
        store.rooms[room.id] = room
        with TestClient(app) as client:
            client.get('/api/session')
            self.assertEqual(client.get('/api/spectate').json(), [])
            refused = client.post(f'/api/spectate/{room.id}')
            self.assertEqual((refused.status_code, refused.json()['detail']), (409, "This table can't be watched."))
            self.assertEqual(client.post('/api/presence', json={'username': 'W'}).json()['spectatable_games'], 0)

    def test_nothing_of_theirs_is_sent_at_any_step_of_a_game(self):
        for seed in range(6):
            room, rng = fog_room(), random.Random(seed)
            game = play(room)
            for _ in range(200):
                if not room.fogged:
                    break
                for token, me, them in (('a', 0, 1), ('b', 1, 0)):
                    state = snapshot(room, token)
                    seen = state['game']
                    self.assertEqual(seen['players'][them], [FOGGED] * 6)
                    self.assertEqual([seen[key][them] for key in ('scores', 'base_scores', 'effect_totals')], [None] * 3)
                    self.assertEqual((seen['effects'][them], seen['modifier_counts'][them], seen['rule_previews'][them]), ([], 0, {}))
                    self.assertEqual((state['timeline'], seen['last_guess'], seen['last_burn']), ([], None, None))
                    if game.held_card and game.decision_player != me:
                        self.assertEqual((seen['held'], seen['held_hidden']), (None, True))
                    self.assertEqual(seen['effect_totals'][me], showing_scores(fog_view(game, me))[me])
                play_action(game, rng.choice(legal_actions(game)))
                room.track_scores()
                room.record_result()
            self.assertFalse(room.fogged, seed)  # (every game played reaches its reveal)
            self.assertTrue(all(slot['card'] for hand in snapshot(room, 'a')['game']['players'] for slot in hand))

    def test_a_game_played_through_the_move_path_is_fogged_saved_and_fogged_again(self):
        store = Store()
        app = create_app(store)
        opened = {'open': True, 'opens_in': 0, 'closes_in': 3600, 'days': 7, 'released': True}
        clients = [TestClient(app), TestClient(app)]
        with patch.object(limited_modes.Mode, 'window', lambda mode, now, always=False: dict(opened)):
            for client, name in zip(clients, ('One', 'Two')):
                self.addCleanup(client.close)
                client.get('/api/session')
                offer = client.post('/api/queue/join', json={'username': name, 'mode': 'fog'}).json()
            for client in clients:
                matched = client.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        room = store.rooms[matched['room_id']]
        # (each client by the seat it was given)
        clients.sort(key=lambda client: client.get(f'/api/lobbies/{room.id}/state').json()['viewer'])

        def fogged(state, me):
            seen, them = state['game'], 1 - me
            self.assertEqual((state['viewer'], seen['fog'], seen['players'][them]), (me, True, [FOGGED] * 6))
            self.assertEqual([seen[key][them] for key in ('scores', 'base_scores', 'effect_totals')], [None] * 3)
            self.assertEqual(state['timeline'], [])

        def send(seat, action, **extra):
            answer = clients[seat].post(f'/api/lobbies/{room.id}/action', json={'version': room.version, 'action': action, **extra})
            self.assertEqual(answer.status_code, 200, answer.text)
            return answer.json()

        def move(kind, *args):
            """One of bot.legal_actions, as the page asks for it."""
            if kind in ('bonus', 'trade') or (kind == 'ability' and len(args) == 2):
                return 'swap', {'refs': [list(ref) for ref in args]}
            if kind == 'ability':
                return 'pick', {'refs': [list(args[0])]}
            if kind == 'guess':
                return 'guess', {'rank': args[0]}
            if kind == 'arrange':
                return 'arrange', {'columns': args[0] and list(args[0])}
            return {'end': 'end_turn'}.get(kind, kind), {'index': args[0]} if args else {}

        for seat in (0, 1):
            for index in (0, 1):
                fogged(send(seat, 'flip', index=index), seat)
        rng, checked = random.Random(1), 0
        for _ in range(500):
            if room.status != 'playing':
                break
            seat = room.game.decision_player
            action, extra = move(*rng.choice(legal_actions(room.game)))
            state = send(seat, action, **extra)
            # (the hands are up from the scoring reveal, a final bonus swap still to come or not)
            if room.game.phase != 'over' and not room.game.scoring_reveal:
                fogged(state, seat)
                fogged(clients[1 - seat].get(f'/api/lobbies/{room.id}/state').json(), 1 - seat)
                checked += 1
        self.assertEqual(room.status, 'round_over')
        self.assertGreater(checked, 0)
        self.assertFalse(state['game']['fog'])
        self.assertTrue(all(slot['card'] for hand in state['game']['players'] for slot in hand))
        # saved for what it was, with both seats' real scores
        saved, = store.history.results()
        real = [room.game.score(seat) for seat in (0, 1)]
        self.assertEqual((saved['ltm'], saved['quick']), ('fog', True))
        self.assertEqual([game['scores'] for game in saved['rounds']], [real])
        self.assertEqual(state['game']['scores'], real)
        # the next deal: the fog is down again, and nothing of the last game's timeline is left
        played = room.game
        for seat in (0, 1):
            state = send(seat, 'next_round')
        self.assertIsNot(room.game, played)
        self.assertEqual(state['round'], 2)
        fogged(state, 1)
        fogged(clients[0].get(f'/api/lobbies/{room.id}/state').json(), 0)

    def test_every_other_table_is_sent_as_it_always_was(self):
        room = Room('q', 'Quick Play', limited_modes.MODES['fog'].rules(), None, 'random', False, ['a', 'b'], ['A', 'B'],
                    house_rules=True, quick=True)
        room.start_round()
        play(room)
        seen = snapshot(room, 'a')['game']
        self.assertEqual((seen['fog'], seen['held_hidden']), (False, False))
        self.assertEqual([slot['visible'] for slot in seen['players'][1]], [True, True, False, False, False, False])
        self.assertNotIn('fog', seen['players'][1][0])

    def test_what_a_seat_is_sent_is_the_same_whatever_the_other_hand_holds(self):
        room = fog_room()
        game = play(room)
        room.show_odds, room.odds, room.odds_game = True, [80.0, 20.0], game
        game.finisher = 1  # (the Poisoned Card is read off who went out, and not off cards)
        room.track_scores()
        hands = ([Slot(Card(rank, 'S'), False) for rank in (1, 2, 3, 4, 6, 7)],
                 [Slot(Card(7, suit), True) for suit in 'HHHDDD'],  # all red, both rows suited, 777
                 [Slot(Card(rank, 'H'), True) for rank in (11, 12, 13, 11, 12, 13)])
        for token in ('a', None):
            sent = []
            for hand in hands:
                game.players[1] = hand
                game.angels_earned[1] = {6, 7} if hand[0].visible else set()
                state = snapshot(room, token, watch=token is None)
                self.assertIsNone(state['odds'])
                sent.append(state)
            self.assertEqual(sent[0], sent[1])
            self.assertEqual(sent[0], sent[2])
        # (the room's own timeline stays the real one)
        self.assertEqual(len(room.timeline), 1)

    def test_the_move_line_tells_your_own_moves_and_not_theirs(self):
        room = fog_room()
        game = play(room)
        for line, mine, theirs in (
                ('Player 2 swapped 5H for KS.', 'B swapped 5H for KS.', 'B swapped a card.'),
                ('Player 2 filled an empty place with 5H.', 'B filled an empty place with 5H.', 'B swapped a card.'),
                ('Player 2 revealed 5H and ended the turn.', 'B revealed 5H and ended the turn.', 'B flipped a card and ended the turn.'),
                ('Player 2 discarded 5H.', 'B discarded 5H.', 'B discarded 5H.'),
                ('Player 2 used a bonus swap.', 'B used a bonus swap.', 'B used a bonus swap.')):
            game.last_move = line
            self.assertEqual(snapshot(room, 'b')['game']['last_move'], mine)
            self.assertEqual(snapshot(room, 'a')['game']['last_move'], theirs)

    def test_a_move_line_the_fog_does_not_know_is_not_passed_on(self):
        room = fog_room()
        game = play(room)
        self.assertEqual(snapshot(room, 'a')['game']['last_move'], 'Reveal two cards each to start.')
        for line in ('Player 2 burned a card.', 'Player 2 discarded 5H from a column of 5s.', 'Player 2 holds KS.'):
            game.last_move = line
            self.assertEqual(snapshot(room, 'a')['game']['last_move'], 'B took their turn.')
            self.assertEqual(snapshot(room, 'b')['game']['last_move'], 'B' + line[8:])
        # (one that does not say whose move it was could be theirs)
        game.last_move = 'Four matching cards were arranged into two columns.'
        self.assertEqual(snapshot(room, 'a')['game']['last_move'], 'A move was made.')

    def test_each_answer_has_blanks_of_its_own(self):
        room = fog_room()
        play(room)
        first, second = snapshot(room, 'a')['game'], snapshot(room, 'a')['game']
        for key in ('effects', 'rule_previews'):
            self.assertIsNot(first[key][1], second[key][1])

    def test_the_fog_is_already_up_for_a_final_bonus_swap(self):
        room = fog_room()
        game = play(room)
        room.track_scores()
        for index, rank in enumerate((12, 2, 3, 12, 5, 6)):
            game.players[1][index] = Slot(Card(rank, 'SC'[index // 3]), False)
        game.scoring_reveal = True
        game._resolve_scoring_reveal()
        self.assertEqual(game.phase, 'bonus')
        state = snapshot(room, 'a')
        self.assertFalse(state['game']['fog'])
        self.assertTrue(all(slot['card'] for slot in state['game']['players'][1]))
        self.assertIsNotNone(state['game']['scores'][1])
        self.assertEqual(state['timeline'], room.timeline)

    def test_no_way_in_to_watching_is_left_open(self):
        room = fog_room()
        play(room)
        store = Store()
        app = create_app(store)
        store.rooms[room.id] = room
        with TestClient(app) as client:
            client.get('/api/session')
            session = next(iter(store.sessions.values()))
            # (following a player who sits down at one finds no table to watch)
            session.watch_tokens = ['a']
            self.assertEqual(client.post('/api/spectate-follow').status_code, 404)
            # (nor does a session that somehow has it as the table it watches)
            session.watching = room.id
            refused = client.post('/api/spectate-follow')
            self.assertEqual((refused.status_code, refused.json()['detail']), (409, "This table can't be watched."))
            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect(f'/ws/{room.id}'):
                    pass
            self.assertFalse(room.watchers)
            room.status = 'finished'
            room.history = [{'ended_at': time.time()}]
            self.assertEqual(client.get('/api/spectate').json(), [])

    def test_a_friend_is_told_you_are_in_a_game_and_nothing_of_it(self):
        store = Store()
        app = create_app(store, 'test.apps.googleusercontent.com')
        with TestClient(app) as ann, TestClient(app) as bo:
            ids = {}
            for client, name in ((ann, 'ann'), (bo, 'bobo')):
                account, token = store.accounts.login(name + '-sub')
                store.accounts.choose_name(account['id'], name)
                client.cookies.set(ACCOUNT_COOKIE, token)
                client.get('/api/session')
                ids[name] = account['id']
            store.friends.befriend(ids['ann'], ids['bobo'])
            bo.post('/api/presence', json={'username': 'Bo', 'visible': True})
            session = next(other for other in store.sessions.values() if other.account and other.account['id'] == ids['bobo'])
            room = fog_room()
            play(room)
            room.seats[1], session.room_id = session.token, room.id
            store.rooms[room.id] = room
            friend = ann.get('/api/friends').json()['friends'][0]
            self.assertEqual((friend['status'], friend['points'], friend['room_id']), ('in_game', None, None))
            room.ltm = None  # (any other Quick Play table: both are told)
            friend = ann.get('/api/friends').json()['friends'][0]
            self.assertEqual((friend['points'], friend['room_id']), (showing_scores(room.game)[1], room.id))
