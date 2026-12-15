"""Your Deck: each player's custom card designs, shown at the tables they sit at."""
from contextlib import ExitStack
import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

import flags
import server
from game import GolfGame
from server import Store, create_app


class DiscardOwnerTests(unittest.TestCase):
    def test_the_top_discard_is_owned_by_whoever_put_it_there(self):
        game = GolfGame(seed=3)
        self.assertIsNone(game.discard_owner)  # (the card dealt to start the pile)
        game.phase = "choose"
        game.current = 0
        game.draw()
        game.discard()
        self.assertEqual(game.discard_owner, 0)


class DeckServerTests(unittest.TestCase):
    def setUp(self):
        server.DECK_SKINS.clear()
        self.addCleanup(server.DECK_SKINS.clear)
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
        self.assertEqual(self.guest.post(f'/api/lobbies/{self.id}/join', json={'username': 'Sam'}).status_code, 200)
        self.room = self.store.rooms[self.id]

    def test_each_seats_designs_are_in_the_table_state(self):
        # (the colored designs are a debug server's)
        self.enterContext(mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': '1'}))
        sent = self.host.post('/api/deck', json={'choices': {'AS': 'hole-in-one', 'ZZ': 'bad', 'KH': 'Not OK!'}})
        self.assertEqual(sent.status_code, 200)
        state = lambda: server.snapshot(self.room, next(iter(self.room.seats)))
        self.assertEqual(state()['skins'], [{'AS': 'hole-in-one'}, {}])
        self.assertIn('discard_owner', state()['game'])
        # (cleared, they are gone again)
        self.host.post('/api/deck', json={'choices': {}})
        self.assertEqual(state()['skins'], [{}, {}])

    def test_a_server_that_is_not_debug_turns_the_debug_designs_away(self):
        self.enterContext(mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': ''}))
        state = lambda: server.snapshot(self.room, next(iter(self.room.seats)))
        self.host.post('/api/deck', json={'choices': {'AS': 'gold-as', '7S': 'midnight-7s'}})
        self.assertEqual(state()['skins'][0], {})

    def test_a_flags_design_is_worn_only_once_it_is_earned(self):
        self.enterContext(mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': ''}))
        state = lambda: server.snapshot(self.room, next(iter(self.room.seats)))
        self.host.post('/api/deck', json={'choices': {'5D': 'ripped-5d'}})
        self.assertEqual(state()['skins'][0], {})
        # three saved games where the ripped 5 tore up a 5 earn Tear it up!, and the design with it
        self.room.history = [{'moves': ['', ''], 'ended_at': i, 'activations': [['ripped_five'], []], 'scores': [5, 9], 'winner': 0}
                             for i in range(10)]
        self.store.history.save(self.room)
        self.assertEqual(self.host.get('/api/flags').json()['cards'], ['ripped-5d'])
        self.host.post('/api/deck', json={'choices': {'5D': 'ripped-5d'}})
        self.assertEqual(state()['skins'][0], {'5D': 'ripped-5d'})

    def test_a_debug_server_hands_out_every_flag_and_what_it_unlocks(self):
        self.enterContext(mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': '1'}))
        mine = self.host.get('/api/flags').json()
        self.assertEqual(mine['earned'], sorted(flags.FLAGS))
        self.assertEqual(set(mine['emotes']), set(flags.FLAG_EMOTES))
        # (every design there is, but of the puzzle cards only the one that is this player's own)
        self.assertEqual(set(mine['cards']), (set(flags.FLAG_CARDS) - set(flags.CARD_SETS['puzzle'])) | {mine['puzzle_card']})
        # (a puzzle card is worn only on the card that is theirs: another is turned away)
        own = mine['puzzle_card']
        other = next(design for design in flags.CARD_SETS['puzzle'] if design != own)
        card = lambda design: design.split('-')[1].upper()
        self.host.post('/api/deck', json={'choices': {card(own): own, card(other): other}})
        worn = server.snapshot(self.room, next(iter(self.room.seats)))['skins'][0]
        self.assertEqual({key: design for key, design in worn.items() if design.startswith('puzzle-')}, {card(own): own})
        self.assertEqual(set(mine['progress'].values()), {100})
        # (so a flag's emote and its card design are theirs to use)
        emote = next(iter(flags.FLAG_EMOTES))
        self.assertEqual(self.host.post(f'/api/lobbies/{self.id}/emote', json={'emote': emote}).status_code, 200)
        state = lambda: server.snapshot(self.room, next(iter(self.room.seats)))
        self.host.post('/api/deck', json={'choices': {'5D': 'ripped-5d'}})
        self.assertEqual(state()['skins'][0], {'5D': 'ripped-5d'})
        profile = self.guest.get('/api/profile', params={'player': self.room.participants[0]['id']}).json()
        self.assertEqual(profile['flags'], sorted(flags.FLAGS))
        # its demo players keep only what they have earned
        self.assertEqual(self.guest.get('/api/profile', params={'player': 'demo:ace'}).json()['flags'], [])
        # (and any other server gives nothing away)
        with mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': ''}):
            self.assertEqual(self.host.get('/api/flags').json()['earned'], [])
            self.assertEqual(self.host.post(f'/api/lobbies/{self.id}/emote', json={'emote': emote}).status_code, 403)



class DeckKeptTests(unittest.TestCase):
    def test_a_players_designs_are_kept_through_a_restart(self):
        import tempfile
        server.DECK_SKINS.clear()
        self.addCleanup(server.DECK_SKINS.clear)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = os.path.join(folder.name, 'history.sqlite3')
        with TestClient(create_app(Store(path))) as client, mock.patch.dict(os.environ, {'GOLFBOT_DEBUG': '1'}):
            client.get('/api/session')
            client.post('/api/deck', json={'choices': {'AS': 'hole-in-one'}}).raise_for_status()
            player = next(iter(server.DECK_SKINS))
        # (the server updated: everything it kept in memory is gone, but for what the database has)
        server.DECK_SKINS.clear()
        Store(path)
        self.assertEqual(server.DECK_SKINS, {player: {'AS': 'hole-in-one'}})
        # (back to the ordinary faces: nothing kept)
        history = Store(path).history
        history.save_deck(player, {})
        self.assertEqual(history.decks(), {})


if __name__ == '__main__':
    unittest.main()
