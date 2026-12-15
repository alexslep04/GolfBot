import json
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from accounts import Accounts
from match_history import MatchHistory
import splits
from progression import PATCH, RECAP_REVISION, Progression


A = {'id': 'account:one', 'kind': 'account', 'unique_name': 'one', 'display_name': 'One'}
B = {'id': 'guest:browser-hash', 'kind': 'guest', 'display_name': 'Guest'}


class ProgressionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'history.sqlite'
        self.history = MatchHistory(self.path)
        self.addCleanup(lambda: self.history.close())
        self.service = Progression(self.history)

    def test_solo_record_counts_draws_and_is_separate_from_rated_games(self):
        for event, winner in [('w1',0),('d1',None),('l1',1),('w2',0)]:
            self.service.practice_result(event, A, winner)
        self.service.practice_result('w1', A, 0)
        self.service.rate_series('rated', [A,B],1)
        row = self.service.leaderboard()['solo'][0]
        self.assertEqual((row['wins'],row['draws'],row['losses'],row['win_rate']), (2,1,1,.5))
        self.assertEqual(self.service.leaderboard()['pvp'][0]['wins'],1)
        self.history.close()
        self.history=MatchHistory(self.path)
        self.service=Progression(self.history)
        self.assertEqual(self.service.leaderboard()['solo'][0],row)

    def test_solo_record_transfers_to_account_only_once(self):
        guest={'id':'browser:guest','display_name':'Guest'}
        self.service.practice_result('guestwin',guest,0)
        self.service.practice_result('guestdraw',guest,None)
        self.service.practice_result('accountloss',A,1)
        self.service.retain_guest_practice(guest,A)
        self.service.retain_guest_practice(guest,A)
        row=self.service.leaderboard()['solo'][0]
        self.assertEqual((row['id'],row['wins'],row['draws'],row['losses']), (A['id'],1,1,1))
        self.assertAlmostEqual(row['win_rate'],1/3)

    def test_existing_solo_results_backfill_once_from_saved_events(self):
        guest={'id':'browser:'+'a'*32,'display_name':'Guest'}
        for match_id, identity in [('accountmatch',A),('guestmatch',guest)]:
            for index,winner in enumerate((0,None,1),1):
                self.service.practice_result(f'{match_id}:{index}',identity,winner)
            payload={'solo':True,'participants':[identity]}
            with self.history.connection:
                self.history.connection.execute('INSERT INTO matches VALUES (?,?,?,?,?)',
                    (match_id,'a'*64,None,0,json.dumps(payload)))
        with self.history.connection:
            for column in ('solo_wins','solo_draws','solo_losses'):
                self.history.connection.execute(f'ALTER TABLE progression_players DROP COLUMN {column}')
        self.service=Progression(self.history)
        rows=self.service.leaderboard()['solo']
        self.assertEqual(len(rows),2)
        for row in rows:
            self.assertEqual((row['wins'],row['draws'],row['losses']),(1,1,1))
        self.service=Progression(self.history)
        self.assertEqual(self.service.leaderboard()['solo'],rows)

    def test_initial_profile_and_safe_identity(self):
        identity = {**A, 'google_sub': 'private-sub', 'token': 'private-token'}
        self.assertEqual(self.service.profile(identity), {
            'id': A['id'], 'label': 'one', 'elo': 1000, 'wins': 0, 'draws': 0,
            'losses': 0, 'current_streak': 0, 'best_streak': 0,
            'draws_in_row': 0, 'best_at': None})
        self.assertNotIn('private-', json.dumps(self.service.leaderboard(PATCH)))

    def test_game_and_series_ratings_are_glicko_separate_and_idempotent(self):
        # two unrated players start at 1000 with the widest deviation: a first win moves a lot
        first = self.service.rate_game('g1', [A, B], 0)
        self.assertEqual([(r['before'], r['after'], r['delta']) for r in first], [(1000, 1130, 130), (1000, 870, -130)])
        self.assertLess(first[0]['rd'], 350)
        self.service.rate_game('g2', [A, B], None)
        self.assertEqual(self.service.rate_game('g1', [A, B], 1), first)  # a retry changes nothing
        ratings = self.service.ratings(A['id'])
        self.assertEqual((ratings['game']['wins'], ratings['game']['draws'], ratings['game']['losses']), (1, 1, 0))
        # the series rating (MMR) has not moved: games do not touch it
        self.assertEqual(ratings['series'], {'rating': 1000, 'rd': 350, 'provisional': True, 'wins': 0, 'draws': 0, 'losses': 0})
        self.assertEqual(self.service.leaderboard(PATCH)['pvp'], [])  # nobody is ranked before a series
        series = self.service.rate_series('m:series', [A, B], 1)
        self.assertEqual(self.service.rate_series('m:series', [A, B], 0), series)
        rows = self.service.leaderboard(PATCH, combine_guests=False)['pvp']
        self.assertEqual([(row['id'], row['mmr'], row['wins'], row['losses'], row['win_rate']) for row in rows],
                         [(B['id'], 1130, 1, 0, 1.0), (A['id'], 870, 0, 1, 0.0)])
        self.assertEqual(rows[1]['games'], {'wins': 1, 'draws': 1, 'losses': 0})
        self.assertEqual(set(rows[0]), {'id', 'label', 'mmr', 'rd', 'provisional', 'wins', 'draws', 'losses', 'win_rate',
                                        'game_rating', 'games'})
        self.assertEqual(self.service.mmr(B), 1130)

    def test_a_rating_settles_with_play_and_loosens_with_time_but_not_with_a_new_patch(self):
        with patch('progression.time.time', return_value=1000.0):
            for game in range(12):
                self.service.rate_series(f's{game}', [A, B], game % 2)
            settled = self.service.ratings(A['id'])['series']['rd']
        self.assertLess(settled, 200)
        with patch('progression.time.time', return_value=1000.0 + 90 * 86400):
            away = self.service.ratings(A['id'])['series']
        self.assertGreater(away['rd'], settled)  # three months away: less sure
        with patch('progression.time.time', return_value=1000.0):
            later = self.service.ratings(A['id'], 'next-patch')['series']
            # a new patch leaves a rating as it is, as sure as before (a split starts it over instead)
            self.assertEqual((later['rating'], later['rd']), (self.service.ratings(A['id'])['series']['rating'], settled))
            self.service.rate_series('new', [A, B], 0, 'next-patch')
            again = self.service.ratings(A['id'], 'next-patch')['series']['rd']
            self.assertLess(again, later['rd'])

    def test_forfeit_is_positive_prediction_without_mutation(self):
        predicted = self.service.forfeit_loss([A, B], 0)
        self.assertEqual(predicted, 130)
        self.assertEqual(self.service.ratings(A['id'])['series']['losses'], 0)  # nothing was recorded
        series = self.service.rate_series('s', [A, B], 1)
        self.assertEqual(-series[0]['delta'], predicted)
        # the lower-rated player now has less to lose, and neither prediction is negative
        self.assertGreater(self.service.forfeit_loss([A, B], 1), self.service.forfeit_loss([A, B], 0))
        self.assertGreaterEqual(self.service.forfeit_loss([A, B], 0), 0)

    def test_streak_draws_losses_reset_and_event_replay(self):
        self.assertEqual(self.service.practice_result('w1', B, 0, PATCH), {'current': 1, 'best': 1, 'draws': 0})
        self.assertEqual(self.service.practice_result('d1', B, None, PATCH), {'current': 1, 'best': 1, 'draws': 1})
        self.assertEqual(self.service.practice_result('d2', B, None, PATCH), {'current': 0, 'best': 1, 'draws': 2})
        self.service.practice_result('w2', B, 0, PATCH)
        self.service.practice_result('w3', B, 0, PATCH)
        self.assertEqual(self.service.practice_result('loss', B, 1, PATCH), {'current': 0, 'best': 2, 'draws': 0})
        self.assertEqual(self.service.practice_result('w1', B, 0, PATCH), {'current': 1, 'best': 1, 'draws': 0})
        self.assertEqual(self.service.profile(B)['current_streak'], 0)
        self.service.practice_result('w4', B, 0, PATCH)
        self.service.reset_streak(B, PATCH)
        self.assertEqual(self.service.profile(B)['current_streak'], 0)
        self.assertEqual(self.service.profile(B)['best_streak'], 2)

    def test_patch_scoping_and_earliest_best_tie(self):
        with patch('progression.time.time', return_value=20):
            self.service.practice_result('a', A, 0, PATCH)
        with patch('progression.time.time', return_value=10):
            self.service.practice_result('b', B, 0, PATCH)
        self.assertEqual([r['id'] for r in self.service.leaderboard(PATCH, combine_guests=False)['solo']], [B['id'], A['id']])
        # the same event id under another patch is another event
        self.service.rate_series('same', [A, B], 0, 'old')
        self.service.rate_series('same', [A, B], 1, PATCH)
        self.service.practice_result('a', A, 0, 'old')
        # MMR carries on from patch to patch, and the Solo board is all time: both
        # read the same whichever patch is asked for
        empty = self.service.leaderboard('empty', combine_guests=False)
        self.assertEqual(empty['patch'], 'empty')
        self.assertEqual(sorted((row['id'], row['wins'], row['losses']) for row in empty['pvp']),
                         sorted([(A['id'], 1, 1), (B['id'], 1, 1)]))
        self.assertEqual([(r['id'], r['best_streak'], r['wins']) for r in empty['solo']], [(B['id'], 1, 1), (A['id'], 1, 2)])
        self.assertEqual(self.service.profile(A)['best_at'], 20)

    def test_persistence_practice_snapshot_and_shared_lock_concurrency(self):
        payload = {'phase': 'play', 'nested': {'cards': [1, 2]}}
        self.service.save_practice('one', payload)
        payload['nested']['cards'].append(3)
        self.assertEqual(self.service.load_practice('one')['nested']['cards'], [1, 2])
        self.assertIsNone(self.service.load_practice('other'))
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.service.rate_game('once', [A, B], 0), range(12)))
        self.history.close()
        self.history = MatchHistory(self.path)
        self.service = Progression(self.history)
        self.assertEqual(self.service.ratings(A['id'])['game']['wins'], 1)
        self.assertEqual(self.service.ratings(B['id'])['game']['rating'], 870)
        self.assertEqual(self.service.load_practice('one')['phase'], 'play')
        self.service.delete_practice('one')
        self.service.delete_practice('one')
        self.assertIsNone(self.service.load_practice('one'))

    def test_merge_stay_backs_up_original_and_changes_only_unambiguous_guest(self):
        accounts = Accounts(self.history)
        account, _ = accounts.login('private-google-sub')
        accounts.choose_name(account['id'], 'slep')
        legacy = {'id': 'player:STAY', 'display_name': 'STAY', 'kind': 'guest'}
        records = [
            {'participants': [legacy, B], 'patch': '1.1.0', 'rounds': [{'winner': 0}], 'winner': 0},
            {'participants': [{**legacy, 'kind': 'account'}, B], 'patch': '1.0.0'},
            {'participants': [{**legacy, 'display_name': 'Other'}, B]},
            {'participants': [legacy, legacy]},
        ]
        with self.history.connection:
            for i, payload in enumerate(records):
                self.history.connection.execute('INSERT INTO matches VALUES (?, ?, ?, ?, ?)', (str(i), 'hash', None, i, json.dumps(payload)))
        self.service.merge_stay()
        rows = dict(self.history.connection.execute('SELECT id,payload FROM matches'))
        merged = json.loads(rows['0'])
        self.assertEqual(merged['participants'][0], {'id': 'account:' + account['id'], 'kind': 'account', 'unique_name': 'slep', 'display_name': 'STAY'})
        self.assertEqual(merged['rounds'], records[0]['rounds'])
        self.assertEqual(merged['patch'], '1.1.0')
        for i in range(1, 4):
            self.assertEqual(json.loads(rows[str(i)]), records[i])
        backups = self.history.connection.execute('SELECT payload FROM progression_migration_backup').fetchall()
        self.assertEqual([json.loads(row[0]) for row in backups], [records[0]])
        self.service.merge_stay()
        self.assertEqual(dict(self.history.connection.execute('SELECT id,payload FROM matches')), rows)
        self.assertEqual(self.history.connection.execute('SELECT count(*) FROM progression_migration_backup').fetchone()[0], 1)

    def test_merge_without_target_retries_after_account_created_and_named(self):
        accounts = Accounts(self.history)
        original = json.dumps({'participants': [
            {'id': 'player:STAY', 'display_name': 'STAY', 'kind': 'guest'}, B],
            'patch': '1.1.0', 'rounds': [{'winner': 0}]})
        with self.history.connection:
            self.history.connection.execute('INSERT INTO matches VALUES (?,?,?,?,?)',
                                            ('late-account', 'hash', None, 1, original))
        self.assertEqual(self.service.merge_stay(), 0)
        account, _ = accounts.login('late-account-sub')
        self.assertEqual(self.service.merge_stay(), 0)
        accounts.choose_name(account['id'], 'slep')
        self.assertEqual(self.service.merge_stay(), 1)
        merged = json.loads(self.history.connection.execute('SELECT payload FROM matches').fetchone()[0])
        self.assertEqual(merged['participants'][0]['id'], 'account:' + account['id'])
        self.assertEqual(self.service.merge_stay(), 0)
        self.assertEqual(self.history.connection.execute('SELECT payload FROM progression_migration_backup').fetchone()[0], original)



