"""Persistent progression on MatchHistory's connection and synchronization lock.

Identities contain a public stable id and display_name (unique_name for accounts).
Guest ids must already be browser-derived hashes supplied by the host. Solo
winner 0 means the human won; 1 means the bot won; None means a draw.
"""
import json
import logging
import time

import glicko
import rerate_152
import splits
from patches import PATCH_VERSION as PATCH  # one release label for the whole server

log = logging.getLogger(__name__)

GUESTS_ID = 'guests'  # the single row every guest shares on a leaderboard
# The recap of a finished split (split_recap) is shown to each player once, as of this
# revision of its numbers: raise it when they are corrected, and everyone gets their look
# at it again. (2: a place was among everyone's own ratings, where a guest's lucky few
# series could stand above an account the board, with its one Guest row, had first.)
RECAP_REVISION = 2
# Everyone has two Glicko ratings: one from their Ranked series (their MMR, which
# the PVP leaderboard ranks) and one from their Ranked games. Both start over with
# each Ranked split (splits.py): the ratings table holds the split under way, and
# ratings_history every finished split's final numbers.
#
# A rating is worked out from every result its player has had in the split, taken
# together (glicko.fit; 1.5.5 on): each counts the same whenever it was played, and
# for more the less expected it was. Before that each result moved the rating a step
# from where the last had left it, and so the latest few decided it: ten wins and
# then three losses to the player they were won from left the winner of ten below.
# A rating is only worked out again when its own player has a result: nobody's MMR
# moves while they are away. What their past opponents have done since is taken in then
# too, and could cancel the result out: so a result always moves a rating by at least
# LEAST_SHARE of what it is worth by itself. rating_results holds the split's results.
LEAST_SHARE = .5
RATING_KINDS = ('series', 'game')
RATING_FIELDS = ('label', 'rating', 'rd', 'volatility', 'wins', 'draws', 'losses', 'played_at', 'patch')


