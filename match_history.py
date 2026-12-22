"""Shared match summaries; no cards or session secrets saved or exposed."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import sqlite3
import threading
import time

from game import rules_dict, upgrade_rule_counts, upgrade_rule_keys, upgrade_rule_values


def browser_key(token):
    return hashlib.sha256(token.encode()).hexdigest() if token else None


def guest_id(token):
    """A guest's public player id: the first half of their browser key, as on the leaderboards."""
    return 'browser:' + browser_key(token)[:32]


class MatchHistory:
    def __init__(self, path=":memory:"):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(str(path), check_same_thread=False)
        self.lock = threading.Lock()
        self.saves = 0  # matches saved (or cleared) since opening: a key for what is worked out from them
        self.milestone_saves = 0
        self.spectate_saves = 0  # games newly written down as watched (see save_spectated)
        with self.connection:
            self.connection.execute("CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, host TEXT NOT NULL, guest TEXT, updated REAL NOT NULL, payload TEXT NOT NULL)")
            self.connection.execute("CREATE INDEX IF NOT EXISTS matches_host ON matches(host)")
            self.connection.execute("CREATE INDEX IF NOT EXISTS matches_guest ON matches(guest)")
            self.connection.execute('CREATE TABLE IF NOT EXISTS match_seats (match_id TEXT NOT NULL, seat INTEGER NOT NULL, browser TEXT NOT NULL, PRIMARY KEY(match_id, seat))')
            self.connection.execute('CREATE TABLE IF NOT EXISTS history_meta (key TEXT PRIMARY KEY, value REAL NOT NULL)')
            self.connection.execute('CREATE TABLE IF NOT EXISTS tournaments (id TEXT PRIMARY KEY, finished_at REAL, payload TEXT NOT NULL)')
            self.connection.execute('''CREATE TABLE IF NOT EXISTS flag_milestones (
                player TEXT NOT NULL, flag TEXT NOT NULL, earned_at REAL NOT NULL, PRIMARY KEY(player, flag))''')
            # each game a player watched to its end as a spectator (Front row seat)
            self.connection.execute('''CREATE TABLE IF NOT EXISTS spectated (
                player TEXT NOT NULL, match_id TEXT NOT NULL, round INTEGER NOT NULL, at REAL NOT NULL,
                PRIMARY KEY(player, match_id, round))''')
            # each player's custom card designs (Your Deck), kept across restarts: {"AS": "hole-in-one"}
            self.connection.execute('CREATE TABLE IF NOT EXISTS decks (player TEXT PRIMARY KEY, choices TEXT NOT NULL)')
            # each player's notifications, kept for the History on the Notifications page whether or
            # not their devices were sent them (player '*': one for everyone, as a new split is)
            self.connection.execute('''CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT, player TEXT NOT NULL, at REAL NOT NULL,
                kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL DEFAULT '')''')
            self.connection.execute('CREATE INDEX IF NOT EXISTS notifications_player ON notifications(player, at)')
            # when each player was first looked for (those for everyone count from then) and last read them
            self.connection.execute('CREATE TABLE IF NOT EXISTS notifications_read (player TEXT PRIMARY KEY, since REAL NOT NULL, read_at REAL NOT NULL)')
            # Older hosts may still have a pre-reset series in memory. Prevent
            # those summaries from repopulating the database after a reset.
            for event in ('INSERT', 'UPDATE'):
                self.connection.execute(f'''CREATE TRIGGER IF NOT EXISTS history_reset_{event.lower()}
                    BEFORE {event} ON matches WHEN
                    COALESCE(json_extract(NEW.payload, '$.started_at'), 0) <
                    COALESCE((SELECT value FROM history_meta WHERE key='reset_at'), 0)
                    BEGIN SELECT RAISE(IGNORE); END''')

    def decks(self):
        """Every player's custom card designs, as last saved: {player: {card: design}}."""
        with self.lock:
            return {player: json.loads(choices) for player, choices in self.connection.execute('SELECT player, choices FROM decks')}

    def save_deck(self, player, choices):
        """A player's custom card designs (none: the ordinary faces, nothing kept)."""
        with self.lock, self.connection:
            if choices:
                self.connection.execute('INSERT INTO decks (player, choices) VALUES (?, ?) ON CONFLICT(player) DO UPDATE SET choices=excluded.choices',
                                        (player, json.dumps(choices, sort_keys=True)))
            else:
                self.connection.execute('DELETE FROM decks WHERE player=?', (player,))

    NOTIFICATIONS_KEPT = 100  # each player's newest; older ones go

    def note(self, player, kind, title, body, url='', at=None):
        """Keep a notification for `player` ('*': for everyone)."""
        at = time.time() if at is None else at
        with self.lock, self.connection:
            self.connection.execute('INSERT INTO notifications (player, at, kind, title, body, url) VALUES (?, ?, ?, ?, ?, ?)',
                                    (player, at, kind, title, body, url or ''))
            self.connection.execute('DELETE FROM notifications WHERE player=? AND id NOT IN '
                                    '(SELECT id FROM notifications WHERE player=? ORDER BY at DESC, id DESC LIMIT ?)',
                                    (player, player, self.NOTIFICATIONS_KEPT))

    def _read_marks(self, player):
        """(since, read_at) for a player, noted the first time they are looked for: from then on
        the notifications for everyone are theirs too, and all of their own are unread."""
        self.connection.execute('INSERT OR IGNORE INTO notifications_read VALUES (?, ?, 0)', (player, time.time()))
        return self.connection.execute('SELECT since, read_at FROM notifications_read WHERE player=?', (player,)).fetchone()

    def notifications(self, player, limit=50):
        """A player's notifications, newest first, each saying whether it is unread; and how many are."""
        with self.lock, self.connection:
            since, read_at = self._read_marks(player)
            rows = self.connection.execute(
                "SELECT id, at, kind, title, body, url FROM notifications WHERE player=? OR (player='*' AND at>=?) "
                "ORDER BY at DESC, id DESC LIMIT ?", (player, since, limit)).fetchall()
            unread = self._unread(player, since, read_at)
        return {'items': [{'id': id_, 'at': at, 'kind': kind, 'title': title, 'body': body, 'url': url, 'unread': at > read_at}
                          for id_, at, kind, title, body, url in rows], 'unread': unread}

    def _unread(self, player, since, read_at):
        return self.connection.execute(
            "SELECT COUNT(*) FROM notifications WHERE (player=? OR (player='*' AND at>=?)) AND at>?",
            (player, since, read_at)).fetchone()[0]

    def unread_notifications(self, player):
        with self.lock, self.connection:
            return self._unread(player, *self._read_marks(player))

    def read_notifications(self, player, at=None):
        """Everything up to now (or `at`) has been seen."""
        with self.lock, self.connection:
            self._read_marks(player)
            self.connection.execute('UPDATE notifications_read SET read_at=MAX(read_at, ?) WHERE player=?',
                                    (time.time() if at is None else at, player))

    def interrupt_open_matches(self):
        """Called when the serving application starts, not by read-only importers."""
        with self.lock, self.connection:
            for match_id, payload in self.connection.execute("SELECT id, payload FROM matches").fetchall():
                match = json.loads(payload)
                if match["status"] == "in_progress":
                    match["status"] = "interrupted"
                    self.connection.execute("UPDATE matches SET payload=? WHERE id=?", (json.dumps(match), match_id))

    def save(self, room, abandoned=False):
        if getattr(room, "bot_seats", None) or getattr(room, "tutorial", False):  # debug bot tables and the Tutorial are never saved
            return
        # (a series voided before a game was finished is still written down, as the void:
        # see flags.voided_series)
        if not room.history and not getattr(room, "voided", False):
            return
        payload = {
            "id": room.match_id, "lobby_name": room.name, "names": list(room.names),
            "solo": room.solo, "local": bool(getattr(room, "local", False)), "best_of": room.best_of, "rules": rules_dict(room.rules),
            "house_rules": room.house_rules, "house_version": room.house_version,
            "patch": room.patch, "series_mode": room.series_mode, "game_type": room.game_type,
            "participants": room.participants,
            # each seat's avatar (Match history draws them; older matches have none)
            "avatars": list(getattr(room, 'avatars', None) or []),
            "rated": bool(getattr(room, 'rated', False)),
            # Quick Play: casual games from its queue (saved and shown, counted in stats,
            # kept out of records, leaderboards and streaks)
            "quick": bool(getattr(room, 'quick', False)),
            # Rule Draft: Quick Play's games, with their rules drafted (each game says who drafted what)
            "rule_draft": bool(getattr(room, 'rule_draft', False)),
            # Rule Bonanza or Fog of War: the mode's key (None for every other table)
            "ltm": getattr(room, 'ltm', None),
            # a Ranked series both players agreed to void, and when
            "voided": bool(getattr(room, 'voided', False)),
            "voided_at": getattr(room, 'voided_at', None),
            # a tournament match says which tournament and round it was
            "tournament": ({key: tournament.get(key) for key in ('id', 'name', 'label', 'match')}
                           if (tournament := getattr(room, 'tournament', None)) else None),
            "started_at": room.started_at, "updated_at": time.time(),
            "status": "finished" if room.series_complete or room.champion is not None else "ended" if room.best_of is None and all(room.departed) else "abandoned" if abandoned else "in_progress",
            "winner": room.champion, "wins": list(room.wins),
            "series_leaders": room.series_leaders,
            "rounds": room.history,
            "points": room.points,
            "last_game_ended_at": max((result.get('ended_at', room.started_at) for result in room.history), default=room.started_at),
        }
        self.saves += 1  # (what has been worked out from the saved matches is out of date)
        with self.lock, self.connection:
            self.connection.execute("INSERT INTO matches VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, payload=excluded.payload",
                                    (room.match_id, browser_key(room.seats[0]), browser_key(room.seats[1]), payload["updated_at"], json.dumps(payload)))
            for seat, token in enumerate(room.seats):
                if token:
                    self.connection.execute('INSERT INTO match_seats VALUES (?, ?, ?) ON CONFLICT(match_id, seat) DO UPDATE SET browser=excluded.browser',
                                            (room.match_id, seat, browser_key(token)))

    @staticmethod
    def _upgrade(match):
        """A saved match with retired rule keys read as the rules that replaced them."""
        if isinstance(match.get('rules'), dict):
            match['rules'] = upgrade_rule_values(match['rules'])
        for game in match.get('rounds') or []:
            if not isinstance(game, dict):
                continue
            if isinstance(game.get('rules'), dict):
                game['rules'] = upgrade_rule_values(game['rules'])
            if isinstance(game.get('activations'), list):
                game['activations'] = [upgrade_rule_keys(keys) if isinstance(keys, list) else keys
                                       for keys in game['activations']]
            if isinstance(game.get('modifier_counts'), list):
                game['modifier_counts'] = [upgrade_rule_counts(counts) if isinstance(counts, dict) else counts
                                           for counts in game['modifier_counts']]
        return match

    # Match history's three lists: games against Golfbot, tournament matches, and the rest
    KINDS = {
        'solo': "WHERE json_extract(payload, '$.solo') AND json_extract(payload, '$.tournament') IS NULL",
        'tournament': "WHERE json_extract(payload, '$.tournament') IS NOT NULL",
        'pvp': "WHERE NOT COALESCE(json_extract(payload, '$.solo'), 0) AND json_extract(payload, '$.tournament') IS NULL",
    }

    def for_browser(self, token, limit=100, offset=0, kind=None, mine=False, player=None):
        """List everyone's matches (or with `mine`, only the viewer's own); identify the viewer's
        seat only if they played. The viewer is this browser and, signed in, their account
        (`player`: its player id): a match they played on another device, or in another
        browser, is theirs as much as one played in this one."""
        key = browser_key(token)
        # (a series voided before a game was finished is saved as the void alone: nothing to list)
        where, params = (self.KINDS.get(kind, '') or "WHERE 1") + " AND json_array_length(json_extract(payload, '$.rounds')) > 0", []
        if mine:
            where += " AND (host=? OR guest=? OR id IN (SELECT match_id FROM match_seats WHERE browser=?)"
            params = [key, key, key]
            if player:
                where += " OR EXISTS (SELECT 1 FROM json_each(json_extract(payload, '$.participants')) WHERE json_extract(value, '$.id')=?)"
                params.append(player)
            where += ")"
        with self.lock:
            rows = self.connection.execute("SELECT id, host, guest, payload FROM matches " + where + " ORDER BY COALESCE(json_extract(payload, '$.last_game_ended_at'), (SELECT MAX(json_extract(value, '$.ended_at')) FROM json_each(json_extract(payload, '$.rounds'))), updated) DESC, updated DESC, id LIMIT ? OFFSET ?", (*params, limit, offset)).fetchall()
            viewers = {match_id: seat for match_id, seat in self.connection.execute('SELECT match_id, seat FROM match_seats WHERE browser=?', (key,))} if key else {}

        def seat_of(match_id, host, guest, match):
            """The viewer's seat: the one this browser sat in, or else the one their account did."""
            seat = viewers.get(match_id, (0 if host == key else 1 if guest == key else None) if key else None)
            if seat is None and player:
                seat = next((p for p, who in enumerate(match.get('participants') or []) if isinstance(who, dict) and who.get('id') == player), None)
            return seat

        matches = [(match_id, host, guest, self._upgrade(json.loads(payload))) for match_id, host, guest, payload in rows]
        return [{**match, "viewer": seat_of(match_id, host, guest, match)} for match_id, host, guest, match in matches]

    def solo_streak(self, token):
        """Games in a row this browser has won against Golfbot, newest first; a loss or draw ends it."""
        key = browser_key(token)
        if not key:
            return 0
        with self.lock:
            rows = self.connection.execute(
                "SELECT payload FROM matches WHERE host=? AND json_extract(payload, '$.solo')", (key,)).fetchall()
        rounds = [game for (payload,) in rows for game in json.loads(payload).get("rounds", [])]
        rounds.sort(key=lambda game: game.get("ended_at", 0), reverse=True)
        streak = 0
        for game in rounds:
            if game.get("winner") != 0:
                break
            streak += 1
        return streak

    def results(self):
        """All result payloads for aggregation.

        Every guest seat is identified by the browser that played it (the same
        shortened hash the leaderboards use), so each guest has their own
        record however many share a display name. That covers games saved
        before guests had ids, as long as the seat's browser was recorded.
        """
        with self.lock:
            rows = self.connection.execute('SELECT id, host, guest, payload FROM matches').fetchall()
            seats = {}
            for match_id, seat, browser in self.connection.execute('SELECT match_id, seat, browser FROM match_seats'):
                seats.setdefault(match_id, {})[seat] = browser
        results = []
        for match_id, host, guest, payload in rows:
            match = self._upgrade(json.loads(payload))
            browsers = {0: host, 1: guest, **seats.get(match_id, {})}
            names = match.get('names') or []
            participants = list(match.get('participants') or [])
            participants += [None] * (len(names) - len(participants))
            for seat, name in enumerate(names):
                profile = participants[seat]
                known = isinstance(profile, dict) and profile.get('id')
                if (known and not str(known).startswith('player:')) or (match.get('solo') and seat == 1):
                    continue  # an account, a bot, or a guest who already has an id
                if browsers.get(seat):
                    participants[seat] = {'id': 'browser:' + browsers[seat][:32], 'kind': 'guest', 'display_name': name}
            match['participants'] = participants
            results.append(match)
        return results

    def stats_results(self):
        return self.results()

    def save_flag_milestones(self, player, flags, earned_at):
        with self.lock, self.connection:
            before = self.connection.total_changes
            self.connection.executemany('INSERT OR IGNORE INTO flag_milestones VALUES (?, ?, ?)',
                                        ((player, flag, earned_at) for flag in flags))
            if self.connection.total_changes != before:
                self.milestone_saves += 1

    def save_spectated(self, players, match_id, round, at):
        """Write down that these players watched a game (one of a match's) that ended at `at`."""
        with self.lock, self.connection:
            before = self.connection.total_changes
            self.connection.executemany('INSERT OR IGNORE INTO spectated VALUES (?, ?, ?, ?)',
                                        ((player, match_id, round, at) for player in players))
            if self.connection.total_changes != before:
                self.spectate_saves += 1

    def spectated(self, player=None):
        """When each game a player watched ended, oldest first: {player: [at, ...]}."""
        where, params = (' WHERE player=?', (player,)) if player is not None else ('', ())
        with self.lock:
            rows = self.connection.execute(f'SELECT player, at FROM spectated{where} ORDER BY at', params).fetchall()
        found = {}
        for owner, at in rows:
            found.setdefault(owner, []).append(at)
        return found

    def flag_milestones(self, player=None):
        with self.lock:
            if player is not None:
                rows = self.connection.execute('SELECT flag, earned_at FROM flag_milestones WHERE player=?', (player,))
                return dict(rows)
            rows = self.connection.execute('SELECT player, flag, earned_at FROM flag_milestones')
            earned = {}
            for owner, flag, at in rows:
                earned.setdefault(owner, {})[flag] = at
            return earned

    def clear_history(self):
        """Explicit local maintenance only; never exposed as a public endpoint."""
        with self.lock, self.connection:
            count = self.connection.execute('SELECT COUNT(*) FROM matches').fetchone()[0]
            self.connection.execute("INSERT INTO history_meta VALUES ('reset_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (time.time(),))
            self.connection.execute('DELETE FROM matches')
            self.saves += 1
            self.connection.execute('DELETE FROM match_seats')
        return count

    def save_tournament(self, summary):
        """Keep a finished tournament: its entrants, every match and who won."""
        with self.lock, self.connection:
            self.connection.execute('INSERT OR REPLACE INTO tournaments VALUES (?, ?, ?)',
                                    (summary['id'], summary.get('finished_at'), json.dumps(summary)))

    def tournaments(self, limit=50):
        """Finished tournaments, newest first."""
        with self.lock:
            rows = self.connection.execute('SELECT payload FROM tournaments ORDER BY finished_at DESC, id LIMIT ?', (limit,)).fetchall()
        return [json.loads(payload) for (payload,) in rows]

    def tournament(self, tournament_id):
        with self.lock:
            row = self.connection.execute('SELECT payload FROM tournaments WHERE id=?', (tournament_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def close(self):
        # (under the lock every reader and writer holds: a query still running in a worker
        # thread, as one the server's shutdown has stopped waiting for can be, finishes
        # first. Closed under its feet, SQLite crashed the whole process.)
        with self.lock:
            self.connection.close()
