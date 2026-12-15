"""HTTP/WebSocket authorization, hidden information, and multiplayer flow."""
from contextlib import ExitStack
import asyncio
import random
import time
import unittest
from threading import Event
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from game import Card, GolfGame, Rules, Slot
import server
from server import COOKIE, Move, Room, Store, apply_move, bot_reaction, create_app, snapshot


class WebTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.context = ExitStack()
        self.addCleanup(self.context.close)
        self.host = self.context.enter_context(TestClient(self.app))
        self.guest = TestClient(self.app)
        self.outsider = TestClient(self.app)
        self.addCleanup(self.guest.close)
        self.addCleanup(self.outsider.close)
        for client in (self.host, self.guest, self.outsider):
            client.get('/api/session')

    def create(self, **settings):
        response = self.host.post('/api/lobbies', json={'username': 'Alex', 'name': 'Test table', **settings})
        self.assertEqual(response.status_code, 200, response.text)
        self.id = response.json()['id']
        self.room = self.store.rooms[self.id]
        return response.json()

    def state(self, client=None):
        response = (client or self.host).get(f'/api/lobbies/{self.id}/state')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def move(self, action, client=None, status=200, **extra):
        client = client or self.host
        response = client.post(f'/api/lobbies/{self.id}/action', json={'action': action, 'version': self.room.version, **extra})
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def start(self, **settings):
        self.create(**settings)
        self.assertEqual(self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'}).status_code, 200)
        for client in (self.host, self.guest):
            for index in (0, 1):
                self.move('flip', client, index=index)

    def preview(self, action, client, status=200, **extra):
        response = client.post(f'/api/lobbies/{self.id}/preview', json={'action': action, 'version': self.room.version, **extra})
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_preview_scores_a_staged_swap_without_playing_it_or_using_hidden_cards(self):
        self.start(rules={'angel_numbers': True})
        game = self.room.game
        seat = game.decision_player
        mine, theirs = (self.host, self.guest) if seat == 0 else (self.guest, self.host)
        hidden = Card(13, 'C')
        game.players[seat] = [Slot(Card(7, 'S'), True), Slot(Card(7, 'H'), True), Slot(Card(4, 'D')),
                              Slot(Card(9, 'S'), True), Slot(hidden), Slot(Card(2, 'C'))]
        game.discard_pile[-1] = Card(7, 'D')
        before, version = self.state(mine), self.room.version
        self.assertEqual(before['game']['effect_totals'][seat], 23)
        # the discard's 7 onto the face-down third card: a row of 7s, so 777 divides (7+7+7+9 = 30, /7 -> 5)
        after = self.preview('swap', mine, index=2)
        self.assertEqual(after['effect_totals'][seat], 5)
        self.assertEqual(after['face_values'][seat], 30)
        self.assertEqual(after['modifier_counts'][seat], 1)
        self.assertIn('Angel 777: /7', after['effects'][seat])
        self.assertEqual(after['effect_totals'][1 - seat], before['game']['effect_totals'][1 - seat])
        # nothing was played: the table, its version and what the rules have earned are untouched
        self.assertEqual((self.room.version, game.angels_earned, game.phase), (version, [set(), set()], 'choose'))
        self.assertEqual(self.state(mine)['game'], before['game'])
        # the card going out face down plays no part in it
        game.players[seat][2] = Slot(Card(1, 'H'))
        self.assertEqual(self.preview('swap', mine, index=2), after)
        # onto the 9 under the first 7 instead: that column pairs off, leaving the other 7
        paired = self.preview('swap', mine, index=3)
        self.assertEqual((paired['effect_totals'][seat], paired['face_values'][seat], paired['modifier_counts'][seat]), (7, 21, 0))
        # and playing the move gives exactly what the preview said
        self.assertEqual(self.move('swap', mine, index=2)['game']['effect_totals'][seat], 5)

    def test_preview_is_only_for_the_deciding_player_and_the_table_as_it_stands(self):
        self.start()
        game = self.room.game
        mine, theirs = (self.host, self.guest) if game.decision_player == 0 else (self.guest, self.host)
        self.preview('swap', theirs, status=403, index=0)
        self.preview('swap', self.outsider, status=403, index=0)
        self.preview('flip', mine, status=422, index=2)
        self.preview('discard', mine, status=422)  # nothing drawn yet
        response = mine.post(f'/api/lobbies/{self.id}/preview', json={'action': 'swap', 'version': self.room.version - 1, 'index': 0})
        self.assertEqual(response.status_code, 409)
        self.move('draw', mine)
        discarded = self.preview('discard', mine)
        self.assertEqual(discarded['effect_totals'], self.state(mine)['game']['effect_totals'])

    def test_menu_assets_and_rule_catalog(self):
        for path in ('/', '/lobby/invite', '/static/app.js', '/static/style.css', '/health'):
            self.assertEqual(self.host.get(path).status_code, 200)
        catalog = self.host.get('/api/rules').json()
        # (every rule there is: royal_only is a setting of J-J / Q-Q's, which Rule Draft alone sets)
        self.assertEqual({item['key'] for item in catalog}, set(Rules.__dataclass_fields__) - {'royal_only'})
        self.assertTrue(all(item['description'] for item in catalog))
        cookie = self.host.get('/api/session').headers['set-cookie']
        self.assertIn('HttpOnly', cookie)
        self.assertIn('SameSite=lax', cookie)

    def test_join_automatically_starts_with_configured_rules_and_first_player(self):
        created = self.create(first='guest', best_of=5, rules={'royal_pairs': True})
        self.assertTrue(created['rules']['royal_pairs'])
        self.assertEqual(created['target'], 3)
        self.move('start', status=409)
        self.assertEqual(self.outsider.get(f'/api/lobbies/{self.id}/state').status_code, 403)
        self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'})
        self.assertEqual(self.outsider.post(f'/api/lobbies/{self.id}/join', json={'username': 'Third'}).status_code, 409)
        self.move('start', self.guest, status=409)
        self.move('ready', status=409)
        self.move('ready', self.guest, status=409)
        state = self.state()
        self.assertEqual(state['game']['first_player'], 1)
        self.assertEqual(state['game']['phase'], 'setup')
        self.assertEqual(state['names'], ['Alex', 'Sam'])

    def test_both_players_choose_exactly_two_opening_cards(self):
        self.create(first='guest')
        self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'})
        self.move('flip', self.guest, index=4)
        self.move('flip', self.guest, index=5)
        self.move('flip', self.guest, index=3, status=422)
        self.assertEqual(self.state()['game']['phase'], 'setup')
        self.move('flip', index=1)
        final = self.move('flip', index=3)
        self.assertEqual(final['game']['phase'], 'choose')
        self.assertEqual(final['game']['current'], 1)
        self.move('draw', status=403)
        self.move('draw', self.guest)
        self.move('discard', self.guest)
        self.assertEqual(self.state()['game']['current'], 0)

    def test_hidden_cards_never_serialized_even_to_owner(self):
        self.start()
        before = self.state()
        # Alter every hidden card: every public field must stay identical.
        for layout in self.room.game.players:
            for slot in layout:
                if not slot.visible:
                    slot.card = Card(12, 'D')
        self.room.game.draw_pile[-1] = Card(11, 'S')
        self.assertEqual(before, self.state())
        for client in (self.host, self.guest):
            game = self.state(client)['game']
            self.assertNotIn('draw_pile', game)
            self.assertTrue(all(slot['card'] is None for hand in game['players'] for slot in hand if not slot['visible']))
        info = self.outsider.get(f'/api/lobbies/{self.id}').json()
        self.assertNotIn('game', info)

    def test_emotes_broadcast_sender_without_changing_turn_or_version(self):
        self.start()
        version = self.room.version
        game_before = {0: self.state()['game'], 1: self.state(self.guest)['game']}
        with self.host.websocket_connect(f'/ws/{self.id}') as host_ws:
            host_ws.receive_json()
            with self.guest.websocket_connect(f'/ws/{self.id}') as guest_ws:
                guest_ws.receive_json()
                host_ws.receive_json()
                response = self.guest.post(f'/api/lobbies/{self.id}/emote', json={'emote': 'shocked'})
                self.assertEqual(response.status_code, 200, response.text)
                for state in (response.json(), host_ws.receive_json(), guest_ws.receive_json()):
                    self.assertEqual(state['version'], version)
                    self.assertEqual(state['emotes'][0]['player'], 1)
                    self.assertEqual(state['emotes'][0]['id'], 'shocked')
                    self.assertGreater(state['emotes'][0]['remaining_ms'], 0)
                    self.assertLessEqual(state['emotes'][0]['remaining_ms'], 4000)
                    self.assertEqual(state['game'], game_before[state['viewer']])
                response = self.host.post(f'/api/lobbies/{self.id}/action', json={'action': 'draw', 'version': version})
                self.assertEqual(response.status_code, 200, response.text)

    def test_a_table_socket_cancelled_as_its_update_lands_passes_the_cancellation_on_unchanged(self):
        # Whatever closes a socket in the middle of its first update (a test client leaving,
        # the server shutting down) tells its own cancellation by the message, so the same
        # one must come back out. On Python 3.11 asyncio.wait_for inside gather lost it.
        self.start()
        room, sent = self.room, []

        async def table_socket():
            messages = asyncio.Queue()
            messages.put_nowait({'type': 'websocket.connect'})

            async def send(message):
                sent.append(message['type'])

            class Landing:
                """Another connection at the table: the socket is cancelled as its update lands."""
                async def send_json(self, state):
                    asyncio.get_running_loop().call_soon(handler.cancel, 'closing')

            room.clients[room.seats[1]] = {Landing()}
            scope = {'type': 'websocket', 'path': f'/ws/{room.id}', 'raw_path': f'/ws/{room.id}'.encode(),
                     'root_path': '', 'query_string': b'', 'scheme': 'ws', 'subprotocols': [],
                     'server': ('testserver', 80), 'client': ('testclient', 50000),
                     'headers': [(b'host', b'testserver'), (b'cookie', f'{COOKIE}={room.seats[0]}'.encode())]}
            handler = asyncio.ensure_future(self.app(scope, messages.get, send))
            with self.assertRaises(asyncio.CancelledError) as caught:
                await handler
            return caught.exception

        cancelled = asyncio.run(table_socket())
        self.assertIn('websocket.accept', sent)
        self.assertEqual(cancelled.args, ('closing',))
        self.assertNotIn(room.seats[0], [token for token, sockets in room.clients.items() if sockets])

    def test_emote_access_validation_and_independent_senders(self):
        self.create()
        path = f'/api/lobbies/{self.id}/emote'
        # (while the host waits for a guest too: see the waiting room's test)
        self.assertEqual(self.host.post(path, json={'emote': 'nervous'}).status_code, 200)
        self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Guest'})
        self.assertEqual(self.state()['emotes'], [])  # the game starts with none showing
        self.assertEqual(self.outsider.post(path, json={'emote': 'laughing'}).status_code, 403)
        self.assertEqual(self.host.post(path, json={'emote': '../../other'}).status_code, 422)
        self.assertEqual(self.host.post(path, json={'emote': 'laughing', 'player': 1}).status_code, 422)
        self.assertEqual(self.host.post(path, json={'emote': 'laughing'}).status_code, 200)
        self.assertEqual(self.host.post(path, json={'emote': 'nervous'}).status_code, 200)
        self.assertEqual(self.guest.post(path, json={'emote': 'nervous'}).status_code, 200)
        self.assertEqual(self.guest.post(path, json={'emote': 'luck'}).status_code, 200)  # "Good luck!"
        self.assertEqual(self.guest.post(path, json={'emote': 'tempo'}).status_code, 200)  # "Not my tempo"
        # ("Join Ranked!" is the No longer a casual flag's: held back until it is earned)
        self.assertEqual(self.guest.post(path, json={'emote': 'ranked'}).status_code, 403)
        self.assertEqual(self.guest.post(path, json={'emote': 'oops'}).status_code, 200)
        self.assertEqual(len(self.state()['emotes']), 2)
        # "Free MMR!" is a debug server's only
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': ''}):
            self.assertEqual(self.guest.post(path, json={'emote': 'freemmr'}).status_code, 403)
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            self.assertEqual(self.guest.post(path, json={'emote': 'freemmr'}).status_code, 200)
            self.assertIn('freemmr', [emote['id'] for emote in self.state()['emotes']])
        self.host.post(f'/api/lobbies/{self.id}/leave')
        self.assertEqual(self.guest.post(path, json={'emote': 'shocked'}).status_code, 409)

    def test_players_waiting_in_a_lobby_emote_beside_their_names(self):
        self.create(game_type='many')
        path = f'/api/lobbies/{self.id}'
        self.guest.post(f'{path}/join', json={'username': 'Guest'}).raise_for_status()
        self.outsider.post(f'{path}/join', json={'username': 'Third'}).raise_for_status()
        room = self.room
        self.assertEqual((room.status, room.game), ('waiting', None))
        version = room.version
        # everyone seated sees it, by its sender's seat; the table itself is unchanged
        with self.host.websocket_connect(f'/ws/{self.id}') as host_ws:
            host_ws.receive_json()
            sent = self.guest.post(f'{path}/emote', json={'emote': 'luck'})
            self.assertEqual(sent.status_code, 200, sent.text)
            for state in (sent.json(), host_ws.receive_json()):
                self.assertEqual([(item['player'], item['id']) for item in state['emotes']], [(1, 'luck')])
                self.assertEqual((state['status'], state['version'], state['game']), ('waiting', version, None))
        # a flag's emote still waits for its flag, and someone not seated has no say
        self.assertEqual(self.guest.post(f'{path}/emote', json={'emote': 'ranked'}).status_code, 403)
        stranger = TestClient(self.app)
        self.addCleanup(stranger.close)
        stranger.get('/api/session')
        self.assertEqual(stranger.post(f'{path}/emote', json={'emote': 'luck'}).status_code, 403)
        # nothing sent here counts toward Biggest yapper or the emote flag
        self.assertFalse(any(room.emote_counts))
        self.assertFalse(any(room.emote_spam))
        # someone leaving takes their emote along; the players after them keep theirs as they move up
        self.assertEqual(self.outsider.post(f'{path}/emote', json={'emote': 'wow'}).status_code, 200)
        self.guest.post(f'{path}/leave').raise_for_status()
        self.assertEqual([(item['player'], item['id']) for item in self.state()['emotes']], [(1, 'wow')])
        self.assertEqual(self.state()['names'][1], 'Third')
        # and the game begins with none showing
        self.guest.post(f'{path}/join', json={'username': 'Guest'}).raise_for_status()
        self.move('start')
        self.assertEqual(self.state()['emotes'], [])

    def test_same_emote_can_be_recast_rapidly_with_a_fresh_timer(self):
        self.start()
        path = f'/api/lobbies/{self.id}/emote'
        for sequence in range(1, 4):
            # Even an immediate repeat replays instead of waiting for expiry.
            response = self.host.post(path, json={'emote': 'laughing'})
            self.assertEqual(response.status_code, 200, response.text)
            current = response.json()['emotes']
            self.assertEqual(len(current), 1)
            self.assertEqual(current[0]['sequence'], sequence)
            self.assertEqual(current[0]['id'], 'laughing')
            self.assertGreater(current[0]['remaining_ms'], 3900)
            self.room.emotes[0]['expires_at'] = time.time() + 1

    def test_emotes_replace_expire_and_reset_on_new_round(self):
        self.start()
        path = f'/api/lobbies/{self.id}/emote'
        self.host.post(path, json={'emote': 'laughing'})
        first = self.state()['emotes'][0]['sequence']
        self.host.post(path, json={'emote': 'unamused'})
        current = self.state()['emotes']
        self.assertEqual(len(current), 1)
        self.assertGreater(current[0]['sequence'], first)
        self.assertEqual(current[0]['id'], 'unamused')
        self.room.emotes[0]['expires_at'] = time.time() - 1
        self.assertEqual(self.state()['emotes'], [])
        self.host.post(path, json={'emote': 'nervous'})
        self.room.start_round()
        self.assertEqual(self.state()['emotes'], [])

    def test_supplied_emote_images_are_served_and_solo_remains_playable(self):
        for name in ('unamused', 'shocked', 'laughing', 'cackling', 'nervous'):
            response = self.host.get(f'/static/emotes/{name}.png')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['content-type'], 'image/png')
        state = self.host.post('/api/solo', json={}).json()
        response = self.host.post(f"/api/lobbies/{state['id']}/emote", json={'emote': 'laughing'})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['solo'])
        for text in ('thanks', 'oops', 'wow'):
            response = self.host.post(f"/api/lobbies/{state['id']}/emote", json={'emote': text})
            self.assertEqual(response.status_code, 200, text)
            self.assertEqual([emote['id'] for emote in response.json()['emotes']], [text])
        for retired in ('good_game', 'gg ez'):
            self.assertEqual(self.host.post(f"/api/lobbies/{state['id']}/emote", json={'emote': retired}).status_code, 422)
        self.assertEqual(self.host.get('/api/history').json()['matches'], [])

    def test_roman_fives_public_state_agrees_with_final_scores(self):
        self.start(rules={'roman_fives': True, 'king_queen': True, 'ripped_five': True, 'holdem': True, 'tricky_straights': True})
        self.room.game.players[1] = [Slot(Card(rank, suit), True) for rank, suit in zip([3, 5, 8, 10, 12, 13], 'SHDCSH')]
        for ranks, cancelled_column in (([1, 4, 1, 5, 11, 1], 3), ([8, 4, 2, 3, 4, 10], 2)):
            with self.subTest(ranks=ranks):
                self.room.game.players[0] = [Slot(Card(rank, suit), True) for rank, suit in zip(ranks, 'SHDCSH')]
                public = self.state()['game']
                self.assertIn('V2 /2', public['effects'][0])
                self.assertTrue(any(effect.startswith(f'Column {cancelled_column} pair: 0') for effect in public['effects'][0]))
                self.assertEqual(public['effect_totals'][0], 10)
                for rank, slot in zip(ranks, public['players'][0]):
                    self.assertEqual(slot['card']['rank'], rank)
                    self.assertEqual(slot['card']['points'], -2 if rank == 2 else min(rank, 10))
                self.room.game.phase = 'over'
                self.room.record_result()
                final = self.state()['game']
                self.assertEqual(final['scores'][0], 10)
                self.assertEqual(final['effect_totals'][0], 10)
                self.room.game.phase = 'choose'
                self.room.status = 'playing'
                self.room.round_recorded = False

    def test_draw_discard_and_visible_or_hidden_swap_paths(self):
        self.start()
        old_hand = self.state()['game']['players'][0]
        self.move('draw')
        self.move('swap', index=6, status=422)
        self.move('discard')
        self.assertEqual(self.state()['game']['players'][0], old_hand)
        self.assertEqual(self.room.game.current, 1)
        self.move('draw', self.guest)
        held = self.room.game.held_card
        self.move('swap', self.guest, index=0)
        self.assertEqual(self.room.game.players[1][0].card, held)
        self.move('draw')
        self.move('flip', index=2)
        self.move('swap', index=1, status=422)
        self.move('swap', index=2)
        self.move('draw', self.guest)
        held = self.room.game.held_card
        self.move('swap', self.guest, index=3)
        self.assertEqual(self.room.game.players[1][3].card, held)
        self.assertTrue(self.room.game.players[1][3].visible)

    def test_stale_and_malformed_moves_do_not_change_game(self):
        self.start()
        version = self.room.version
        self.move('draw')
        response = self.host.post(f'/api/lobbies/{self.id}/action', json={'action': 'discard', 'version': version})
        self.assertEqual(response.status_code, 409)
        before = self.state()
        for body in ({'action': 'swap', 'index': True}, {'action': 'swap', 'index': 6}, {'action': 'flip'}, {'action': 'invented'}):
            response = self.host.post(f'/api/lobbies/{self.id}/action', json={'version': self.room.version, **body})
            self.assertEqual(response.status_code, 422)
            self.assertEqual(before, self.state())
        self.move('set_rule', rule='royal_pairs', enabled=True, status=403)

    def test_beggars_decision_belongs_to_opponent_and_resumes(self):
        self.start(rules={'beggars': True})
        game = self.room.game
        game.players = [
            [Slot(Card(rank, 'S'), i < 2) for i, rank in enumerate([3, 4, 5, 6, 7, 8])],
            [Slot(Card(rank, 'H'), i < 2) for i, rank in enumerate([12, 11, 9, 10, 1, 2])],
        ]
        state = self.move('flip', index=2)
        self.assertEqual(state['game']['phase'], 'guess')
        self.assertEqual(state['game']['players'][0][2]['card'], None)
        self.move('guess', rank=5, status=403)
        guessed = self.move('guess', self.guest, rank=5)
        self.assertEqual(guessed['game']['phase'], 'guess_trade')
        self.move('swap', refs=[[1, 0], [0, 0]], status=403)
        traded = self.move('swap', self.guest, refs=[[1, 0], [0, 0]])
        self.assertEqual(traded['game']['decision_player'], 0)
        self.assertEqual(traded['game']['phase'], 'revealed')
        self.move('end_turn')

    def test_bonus_can_move_opponent_and_pile_without_exposing_hidden_card(self):
        self.start(rules={'royal_pairs': True})
        game = self.room.game
        game.players[0][0] = Slot(Card(12, 'S'), True)
        game.players[0][3] = Slot(Card(12, 'H'), True)
        self.move('draw')
        bonus = self.move('discard')
        self.assertTrue(bonus['game']['legal']['bonus'])
        self.move('swap', refs=[['draw', None], ['draw', None]], status=422)
        self.move('swap', refs=[[2, 0], ['discard', None]], status=422)
        hidden = game.players[1][2].card
        done = self.move('swap', refs=[[1, 2], ['draw', None]])
        self.assertEqual(game.draw_pile[-1], hidden)
        self.assertIsNone(done['game']['players'][1][2]['card'])

    def test_four_kind_api_offers_arrangement_and_resumes_turn(self):
        self.start(rules={'four_kind': True})
        game = self.room.game
        game.players[0] = [Slot(Card(rank, suit), visible) for rank, suit, visible in
                           [(9, 'S', True), (9, 'H', True), (9, 'D', False), (9, 'C', True), (3, 'S', False), (4, 'S', False)]]
        self.move('flip', index=2)
        self.assertEqual(self.state()['game']['phase'], 'arrange')
        self.move('arrange', self.guest, columns=[0, 1], status=403)
        state = self.move('arrange', columns=[0, 1])
        self.assertEqual(state['game']['phase'], 'revealed')
        self.assertEqual(sum(slot.visible for slot in game.players[0]), 4)
        self.move('end_turn')

    def test_final_turn_records_result_once_and_both_ready_for_next(self):
        self.start(first='alternate', best_of=3)
        game = self.room.game
        for i in (2, 3, 4):
            game.players[0][i].visible = True
        self.move('flip', index=5)
        self.assertEqual(self.room.history, [])
        self.move('end_turn')
        self.assertTrue(self.state(self.guest)['game']['final_turn'])
        self.move('draw', self.guest)
        result = self.move('discard', self.guest)
        self.assertEqual(len(result['history']), 1)
        self.assertEqual(result['status'], 'round_over')
        self.assertTrue(all(slot['card'] for hand in result['game']['players'] for slot in hand))
        self.move('discard', self.guest, status=409)
        self.move('next_round')
        self.assertEqual(self.room.status, 'round_over')
        next_state = self.move('next_round', self.guest)
        self.assertEqual(next_state['game']['phase'], 'setup')
        self.assertEqual(next_state['game']['first_player'], 1)
        self.assertEqual(len(next_state['history']), 1)

    def test_final_scoring_waits_for_each_players_forced_reveal_bonus(self):
        self.start(best_of=3, rules={'royal_pairs': True})
        game = self.room.game
        game.players = [
            [Slot(Card(rank, suit), index != 3) for index, (rank, suit) in enumerate(
                [(12, 'H'), (3, 'H'), (4, 'H'), (12, 'S'), (5, 'H'), (6, 'H')])],
            [Slot(Card(rank, suit), index != 3) for index, (rank, suit) in enumerate(
                [(11, 'H'), (7, 'H'), (8, 'H'), (11, 'S'), (9, 'H'), (10, 'H')])],
        ]
        game.current, game.finisher, game.final_player, game.is_final_turn = 1, 0, 1, True
        self.move('draw', self.guest)
        pending = self.move('discard', self.guest)
        self.assertEqual(pending['status'], 'playing')
        self.assertTrue(pending['game']['legal']['bonus'])
        self.assertEqual(pending['history'], [])
        self.move('swap', refs=[[0, 0], [0, 1]], status=403)
        next_player = self.move('swap', self.guest, refs=[[0, 0], [0, 1]])
        self.assertEqual(next_player['game']['decision_player'], 0)
        self.assertEqual(next_player['history'], [])
        completed = self.move('swap', refs=[[0, 0], [0, 1]])
        self.assertEqual(completed['status'], 'round_over')
        self.assertEqual(len(completed['history']), 1)
        self.assertEqual(completed['history'][0]['scores'], [game.score(0), game.score(1)])
        self.move('swap', refs=[[0, 0], [0, 1]], status=409)

    def test_websocket_broadcast_reconnect_and_nonmember_rejection(self):
        self.create()
        with self.host.websocket_connect(f'/ws/{self.id}') as ws:
            self.assertTrue(ws.receive_json()['connected'][0])
            self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'})
            joined = ws.receive_json()
            self.assertEqual(joined['players'], 2)
            self.assertEqual(joined['status'], 'playing')
            self.assertEqual(joined['game']['phase'], 'setup')
        with self.host.websocket_connect(f'/ws/{self.id}') as ws:
            state = ws.receive_json()
            self.assertEqual(state['viewer'], 0)
            self.assertEqual(state['game']['phase'], 'setup')
            ws.send_text('ping')
            self.assertEqual(ws.receive_json()['version'], self.room.version)
        with self.assertRaises(WebSocketDisconnect):
            with self.outsider.websocket_connect(f'/ws/{self.id}'):
                pass
        with self.assertRaises(WebSocketDisconnect):
            with self.host.websocket_connect(f'/ws/{self.id}', headers={'Origin': 'https://evil.invalid'}):
                pass

    def test_leaving_an_automatically_started_table_closes_it(self):
        self.create()
        joined = self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'})
        self.assertEqual(joined.json()['status'], 'playing')
        self.guest.post(f'/api/lobbies/{self.id}/leave')
        self.assertEqual(self.state()['status'], 'closed')
        self.assertEqual(self.outsider.post(f'/api/lobbies/{self.id}/join', json={'username': 'New guest'}).status_code, 409)
        self.move('draw', status=409)
        self.assertEqual(self.host.get('/api/lobbies').json(), [])

    def test_repeated_join_and_reconnect_do_not_restart_the_round(self):
        self.create()
        path = f'/api/lobbies/{self.id}/join'
        self.guest.post(path, json={'username': 'Sam'}).raise_for_status()
        self.move('flip', self.guest, index=4)
        before = self.state(self.guest)
        game = self.room.game
        repeated = self.guest.post(path, json={'username': 'Other name'})
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json(), before)
        self.assertIs(self.room.game, game)
        self.assertEqual(self.room.game.visible_count(1), 1)

    def test_invalid_settings_and_cross_origin_requests(self):
        for body in ({'best_of': 2}, {'best_of': True}, {'username': '   '}, {'rules': {'not_a_rule': True}}, {'first': 'other'}):
            self.assertEqual(self.host.post('/api/lobbies', json=body).status_code, 422)
        self.assertEqual(self.host.post('/api/lobbies', json={}, headers={'Origin': 'https://evil.invalid'}).status_code, 403)
        self.assertEqual(TestClient(self.app).post('/api/lobbies', json={}).status_code, 401)

    def test_select_all_rules_is_atomic_and_only_editable_before_the_first_solo_flip(self):
        state = self.host.post('/api/solo', json={}).json()
        self.id, self.room = state['id'], self.store.rooms[state['id']]
        all_rules = dict.fromkeys(Rules.__dataclass_fields__, True)
        selected = self.move('set_rules', rules=all_rules)
        self.assertTrue(all(selected['rules'].values()))
        self.assertTrue(all(on for key, on in vars(self.room.game.rules).items() if key != 'royal_only'))
        before = self.state()
        self.move('set_rules', rules={'not_a_rule': True}, status=422)
        self.move('set_rules', status=422)
        self.assertEqual(before, self.state())
        self.move('set_rules', rules={})
        self.assertFalse(any(self.state()['rules'].values()))
        # fixed from your first flip on, even before the second
        self.move('flip', index=0)
        self.move('set_rules', rules=all_rules, status=409)
        self.move('flip', index=1)
        self.move('set_rules', rules={}, status=403)
        self.host.post(f'/api/lobbies/{self.id}/leave').raise_for_status()
        self.start()
        self.move('set_rules', rules=all_rules, status=403)

    def test_solo_match_lengths_and_start_policies_are_honored(self):
        for best_of in (1, 3, 5, 7, 9):
            for first, expected in (('host', 0), ('guest', 1), ('alternate', 0), ('random', 1), ('winner', 0), ('loser', 0)):
                with self.subTest(best_of=best_of, first=first), patch('server.secrets.randbelow', return_value=1):
                    response = self.host.post('/api/solo', json={'best_of': best_of, 'first': first})
                    self.assertEqual(response.status_code, 200, response.text)
                    state = response.json()
                    self.assertEqual(state['best_of'], best_of)
                    self.assertEqual(state['target'], best_of // 2 + 1)
                    self.assertEqual(state['first'], first)
                    self.assertEqual(state['game']['first_player'], expected)
                    self.host.post(f"/api/lobbies/{state['id']}/leave").raise_for_status()
        state = self.host.post('/api/solo', json={}).json()
        self.assertEqual((state['best_of'], state['first']), (1, 'host'))

    def test_solo_rejects_invalid_match_settings(self):
        for body in ({'best_of': 2}, {'best_of': 0}, {'best_of': 10}, {'best_of': True}, {'first': 'other'}):
            self.assertEqual(self.host.post('/api/solo', json=body).status_code, 422)
        self.assertIsNone(self.host.get('/api/session').json()['room_id'])

    def test_bot_first_starts_after_human_opening_flips(self):
        state = self.host.post('/api/solo', json={'first': 'guest', 'best_of': 3}).json()
        self.id, self.room = state['id'], self.store.rooms[state['id']]
        self.move('flip', index=0)
        state = self.move('flip', index=1)
        self.assertEqual(state['game']['first_player'], 1)
        self.assertEqual(state['game']['current'], 1)
        self.assertEqual(self.room.game.visible_count(1), 2)
        self.move('draw', status=403)
        for _ in range(50):
            if self.state()['game']['current'] == 0:
                break
            time.sleep(0.1)
        self.assertEqual(self.room.game.current, 0)
        self.assertGreater(self.room.game.turns, 0)

    def test_debug_menu_changes_a_practice_game_and_keeps_it_off_the_record(self):
        state = self.host.post('/api/solo', json={'first': 'host', 'best_of': 3, 'practice': True}).json()
        self.id, self.room = state['id'], self.store.rooms[state['id']]
        url = f'/api/debug/practice/{self.id}'
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': ''}):
            self.assertEqual(self.host.post(url, json={'op': 'end'}).status_code, 404)
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            self.assertEqual(self.outsider.post(url, json={'op': 'end'}).status_code, 403)
            game = self.room.game
            hidden = game.players[1][5].visible
            self.assertEqual(self.host.post(url, json={'op': 'flip', 'ref': [1, 5]}).status_code, 200)
            self.assertNotEqual(game.players[1][5].visible, hidden)
            self.host.post(url, json={'op': 'set', 'ref': [0, 0], 'rank': 5, 'suit': 'D'})
            self.assertEqual((game.players[0][0].card.rank, game.players[0][0].card.suit), (5, 'D'))
            # a fresh Queen pair turned over at the end would earn a bonus swap; ending skips it
            for index, suit in ((1, 'H'), (4, 'S')):
                self.host.post(url, json={'op': 'set', 'ref': [0, index], 'rank': 12, 'suit': suit})
            state = self.host.post(url, json={'op': 'end'}).json()
        self.assertEqual(state['game']['phase'], 'over')
        self.assertTrue(all(slot.visible for hand in game.players for slot in hand))
        self.assertEqual(len(self.room.history), 1)
        self.assertLessEqual(self.room.history[0]['started_at'], self.room.history[0]['ended_at'])  # for time played
        self.assertEqual(self.store.history.results(), [])  # an edited game is never saved

    def test_debug_tools_work_on_the_8_bot_debug_table(self):
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            state = self.host.post('/api/debug/bot-table', json={}).json()
            self.assertTrue(state['debug_table'])
            room = self.store.rooms[state['id']]
            url = f'/api/debug/practice/{room.id}'
            self.assertEqual(self.outsider.post(url, json={'op': 'flip', 'ref': [3, 5]}).status_code, 403)
            hidden = room.game.players[3][5].visible
            self.assertEqual(self.host.post(url, json={'op': 'flip', 'ref': [3, 5]}).status_code, 200)
            self.assertNotEqual(room.game.players[3][5].visible, hidden)
            self.assertEqual(self.host.post(url, json={'op': 'end'}).json()['game']['phase'], 'over')
        # an ordinary table has no debug flag
        self.assertFalse(self.guest.post('/api/solo', json={}).json()['debug_table'])

    def test_spectators_watch_any_game_send_emotes_and_follow_the_players(self):
        state = self.host.post('/api/solo', json={'practice': True}).json()
        room = self.store.rooms[state['id']]
        games = self.guest.get('/api/spectate').json()
        self.assertEqual([game['id'] for game in games], [room.id])
        # its card says when anything last happened at the table: the deal, then each move
        room.started_at = room.round_started_at = time.time() - 3600
        room.moved_at = 0.0
        self.assertEqual(self.guest.get('/api/spectate').json()[0]['active_at'], room.round_started_at)
        room.moved_at = time.time() - 60
        self.assertEqual(self.guest.get('/api/spectate').json()[0]['active_at'], room.moved_at)
        # the Spectate tile's red count: someone else's game in play, never your own
        presence = lambda client: client.post('/api/presence', json={'username': 'Sam'}).json()['spectatable_games']
        self.assertEqual((presence(self.guest), presence(self.host)), (1, 0))
        watched = self.guest.post(f'/api/spectate/{room.id}').json()
        self.assertTrue(watched['spectator'])
        self.assertEqual(watched['viewer'], 0)
        legal = watched['game']['legal']
        self.assertFalse(any(legal[key] for key in ('flip', 'swap', 'draw', 'discard', 'end_turn', 'bonus', 'guess')))
        # a spectator can't move, but can emote, as "Spectator"
        self.assertEqual(self.guest.post(f'/api/lobbies/{room.id}/action', json={'action': 'draw', 'version': room.version}).status_code, 403)
        after = self.guest.post(f'/api/lobbies/{room.id}/emote', json={'emote': 'wow'}).json()
        self.assertEqual([(emote['player'], emote['seat'], emote['name']) for emote in after['emotes']], [('spectator:0', 0, 'Sam')])
        with self.guest.websocket_connect(f'/ws/{room.id}') as socket:
            socket.send_text('ping')
            self.assertTrue(socket.receive_json()['spectator'])
            # each player's chance of winning follows a moment later, for spectators only
            odds = None
            for _ in range(4):
                odds = odds or socket.receive_json()['odds']
            self.assertEqual(len(odds), 2)
            self.assertAlmostEqual(sum(odds), 100, delta=0.5)
            self.assertIsNone(self.host.get(f'/api/lobbies/{room.id}/state').json()['odds'])
            # the host can turn these off, separately from score previews
            from server import odds_stale, spectator_odds
            room.solo, room.score_preview, room.odds_key = False, False, None
            self.assertTrue(odds_stale(room))
            room.show_odds = False
            self.assertIsNone(spectator_odds(room))
            self.assertFalse(odds_stale(room))
            room.solo, room.show_odds = True, True
            self.assertTrue(odds_stale(room))
            # a second spectator gets the next row, so both can cheer at once
            self.outsider.post(f'/api/spectate/{room.id}')
            with self.outsider.websocket_connect(f'/ws/{room.id}') as other:
                other.send_text('ping')
                other.receive_json()
                self.assertEqual(sorted(room.watch_slots.values()), [0, 1])
                emotes = self.outsider.post(f'/api/lobbies/{room.id}/emote', json={'emote': 'luck'}).json()['emotes']
                self.assertEqual(sorted(emote['player'] for emote in emotes), ['spectator:0', 'spectator:1'])
        # the player leaves and starts again: the spectator follows them to the new table
        self.host.post(f'/api/lobbies/{room.id}/leave')
        new = self.host.post('/api/solo', json={'practice': True}).json()
        self.assertNotEqual(new['id'], room.id)
        followed = self.guest.post('/api/spectate-follow').json()
        self.assertEqual((followed['id'], followed['spectator']), (new['id'], True))
        self.guest.post('/api/spectate-stop')
        self.assertEqual(self.guest.post('/api/spectate-follow').status_code, 404)

    def test_pass_and_play_moves_for_whoever_is_up_on_one_device(self):
        # each player's own name and avatar, and rules of the table's choosing
        self.assertEqual(self.host.post('/api/pass-play', json={'names': ['Ann', 'Ben'], 'avatars': ['nope']}).status_code, 422)
        custom = self.host.post('/api/pass-play', json={'names': ['Ann', 'Ben'], 'avatars': ['cat', 'dog'], 'house_rules': False,
                                                        'rules': {'v10': True}, 'first': 'guest'}).json()
        self.assertEqual((custom['avatars'], custom['house_rules'], custom['rules']['v10'], custom['rules']['royal_pairs'], custom['first']),
                         (['cat', 'dog'], False, True, False, 'guest'))
        self.host.post(f"/api/lobbies/{custom['id']}/leave")
        state = self.host.post('/api/pass-play', json={'names': ['Ann', 'Ben', 'Cy'], 'avatars': ['cat']}).json()
        room = self.store.rooms[state['id']]
        self.assertTrue(state['local'])
        self.assertEqual((room.house_rules, room.history_store, len(room.seats)), (True, None, 3))
        self.assertEqual(state['avatars'][0], 'cat')
        self.assertEqual(len(set(state['avatars'])), 3)  # the others get ones nobody else has
        self.assertNotIn(room.id, [lobby['id'] for lobby in self.guest.get('/api/lobbies').json()])
        act = lambda action, **extra: self.host.post(f'/api/lobbies/{room.id}/action',
                                                     json={'action': action, 'version': room.version, **extra})
        # opening flips go round the table, two each, all from this one device
        for player in room.game.turn_order:
            self.assertEqual(self.host.get(f'/api/lobbies/{room.id}/state').json()['viewer'], player)
            for index in (0, 1):
                self.assertEqual(act('flip', index=index).status_code, 200)
        game = room.game
        self.assertTrue(all(game.visible_count(p) == 2 for p in range(3)))
        # then each turn is played by whoever's turn it is
        for _ in range(3):
            up = game.decision_player
            self.assertEqual(self.host.get(f'/api/lobbies/{room.id}/state').json()['viewer'], up)
            hidden = next(i for i, slot in enumerate(game.players[up]) if not slot.visible)
            self.assertEqual(act('flip', index=hidden).status_code, 200)
            if game.phase == 'revealed':
                act('end_turn')
            self.assertNotEqual(game.decision_player, up)
        # every seat counts as at the table, and a finished game readies everyone at once
        self.assertTrue(all(self.host.get(f'/api/lobbies/{room.id}/state').json()['connected']))
        game.phase, room.status = 'over', 'playing'
        room.record_result()
        self.assertEqual(act('next_round').status_code, 200)
        self.assertEqual(room.status, 'playing')

    def test_solo_series_ties_next_round_champion_and_rematch(self):
        state = self.host.post('/api/solo', json={'first': 'alternate', 'best_of': 3, 'rules': {'roman_fives': True}}).json()
        self.id, self.room = state['id'], self.store.rooms[state['id']]
        old_match_id = self.room.match_id
        for index, (scores, wins) in enumerate((([1, 9], [1, 0]), ([2, 2], [1, 0]), ([8, 1], [1, 1]), ([0, 5], [2, 1]))):
            self.assertEqual(self.room.game.first_player, index % 2)
            self.assertTrue(self.room.game.rules.roman_fives)
            self.room.game.phase = 'over'
            with patch.object(self.room.game, 'score', side_effect=lambda player, visible_only=False: scores[player]):
                self.room.record_result()
                state = self.state()
            self.assertEqual(state['wins'], wins)
            self.assertEqual(state['history'][-1]['scores'], scores)
            if index < 3:
                self.assertEqual(state['status'], 'round_over')
                next_state = self.move('next_round')
                self.assertEqual(next_state['status'], 'playing')
                self.assertEqual(next_state['game']['phase'], 'setup')
        self.assertEqual(state['status'], 'finished')
        self.assertEqual(state['champion'], 0)
        self.move('next_round', status=409)
        state = self.move('rematch')
        self.assertEqual((state['best_of'], state['first'], state['target']), (3, 'alternate', 2))
        self.assertEqual(state['wins'], [0, 0])
        self.assertEqual(state['history'], [])
        self.assertEqual(state['game']['phase'], 'setup')
        self.assertNotEqual(old_match_id, self.room.match_id)
        matches = self.host.get('/api/history').json()['matches']
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]['id'], old_match_id)
        self.assertTrue(matches[0]['solo'])
        self.assertEqual(matches[0]['best_of'], 3)
        self.assertEqual(matches[0]['names'][1], 'Golfbot')
        self.assertEqual(matches[0]['status'], 'finished')
        self.assertEqual(matches[0]['winner'], 0)
        self.assertEqual(matches[0]['wins'], [2, 1])
        self.assertEqual(matches[0]['points'], [11, 17])
        self.assertEqual(len(matches[0]['rounds']), 4)

    def test_bot_search_does_not_block_emotes_and_ignores_left_tables(self):
        entered, release = Event(), Event()

        async def thinking(position):
            self.assertTrue(all(slot.card is None for hand in position.players for slot in hand if not slot.visible))
            self.assertTrue(all(card is None for card in position.draw_pile))
            entered.set()
            await asyncio.to_thread(release.wait, 5)
            return ('draw',)

        with patch('server.BotWorkers.choose', side_effect=thinking):
            state = self.host.post('/api/solo', json={'first': 'guest'}).json()
            self.id, self.room = state['id'], self.store.rooms[state['id']]
            self.move('flip', index=0)
            self.move('flip', index=1)
            try:
                self.assertTrue(entered.wait(3))
                version = self.room.version
                response = self.host.post(f'/api/lobbies/{self.id}/emote', json={'emote': 'shocked'})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['version'], version)
                self.host.post(f'/api/lobbies/{self.id}/leave').raise_for_status()
                self.assertEqual(self.room.status, 'closed')
                self.assertIsNone(self.room.game.held_card)
            finally:
                release.set()

    def test_failed_or_invalid_bot_search_still_completes_its_turn(self):
        for failure in (RuntimeError('failed search'), None, ('invented',)):
            with self.subTest(failure=failure), patch('server.BotWorkers.choose', side_effect=failure if isinstance(failure, Exception) else None,
                                                      return_value=failure if not isinstance(failure, Exception) else None):
                state = self.host.post('/api/solo', json={'first': 'guest'}).json()
                self.id, self.room = state['id'], self.store.rooms[state['id']]
                self.move('flip', index=0)
                self.move('flip', index=1)
                deadline = time.monotonic() + 4
                while self.room.game.current == 1 and time.monotonic() < deadline:
                    time.sleep(.02)
                self.assertEqual(self.room.game.current, 0)
                self.assertGreater(self.room.game.turns, 0)
                self.host.post(f'/api/lobbies/{self.id}/leave').raise_for_status()

    def test_stale_bot_result_retries_and_state_read_restarts_a_stalled_turn(self):
        calls = []

        async def changed_position(position):
            calls.append(position.phase)
            if len(calls) == 1:
                self.room.version += 1
            return ('draw',) if position.phase == 'choose' else ('discard',)

        with patch('server.BotWorkers.choose', side_effect=changed_position):
            state = self.host.post('/api/solo', json={}).json()
            self.id, self.room = state['id'], self.store.rooms[state['id']]
            self.move('flip', index=0)
            self.move('flip', index=1)
            # Simulate a table whose old bot task exited without completing.
            self.room.game.current = 1
            self.assertIsNone(self.room.bot_task)
            self.state()
            deadline = time.monotonic() + 4
            while self.room.game.current == 1 and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertEqual(self.room.game.current, 0)
            self.assertEqual(calls, ['choose', 'choose', 'drawn'])

    def test_solo_preserves_rules_and_computer_turn(self):
        response = self.host.post('/api/solo', json={'username': 'Alex'})
        self.id = response.json()['id']
        self.room = self.store.rooms[self.id]
        self.move('set_rule', rule='king_queen', enabled=True)
        self.move('flip', index=0)
        self.move('flip', index=1)
        self.assertEqual(self.room.game.visible_count(1), 2)
        self.move('draw')
        self.move('discard')
        for _ in range(50):
            if self.state()['game']['current'] == 0:
                break
            time.sleep(0.1)
        self.assertEqual(self.room.game.current, 0)
        self.assertTrue(self.room.game.rules.king_queen)
        self.assertEqual(self.host.get('/api/lobbies').json(), [])