class ProgressionAtomicityTests(unittest.TestCase):
    def setUp(self):
        self.history = MatchHistory()
        self.addCleanup(self.history.close)
        self.service = Progression(self.history)

    def test_rating_failure_rolls_back_both_players_and_event(self):
        import sqlite3
        with self.history.connection:
            self.history.connection.execute("""CREATE TRIGGER reject_rating BEFORE INSERT ON ratings
                WHEN NEW.id='guest:browser-hash' BEGIN SELECT RAISE(ABORT,'test failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.service.rate_game('retry', [A, B], 0)
        # the first player's rating was written before the second failed: both are undone
        self.assertEqual(self.service.ratings(A['id'])['game'], {'rating': 1000, 'rd': 350, 'provisional': True,
                                                                 'wins': 0, 'draws': 0, 'losses': 0})
        with self.history.connection:
            self.history.connection.execute('DROP TRIGGER reject_rating')
        self.assertEqual(self.service.rate_game('retry', [A, B], 0)[0]['after'], 1130)

    def test_best_date_survives_equal_best_draw_and_reset(self):
        with patch('progression.time.time', return_value=10):
            self.service.practice_result('first', A, 0)
        self.service.reset_streak(A)
        with patch('progression.time.time', return_value=20):
            self.service.practice_result('equal', A, 0)
            self.service.practice_result('draw', A, None)
        self.assertEqual(self.service.profile(A)['best_at'], 10)
        self.service.practice_result('clear-draw', A, 0)
        self.assertEqual(self.service.profile(A)['draws_in_row'], 0)

    def test_same_label_guests_are_separate_and_private_fields_not_saved(self):
        other = {**B, 'id': 'guest:another-browser-hash', 'token': 'private-token'}
        self.service.rate_game('guests', [B, other], 1)
        self.assertEqual(self.service.ratings(B['id'])['game']['losses'], 1)
        self.assertEqual(self.service.ratings(other['id'])['game']['wins'], 1)
        self.assertNotIn('private-token', '\n'.join(self.history.connection.iterdump()))

    def test_invalid_game_does_not_change_ratings(self):
        for players, winner in (([A], 0), ([A, A], 0), ([A, B], 2)):
            with self.assertRaises(ValueError):
                self.service.rate_game('bad', players, winner)
        self.assertEqual(self.service.leaderboard()['pvp'], [])

    def test_migration_failure_rolls_back_backup_and_payload(self):
        import sqlite3
        accounts = Accounts(self.history)
        account, _ = accounts.login('migration-sub')
        accounts.choose_name(account['id'], 'slep')
        original = json.dumps({'participants': [
            {'id': 'player:STAY', 'display_name': 'STAY', 'kind': 'guest'}, B],
            'patch': 'old', 'rounds': [{'winner': 1}]})
        with self.history.connection:
            self.history.connection.execute('INSERT INTO matches VALUES (?,?,?,?,?)', ('legacy', 'hash', None, 1, original))
            self.history.connection.execute("""CREATE TRIGGER reject_migration BEFORE UPDATE ON matches
                BEGIN SELECT RAISE(ABORT,'test failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.service.merge_stay()
        self.assertEqual(self.history.connection.execute('SELECT payload FROM matches').fetchone()[0], original)
        self.assertEqual(self.history.connection.execute('SELECT count(*) FROM progression_migration_backup').fetchone()[0], 0)
        with self.history.connection:
            self.history.connection.execute('DROP TRIGGER reject_migration')
        self.assertEqual(self.service.merge_stay(), 1)
        self.assertEqual(self.history.connection.execute('SELECT payload FROM progression_migration_backup').fetchone()[0], original)



class ProgressionPatchAndLegacyTests(unittest.TestCase):
    def setUp(self):
        self.history = MatchHistory()
        self.addCleanup(self.history.close)
        self.service = Progression(self.history)

    def test_new_patch_carries_only_current_and_draws_from_latest_older(self):
        self.service.practice_result('old-win', A, 0, '1.2.0')
        self.service.practice_result('old-draw', A, None, '1.2.0')
        self.service.profile(A, '1.10.0')  # A future row must not seed an older patch.
        new = self.service.profile(A, '1.3.0')
        self.assertEqual((new['current_streak'], new['draws_in_row']), (1, 1))
        self.assertEqual((new['best_streak'], new['best_at']), (0, None))
        board = self.service.leaderboard('1.3.0')
        self.assertEqual((board['patch'], board['pvp']), ('1.3.0', []))
        # the Solo board is all time: the 1.2.0 best is still shown, with the streak still running (on notice after its draw)
        self.assertEqual([(r['id'], r['best_streak'], r['current_streak'], r['draws_in_row']) for r in board['solo']], [(A['id'], 1, 1, 1)])
        self.assertEqual(self.service.practice_result('second-draw', A, None, '1.3.0'), {'current': 0, 'best': 0, 'draws': 2})
        # Re-reading the profile must not re-seed it from the old patch.
        self.assertEqual(self.service.profile(A, '1.3.0')['current_streak'], 0)
        self.service.practice_result('next-win', A, 0, '1.3.0')
        self.assertEqual(self.service.profile(A, '1.4.0')['current_streak'], 1)
        # Numeric version order, not text order: 1.10 is newer than 1.3.
        self.service.practice_result('ten-win', A, 0, '1.10.0')
        self.assertEqual(self.service.profile(A, '1.11.0')['current_streak'], 2)

    def test_legacy_history_does_not_seed_initial_progression(self):
        original = json.dumps({'names': ['STAY', 'Golfbot'], 'patch': '1.1.0', 'solo': True,
                               'rounds': [{'winner': 0}, {'winner': 0}]})
        with self.history.connection:
            self.history.connection.execute('INSERT INTO matches VALUES (?,?,?,?,?)', ('legacy', 'hash', None, 1, original))
        profile = self.service.profile(A)
        self.assertEqual((profile['current_streak'], profile['draws_in_row'], profile['best_streak']), (0, 0, 0))

    def test_inferred_legacy_seats_preserve_other_metadata_and_registered_players(self):
        accounts = Accounts(self.history)
        account, _ = accounts.login('legacy-sub')
        accounts.choose_name(account['id'], 'slep')
        other = {'id': 'account:other', 'kind': 'account', 'unique_name': 'other', 'display_name': 'STAY', 'extra': 7}
        records = [
            {'names': ['STAY', 'Other']},
            {'names': ['Other', 'STAY'], 'participants': [None, None]},
            {'names': ['STAY', 'Other'], 'participants': [None, {**B, 'extra': 4}]},
            {'names': ['Other', 'STAY'], 'participants': [None, {'id': 'player:STAY', 'kind': 'guest', 'display_name': 'STAY'}]},
            {'names': ['STAY', 'Other'], 'participants': [other, None]},
            {'names': ['STAY', 'STAY']},
        ]
        with self.history.connection:
            for i, record in enumerate(records):
                record.update(patch='1.0.0', rounds=[{'winner': 0}], winner=0)
                self.history.connection.execute('INSERT INTO matches VALUES (?,?,?,?,?)', (str(i), 'hash', None, 1, json.dumps(record)))
        self.assertEqual(self.service.merge_stay(), 4)
        rows = {key: json.loads(value) for key, value in self.history.connection.execute('SELECT id,payload FROM matches')}
        for i, seat in ((0, 0), (1, 1), (2, 0), (3, 1)):
            self.assertEqual(rows[str(i)]['participants'][seat]['id'], 'account:' + account['id'])
            self.assertEqual(rows[str(i)]['rounds'], records[i]['rounds'])
            self.assertEqual(rows[str(i)]['patch'], records[i]['patch'])
        self.assertIsNone(rows['0']['participants'][1])
        self.assertIsNone(rows['1']['participants'][0])
        self.assertEqual(rows['2']['participants'][1], records[2]['participants'][1])
        self.assertEqual(rows['4'], records[4])
        self.assertEqual(rows['5'], records[5])
        self.assertEqual(self.service.merge_stay(), 0)
        self.assertEqual(self.history.connection.execute('SELECT count(*) FROM progression_migration_backup').fetchone()[0], 4)

    def test_forfeit_prediction_matches_the_series_it_predicts_however_far_apart(self):
        for game in range(8):
            self.service.rate_series(f'warm{game}', [A, B], 0)
        for seat in (0, 1):
            predicted = self.service.forfeit_loss([A, B], seat)
            self.assertGreaterEqual(predicted, 0)
        predicted = self.service.forfeit_loss([A, B], 1)
        self.assertEqual(-self.service.rate_series('next', [A, B], 0)[1]['delta'], predicted)
        # a lost cause costs little: the far lower-rated player was expected to lose
        self.assertLess(self.service.forfeit_loss([A, B], 1), 30)

    def test_a_split_is_rated_from_all_of_its_results_whatever_their_order(self):
        # ten wins and then three losses to the same player: still well ahead (10-3)
        for game in range(10):
            self.service.rate_series(f'w{game}', [A, B], 0)
        for game in range(3):
            lost = self.service.rate_series(f'l{game}', [A, B], 1)
            self.assertLess(lost[0]['delta'], 0)
            self.assertGreater(lost[1]['delta'], 0)
        first = (self.service.mmr(A), self.service.mmr(B))
        self.assertGreater(first[0], first[1] + 150)
        # the same thirteen results the other way round come to the same two ratings
        with self.history.connection:
            for table in ('ratings', 'rating_results', 'progression_events'):
                self.history.connection.execute(f'DELETE FROM {table}')
        for game in range(3):
            self.service.rate_series(f'l{game}', [A, B], 1)
        for game in range(10):
            self.service.rate_series(f'w{game}', [A, B], 0)
        self.assertEqual((self.service.mmr(A), self.service.mmr(B)), first)

    def test_an_upset_counts_for_more_and_nobody_moves_while_away(self):
        C = {'id': 'account:c', 'unique_name': 'c'}
        for game in range(6):
            self.service.rate_series(f'ab{game}', [A, B], 0)  # A far above B
        for game in range(4):
            self.service.rate_series(f'c{game}', [C, {'id': f'browser:x{game}'}], game % 2)  # C level
        high, low = self.service.mmr(A), self.service.mmr(B)
        over_high = self.service.rate_series('c-a', [C, A], 0)[0]['delta']
        self.assertEqual(self.service.mmr(B), low)  # B did not play: B has not moved
        with self.history.connection:
            self.history.connection.execute("DELETE FROM rating_results WHERE event_id='c-a'")
            self.history.connection.execute("DELETE FROM progression_events WHERE event_id='c-a'")
            self.history.connection.execute("UPDATE ratings SET rating=?, wins=wins-1 WHERE id=? AND kind='series'", (1000 , C['id']))
            self.history.connection.execute("UPDATE ratings SET rating=?, losses=losses-1 WHERE id=? AND kind='series'", (high, A['id']))
        over_low = self.service.rate_series('c-b', [C, B], 0)[0]['delta']
        self.assertGreater(over_high, over_low)
        self.assertGreater(over_low, 0)

    def test_the_split_under_way_is_rated_again_from_its_saved_matches_once(self):
        now = time.time()
        rated = lambda *ids: [{'id': player, 'label': player, 'before': 1000, 'after': 1000, 'delta': 0, 'rd': 300} for player in ids]
        a, b = A['id'], B['id']
        # as rated before 1.5.5, a result at a time: A won two series, then B won one (and stood above)
        matches = [('m1', a, b, 0), ('m2', a, b, 0), ('m3', a, b, 1)]
        with self.history.connection as db:
            db.execute("DELETE FROM history_meta WHERE key='split_fit_adopted'")
            for match_id, one, two, winner in matches:
                payload = {'id': match_id, 'rated': True, 'rounds': [
                    {'ended_at': now, 'winner': winner, 'game_rating': rated(one, two), 'mmr': rated(one, two), 'series_winner': winner}]}
                db.execute("INSERT INTO matches VALUES (?,?,?,?,?)", (match_id, 'h', 'g', now, json.dumps(payload)))
            # (a series of a split long over is left out)
            old = {'id': 'old', 'rated': True, 'rounds': [{'ended_at': 1000.0, 'winner': 1, 'game_rating': rated(a, b), 'mmr': rated(a, b), 'series_winner': 1}]}
            db.execute("INSERT INTO matches VALUES (?,?,?,?,?)", ('old', 'h', 'g', 1000.0, json.dumps(old)))
            split = splits.number(now)
            for player, rating, wins, losses in ((a, 950.0, 2, 1), (b, 1050.0, 1, 2)):
                for kind in ('series', 'game'):
                    db.execute("INSERT INTO ratings(id,kind,label,rating,rd,volatility,wins,draws,losses,played_at,patch,split) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                               (player, kind, player, rating, 200.0, .06, wins, 0, losses, now, PATCH, split))
        self.service = Progression(self.history)
        ratings = self.service.ratings(a)
        self.assertGreater(self.service.mmr(A), 1000)  # 2-1: ahead
        self.assertEqual(self.service.mmr(A) + self.service.mmr(B), 2000)
        self.assertEqual((ratings['series']['wins'], ratings['series']['losses']), (2, 1))  # the record is as it was
        self.assertEqual(ratings['game']['rating'], ratings['series']['rating'])
        self.assertEqual(self.history.connection.execute("SELECT count(*) FROM rating_results").fetchone()[0], 6)
        # and it is done the once: opening again changes nothing
        with self.history.connection as db:
            db.execute("UPDATE ratings SET rating=1234 WHERE id=? AND kind='series'", (a,))
        self.assertEqual(Progression(self.history).mmr(A), 1234)

    def test_a_loss_always_costs_and_a_win_always_pays(self):
        # B beats A twice for once the other way, then climbs on others while A is away
        for event, winner in (('1', 0), ('2', 0), ('3', 1)):
            self.service.rate_series(event, [A, B], winner)
        for i in range(6):
            self.service.rate_series(f'x{i}', [B, {'id': f'player:X{i}', 'display_name': f'X{i}'}], 0)
        # A's old results against B are worth more now: enough to hide the loss, but for the least it costs
        cost = self.service.forfeit_loss([A, B], 0)
        loser, winner = self.service.rate_series('last', [A, B], 1)
        self.assertLess(loser['delta'], -10)
        self.assertGreater(winner['delta'], 0)
        self.assertEqual(cost, -loser['delta'])  # (and leaving says the same)

    def test_the_split_under_way_is_replayed_in_order_once(self):
        C = {'id': 'player:C', 'display_name': 'C'}
        results = [(A, B, 1), (A, B, 1), (B, C, 1), (C, B, 0), (B, A, 1), (A, C, .5)]
        # as they come out rated one at a time...
        for i, (one, two, score) in enumerate(results):
            self.service.rate_series(str(i), [one, two], {1: 0, 0: 1, .5: None}[score])
        rated = {who['id']: self.service.ratings(who['id'])['series'] for who in (A, B, C)}
        # ...so they do replayed, from whatever the ratings had come to
        with self.history.connection as db:
            db.execute("DELETE FROM history_meta WHERE key='split_replayed'")
            db.execute("UPDATE ratings SET rating=1500, rd=99")
        self.service = Progression(self.history)
        self.assertEqual({who['id']: self.service.ratings(who['id'])['series'] for who in (A, B, C)}, rated)
        self.assertEqual(self.history.connection.execute("SELECT count(*) FROM rating_results").fetchone()[0], len(results))
        with self.history.connection as db:
            db.execute("UPDATE ratings SET rating=1234 WHERE id=?", (A['id'],))
        self.assertEqual(Progression(self.history).mmr(A), 1234)  # the once


class SplitTests(unittest.TestCase):
    """Ranked splits: both ratings start over every fortnight, at midnight Eastern between a
    Sunday and a Monday, and how everyone finished each split is kept."""

    def setUp(self):
        self.history = MatchHistory()
        self.addCleanup(self.history.close)
        self.service = Progression(self.history)
        self.turn = splits._midnight(splits.FIRST_RESET)  # Monday, December 14th 2026, 00:00 Eastern

    def test_the_calendar_of_splits(self):
        self.assertEqual(splits.number(self.turn - 1), 1)
        self.assertEqual(splits.number(self.turn), 2)
        self.assertEqual(splits.number(self.turn + 13 * 86400 + 3600), 2)
        self.assertEqual(splits.number(self.turn + 14 * 86400), 3)
        self.assertEqual(splits.number(self.turn + 100 * 14 * 86400), 102)
        # the first split is everything before: it has no start, and ends when the second begins
        self.assertEqual(splits.current(self.turn - 1), {'number': 1, 'starts_at': None, 'ends_at': self.turn})
        second = splits.current(self.turn + 5 * 86400)
        self.assertEqual((second['number'], second['starts_at']), (2, self.turn))
        self.assertEqual(splits.number(second['ends_at'] - 1), 2)
        self.assertEqual(splits.number(second['ends_at']), 3)
        self.assertEqual(splits.label(2), 'Split 2')
        # (a reset is at local midnight however the clocks stand: the split the clocks go
        # forward in, March 8th to 22nd 2027, is an hour short where the zone data is known)
        march = splits.current(self.turn + 85 * 86400)
        self.assertEqual(march['number'], 8)
        self.assertIn(march['ends_at'] - march['starts_at'], (14 * 86400, 14 * 86400 - 3600))
        self.assertEqual(splits.number(march['ends_at'] - 1), 8)
        self.assertEqual(splits.number(march['ends_at']), 9)

    def test_ratings_start_over_at_the_turn_and_the_last_split_is_kept(self):
        with patch('progression.time.time', return_value=self.turn - 3600):
            self.service.rate_series('s1', [A, B], 0)
            self.service.rate_game('g1', [A, B], 0)
            before = self.service.ratings(A['id'])
            self.assertEqual((before['series']['rating'], before['series']['wins']), (1130, 1))
            self.assertEqual(self.service.last_split(A['id']), None)  # no split has ended yet
            board = self.service.leaderboard(PATCH, combine_guests=False)
            self.assertEqual([row['id'] for row in board['pvp']], [A['id'], B['id']])
            self.assertEqual(board['split'], {'number': 1, 'starts_at': None, 'ends_at': self.turn})
        # the second split: everyone is unrated again, and the board is empty
        with patch('progression.time.time', return_value=self.turn + 60):
            fresh = self.service.ratings(A['id'])
            self.assertEqual(fresh['series'], {'rating': 1000, 'rd': 350, 'provisional': True, 'wins': 0, 'draws': 0, 'losses': 0})
            self.assertEqual(fresh['game']['rating'], 1000)
            board = self.service.leaderboard(PATCH, combine_guests=False)
            self.assertEqual(board['pvp'], [])
            self.assertEqual(board['split']['number'], 2)
            self.assertEqual(self.service.mmr(B), 1000)
            # but how the first split ended is kept: A came first of two on 1130
            self.assertEqual(self.service.last_split(A['id']), {'number': 1, 'mmr': 1130, 'rank': 1, 'provisional': True})
            self.assertEqual(self.service.last_split(B['id']), {'number': 1, 'mmr': 870, 'rank': 2, 'provisional': True})
            self.assertEqual(self.service.last_split('account:nobody'), None)
            # a first series of the new split moves from level, and the new ratings are the split's
            moved = self.service.rate_series('s2', [A, B], 1)
            self.assertEqual([(entry['before'], entry['after']) for entry in moved], [(1000, 870), (1000, 1130)])
            self.assertGreater(self.service.forfeit_loss([A, B], 1), 0)  # (a forfeit is priced on the new ratings)
            rows = self.service.leaderboard(PATCH, combine_guests=False)['pvp']
            self.assertEqual([(row['id'], row['mmr'], row['wins'], row['losses']) for row in rows], [(B['id'], 1130, 1, 0), (A['id'], 870, 0, 1)])
            self.assertEqual(self.service.last_split(A['id'])['number'], 1)  # (still the last one finished)
        # the third: the second's final numbers are the last split's now, and someone who sat
        # it out is still shown as they finished the first
        C = {'id': 'account:three', 'kind': 'account', 'unique_name': 'three', 'display_name': 'Three'}
        with patch('progression.time.time', return_value=self.turn + 14 * 86400 + 60):
            self.service.rate_series('s3', [A, C], 0)
            self.assertEqual(self.service.last_split(A['id']), {'number': 2, 'mmr': 870, 'rank': 2, 'provisional': True})
            self.assertEqual(self.service.last_split(B['id'])['number'], 2)
            self.assertEqual(self.service.last_split(C['id']), None)
            kept = self.history.connection.execute('SELECT id, kind, split FROM ratings_history ORDER BY split, id, kind').fetchall()
            self.assertEqual(kept, [(A['id'], 'game', 1), (A['id'], 'series', 1), (B['id'], 'game', 1), (B['id'], 'series', 1),
                                    (A['id'], 'series', 2), (B['id'], 'series', 2)])

    def test_the_recap_of_a_finished_split(self):
        with patch('progression.time.time', return_value=self.turn - 3600):
            self.service.rate_series('s1', [A, B], 0)
            self.service.rate_game('g1', [A, B], 0)
            self.service.rate_game('g2', [A, B], 1)
            self.assertIsNone(self.service.split_recap(A['id']))  # (no split has finished yet)
            # (a debug server previews the split under way as if it ended this moment)
            preview = self.service.split_recap(A['id'], preview=True)
            self.assertEqual((preview['number'], preview['preview'], preview['me']['mmr'], preview['me']['rank'], preview['next']['number']), (1, True, 1130, 1, 2))
        with patch('progression.time.time', return_value=self.turn + 60):
            recap = self.service.split_recap(A['id'])
            self.assertEqual({key: recap[key] for key in ('number', 'ended_at', 'players', 'seen', 'preview')},
                             {'number': 1, 'ended_at': self.turn, 'players': 2, 'seen': False, 'preview': False})
            self.assertEqual(recap['next'], splits.current(self.turn + 60))
            # the top three as the board showed them (the guests as one row), each with both records
            # (an account's label is its unique name here, as on the board; the page puts the display name over it)
            self.assertEqual([(row['id'], row['label'], row['mmr'], row['wins'], row['losses'], row['games']) for row in recap['top']],
                             [(A['id'], 'one', 1130, 1, 0, {'wins': 1, 'draws': 0, 'losses': 1}),
                              ('guests', 'Guest', 870, 0, 1, {'wins': 1, 'draws': 0, 'losses': 1})])
            # your own: your place among everyone rated, final MMR and records
            self.assertEqual((recap['me']['rank'], recap['me']['mmr'], recap['me']['provisional'], recap['me']['wins'], recap['me']['losses'], recap['me']['games']),
                             (1, 1130, True, 1, 0, {'wins': 1, 'draws': 0, 'losses': 1}))
            theirs = self.service.split_recap(B['id'])
            self.assertEqual((theirs['me']['rank'], theirs['me']['mmr'], theirs['players']), (2, 870, 2))
            # someone who sat the split out still sees how it finished
            nobody = self.service.split_recap('account:nobody')
            self.assertEqual((nobody['me'], nobody['players'], len(nobody['top'])), (None, 2, 2))
            # seen once, by that player, for that split...
            self.service.mark_split_recap_seen(A['id'], 1)
            self.assertTrue(self.service.split_recap(A['id'])['seen'])
            self.assertFalse(self.service.split_recap(B['id'])['seen'])
            # ...until its numbers are corrected (RECAP_REVISION raised): then they get their look again
            with patch('progression.RECAP_REVISION', RECAP_REVISION + 1):
                self.assertFalse(self.service.split_recap(A['id'])['seen'])
                self.service.mark_split_recap_seen(A['id'], 1)
                self.assertTrue(self.service.split_recap(A['id'])['seen'])
            self.assertTrue(self.service.split_recap(A['id'])['seen'])  # (a later look counts for the earlier numbers)
        # a split nobody played in has no recap
        with patch('progression.time.time', return_value=self.turn + 14 * 86400 + 60):
            self.assertIsNone(self.service.split_recap(A['id']))

    def test_a_place_is_the_boards_not_one_among_everyones_own_ratings(self):
        # On the board every guest is one "Guest" row, ranked by the guests' average: a place (in a
        # recap, and the last split's on a profile) is where that board put you, so a guest's lucky
        # few series never push an account below the place the board showed it all split.
        D = {'id': 'account:four', 'kind': 'account', 'unique_name': 'four', 'display_name': 'Four'}
        G = {'id': 'browser:' + 'g' * 32, 'kind': 'guest', 'display_name': 'Guest'}
        H = {'id': 'browser:' + 'h' * 32, 'kind': 'guest', 'display_name': 'Guest'}
        with patch('progression.time.time', return_value=self.turn - 3600):
            self.service.rate_series('s1', [A, D], 0)  # A 1130, D 870
            self.service.rate_series('s2', [G, H], 0)  # G 1130, H 870...
            self.service.rate_series('s3', [G, H], 0)  # ...and G above A, on their own numbers
            raw = self.service.leaderboard(PATCH, combine_guests=False)['pvp']
            self.assertEqual([row['id'] for row in raw], [G['id'], A['id'], D['id'], H['id']])
            self.assertGreater(raw[0]['mmr'], raw[1]['mmr'])
        with patch('progression.time.time', return_value=self.turn + 60):
            recap = self.service.split_recap(A['id'])
            # the board: A first, the guests as one row on their average, then D
            self.assertEqual([row['id'] for row in recap['top']], [A['id'], 'guests', D['id']])
            self.assertEqual((recap['players'], recap['me']['rank']), (3, 1))
            self.assertEqual(self.service.last_split(A['id'])['rank'], 1)
            self.assertEqual((self.service.split_recap(D['id'])['me']['rank'], self.service.last_split(D['id'])['rank']), (3, 3))
            # a guest's place is where their own numbers stand among the accounts
            self.assertEqual((self.service.split_recap(G['id'])['me']['rank'], self.service.last_split(G['id'])['rank']), (1, 1))
            self.assertEqual((self.service.split_recap(H['id'])['me']['rank'], self.service.last_split(H['id'])['rank']), (3, 3))

    def test_ratings_from_before_splits_belong_to_the_first(self):
        # a live database from before: a ratings table with no split column, with ratings in it
        history = MatchHistory()
        self.addCleanup(history.close)
        with history.connection:
            history.connection.execute("""CREATE TABLE ratings (id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL,
                rating REAL NOT NULL, rd REAL NOT NULL, volatility REAL NOT NULL, wins INTEGER NOT NULL DEFAULT 0,
                draws INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, played_at REAL, patch TEXT NOT NULL,
                PRIMARY KEY(id, kind))""")
            history.connection.execute("INSERT INTO ratings VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                                       (A['id'], 'series', 'One', 1240.0, 60.0, 0.06, 9, 0, 3, self.turn - 86400, PATCH))
        service = Progression(history)
        with patch('progression.time.time', return_value=self.turn - 3600):
            self.assertEqual(service.ratings(A['id'])['series']['rating'], 1240)
            self.assertEqual(service.leaderboard(PATCH, combine_guests=False)['pvp'][0]['mmr'], 1240)
        with patch('progression.time.time', return_value=self.turn + 60):
            self.assertEqual(service.ratings(A['id'])['series']['rating'], 1000)
            self.assertEqual(service.last_split(A['id']), {'number': 1, 'mmr': 1240, 'rank': 1, 'provisional': False})
        # (opening the same database again adds nothing twice)
        Progression(history)
        self.assertEqual(history.connection.execute("SELECT COUNT(*) FROM ratings_history").fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
