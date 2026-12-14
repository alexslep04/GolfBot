"""The recap of a finished Ranked split, as the page asks for it (/api/split/recap)."""
import os
import sys
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import splits
from server import Store, create_app

OTHER = {'id': 'account:other', 'kind': 'account', 'unique_name': 'other', 'display_name': 'Other'}


class SplitRecapRouteTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store, 'test.apps.googleusercontent.com')
        self.turn = splits._midnight(splits.FIRST_RESET)  # when split 1 ends

    def test_the_recap_is_the_players_own_and_is_marked_seen_once_looked_at(self):
        with TestClient(self.app) as client:
            session = client.get('/api/session').json()
            me = {'id': session['player_id'], 'kind': 'guest', 'display_name': 'Me'}
            with patch('progression.time.time', return_value=self.turn - 3600):
                self.store.progression.rate_series('s1', [me, OTHER], 1)
                self.store.progression.rate_game('g1', [me, OTHER], 1)
                # before a split has finished there is nothing to look back on
                self.assertEqual(client.get('/api/split/recap').json(), {'recap': None})
                # (and only a debug server previews the split under way)
                self.assertEqual(client.get('/api/split/recap?preview=1').json(), {'recap': None})
                with patch.dict(os.environ, {'GOLFBOT_DEBUG': '1'}):
                    preview = client.get('/api/split/recap?preview=1').json()['recap']
                self.assertEqual((preview['number'], preview['preview'], preview['me']['rank'], preview['next']['number']), (1, True, 2, 2))
            with patch('progression.time.time', return_value=self.turn + 60):
                recap = client.get('/api/split/recap').json()['recap']
                self.assertEqual((recap['number'], recap['players'], recap['seen'], recap['preview']), (1, 2, False, False))
                # (an account not signed in anywhere keeps the name its rating was kept under: its unique name)
                self.assertEqual([(row['label'], row['mmr']) for row in recap['top']], [('other', 1130), ('Guest', 870)])
                self.assertEqual((recap['me']['rank'], recap['me']['mmr'], recap['me']['losses'], recap['me']['games']['losses']), (2, 870, 1, 1))
                self.assertEqual(recap['next']['number'], 2)
                # looked at: seen, for this player (the page says so with its token)
                self.assertEqual(client.post('/api/split/recap/seen', json={'split': 1, 'csrf_token': 'wrong'}).status_code, 403)
                self.assertEqual(client.post('/api/split/recap/seen', json={'split': 1, 'csrf_token': session['csrf_token']}).json(), {'seen': True})
                self.assertTrue(client.get('/api/split/recap').json()['recap']['seen'])
                self.assertFalse(self.store.progression.split_recap(OTHER['id'])['seen'])


if __name__ == '__main__':
    unittest.main()
