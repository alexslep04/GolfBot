"""Which flags each player has been shown, and pressed Claim on.

A flag is earned, and its reward unlocked, the moment a saved game earns it
(flags.py). Claiming adds nothing: it only says the player has seen the
"Flag Complete!" popup for it, so it is not shown again on any device. The
table is kept beside the match history. When it is first made (a server
that had flags before claims), every flag earned so far is claimed at once,
so nobody is shown a stack of old flags.
"""
import time


class FlagClaims:
    def __init__(self, history):
        self.db, self.lock = history.connection, history.lock
        with self.lock, self.db:
            self.fresh = not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flag_claims'").fetchone()
            self.db.execute('''CREATE TABLE IF NOT EXISTS flag_claims (player TEXT NOT NULL, flag TEXT NOT NULL,
                claimed_at REAL NOT NULL, PRIMARY KEY(player, flag))''')

    def claimed(self, player):
        """The flags this player has claimed, as a set of names."""
        if not player:
            return set()
        with self.lock:
            return {row[0] for row in self.db.execute('SELECT flag FROM flag_claims WHERE player=?', (player,))}

    def claim(self, player, names, now=None):
        """Mark these flags claimed by the player (again is fine)."""
        if not player:
            return
        now = time.time() if now is None else now
        with self.lock, self.db:
            self.db.executemany('INSERT OR IGNORE INTO flag_claims VALUES (?, ?, ?)',
                                [(player, str(name), now) for name in names])

    def claim_many(self, earned, now=None):
        """Claim, for each player, every flag in `earned` ({player: {name: when}}): what
        was earned before claims were kept."""
        now = time.time() if now is None else now
        with self.lock, self.db:
            self.db.executemany('INSERT OR IGNORE INTO flag_claims VALUES (?, ?, ?)',
                                [(player, str(name), now) for player, names in earned.items() for name in names])