class Progression:
    def __init__(self, history):
        self.db, self.lock = history.connection, history.lock
        with self.lock, self.db:
            self.db.execute('''CREATE TABLE IF NOT EXISTS progression_players (
                patch TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL,
                elo INTEGER NOT NULL DEFAULT 1000, wins INTEGER NOT NULL DEFAULT 0,
                draws INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
                current_streak INTEGER NOT NULL DEFAULT 0,
                best_streak INTEGER NOT NULL DEFAULT 0,
                draws_in_row INTEGER NOT NULL DEFAULT 0, best_at REAL,
                solo_games INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(patch, id))''')
            self.db.execute('''CREATE TABLE IF NOT EXISTS progression_events (
                patch TEXT NOT NULL, mode TEXT NOT NULL, event_id TEXT NOT NULL,
                result TEXT NOT NULL, PRIMARY KEY(patch, mode, event_id))''')
            self.db.execute('''CREATE TABLE IF NOT EXISTS progression_practice (
                account_id TEXT PRIMARY KEY, payload TEXT NOT NULL)''')
            self.db.execute('''CREATE TABLE IF NOT EXISTS progression_migration_backup (
                migration TEXT NOT NULL, match_id TEXT NOT NULL, payload TEXT NOT NULL,
                backed_up_at REAL NOT NULL, PRIMARY KEY(migration, match_id))''')
            # Glicko-2 ratings (1.4.0 on). Unlike the Elo before them, kept in
            # progression_players for each patch, these carry on from patch to patch.
            self.db.execute("""CREATE TABLE IF NOT EXISTS ratings (
                id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL,
                rating REAL NOT NULL, rd REAL NOT NULL, volatility REAL NOT NULL,
                wins INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
                losses INTEGER NOT NULL DEFAULT 0, played_at REAL, patch TEXT NOT NULL,
                PRIMARY KEY(id, kind))""")
            # the Ranked split each rating belongs to (ratings from before splits are the first's)
            if 'split' not in {row[1] for row in self.db.execute('PRAGMA table_info(ratings)')}:
                self.db.execute("ALTER TABLE ratings ADD COLUMN split INTEGER NOT NULL DEFAULT 1")
            # every finished split's final ratings, as they stood when it ended
            self.db.execute("""CREATE TABLE IF NOT EXISTS ratings_history (
                id TEXT NOT NULL, kind TEXT NOT NULL, split INTEGER NOT NULL, label TEXT NOT NULL,
                rating REAL NOT NULL, rd REAL NOT NULL, volatility REAL NOT NULL,
                wins INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
                losses INTEGER NOT NULL DEFAULT 0, played_at REAL, patch TEXT NOT NULL,
                PRIMARY KEY(id, kind, split))""")
            # every rated result of the split under way: `a` against `b`, and what `a` took (1, .5, 0)
            self.db.execute("""CREATE TABLE IF NOT EXISTS rating_results (
                kind TEXT NOT NULL, event_id TEXT NOT NULL, split INTEGER NOT NULL,
                a TEXT NOT NULL, b TEXT NOT NULL, score REAL NOT NULL, at REAL NOT NULL,
                PRIMARY KEY(kind, event_id))""")
            # who has had their look at which finished split's recap (split_recap), so it is
            # shown once: on any device of an account, on this browser for a guest
            self.db.execute("""CREATE TABLE IF NOT EXISTS split_recaps_seen (
                id TEXT NOT NULL, split INTEGER NOT NULL, seen_at REAL NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(id, split))""")
            # (which revision of the recap they saw: a corrected one, RECAP_REVISION on, is shown again)
            if 'revision' not in {row[1] for row in self.db.execute('PRAGMA table_info(split_recaps_seen)')}:
                self.db.execute("ALTER TABLE split_recaps_seen ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
            columns = {row[1] for row in self.db.execute('PRAGMA table_info(progression_players)')}
            if 'solo_wins' not in columns:
                for column in ('solo_wins', 'solo_draws', 'solo_losses'):
                    self.db.execute(f'ALTER TABLE progression_players ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0')
                self._restore_solo_records()
        # a one-off repair of two ratings rated under 1.5.2's patch widening (see that module)
        rerate_152.run(self)
        # the split under way, rated again from all of its results at once (1.5.5)
        self._adopt_split_fit()
        # ...and then in the order they came, each of them counting for something
        self._replay_split()

    def _restore_solo_records(self):
        # Recover practice outcomes from pre-counter events and saved identities.
        matches = {match_id: (host, json.loads(payload)) for match_id, host, payload in
                   self.db.execute('SELECT id,host,payload FROM matches')}
        for patch, event_id, payload in self.db.execute(
                "SELECT patch,event_id,result FROM progression_events WHERE mode='solo'").fetchall():
            match_id, _, _round = event_id.rpartition(':')
            if match_id not in matches:
                continue
            host, match = matches[match_id]
            profiles = match.get('participants') or []
            identity = profiles[0] if profiles else None
            player_id = identity['id'] if identity and identity.get('kind') == 'account' else 'browser:' + host[:32]
            result = json.loads(payload)
            draw = result['draws'] > 0
            win = not draw and result['current'] > 0
            self.db.execute('''UPDATE progression_players SET solo_wins=solo_wins+?,
                solo_draws=solo_draws+?,solo_losses=solo_losses+? WHERE patch=? AND id=?''',
                (int(win), int(draw), int(not win and not draw), patch, player_id))


    @staticmethod
    def _label(identity):
        return identity.get('unique_name') or identity.get('display_name') or identity.get('label') or 'Guest'

    @staticmethod
    def _patch_version(patch):
        parts = patch.split('.')
        return tuple(map(int, parts)) if len(parts) == 3 and all(p.isdigit() for p in parts) else None

    def _player(self, identity, patch):
        current, draws = 0, 0
        exists = self.db.execute('SELECT 1 FROM progression_players WHERE patch=? AND id=?',
                                 (patch, identity['id'])).fetchone()
        version = self._patch_version(patch)
        if not exists and version is not None:
            older = []
            for previous_patch, streak, previous_draws in self.db.execute(
                    'SELECT patch,current_streak,draws_in_row FROM progression_players WHERE id=?',
                    (identity['id'],)):
                previous_version = self._patch_version(previous_patch)
                if previous_version is not None and previous_version < version:
                    older.append((previous_version, streak, previous_draws))
            if older:
                _, current, draws = max(older)
        self.db.execute('''INSERT INTO progression_players(patch,id,label,current_streak,draws_in_row)
            VALUES (?,?,?,?,?) ON CONFLICT(patch,id) DO UPDATE SET label=excluded.label''',
            (patch, identity['id'], self._label(identity), current, draws))
        row = self.db.execute('''SELECT id,label,elo,wins,draws,losses,
            current_streak,best_streak,draws_in_row,best_at
            FROM progression_players WHERE patch=? AND id=?''', (patch, identity['id'])).fetchone()
        return dict(zip(('id', 'label', 'elo', 'wins', 'draws', 'losses',
                         'current_streak', 'best_streak', 'draws_in_row', 'best_at'), row))

    def profile(self, identity, patch=PATCH):
        """Return public fields; a new patch inherits only ongoing streak and draws."""
        with self.lock, self.db:
            return self._player(identity, patch)

    def _event(self, event_id, mode, patch):
        row = self.db.execute('''SELECT result FROM progression_events
            WHERE patch=? AND mode=? AND event_id=?''', (patch, mode, event_id)).fetchone()
        return json.loads(row[0]) if row else None

    def _record(self, event_id, mode, patch, result):
        self.db.execute('INSERT INTO progression_events VALUES (?,?,?,?)',
                        (patch, mode, event_id, json.dumps(result)))
        return result

    @staticmethod
    def _participants(participants):
        if len(participants) != 2 or participants[0]['id'] == participants[1]['id']:
            raise ValueError('Two distinct participants are required.')

    @staticmethod
    def _winner(winner):
        if winner is not None and (type(winner) is not int or winner not in (0, 1)):
            raise ValueError('Winner must be seat 0, seat 1, or None.')

    def _turn_split(self, now):
        """The Ranked split under way at `now`. When a new one has begun since the ratings
        were last looked at, every rating of the split before is put away in
        ratings_history (as it stood when the split ended) and taken out of play: everyone
        starts the new split level. Called inside the lock and a transaction."""
        split = splits.number(now)
        if split != getattr(self, '_split_seen', None):
            self.db.execute("""INSERT OR IGNORE INTO ratings_history(id,kind,split,label,rating,rd,volatility,
                wins,draws,losses,played_at,patch) SELECT id,kind,split,label,rating,rd,volatility,
                wins,draws,losses,played_at,patch FROM ratings WHERE split != ? AND wins+draws+losses > 0""", (split,))
            self.db.execute("DELETE FROM ratings WHERE split != ?", (split,))
            self.db.execute("DELETE FROM rating_results WHERE split != ?", (split,))
            self._split_seen = split
        return split

    def _rating(self, player_id, kind, patch, now):
        """One rating as it stands right now: less certain after time away (a new patch
        leaves it be; a split starts it over). Someone never rated starts level, and as
        unsure as can be."""
        row = self.db.execute(f"""SELECT {','.join(RATING_FIELDS)} FROM ratings WHERE id=? AND kind=?""",
                              (player_id, kind)).fetchone()
        if row is None:
            return {'label': None, 'rating': glicko.START, 'rd': glicko.START_RD, 'volatility': glicko.START_VOL,
                    'wins': 0, 'draws': 0, 'losses': 0, 'played_at': None, 'patch': patch}
        entry = dict(zip(RATING_FIELDS, row))
        if entry['played_at'] is not None:
            entry['rd'] = glicko.idle(entry['rd'], entry['volatility'], now - entry['played_at'])
        return entry

    def _rate(self, kind, event_id, participants, winner, patch):
        self._participants(participants)
        self._winner(winner)
        with self.lock, self.db:
            return self._rate_locked(kind, event_id, participants, winner, patch, time.time())

    def _rate_step(self, kind, event_id, participants, winner, patch, now):
        """A result rated as it was before 1.5.5: a Glicko-2 step from where each rating stood
        (kept for rerate_152, which does one old series again as it should have been done)."""
        mode = 'glicko-' + kind
        previous = self._event(event_id, mode, patch)
        if previous is not None:
            return previous
        split = self._turn_split(now)
        before = [self._rating(identity['id'], kind, patch, now) for identity in participants]
        result = []
        for seat, identity in enumerate(participants):
            mine, theirs = before[seat], before[1 - seat]
            score = .5 if winner is None else float(winner == seat)
            rating, rd, volatility = glicko.update((mine['rating'], mine['rd'], mine['volatility']),
                                                   [((theirs['rating'], theirs['rd']), score)])
            label = self._label(identity)
            self.db.execute("""INSERT INTO ratings(id,kind,label,rating,rd,volatility,wins,draws,losses,played_at,patch,split)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id,kind) DO UPDATE SET label=excluded.label,
                rating=excluded.rating, rd=excluded.rd, volatility=excluded.volatility,
                wins=wins+excluded.wins, draws=draws+excluded.draws, losses=losses+excluded.losses,
                played_at=excluded.played_at, patch=excluded.patch, split=excluded.split""",
                (identity['id'], kind, label, rating, rd, volatility, int(winner == seat), int(winner is None),
                 int(winner is not None and winner != seat), now, patch, split))
            shown = round(mine['rating']), round(rating)
            result.append({'id': identity['id'], 'label': label, 'before': shown[0], 'after': shown[1],
                           'delta': shown[1] - shown[0], 'rd': round(rd)})
        return self._record(event_id, mode, patch, result)

    def _fitted(self, kind, split, players, patch, now, extra=(), without=None):
        """The ratings the split's results give `players`, as {id: (rating, rd)}: each from
        all of their own results, against their opponents as they stand now (the players
        here against each other as they come out: worked out together). `extra` is results
        to count as well, as (a, b, a's score): what a result not yet had would do; `without`
        is the event of one to leave out."""
        marks = ','.join('?' * len(players))
        results = [*self.db.execute(f"""SELECT a, b, score FROM rating_results WHERE kind=? AND split=?
            AND event_id IS NOT ? AND (a IN ({marks}) OR b IN ({marks}))""",
            (kind, split, without, *players, *players)), *extra]
        standing = {}

        def stands(player):
            if player not in standing:
                entry = self._rating(player, kind, patch, now)
                standing[player] = (entry['rating'], entry['rd'])
            return standing[player]

        mine = {player: [(b if a == player else a, score if a == player else 1 - score)
                         for a, b, score in results if player in (a, b)] for player in players}
        for _ in range(60):
            moved = 0.0
            for player in players:
                before = stands(player)[0]
                standing[player] = glicko.fit([(stands(other), score) for other, score in mine[player]])
                moved = max(moved, abs(standing[player][0] - before))
            if moved < 1e-6:
                break
        return {player: standing[player] for player in players}

    def _outcome(self, kind, split, participants, winner, patch, now, event_id=None, extra=()):
        """Both players' (rating, rd) once the split's results are all counted, by seat: the
        one being rated among them (its `event_id`), or given as `extra` if it is not had yet.
        Whatever else has changed since they last played, a winner goes up and a loser down,
        by LEAST_SHARE of what this result is worth at the least: the difference it makes to
        the rating the split's results give, everyone else as they stand now."""
        ids = [identity['id'] for identity in participants]
        fitted = self._fitted(kind, split, ids, patch, now, extra)
        others = self._fitted(kind, split, ids, patch, now, without=event_id)
        out = []
        for seat, player in enumerate(ids):
            rating, rd = fitted[player]
            stood = self._rating(player, kind, patch, now)['rating']
            if winner is not None:
                least = stood + LEAST_SHARE * (rating - others[player][0])
                rating = max(rating, least, stood) if winner == seat else min(rating, least, stood)
            out.append((rating, rd))
        return out

    def _rate_locked(self, kind, event_id, participants, winner, patch, now):
        """_rate's work as of the time `now`, for a caller holding the lock inside a transaction."""
        mode = 'glicko-' + kind
        previous = self._event(event_id, mode, patch)
        if previous is not None:
            return previous
        split = self._turn_split(now)
        before = [self._rating(identity['id'], kind, patch, now) for identity in participants]
        self.db.execute("INSERT OR REPLACE INTO rating_results(kind,event_id,split,a,b,score,at) VALUES (?,?,?,?,?,?,?)",
                        (kind, event_id, split, participants[0]['id'], participants[1]['id'],
                         .5 if winner is None else float(winner == 0), now))
        after = self._outcome(kind, split, participants, winner, patch, now, event_id)
        result = []
        for seat, identity in enumerate(participants):
            mine, (rating, rd) = before[seat], after[seat]
            label = self._label(identity)
            self.db.execute("""INSERT INTO ratings(id,kind,label,rating,rd,volatility,wins,draws,losses,played_at,patch,split)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id,kind) DO UPDATE SET label=excluded.label,
                rating=excluded.rating, rd=excluded.rd, volatility=excluded.volatility,
                wins=wins+excluded.wins, draws=draws+excluded.draws, losses=losses+excluded.losses,
                played_at=excluded.played_at, patch=excluded.patch, split=excluded.split""",
                (identity['id'], kind, label, rating, rd, mine['volatility'], int(winner == seat), int(winner is None),
                 int(winner is not None and winner != seat), now, patch, split))
            shown = round(mine['rating']), round(rating)
            result.append({'id': identity['id'], 'label': label, 'before': shown[0], 'after': shown[1],
                           'delta': shown[1] - shown[0], 'rd': round(rd)})
        return self._record(event_id, mode, patch, result)

    def _adopt_split_fit(self):
        """Once, as 1.5.5 arrives: the split under way is rated again from all of its results
        (found in the saved matches), as every result is from here on. Each rating's W-D-L
        stays as it is; only the rating and how sure it is are worked out again."""
        mark = 'split_fit_adopted'  # (in history_meta, once this has run)
        now = time.time()
        with self.lock, self.db:
            self.db.execute('CREATE TABLE IF NOT EXISTS history_meta (key TEXT PRIMARY KEY, value REAL NOT NULL)')
            if self.db.execute("SELECT 1 FROM history_meta WHERE key=?", (mark,)).fetchone():
                return None
            self.db.execute("INSERT INTO history_meta VALUES (?,?)", (mark, now))
            # (the ratings of a split already over are left for the turn of the split to put away)
            split = splits.number(now)
            if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='matches'").fetchone():
                return None
            for match_id, payload in self.db.execute("SELECT id, payload FROM matches WHERE json_extract(payload, '$.rated')").fetchall():
                for number, game in enumerate(json.loads(payload).get('rounds') or [], 1):
                    at = game.get('ended_at') if isinstance(game, dict) else None
                    if not at or splits.number(at) != split:
                        continue
                    for kind, key, event_id, won in (('game', 'game_rating', f'{match_id}:{number}', game.get('winner')),
                                                     ('series', 'mmr', f'{match_id}:series', game.get('series_winner'))):
                        rated = game.get(key)
                        if not isinstance(rated, list) or len(rated) != 2 or won not in (0, 1, None):
                            continue
                        self.db.execute("INSERT OR IGNORE INTO rating_results(kind,event_id,split,a,b,score,at) VALUES (?,?,?,?,?,?,?)",
                                        (kind, event_id, split, rated[0]['id'], rated[1]['id'], .5 if won is None else float(won == 0), at))
            moved = {}
            for kind in RATING_KINDS:
                players = sorted({player for row in self.db.execute(
                    "SELECT a, b FROM rating_results WHERE kind=? AND split=?", (kind, split)) for player in row})
                if not players:
                    continue
                # (everyone from level, and round until nobody moves: no order of play in it)
                self.db.execute("UPDATE ratings SET rating=?, rd=? WHERE kind=? AND split=?", (glicko.START, glicko.START_RD, kind, split))
                for _ in range(40):
                    fitted = self._fitted(kind, split, players, PATCH, now)
                    for player, (rating, rd) in fitted.items():
                        self.db.execute("UPDATE ratings SET rating=?, rd=? WHERE id=? AND kind=? AND split=?", (rating, rd, player, kind, split))
                moved[kind] = {player: round(rating) for player, (rating, rd) in fitted.items()}
        if moved:
            log.info("Split %s rated again from all of its results: %s", split, moved)
        return moved

    def _replay_split(self):
        """Once: the results of the split under way, rated again one after another in the order
        they were had, as _outcome rates them now (a loss could cost nothing before). Each
        rating's W-D-L stays as it is, and so does what each result said it moved at the time."""
        mark = 'split_replayed'  # (in history_meta, once this has run)
        now = time.time()
        with self.lock, self.db:
            if self.db.execute("SELECT 1 FROM history_meta WHERE key=?", (mark,)).fetchone():
                return None
            self.db.execute("INSERT INTO history_meta VALUES (?,?)", (mark, now))
            split = splits.number(now)
            results = self.db.execute("""SELECT kind, event_id, a, b, score, at FROM rating_results
                WHERE split=? ORDER BY at, rowid""", (split,)).fetchall()
            if not results:
                return None
            # (kept to the side while they are replayed: each is to be rated knowing only those before it)
            self.db.execute("DELETE FROM rating_results WHERE split=?", (split,))
            for player, kind in {(player, kind) for kind, _, a, b, _, _ in results for player in (a, b)}:
                self.db.execute("UPDATE ratings SET rating=?, rd=?, played_at=NULL WHERE id=? AND kind=? AND split=?",
                                (glicko.START, glicko.START_RD, player, kind, split))
            moved = {}
            for kind, event_id, a, b, score, at in results:
                self.db.execute("INSERT INTO rating_results(kind,event_id,split,a,b,score,at) VALUES (?,?,?,?,?,?,?)",
                                (kind, event_id, split, a, b, score, at))
                winner = None if score == .5 else 0 if score == 1 else 1
                after = self._outcome(kind, split, [{'id': a}, {'id': b}], winner, PATCH, at, event_id)
                for player, (rating, rd) in zip((a, b), after):
                    self.db.execute("UPDATE ratings SET rating=?, rd=?, played_at=? WHERE id=? AND kind=? AND split=?",
                                    (rating, rd, at, player, kind, split))
                    moved.setdefault(kind, {})[player] = round(rating)
        log.info("Split %s replayed, result by result: %s", split, moved)
        return moved

    def rate_game(self, event_id, participants, winner, patch=PATCH):
        """Rate one Ranked game (the game rating); a retry returns its first result unchanged.

        Each rating has id, label, before, after, delta and rd, rounded as shown.
        Both players are rated against the other's numbers going in.
        """
        return self._rate('game', event_id, participants, winner, patch)

    def rate_series(self, event_id, participants, winner, patch=PATCH):
        """Rate one decided Ranked series (the series rating, shown as MMR), once.

        The winner is the seat that won it (by the match's own scoring, or because
        the other player left), or None for a drawn series.
        """
        return self._rate('series', event_id, participants, winner, patch)

    def forfeit_loss(self, participants, seat, patch=PATCH):
        """The MMR leaving now would cost `seat` (never negative), without recording anything."""
        self._participants(participants)
        if type(seat) is not int or seat not in (0, 1):
            raise ValueError('Seat must be 0 or 1.')
        now = time.time()
        with self.lock, self.db:
            self._turn_split(now)
            mine = self._rating(participants[seat]['id'], 'series', patch, now)
            # (the series lost, counted with every other result of theirs this split)
            ids = [identity['id'] for identity in participants]
            after = self._outcome('series', self._turn_split(now), participants, 1 - seat, patch, now,
                                  extra=[(ids[0], ids[1], float(seat == 1))])[seat][0]
        return max(0, round(mine['rating']) - round(after))

    def ratings(self, player_id, patch=PATCH):
        """Someone's two ratings as shown: {'series': {...}, 'game': {...}}, each with its
        rating, rd, whether it is still settling, and its W-D-L (this split's)."""
        now = time.time()
        with self.lock, self.db:
            self._turn_split(now)
            entries = {kind: self._rating(player_id, kind, patch, now) for kind in RATING_KINDS}
        return {kind: {'rating': round(entry['rating']), 'rd': round(entry['rd']),
                       'provisional': entry['rd'] > glicko.PROVISIONAL_RD,
                       'wins': entry['wins'], 'draws': entry['draws'], 'losses': entry['losses']}
                for kind, entry in entries.items()}

    def mmr(self, identity, patch=PATCH):
        """Someone's MMR: their series rating, as a whole number."""
        return self.ratings(identity['id'], patch)['series']['rating']

    def split(self, now=None):
        """The Ranked split under way: its number and when it began and ends (see splits.current)."""
        return splits.current(time.time() if now is None else now)

    def last_split(self, player_id):
        """How someone finished the last split they played a Ranked series in: {'number', 'mmr',
        'rank' (their place on that split's board, as it showed: see _place), 'provisional'}, or
        None for one who has not."""
        now = time.time()
        with self.lock, self.db:
            self._turn_split(now)
            row = self.db.execute("""SELECT split FROM ratings_history WHERE id=? AND kind='series'
                AND wins+draws+losses > 0 ORDER BY split DESC LIMIT 1""", (player_id,)).fetchone()
            if row is None:
                return None
            board = self._split_board('ratings_history', row[0])
        mine = next(entry for entry in board if entry['id'] == player_id)
        return {'number': row[0], 'mmr': mine['mmr'], 'rank': self._place(board, mine), 'provisional': mine['provisional']}

    def _split_board(self, table, split):
        """Everyone who finished a Ranked series in a split, by MMR (under the lock): each with
        their final numbers and both records, from `ratings` (the split under way) or
        `ratings_history` (a finished one)."""
        rows = self.db.execute(f"""SELECT id, kind, label, rating, rd, wins, draws, losses FROM {table}
            WHERE split=? AND wins+draws+losses > 0""", (split,)).fetchall()
        players = {}
        for player, kind, label, rating, rd, wins, draws, losses in rows:
            players.setdefault(player, {'label': label})[kind] = (rating, rd, wins, draws, losses)
        board = []
        for player, entry in players.items():
            if 'series' not in entry:
                continue  # (games, but no series finished: not on the board)
            rating, rd, wins, draws, losses = entry['series']
            game = entry.get('game') or (glicko.START, glicko.START_RD, 0, 0, 0)
            board.append({'id': player, 'label': entry['label'], 'mmr': round(rating), 'provisional': rd > glicko.PROVISIONAL_RD,
                          'wins': wins, 'draws': draws, 'losses': losses, 'game_rating': round(game[0]),
                          'games': {'wins': game[2], 'draws': game[3], 'losses': game[4]}})
        board.sort(key=lambda row: (-row['mmr'], row['id']))
        return board

    def _place(self, board, mine):
        """Someone's place on a board as the page shows it (_combine_guests): an account's is
        its row's, with the one Guest row where the guests' average puts it; a guest's own
        numbers are folded into that row, so theirs is where they stand among the accounts.
        (Among everyone's own numbers instead, a guest's lucky few series could put an account
        a place below where the board had shown it all split.)"""
        shown = self._combine_guests(board, False)
        field = [row for row in shown if row['id'] != GUESTS_ID or mine['id'].startswith('account:')]
        return 1 + sum(1 for row in field if (-row['mmr'], row['id']) < (-mine['mmr'], mine['id']))

    def split_recap(self, player_id, now=None, preview=False):
        """How the last finished Ranked split went, for the look back the first visit after it
        gets: the split's number and when it ended, how many rows its board had, its top three
        as the board showed them (the guests as one row), how `player_id` finished (their
        place as that board gave it, see _place, MMR and records; None for one who sat it
        out), the split now under way, and whether they have seen this recap (as its numbers
        stand: RECAP_REVISION). None before a split has finished, and for a split nobody
        played in. `preview` (a debug server) recaps the split under way as if it had ended
        this moment, from the ratings as they stand."""
        now = time.time() if now is None else now
        with self.lock, self.db:
            under_way = self._turn_split(now)
            split = under_way if preview else under_way - 1
            if split < 1:
                return None
            board = self._split_board('ratings' if preview else 'ratings_history', split)
            seen = self.db.execute("SELECT 1 FROM split_recaps_seen WHERE id=? AND split=? AND revision>=?",
                                   (player_id, split, RECAP_REVISION)).fetchone() is not None
        if not board:
            return None
        # the board as the page showed it: every guest in one "Guest" row (see _combine_guests)
        shown = self._combine_guests(board, False)
        mine = next((row for row in board if row['id'] == player_id), None)
        return {'number': split, 'ended_at': splits.ends_at(split), 'players': len(shown), 'top': shown[:3],
                'me': {**mine, 'rank': self._place(board, mine)} if mine else None,
                # the split that follows it (in a preview, the one after the split under way)
                'next': splits.current(splits.ends_at(split)), 'seen': seen, 'preview': preview}

    def mark_split_recap_seen(self, player_id, split):
        """The player has had their look at this split's recap, as its numbers stand: it is not
        shown to them again (until they are corrected: RECAP_REVISION)."""
        with self.lock, self.db:
            self.db.execute("INSERT OR REPLACE INTO split_recaps_seen (id, split, seen_at, revision) VALUES (?,?,?,?)",
                            (player_id, int(split), time.time(), RECAP_REVISION))

    def practice_result(self, event_id, identity, winner, patch=PATCH):
        """Record a human/bot game; consecutive draw two and later reset current."""
        self._winner(winner)
        with self.lock, self.db:
            previous = self._event(event_id, 'solo', patch)
            if previous is not None:
                return previous
            player = self._player(identity, patch)
            current, best = player['current_streak'], player['best_streak']
            draws = player['draws_in_row'] + 1 if winner is None else 0
            if winner == 0:
                current += 1
            elif winner == 1 or draws >= 2:
                current = 0
            best_at = player['best_at']
            if current > best:
                best, best_at = current, time.time()
            self.db.execute('''UPDATE progression_players SET current_streak=?,
                best_streak=?, draws_in_row=?, best_at=?, solo_games=solo_games+1,
                solo_wins=solo_wins+?,solo_draws=solo_draws+?,solo_losses=solo_losses+?
                WHERE patch=? AND id=?''', (current, best, draws, best_at,
                    int(winner == 0), int(winner is None), int(winner == 1), patch, identity['id']))
            return self._record(event_id, 'solo', patch, {'current': current, 'best': best, 'draws': draws})

    def retain_guest_practice(self, guest, account, patch=PATCH):
        """Move only browser streak state, preserving the account's stronger run.

        Completed event ids stay untouched, so replaying a guest result cannot
        count it again after adoption. Keep a zeroed source row to prevent reuse
        (including inheritance from an older patch).
        """
        if not guest['id'].startswith('browser:') or not account['id'].startswith('account:'):
            raise ValueError('Practice retention requires a browser and an account.')
        with self.lock, self.db:
            source = self._player(guest, patch)
            target = self._player(account, patch)
            current, draws = target['current_streak'], target['draws_in_row']
            if source['current_streak'] >= current:
                current, draws = source['current_streak'], source['draws_in_row']
            best, best_at = target['best_streak'], target['best_at']
            if source['best_streak'] > best:
                best, best_at = source['best_streak'], source['best_at']
            elif best > 0 and source['best_streak'] == best:
                achievements = [at for at in (best_at, source['best_at']) if at is not None]
                best_at = min(achievements) if achievements else None
            record = self.db.execute('SELECT solo_wins,solo_draws,solo_losses FROM progression_players WHERE patch=? AND id=?',
                                     (patch, guest['id'])).fetchone()
            self.db.execute('''UPDATE progression_players SET current_streak=?,
                draws_in_row=?,best_streak=?,best_at=?,solo_games=solo_games+?,
                solo_wins=solo_wins+?,solo_draws=solo_draws+?,solo_losses=solo_losses+?
                WHERE patch=? AND id=?''',
                (current, draws, best, best_at,
                 sum(record), *record, patch, account['id']))
            self.db.execute('''UPDATE progression_players SET current_streak=0,
                draws_in_row=0,best_streak=0,best_at=NULL,solo_games=0,
                solo_wins=0,solo_draws=0,solo_losses=0
                WHERE patch=? AND id=?''', (patch, guest['id']))

    def reset_streak(self, identity, patch=PATCH):
        """Reset current and consecutive draws, retaining personal best and its date."""
        with self.lock, self.db:
            self._player(identity, patch)
            self.db.execute('''UPDATE progression_players SET current_streak=0,draws_in_row=0
                WHERE patch=? AND id=?''', (patch, identity['id']))

    @staticmethod
    def _combine_guests(rows, solo):
        """Fold every guest on a board into one "Guest" row, re-ranked with the accounts.

        Results are added together. MMR is the guests' average; the streaks are the
        best any one guest holds.
        """
        guests = [row for row in rows if not row['id'].startswith('account:')]
        if not guests:
            return rows
        games = {key: sum(row[key] for row in guests) for key in ('wins', 'draws', 'losses')}
        total = sum(games.values())
        combined = {'id': GUESTS_ID, 'label': 'Guest', 'guests': len(guests), **games,
                    'win_rate': games['wins'] / total if total else None}
        if solo:
            best = min(guests, key=lambda row: (-row['best_streak'], row['best_at'] is None, row['best_at'] or 0))
            running = max(guests, key=lambda row: row['current_streak'])
            combined.update(best_streak=best['best_streak'], best_at=best['best_at'],
                            current_streak=running['current_streak'], draws_in_row=running['draws_in_row'])
            order = lambda row: (-row['best_streak'], row['best_at'] is None, row['best_at'] or 0, row['id'])
        else:
            for key in ('mmr', 'game_rating'):
                combined[key] = round(sum(row[key] for row in guests) / len(guests))
            combined['provisional'] = all(row['provisional'] for row in guests)
            combined['games'] = {key: sum(row['games'][key] for row in guests) for key in ('wins', 'draws', 'losses')}
            order = lambda row: (-row['mmr'], row['id'])
        return sorted([row for row in rows if row['id'].startswith('account:')] + [combined], key=order)

    def _all_time_solo(self, rows):
        """Each player's solo record over every patch: their best streak ever, and the one they are on
        (with its draws in a row: after one draw the run is on notice, a second ends it)."""
        players = {}
        for patch, player, label, best, current, best_at, games, wins, draws, losses, draws_in_row in rows:
            version = self._patch_version(patch) or ()
            entry = players.setdefault(player, {'id': player, 'label': label, 'best_streak': 0, 'current_streak': 0,
                                                'draws_in_row': 0, 'best_at': None, 'wins': 0, 'draws': 0, 'losses': 0,
                                                'games': 0, 'latest': None})
            for key, value in (('games', games), ('wins', wins), ('draws', draws), ('losses', losses)):
                entry[key] += value
            earlier = best_at is not None and (entry['best_at'] is None or best_at < entry['best_at'])
            if best > entry['best_streak'] or (best and best == entry['best_streak'] and earlier):
                entry['best_streak'], entry['best_at'] = best, best_at
            # a new patch carries the ongoing streak over, so the newest row has it
            if entry['latest'] is None or version >= entry['latest']:
                entry['latest'], entry['label'], entry['current_streak'], entry['draws_in_row'] = version, label, current, draws_in_row
        board = []
        for entry in players.values():
            played = entry['wins'] + entry['draws'] + entry['losses']
            if entry.pop('games') > 0:
                del entry['latest']
                board.append({**entry, 'win_rate': entry['wins'] / played if played else None})
        return sorted(board, key=lambda row: (-row['best_streak'], row['best_at'] is None, row['best_at'] or 0, row['id']))

    def leaderboard(self, patch=PATCH, combine_guests=True):
        """PVP ranks everyone who has finished a Ranked series this split by MMR (their series
        rating), with their series W-D-L; Solo is all time (a streak is not reset by an update)."""
        now = time.time()
        with self.lock, self.db:
            split = self._turn_split(now)
            rated = [row[0] for row in self.db.execute("SELECT id FROM ratings WHERE kind='series' AND wins+draws+losses>0 AND split=?", (split,))]
            entries = {player: {kind: self._rating(player, kind, patch, now) for kind in RATING_KINDS} for player in rated}
            solo = self.db.execute('''SELECT patch,id,label,best_streak,current_streak,best_at,solo_games,solo_wins,solo_draws,solo_losses,
                draws_in_row FROM progression_players''').fetchall()
        pvp = []
        for player, entry in entries.items():
            series, game = entry['series'], entry['game']
            pvp.append({'id': player, 'label': series['label'], 'mmr': round(series['rating']), 'rd': round(series['rd']),
                        'provisional': series['rd'] > glicko.PROVISIONAL_RD,
                        'wins': series['wins'], 'draws': series['draws'], 'losses': series['losses'],
                        'win_rate': series['wins'] / (series['wins'] + series['draws'] + series['losses']),
                        'game_rating': round(game['rating']),
                        'games': {key: game[key] for key in ('wins', 'draws', 'losses')}})
        pvp.sort(key=lambda row: (-row['mmr'], row['id']))
        boards = {'pvp': pvp, 'solo': self._all_time_solo(solo)}
        if combine_guests:
            boards = {'pvp': self._combine_guests(boards['pvp'], False),
                      'solo': self._combine_guests(boards['solo'], True)}
        return {**boards, 'patch': patch, 'split': splits.current(now)}

    def save_practice(self, account_id, payload):
        if not isinstance(payload, dict):
            raise ValueError('Practice payload must be a dictionary.')
        encoded = json.dumps(payload)
        with self.lock, self.db:
            self.db.execute('''INSERT INTO progression_practice VALUES (?,?)
                ON CONFLICT(account_id) DO UPDATE SET payload=excluded.payload''', (account_id, encoded))

    def load_practice(self, account_id):
        with self.lock:
            row = self.db.execute('SELECT payload FROM progression_practice WHERE account_id=?',
                                  (account_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def delete_practice(self, account_id):
        with self.lock, self.db:
            self.db.execute('DELETE FROM progression_practice WHERE account_id=?', (account_id,))

    def merge_stay(self):
        """Explicit post-Accounts migration; return number of changed match payloads.

        Exact legacy guest identities qualify, as do missing identities whose seat
        name is STAY (the owner confirms that name was never reused). Registered
        identities are never inferred. Back up exact original JSON in the same
        transaction before rewriting and preserve all other payload fields.
        """
        changed = 0
        with self.lock, self.db:
            targets = self.db.execute("SELECT id,unique_name FROM accounts WHERE unique_name='slep' COLLATE NOCASE").fetchall()
            if len(targets) != 1:
                return 0
            account_id, name = targets[0]
            target_id = 'account:' + account_id
            for match_id, original in self.db.execute('SELECT id,payload FROM matches').fetchall():
                payload = json.loads(original)
                names = payload.get('names')
                names = names if isinstance(names, list) else []
                participants = payload.get('participants')
                if participants is None:
                    participants = [None] * len(names)
                elif isinstance(participants, list):
                    participants = list(participants)
                    participants.extend([None] * max(0, len(names) - len(participants)))
                else:
                    continue
                candidates = []
                for seat, participant in enumerate(participants):
                    if participant is None:
                        if seat < len(names) and names[seat] == 'STAY':
                            candidates.append(seat)
                    elif (isinstance(participant, dict)
                          and participant.get('id') == 'player:STAY'
                          and participant.get('kind') == 'guest'
                          and participant.get('display_name') == 'STAY'):
                        candidates.append(seat)
                if len(candidates) != 1 or any(isinstance(p, dict) and p.get('id') == target_id
                                               for p in participants):
                    continue
                self.db.execute('''INSERT OR IGNORE INTO progression_migration_backup
                    VALUES (?,?,?,?)''', ('stay-to-slep', match_id, original, time.time()))
                participants[candidates[0]] = {'id': target_id, 'kind': 'account',
                                              'unique_name': name, 'display_name': 'STAY'}
                payload['participants'] = participants
                self.db.execute('UPDATE matches SET payload=? WHERE id=?', (json.dumps(payload), match_id))
                changed += 1
        return changed
