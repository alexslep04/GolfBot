from contextlib import ExitStack
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from accounts import ACCOUNT_COOKIE
from match_history import MatchHistory
from server import Store, create_app


class NotificationLogTests(unittest.TestCase):
    def setUp(self):
        self.history = MatchHistory()
        self.addCleanup(self.history.close)

    def test_a_players_own_are_kept_newest_first_and_unread_until_read(self):
        self.history.note('account:a', 'records', 'Record broken!', 'You now hold Lowest score.', 'aces', at=10)
        self.history.note('account:b', 'records', 'Not yours', '', at=11)
        self.history.note('account:a', 'challenges', 'Bo challenged you!', 'To Quick Play.', at=12)
        seen = self.history.notifications('account:a')
        self.assertEqual([item['title'] for item in seen['items']], ['Bo challenged you!', 'Record broken!'])
        self.assertEqual((seen['unread'], [item['unread'] for item in seen['items']]), (2, [True, True]))
        self.assertEqual(seen['items'][1]['url'], 'aces')
        self.history.read_notifications('account:a', at=12)
        self.assertEqual(self.history.unread_notifications('account:a'), 0)
        self.assertEqual([item['unread'] for item in self.history.notifications('account:a')['items']], [False, False])
        self.history.note('account:a', 'invites', 'Cy invited you to play!', 'Join them.', at=20)
        self.assertEqual(self.history.unread_notifications('account:a'), 1)

    def test_those_for_everyone_count_from_when_a_player_was_first_looked_for(self):
        with mock.patch('match_history.time.time', return_value=100):
            self.assertEqual(self.history.unread_notifications('browser:x'), 0)
        self.history.note('*', 'drops', 'Old split', '', at=50)
        self.history.note('*', 'drops', 'A new split!', 'Season 2 is on.', at=150)
        self.assertEqual([item['title'] for item in self.history.notifications('browser:x')['items']], ['A new split!'])
        self.assertEqual(self.history.unread_notifications('browser:x'), 1)

    def test_only_each_players_newest_are_kept(self):
        for at in range(MatchHistory.NOTIFICATIONS_KEPT + 5):
            self.history.note('account:a', 'records', f'#{at}', '', at=at)
        items = self.history.notifications('account:a', limit=500)['items']
        self.assertEqual(len(items), MatchHistory.NOTIFICATIONS_KEPT)
        self.assertEqual(items[0]['title'], f'#{MatchHistory.NOTIFICATIONS_KEPT + 4}')


class NotificationHistoryApiTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store, 'test.apps.googleusercontent.com')
        self.context = ExitStack()
        self.addCleanup(self.context.close)

    def signed_in(self, subject, unique_name, display_name):
        client = self.context.enter_context(TestClient(self.app))
        account, token = self.store.accounts.login(subject)
        self.store.accounts.choose_name(account['id'], unique_name)
        self.store.accounts.save_display_name(account['id'], display_name)
        client.cookies.set(ACCOUNT_COOKIE, token)
        client.get('/api/session')
        return client

    def test_a_challenge_and_an_invite_are_kept_for_a_friend_with_notifications_off(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        bo.post('/api/friends/ann/accept')
        here = lambda who, name: who.post('/api/presence', json={'username': name, 'avatar': 'dog', 'visible': True}).json()
        self.assertEqual(here(bo, 'Bo')['notifications_unread'], 0)
        # (Bo has no device subscribed: nothing is pushed, and both are kept all the same)
        ann.post('/api/challenges', json={'unique_name': 'bobo', 'mode': 'quick', 'username': 'Ann', 'avatar': 'dog'}).raise_for_status()
        room = ann.post('/api/lobbies', json={'username': 'Ann', 'name': 'Ann table'}).json()['id']
        refused = ann.post(f'/api/lobbies/{room}/invite-friend', json={'unique_name': 'bobo'})
        self.assertEqual(refused.status_code, 409)
        self.assertIn("They'll see your invite when they next open Golf", refused.json()['detail'])
        self.assertEqual(here(bo, 'Bo')['notifications_unread'], 2)
        listed = bo.get('/api/notifications').json()
        self.assertEqual([(item['kind'], item['title'], item['unread']) for item in listed['items']],
                         [('invites', 'Ann invited you to play!', True), ('challenges', 'Ann challenged you!', True)])
        self.assertEqual(listed['items'][1]['body'], 'To Quick Play. Open Golf to answer.')
        # (Ann's own History has none of Bo's)
        self.assertEqual(ann.get('/api/notifications').json()['items'], [])
        self.assertEqual(bo.post('/api/notifications/read').json(), {'unread': 0})
        self.assertEqual(here(bo, 'Bo')['notifications_unread'], 0)
        self.assertEqual([item['unread'] for item in bo.get('/api/notifications').json()['items']], [False, False])

    def test_a_record_changing_hands_is_kept_for_both_players_and_a_drop_for_everyone(self):
        import asyncio
        import server
        store = Store()
        app = server.create_app(store)
        held = {'lowest': {'id': 'account:b', 'label': 'Bea'}}
        with mock.patch.object(server, 'build_records', side_effect=lambda *args: held):
            asyncio.run(app.state.check_records())
            held = {'lowest': {'id': 'account:a', 'label': 'Al'}}
            asyncio.run(app.state.check_records())
        # (neither has a device subscribed: both are kept all the same)
        won, lost = (store.history.notifications(who)['items'] for who in ('account:a', 'account:b'))
        self.assertEqual([(item['kind'], item['title'], item['body'], item['url']) for item in won],
                         [('records', 'Record broken!', 'You now hold Lowest score.', 'aces')])
        self.assertEqual([(item['title'], item['body']) for item in lost], [('Record lost', 'Al took your Lowest score record.')])


if __name__ == '__main__':
    unittest.main()
