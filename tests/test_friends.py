from contextlib import ExitStack
import unittest

from fastapi.testclient import TestClient

from accounts import ACCOUNT_COOKIE
from friends import Friends
from match_history import MatchHistory
from server import Store, create_app


class FriendsTests(unittest.TestCase):
    def test_request_accept_and_remove(self):
        friends = Friends(MatchHistory())
        self.assertEqual(friends.request("a", "b", now=1), "requested")
        self.assertEqual(friends.request("a", "b"), "requested")  # asking again changes nothing
        self.assertEqual(friends.list("a"), [{"id": "b", "status": "outgoing", "since": 1}])
        self.assertEqual(friends.list("b")[0]["status"], "incoming")
        self.assertFalse(friends.accept("a", "b"))  # your own request is not yours to accept
        self.assertFalse(friends.are_friends("a", "b"))
        # asking someone who already asked you makes you friends
        self.assertEqual(friends.request("b", "a", now=5), "accepted")
        self.assertTrue(friends.are_friends("b", "a"))
        self.assertEqual(friends.list("b"), [{"id": "a", "status": "friend", "since": 5}])
        self.assertEqual(friends.request("a", "b"), "friends")
        self.assertTrue(friends.remove("a", "b"))
        self.assertEqual(friends.list("a"), [])
        with self.assertRaises(ValueError):
            friends.request("a", "a")

    def test_how_many_friends_each_account_has_most_first(self):
        friends = Friends(MatchHistory())
        self.assertEqual(friends.counts(), [])
        # (a request not yet accepted is no friend)
        friends.request("a", "b", now=1)
        self.assertEqual(friends.counts(), [])
        friends.accept("b", "a", now=2)
        friends.request("c", "a", now=3)
        friends.accept("a", "c", now=4)
        friends.request("b", "c", now=5)
        self.assertEqual(friends.counts(), [("a", 2, 4), ("b", 1, 2), ("c", 1, 4)])
        # as many as each other: whoever got there first
        friends.accept("c", "b", now=6)
        self.assertEqual(friends.counts(), [("a", 2, 4), ("b", 2, 6), ("c", 2, 6)])
        friends.remove("a", "b")
        self.assertEqual(friends.counts(), [("c", 2, 6), ("a", 1, 4), ("b", 1, 6)])

    def test_befriending_outright_makes_or_accepts_a_friendship(self):
        friends = Friends(MatchHistory())
        self.assertTrue(friends.befriend("a", "b", now=1))
        self.assertTrue(friends.are_friends("a", "b"))
        self.assertEqual(friends.list("a"), [{"id": "b", "status": "friend", "since": 1}])
        self.assertFalse(friends.befriend("b", "a", now=2))  # already friends: nothing changes
        self.assertEqual(friends.list("a"), [{"id": "b", "status": "friend", "since": 1}])
        # a request between the two, either way, is simply accepted
        friends.request("c", "a", now=3)
        self.assertTrue(friends.befriend("a", "c", now=4))
        self.assertEqual(friends.list("c"), [{"id": "a", "status": "friend", "since": 4}])
        with self.assertRaises(ValueError):
            friends.befriend("a", "a")

    def test_last_seen_keeps_the_latest_time_and_avatar(self):
        friends = Friends(MatchHistory())
        friends.seen("a", "dog", now=10)
        friends.seen("a", None, now=20)
        self.assertEqual(friends.last_seen(["a", "z"]), {"a": (20, "dog")})