class MatchTests(unittest.TestCase):
    def room(self, first='alternate'):
        return Room('id', 'Table', Rules(), 3, first, False, ['host', 'guest'], ['Host', 'Guest'])

    def test_start_policies(self):
        for policy, expected in [('host', 0), ('guest', 1), ('alternate', 1), ('winner', 1), ('loser', 0)]:
            room = self.room(policy)
            room.history = [{'round': 1}]
            room.last_winner = 1
            room.start_round()
            self.assertEqual(room.game.first_player, expected)
        for chosen in (0, 1):
            room = self.room('random')
            with patch('server.secrets.randbelow', return_value=chosen):
                room.start_round()
            self.assertEqual(room.game.first_player, chosen)

    def test_ties_and_first_to_target_then_rematch(self):
        room = self.room()
        for scores, expected in [([10, 10], [0, 0]), ([0, 12], [1, 0]), ([-3, 5], [2, 0])]:
            room.start_round()
            room.game.phase = 'over'
            room.game.score = lambda p, scores=scores: scores[p]
            room.record_result()
            room.record_result()
            self.assertEqual(room.wins, expected)
        self.assertEqual(len(room.history), 3)
        self.assertEqual(room.status, 'finished')
        self.assertEqual(room.champion, 0)
        apply_move(room, 'host', Move(action='rematch', version=room.version))
        self.assertEqual(room.history, [])
        self.assertEqual(room.status, 'playing')
        self.assertEqual(room.game.phase, 'setup')
        self.assertEqual(room.ready, [False, False])

    def test_a_guest_can_start_the_rematch_once_the_series_is_over(self):
        room = self.room()
        finish = lambda scores: (room.start_round(), setattr(room.game, 'phase', 'over'),
                                 setattr(room.game, 'score', lambda p: scores[p]), room.record_result())
        finish([2, 9])
        # one game in: the series is still on, and only the host could start it over
        self.assertEqual(room.status, 'round_over')
        with self.assertRaises(HTTPException) as refused:
            apply_move(room, 'guest', Move(action='rematch', version=room.version))
        self.assertEqual(refused.exception.status_code, 409)
        finish([1, 8])
        self.assertEqual((room.status, room.champion), ('finished', 0))
        old = room.match_id
        apply_move(room, 'guest', Move(action='rematch', version=room.version))
        self.assertEqual((room.status, room.history, room.wins, room.champion), ('playing', [], [0, 0], None))
        self.assertNotEqual(room.match_id, old)

    def test_disconnected_room_cleanup(self):
        store = Store()
        self.addCleanup(store.history.close)
        room = self.room()
        room.touched = time.time() - 13 * 3600
        room.clients = {'host': set()}
        store.rooms[room.id] = room
        store.cleanup()
        self.assertNotIn(room.id, store.rooms)

    def test_all_rules_multiplayer_simulations_obey_roles_and_preserve_cards(self):
        rng = random.Random(153)
        for seed in range(50):
            room = self.room()
            room.rules = Rules(**{key: True for key in Rules.__dataclass_fields__})
            room.game = GolfGame(seed=seed, rules=room.rules, multiplayer=True, first_player=seed % 2)
            room.status = 'playing'
            for seat, token in enumerate(room.seats):
                for index in (0, 1):
                    apply_move(room, token, Move(action='flip', version=room.version, index=index))
            for _ in range(300):
                game = room.game
                if room.status != 'playing':
                    break
                token = room.seats[game.decision_player]
                public = snapshot(room, token)['game']
                phase = game.phase
                args = {}
                if phase == 'choose':
                    hidden = public['legal']['flip']
                    action = 'flip' if hidden else 'draw'
                    if hidden:
                        args['index'] = rng.choice(hidden)
                elif phase == 'revealed':
                    action = 'end_turn'
                elif phase in ('drawn', 'drawn_revealed'):
                    action = 'discard'
                elif phase == 'guess':
                    action = 'guess'
                    args['rank'] = rng.randint(1, 13)
                elif phase == 'guess_trade':
                    action = 'swap'
                    args['refs'] = [list(public['legal']['trade'][0][0]), list(public['legal']['trade'][1][0])]
                elif phase == 'arrange':
                    action = 'arrange'
                    args['columns'] = rng.choice(public['legal']['arrange']) if public['legal']['arrange'] else None
                elif phase == 'bonus':
                    action = 'swap'
                    args['refs'] = [list(ref) for ref in rng.sample(game.movable_refs(), 2)]
                elif phase == 'socialism':
                    action = 'swap'
                    args['refs'] = [list(rng.choice(public['legal']['trade'][0])), list(rng.choice(public['legal']['trade'][1]))]
                elif phase in ('peek', 'lock', 'burn'):
                    action = 'pick'
                    args['refs'] = [list(rng.choice(public['legal']['pick']))]
                else:
                    self.fail(f'Unexpected phase {phase}')
                apply_move(room, token, Move(action=action, version=room.version, **args))
                cards = ([slot.card for hand in game.players for slot in hand if not slot.card.burned]
                         + game.draw_pile + game.discard_pile + game.burned_cards)
                if game.held_card:
                    cards.append(game.held_card)
                self.assertEqual(len(cards), 52)
                self.assertEqual(len(set(cards)), 52)
            self.assertNotEqual(room.status, 'playing', f'Seed {seed} did not finish')


if __name__ == '__main__':
    unittest.main()
