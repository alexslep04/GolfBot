"""Rule Bonanza and Fog of War: limited-time modes queued for as Quick Play is."""
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import drops
import limited_modes
from game import RULE_OPTIONS, Rules
from match_settings import HOUSE_VERSION, house_rules
from server import Store, create_app

CLOSED = {'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7, 'released': False}
OPEN = {'open': True, 'opens_in': 0, 'closes_in': 3600, 'days': 7, 'released': True}


class ModeTests(unittest.TestCase):
    def test_there_are_two_and_neither_is_released(self):
        self.assertEqual(list(limited_modes.MODES), ['bonanza', 'fog'])
        self.assertEqual([mode.name for mode in limited_modes.MODES.values()], ['Rule Bonanza', 'Fog of War'])
        for mode in limited_modes.MODES.values():
            self.assertFalse(mode.RELEASED)
            self.assertEqual(mode.window(mode.OPENS_AT + 60), CLOSED)
            self.assertTrue(mode.window(mode.OPENS_AT - 60, always=True)['open'])
            # (and nobody is told it is out)
            self.assertFalse([key for key in drops.due(mode.OPENS_AT + 60) if key.startswith('ltm:') and mode.key in key])
        self.assertEqual(list(limited_modes.windows(0, always=True)), ['bonanza', 'fog'])

    def test_released_each_is_out_for_a_week_and_announced(self):
        for key, drop, title, body in (
                ('bonanza', 'ltm:rule_bonanza:2027-01-04', 'Rule Bonanza is out now!', 'A limited-time mode: Every rule in the game, all at once.'),
                ('fog', 'ltm:fog_of_war:2027-01-04', 'Fog of War is out now!', "A limited-time mode: Play without ever seeing your opponent's cards.")):
            mode = limited_modes.MODES[key]
            with patch.object(mode, 'RELEASED', True):
                before = mode.window(mode.OPENS_AT - 60)
                self.assertEqual((before['open'], before['opens_in'], before['released']), (False, 60, True))
                self.assertTrue(mode.window(mode.OPENS_AT)['open'])
                self.assertFalse(mode.window(mode.CLOSES_AT)['open'])
                self.assertEqual(mode.CLOSES_AT - mode.OPENS_AT, 7 * 86400)
                self.assertNotIn(drop, drops.due(mode.OPENS_AT - 1))
                told = drops.due(mode.OPENS_AT + 1)[drop]
                self.assertEqual((told['title'], told['body'], told['tag']), (title, body, f"golf-ltm-{drop.split(':')[1]}"))

    def test_bonanza_deals_every_rule_and_fog_the_house_rules(self):
        rules = limited_modes.MODES['bonanza'].rules()
        self.assertEqual({key for key, on in vars(rules).items() if on is True}, {key for key, _ in RULE_OPTIONS})
        self.assertEqual(rules.royal_only, '')
        self.assertEqual(limited_modes.MODES['fog'].rules(), Rules(**house_rules()))
        self.assertEqual((limited_modes.MODES['bonanza'].house_rules, limited_modes.MODES['fog'].house_rules), (False, True))
        # (the rules are read when a game is dealt: one added to the game later is dealt too)
        with patch('game.RULE_OPTIONS', RULE_OPTIONS[:3]):
            dealt = limited_modes.MODES['bonanza'].rules()
            self.assertEqual({key for key, on in vars(dealt).items() if on is True}, {key for key, _ in RULE_OPTIONS[:3]})


class TableTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.one, self.two, self.three = self.player(), self.player(), self.player()
        self.out = patch.object(limited_modes.Mode, 'window', lambda mode, now, always=False: dict(OPEN))
        self.out.start()
        self.addCleanup(patch.stopall)

    def close(self):
        """Both modes closed, whatever their real windows say (their week will come)."""
        self.out.stop()
        patch.object(limited_modes.Mode, 'window', lambda mode, now, always=False: dict(CLOSED)).start()

    def player(self):
        client = TestClient(self.app)
        client.get('/api/session')
        self.addCleanup(client.close)
        return client

    def join(self, client, name, mode):
        response = client.post('/api/queue/join', json={'username': name, 'mode': mode})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def match(self, mode):
        self.join(self.one, 'One', mode)
        offer = self.join(self.two, 'Two', mode)
        self.assertEqual((offer['status'], offer['mode'], offer['lobby']['name']),
                         ('offer', mode, limited_modes.MODES[mode].name))
        self.one.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).raise_for_status()
        matched = self.two.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True}).json()
        return self.store.rooms[matched['room_id']], offer

    def test_each_mode_has_a_queue_of_its_own(self):
        self.join(self.three, 'Three', 'quick')
        self.join(self.one, 'One', 'bonanza')
        self.assertEqual(self.join(self.two, 'Two', 'fog')['status'], 'waiting')
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual((seen['ltm_queue_sizes'], seen['quick_queue_size'], seen['draft_queue_size']), ({'bonanza': 1, 'fog': 1}, 1, 0))
        self.assertEqual(seen['ltm_windows'], {'bonanza': OPEN, 'fog': OPEN})
        self.assertEqual(self.one.get('/api/session').json()['ltm_windows'], {'bonanza': OPEN, 'fog': OPEN})
        # (one queue at a time: joining another leaves this one)
        self.assertEqual(self.join(self.one, 'One', 'fog')['status'], 'offer')

    def test_a_rule_bonanza_table_is_quick_play_with_every_rule(self):
        room, offer = self.match('bonanza')
        every = {key for key, _ in RULE_OPTIONS}
        self.assertEqual({key for key, on in offer['lobby']['rules'].items() if on is True}, every)
        self.assertEqual((room.quick, room.ltm, room.rated, room.house_rules, room.house_version), (True, 'bonanza', False, False, None))
        self.assertEqual({key for key, on in vars(room.game.rules).items() if on is True}, every)
        state = self.one.post('/api/queue/enter').json()
        self.assertEqual((state['ltm'], state['quick'], state['rule_draft']), ('bonanza', True, False))
        # the next game is every rule again, and the match saved says what it was
        room.game.phase = 'over'
        with patch.object(room.game, 'score', side_effect=lambda seat, *args: [4, 9][seat]):
            room.record_result()
        for client in (self.one, self.two):
            client.post(f'/api/lobbies/{room.id}/action', json={'version': room.version, 'action': 'next_round'}).raise_for_status()
        self.assertEqual({key for key, on in vars(room.game.rules).items() if on is True}, every)
        saved = self.store.history.results()[0]
        self.assertEqual((saved['ltm'], saved['quick'], saved['rule_draft']), ('bonanza', True, False))

    def test_a_fog_of_war_table_is_quick_play_on_house_rules(self):
        room, offer = self.match('fog')
        self.assertEqual((room.quick, room.ltm, room.rated, room.house_rules, room.house_version), (True, 'fog', False, True, HOUSE_VERSION))
        self.assertEqual(room.game.rules, Rules(**house_rules()))
        self.assertEqual(offer['lobby']['rules'], house_rules())

    def test_neither_can_be_queued_for_while_it_is_not_out(self):
        self.close()
        for mode, name in (('bonanza', 'Rule Bonanza'), ('fog', 'Fog of War')):
            response = self.one.post('/api/queue/join', json={'username': 'One', 'mode': mode})
            self.assertEqual((response.status_code, response.json()['detail']), (409, f'{name} is not out right now.'))
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual(seen['ltm_windows'], {'bonanza': CLOSED, 'fog': CLOSED})

    def test_whoever_is_waiting_when_it_closes_is_told_it_has_ended(self):
        self.join(self.one, 'One', 'bonanza')
        self.close()
        seen = self.one.post('/api/presence', json={'username': 'One'}).json()
        self.assertEqual((seen['queue']['status'], seen['queue']['notice']), ('off', 'Rule Bonanza has ended.'))
        self.assertEqual(seen['ltm_queue_sizes'], {'bonanza': 0, 'fog': 0})

    def test_both_players_of_an_open_offer_are_told_when_it_closes(self):
        self.join(self.one, 'One', 'bonanza')
        offer = self.join(self.two, 'Two', 'bonanza')
        self.assertEqual(offer['status'], 'offer')
        self.close()
        for client, name in ((self.one, 'One'), (self.two, 'Two')):
            seen = client.post('/api/presence', json={'username': name}).json()
            self.assertEqual((seen['queue']['status'], seen['queue']['notice']), ('off', 'Rule Bonanza has ended.'))
        for client in (self.one, self.two):
            response = client.post(f"/api/queue/offers/{offer['id']}/respond", json={'accept': True})
            self.assertEqual(response.status_code, 404, response.text)

    def test_a_debug_server_seats_you_against_golfbot(self):
        patch.stopall()  # (a debug server has every mode, released or not)
        # (the app is started once: its history closes when it stops; a new session for each mode)
        with TestClient(self.app) as client, patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            for mode in ('bonanza', 'fog'):
                client.cookies.clear()
                client.get('/api/session')
                matched = self.join(client, 'Me', mode)
                self.assertEqual(matched['status'], 'matched')
                room = self.store.rooms[matched['room_id']]
                self.assertEqual((room.names, room.bot_seats, room.ltm, room.quick), (['Me', 'Golfbot'], [1], mode, True))
                self.assertIsNone(room.history_store)  # (nothing saved)
                self.assertEqual(room.game.rules, limited_modes.MODES[mode].rules())
                for _ in range(40):
                    if room.game.visible_count(1) == 2:
                        break
                    time.sleep(0.1)
                self.assertEqual(room.game.visible_count(1), 2)  # (Golfbot turns its two up and plays)
        # (with someone else waiting, a debug server pairs you with them as ever)
        # (One queues while the server is not a debug one: alone on a debug one, Golfbot has them)
        with patch.object(limited_modes.Mode, 'window', lambda mode, now, always=False: dict(OPEN)):
            self.join(self.one, 'One', 'fog')
        with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):
            self.assertEqual(self.join(self.two, 'Two', 'fog')['status'], 'offer')