class FriendsServerTests(unittest.TestCase):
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

    def test_add_a_friend_by_unique_name_and_see_what_they_are_up_to(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        self.assertEqual(ann.post('/api/friends', json={'unique_name': '@Nobody'}).status_code, 404)
        self.assertEqual(ann.post('/api/friends', json={'unique_name': '@BOBO'}).json()['outcome'], 'requested')
        listing = bo.get('/api/friends').json()
        self.assertEqual([row['unique_name'] for row in listing['incoming']], ['ann'])
        self.assertEqual(bo.post('/api/friends/ann/accept').status_code, 200)
        # Bo has not been on Golf yet: offline, never seen
        friend = ann.get('/api/friends').json()['friends'][0]
        self.assertEqual((friend['display_name'], friend['status'], friend['last_seen']), ('Bo', 'offline', None))
        bo.post('/api/presence', json={'username': 'Bo', 'avatar': 'dog', 'visible': True})
        friend = ann.get('/api/friends').json()['friends'][0]
        self.assertEqual(friend['status'], 'online')
        self.assertTrue(friend['invite_id'])
        bo.post('/api/puzzle')
        self.assertEqual(ann.get('/api/friends').json()['friends'][0]['status'], 'puzzle')
        self.assertEqual(ann.delete('/api/friends/bobo').status_code, 200)
        self.assertEqual(ann.get('/api/friends').json()['friends'], [])

    def test_the_puzzles_board_ranks_signed_in_players_by_level_with_one_row_for_guests_and_a_profile_tells_the_level(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        self.signed_in('bo-sub', 'bobo', 'Bo')
        ids = {name: 'account:' + self.store.accounts.by_unique_name(name)['id'] for name in ('ann', 'bobo')}
        self.assertEqual(ann.get('/api/leaderboards').json()['puzzles'], [])
        self.assertEqual(ann.get('/api/profile', params={'player': ids['ann']}).json()['puzzle_level'],
                         {'level': 1, 'points': 0, 'per_level': 10, 'level_step': 2, 'levels_per_step': 10})
        record = self.store.rule_puzzles.record
        for at in range(4):
            record(ids['bobo'], 'v10', True, True, 0.0, now=100 + at)  # Bo: 12 points, level 2
        record(ids['ann'], 'v10', False, True, 1.0, now=90)  # Ann: 1 point
        # two guests: the one furthest along stands for them all
        record('browser:one', 'v10', True, True, 0.0, now=10)
        record('browser:two', 'v10', True, True, 0.0, now=20)
        record('browser:two', 'v10', True, True, 0.0, now=21)
        board = ann.get('/api/leaderboards').json()['puzzles']
        self.assertEqual([(row['id'], row['label'], row['level'], row['points'], row['puzzles']) for row in board],
                         [(ids['bobo'], 'Bo', 2, 12, 4), ('guests', 'Guest', 1, 6, 2), (ids['ann'], 'Ann', 1, 1, 1)])
        self.assertEqual(board[1]['guests'], 2)
        self.assertEqual((board[0]['best_score'], board[2]['best_score'], board[2]['top3_score']), (100.0, 0.0, 100.0))
        self.assertEqual(ann.get('/api/profile', params={'player': ids['bobo']}).json()['puzzle_level'],
                         {'level': 2, 'points': 12, 'per_level': 10, 'level_step': 2, 'levels_per_step': 10})

    def test_a_friend_can_be_challenged_to_a_mode_and_both_are_sat_down_when_they_accept(self):
        from unittest import mock
        import server
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        cy = self.signed_in('cy-sub', 'cyrus', 'Cy')
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        bo.post('/api/friends/ann/accept')
        here = lambda who, name: who.post('/api/presence', json={'username': name, 'avatar': 'dog', 'visible': True}).json()
        send = lambda mode, to='bobo': ann.post('/api/challenges', json={'unique_name': to, 'mode': mode, 'username': 'Ann', 'avatar': 'dog'})
        self.assertEqual(send('quick', 'cyrus').status_code, 404)  # only a friend
        here(bo, 'Bo')
        sent = send('quick').json()
        self.assertEqual((sent['online'], sent['notified'], sent['name'], sent['challenges']['outgoing']['mode']), (True, False, 'Bo', 'quick'))
        self.assertEqual(here(cy, 'Cy')['challenges'], {'incoming': [], 'outgoing': None, 'notice': None})
        # declined: whoever sent it is told, once
        asked = here(bo, 'Bo')['challenges']['incoming']
        self.assertEqual([(item['from'], item['mode']) for item in asked], [('Ann', 'quick')])
        reply = lambda accept: bo.post(f"/api/challenges/{here(bo, 'Bo')['challenges']['incoming'][0]['id']}/respond",
                                       json={'accept': accept, 'username': 'Bo', 'avatar': 'dog'})
        self.assertEqual(reply(False).json(), {'declined': True})
        self.assertEqual(here(ann, 'Ann')['challenges'], {'incoming': [], 'outgoing': None, 'notice': 'Bo declined your challenge.'})
        self.assertIsNone(here(ann, 'Ann')['challenges']['notice'])
        # a new challenge takes the place of the last; it can be taken back
        send('quick')
        send('ranked')
        self.assertEqual([item['mode'] for item in here(bo, 'Bo')['challenges']['incoming']], ['ranked'])
        self.assertIsNone(ann.post('/api/challenges/cancel').json()['challenges']['outgoing'])
        self.assertEqual(here(bo, 'Bo')['challenges']['incoming'], [])
        # accepted (from a game against Golfbot, which is left): a Ranked series, both sat down at once
        send('ranked')
        bo.post('/api/solo', json={'username': 'Bo'}).raise_for_status()
        accepted = reply(True).json()['queue']
        self.assertEqual(accepted['status'], 'matched')
        room = self.store.rooms[accepted['room_id']]
        self.assertEqual((room.rated, room.best_of, room.names, room.status), (True, 5, ['Ann', 'Bo'], 'playing'))
        self.assertEqual(here(ann, 'Ann')['queue'], {'status': 'matched', 'room_id': room.id})
        self.assertEqual(ann.post('/api/queue/enter').json()['id'], room.id)
        self.assertEqual(send('quick').status_code, 409)  # (at a table with someone: not free to challenge)
        # Quick Play is casual; a friend who is not on gets a notification where they have them on
        for who in (ann, bo):
            who.post(f'/api/lobbies/{room.id}/leave')
        self.store.sessions[next(token for token, other in self.store.sessions.items() if other.username == 'Bo')].looking_until = 0
        bo_id = 'account:' + self.store.accounts.by_unique_name('bobo')['id']
        # (challenges have a switch of their own: a phone with them off is not sent one, while
        # friend invites being off does not stop them)
        self.store.push_subscriptions['bo-phone'] = {'endpoint': 'https://push.example/x', 'keys': {}, 'player': bo_id, 'challenges': False}
        with mock.patch.object(server, 'send_push', create=True) as push:
            self.assertFalse(send('quick').json()['notified'])
        push.assert_not_called()
        self.store.push_subscriptions['bo-phone'] = {'endpoint': 'https://push.example/x', 'keys': {}, 'player': bo_id, 'invites': False}
        with mock.patch.object(server, 'send_push', create=True):
            self.assertTrue(send('quick').json()['notified'])
        quick = self.store.rooms[reply(True).json()['queue']['room_id']]
        self.assertEqual((quick.quick, quick.rated, quick.best_of), (True, False, None))

    def test_a_friend_challenged_to_a_puzzle_rush_races_only_whoever_challenged_them(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        bo.post('/api/friends/ann/accept')
        here = lambda who, name: who.post('/api/presence', json={'username': name, 'avatar': 'dog', 'visible': True}).json()
        body = {'unique_name': 'bobo', 'mode': 'race', 'username': 'Ann', 'avatar': 'dog'}
        import puzzle_race
        with self.subTest('not while the mode is away'):
            from unittest import mock
            with mock.patch.object(puzzle_race, 'window', return_value={'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7}):
                self.assertEqual(ann.post('/api/challenges', json=body).status_code, 403)
        with mock.patch.object(puzzle_race, 'window', return_value={'open': True, 'opens_in': 0, 'closes_in': 1000, 'days': 7}):
            here(bo, 'Bo')
            ann.post('/api/challenges', json=body).raise_for_status()
            asked = here(bo, 'Bo')['challenges']['incoming'][0]
            race = bo.post(f"/api/challenges/{asked['id']}/respond", json={'accept': True, 'username': 'Bo', 'avatar': 'dog'}).json()['race']
            self.assertEqual((race['status'], [player['name'] for player in race['players']], bool(race['room_id'])), ('countdown', ['Ann', 'Bo'], True))
            mine = here(ann, 'Ann')['race']
            self.assertEqual((mine['id'], bool(mine['room_id'])), (race['id'], True))
            self.assertNotEqual(mine['room_id'], race['room_id'])
            # (nobody else is put in it from the queue)
            self.assertEqual((self.store.races[race['id']].private, self.store.races[race['id']].open), (True, False))

    def test_well_connected_is_the_record_of_whoever_has_the_most_friends(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        cy = self.signed_in('cy-sub', 'cy_', 'Cy')
        ids = {name: 'account:' + self.store.accounts.by_unique_name(name)['id'] for name in ('ann', 'bobo', 'cy_')}
        boards = ann.get('/api/leaderboards').json()
        self.assertIsNone(boards['records']['connected'])
        self.assertIsNone(boards['personal']['connected'])
        # a request is not a friend yet
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        self.assertIsNone(ann.get('/api/leaderboards').json()['records']['connected'])
        self.assertEqual(self.store.friends_changed, 0)
        bo.post('/api/friends/ann/accept').raise_for_status()
        cy.post('/api/friends', json={'unique_name': 'bobo'})
        # (asking someone who has asked you makes you friends there and then)
        self.assertEqual(bo.post('/api/friends', json={'unique_name': 'cy_'}).json()['outcome'], 'accepted')
        self.assertEqual(self.store.friends_changed, 2)
        boards = ann.get('/api/leaderboards').json()
        record = boards['records']['connected']
        self.assertEqual((record['id'], record['label'], record['count']), (ids['bobo'], 'Bo', 2))
        self.assertEqual(boards['personal']['connected']['count'], 1)
        self.assertEqual(bo.get('/api/leaderboards').json()['personal']['connected']['count'], 2)
        # it is one of the records a player's card shows they hold
        self.assertIn('connected', ann.get('/api/player-card', params={'player': ids['bobo']}).json()['records'])
        self.assertNotIn('connected', ann.get('/api/player-card', params={'player': ids['ann']}).json()['records'])
        # a friend lost: the record goes to whoever has the most then
        bo.delete('/api/friends/ann').raise_for_status()
        self.assertEqual(self.store.friends_changed, 3)
        record = ann.get('/api/leaderboards').json()['records']['connected']
        self.assertEqual((record['count'], {record['id']}), (1, {record['id']} & {ids['bobo'], ids['cy_']}))
        self.assertIsNone(ann.get('/api/leaderboards').json()['personal']['connected'])

    def test_a_host_can_notify_a_friend_who_is_not_on_to_join_their_table(self):
        from unittest import mock
        import server
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        cy = self.signed_in('cy-sub', 'cyrus', 'Cy')
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        bo.post('/api/friends/ann/accept')
        room = ann.post('/api/lobbies', json={'username': 'Ann', 'name': 'Ann table'}).json()['id']
        path = f'/api/lobbies/{room}/invite-friend'
        # (not a friend; then a friend with no notifications on)
        self.assertEqual(ann.post(path, json={'unique_name': 'cyrus'}).status_code, 404)
        self.assertEqual(ann.post(path, json={'unique_name': 'bobo'}).status_code, 409)
        # Bo's phone is subscribed, and Bo is gone (the server restarted: no session)
        bo_id = 'account:' + self.store.accounts.by_unique_name('bobo')['id']
        # (a phone that turned friend invites off is not asked)
        self.store.push_subscriptions['old-token'] = {'endpoint': 'https://push.example/x', 'keys': {}, 'player': bo_id, 'invites': False}
        self.assertEqual(ann.post(path, json={'unique_name': 'bobo'}).status_code, 409)
        self.store.push_subscriptions['old-token'] = {'endpoint': 'https://push.example/x', 'keys': {}, 'player': bo_id}
        with mock.patch.object(server, 'push_keys', create=True), mock.patch('pywebpush.webpush') as push:
            sent = ann.post(path, json={'unique_name': '@BoBo'})
        self.assertEqual(sent.json(), {'sent': True})
        # only the host may ask
        self.assertEqual(cy.post(path, json={'unique_name': 'bobo'}).status_code, 403)

    def test_a_profile_says_who_a_player_is_and_whether_you_are_friends(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        bo_id = 'account:' + self.store.accounts.by_unique_name('bobo')['id']
        profile = ann.get('/api/profile', params={'player': bo_id}).json()
        self.assertEqual((profile['label'], profile['unique_name'], profile['friend'], profile['self']), ('Bo', 'bobo', 'none', False))
        self.assertEqual((profile['solo_streak'], profile['pvp_streak'], profile['mmr']), (0, 0, None))
        self.assertIn('personal', profile)
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        self.assertEqual(ann.get('/api/profile', params={'player': bo_id}).json()['friend'], 'outgoing')
        self.assertEqual(bo.get('/api/profile', params={'player': 'account:' + self.store.accounts.by_unique_name('ann')['id']}).json()['friend'], 'incoming')
        self.assertEqual(bo.get('/api/profile', params={'player': bo_id}).json()['friend'], 'self')
        # a guest sees the profile too, and is told to sign in to add friends
        guest = self.context.enter_context(TestClient(self.app))
        guest.get('/api/session')
        self.assertEqual(guest.get('/api/profile', params={'player': bo_id}).json()['friend'], 'signin')
        self.assertEqual(guest.get(f'/player/{bo_id}').status_code, 200)

    def test_the_friends_list_gives_each_friends_player_id(self):
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        ann.post('/api/friends', json={'unique_name': 'bobo'})
        bo.post('/api/friends', json={'unique_name': 'ann'})
        bo_id = 'account:' + self.store.accounts.by_unique_name('bobo')['id']
        self.assertEqual([friend['id'] for friend in ann.get('/api/friends').json()['friends']], [bo_id])

    def test_a_guest_has_no_friends_list(self):
        guest = self.context.enter_context(TestClient(self.app))
        guest.get('/api/session')
        self.assertFalse(guest.get('/api/friends').json()['signed_in'])
        self.assertEqual(guest.post('/api/friends', json={'unique_name': 'ann'}).status_code, 403)

    def test_signing_up_through_an_invite_link_makes_friends_and_counts_for_the_inviter(self):
        from unittest import mock
        ann = self.signed_in('ann-sub', 'ann', 'Ann')
        ann.post('/api/presence', json={'username': 'Ann', 'avatar': 'dog', 'visible': True})
        self.assertEqual(ann.get('/api/invite/Ann').json(), {'unique_name': 'ann', 'display_name': 'Ann', 'avatar': 'dog'})
        self.assertEqual(ann.get('/api/invite/nobody').status_code, 404)
        # a newcomer opens Ann's link, signs in with Google and chooses a unique name
        newcomer = self.context.enter_context(TestClient(self.app))
        session = newcomer.get('/api/session').json()
        with mock.patch('server.verify_google_token', return_value='new-sub'):
            newcomer.post('/api/auth/google', json={'credential': 'token', 'csrf_token': session['csrf_token']}).raise_for_status()
        named = newcomer.post('/api/account/name', json={'unique_name': 'Newbie', 'invited_by': '@Ann', 'csrf_token': session['csrf_token']}).json()
        self.assertEqual(named['invited_by'], {'unique_name': 'ann', 'display_name': 'Ann'})
        self.assertEqual(named['username'], 'newbie')  # (a display name starts as the unique name)
        self.assertEqual([friend['unique_name'] for friend in ann.get('/api/friends').json()['friends']], ['newbie'])
        self.assertEqual([friend['unique_name'] for friend in newcomer.get('/api/friends').json()['friends']], ['ann'])
        self.assertEqual([(row['label'], row['count']) for row in self.store.accounts.invite_counts()], [('Ann', 1)])
        gospel = ann.get('/api/leaderboards').json()['records']['gospel']
        self.assertEqual((gospel['label'], gospel['count']), ('Ann', 1))
        # someone with an account already, signing in through the link: friends, but no sign-up
        bo = self.signed_in('bo-sub', 'bobo', 'Bo')
        csrf = bo.get('/api/session').json()['csrf_token']
        self.assertEqual(bo.post('/api/invite/accept', json={'unique_name': 'ann', 'csrf_token': csrf}).json()['invited_by']['unique_name'], 'ann')
        self.assertEqual(sorted(friend['unique_name'] for friend in ann.get('/api/friends').json()['friends']), ['bobo', 'newbie'])
        self.assertEqual(self.store.accounts.invite_counts()[0]['count'], 1)
        # your own link, or nobody's, makes no friend; a guest has no account to befriend with
        self.assertEqual(bo.post('/api/invite/accept', json={'unique_name': 'bobo', 'csrf_token': csrf}).status_code, 404)
        self.assertEqual(bo.post('/api/invite/accept', json={'unique_name': 'nobody', 'csrf_token': csrf}).status_code, 404)
        guest = self.context.enter_context(TestClient(self.app))
        guest_csrf = guest.get('/api/session').json()['csrf_token']
        self.assertEqual(guest.post('/api/invite/accept', json={'unique_name': 'ann', 'csrf_token': guest_csrf}).status_code, 403)
        # a sign-up with nobody's link, or your own, is simply a sign-up
        other = self.context.enter_context(TestClient(self.app))
        session = other.get('/api/session').json()
        with mock.patch('server.verify_google_token', return_value='other-sub'):
            other.post('/api/auth/google', json={'credential': 'token', 'csrf_token': session['csrf_token']}).raise_for_status()
        named = other.post('/api/account/name', json={'unique_name': 'other', 'invited_by': 'nobody', 'csrf_token': session['csrf_token']}).json()
        self.assertIsNone(named['invited_by'])
        self.assertEqual(self.store.accounts.invite_counts()[0]['count'], 1)
