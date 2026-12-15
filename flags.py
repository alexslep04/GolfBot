"""Flags: achievements earned in play, worked out from saved games.

Each saved game keeps every player's moves in it as a string of codes, one a
move (see MOVE_CODES; the opening reveal is not counted), beside the rules each
seat set off. A flag is earned by one game that passes its test (some count
only games against other people: not Golfbot, not pass & play), by a number of
games that do (a counted flag), or, for a career flag, by every game a player has
finished, in order. Milestone flags also use Tutorial and Rule Puzzle results.
Some flags unlock an emote, a theme, or a custom card for Your Deck.
How near a player is to each flag is worked out the same way, as a fraction.
"""
import re
from hashlib import sha256

GAME_TIME_CAP = 30 * 60  # (one game counts for at most this long: as records.py times them)

MOVE_CODES = {"flip": "f", "draw": "d", "discard": "x", "swap": "s", "end_turn": "e", "guess": "g", "arrange": "a"}


def only_hand_flips(moves):
    """Every move a flip of a card in your own hand (and ending the turn on it):
    no swaps, no cards drawn from the Go Fish pile."""
    return "f" in moves and set(moves) <= {"f", "e", "g", "a"}


DRAWS_DISCARDED = 5  # Here we go...: Go Fish cards drawn and thrown away in a row


def five_draws_discarded(moves):
    """Five cards in a row drawn from the Go Fish pile and thrown away, and nothing
    else all game: no swaps, no flips of your own cards. (How far along: the
    longest such run in the game, out of five.)"""
    if "s" in moves or "f" in moves:
        return 0
    # (a guess at someone's card, or leaving a four of a kind where it is, is not a move of your own hand)
    runs = re.findall(r"(?:dx)+", moves.replace("g", "").replace("a", ""))
    return min(1, max((len(run) // 2 for run in runs), default=0) / DRAWS_DISCARDED)


SOLO_RUN = 50  # Adult swim: solo games in a row


def solo_run(games):
    """`games`: a player's finished games, oldest first, as (ended at, against Golfbot?,
    seconds it took).
    When they had played SOLO_RUN games against Golfbot back to back (none against
    people in between), or None; and how far along the run they are on now is."""
    run = 0
    for ended_at, solo, *_ in games:
        run = run + 1 if solo else 0
        if run >= SOLO_RUN:
            return ended_at, 1
    return None, run / SOLO_RUN


GOOD_SPORT_SECONDS = 5 * 60  # Good Sport: time spent playing


def played_for(need):
    """A test of a player's games, oldest first (see solo_run): when they had added up to
    `need` seconds of play (each game as long as it took, up to GAME_TIME_CAP, as Most hours
    played counts them), or None; and how far along they are."""
    def test(games):
        total = 0
        for ended_at, _, seconds in games:
            total += seconds
            if total >= need:
                return ended_at, 1
        return None, total / need
    return test


def time_spent(games):
    """When a player's games, oldest first (see solo_run), had added up to
    GOOD_SPORT_SECONDS of play, or None; and how far along they are."""
    return played_for(GOOD_SPORT_SECONDS)(games)


ACE_OF_CLUBS_HOURS = 50  # Ace of Clubs: hours of Golf played


BLACK_HANDS = 10  # Black out!: hands with black suited rows, all in black
HEART_FLUSHES = 10  # Cupid's porcelain throne: games ended with a heart flush (Hold 'em) in hand
RIPPED_FIVES = 3  # Tear it up!: games where the ripped 5 tore up a 5
NIGHT_HOURS = {23, 0, 1, 2, 3, 4, 5}  # Just one more game: from 11pm until 6am, where the player is
MORNING_HOURS = {5, 6, 7}  # Early bird: from 5am until 8am, where the player is
LOSSES = 100  # Washed?: games lost against people
FANTASTIC_HANDS = 3  # 1, 2, 3 Fantastic 4s: games ended with four of a kind in hand (Fantastic 4 on)


def seat_rules(game, seat):
    """The rules (as "rule:part" keys) this seat set off in the game."""
    parts = game.get("subrule_activations") or []
    return set(parts[seat]) if seat < len(parts) else set()


def seat_activated(game, seat):
    """The rules this seat set off in the game (as rule keys)."""
    parts = game.get("activations") or []
    return set(parts[seat]) if seat < len(parts) else set()


def won(game, seat):
    """Whether this seat won the game (a draw is not a win)."""
    return game.get("winner") == seat


def seat_moves(game, seat):
    moves = game.get("moves") or []
    return moves[seat] if seat < len(moves) else ""


ROYAL_PAIRS = 50  # Good swap: JJ and QQ pairs set off (each part once a game at most)


def royal_pairs(game, seat):
    """How many of the Royal Pairs' two parts (a pair of jacks, a pair of queens) this seat
    set off in the game: 0, 1 or 2. (A game remembers each part once, however many times.)"""
    return len({"royal_pairs:jacks", "royal_pairs:queens"} & seat_rules(game, seat))


SILLY_GEESE = 20  # Silly Goose: PvP games ended holding a Queen, with no pair of Queens made


def silly_goose(game, seat):
    """A game this seat ended with a Queen in its hand, J-J / Q-Q in play, and never set
    the Q-Q part off: a Queen sat there and no pair of them was made. (The Queen is noted
    with the final hand: see scoring.final_hand_keys. Games from before it was have none.)"""
    parts = seat_rules(game, seat)
    return "royal_pairs:queen_kept" in parts and "royal_pairs:queens" not in parts


MASKED_BANDITS = 30  # Masked Bandit: PvP games with a pair of Jacks set off (a pair of Queens is not one)


def jack_pair(game, seat):
    """A game in which this seat set off J-J: a pair of Jacks made, for its bonus swap. (A
    pair of Queens is Q-Q's, and counts for nothing here. A game remembers the part once,
    however many times: a second pair of Jacks in one game would take all four of them.)"""
    return "royal_pairs:jacks" in seat_rules(game, seat)


BUCKS = 30  # A buck or two: PvP games ended with a King and a 2 in one column


def king_two(game, seat):
    """A game this seat ended with a King and a 2 stacked in one column of its hand. (Noted
    with the final hand: see scoring.final_hand_keys. Games from before it was have none.)"""
    return "hand:king_two" in seat_rules(game, seat)


def _version(text):
    """A patch label ("1.4.0") as a tuple, for comparing; () for one not known."""
    try:
        return tuple(int(part) for part in str(text or "").split("."))
    except ValueError:
        return ()


EMOTES_COUNTED_FROM = (1, 4, 0)  # the patch since which each game has kept who sent emotes
# flags that count only games played from the patch they came out in (`patch`, saved with each game)
COUNTED_FROM = {"Masked Bandit": (1, 6, 0), "A buck or two": (1, 6, 0)}


def series_winner(match):
    """Who won a saved match's series, or None: not decided, or given up (a forfeit)."""
    rounds = match.get("rounds") or []
    last = rounds[-1] if rounds else {}
    if not isinstance(last, dict) or last.get("series_forfeit") is not None or last.get("forfeit"):
        return None
    winner = match.get("winner")
    return last.get("series_winner") if winner is None else winner


def quiet_series(match, seat):
    """I'm locked: a Ranked series played to its end without this seat sending one emote,
    from the first deal to the final results. (Only series played since emotes were
    counted with each game can say so.)"""
    rounds = match.get("rounds") or []
    if not match.get("rated") or not rounds or series_winner(match) is None:
        return False
    if any(_version((game.get("patch") or match.get("patch"))) < EMOTES_COUNTED_FROM for game in rounds):
        return False
    return not any((game.get("emotes") or [])[seat:seat + 1] and game["emotes"][seat] for game in rounds)


def voided_series(match, seat):
    """Rain check: a Ranked series this seat agreed, with the other player, to void (whoever
    offered it). One voided since voids were written down says so; before that, a Ranked series
    saved abandoned with no forfeit was one (a forfeit is the one other way a Ranked series
    ends without being decided). A series voided before a game was finished left no record
    until they were written down."""
    if not match.get("rated"):
        return False
    if match.get("voided"):
        return True
    rounds = match.get("rounds") or []
    last = rounds[-1] if rounds else {}
    return bool(rounds and match.get("status") == "abandoned" and isinstance(last, dict)
                and last.get("series_forfeit") is None and not last.get("forfeit") and last.get("series_winner") is None)


def under_par(match, seat):
    """Under par: a Ranked series this seat played to its end (not given up by anyone) with
    its total score, over the series' games, below zero."""
    rounds = match.get("rounds") or []
    last = rounds[-1] if rounds else {}
    if not match.get("rated") or not rounds or match.get("status") != "finished" or not isinstance(last, dict):
        return False
    if last.get("series_forfeit") is not None or last.get("forfeit"):
        return False
    scores = [game.get("scores") or [] for game in rounds]
    if any(seat >= len(points) for points in scores):
        return False
    return sum(points[seat] for points in scores) < 0


COMEBACK_SERIES = 10  # Do you know?: series won from behind
LOSSES_FROM_BEHIND = 10
TUTORIAL_COMPLETE = "Tutorial complete"
# (milestones the server works out from what is not a saved game: games watched, puzzles solved)
FRONT_ROW = "Front row seat"
GAMES_WATCHED = 25  # Front row seat: games watched to their end as a spectator
BINGE_WATCHER = "Binge watcher"
CALLED_IT = "Called it"
BEST_MOVES_RUN = 10  # Called it: Rule Puzzles in a row answered with the best move
DAILY_GRIND = "Daily grind"
DAILY_RUN = 7  # Daily grind: days in a row with the Daily Puzzle finished
TUTORIAL_LOSS = "Golfbot knows best"
PUZZLE_MASTER = "Puzzle Master"
PUZZLE_TOP_DAYS = 3  # Puzzle Master: days finished first (or tied first) on the Daily Puzzle
RULE_PUZZLE_STUDY = "Study session"
RULE_PUZZLE_STUDY_LEVEL = 10


def series_comeback(match, seat):
    """A series against people won from behind: going into its last game this seat had
    more points (the worse of it) than an opponent, and still took the series."""
    return series_winner(match) == seat and behind_before_last_game(match, seat)


def series_lost_from_behind(match, seat):
    winner = series_winner(match)
    return winner is not None and winner != seat and behind_before_last_game(match, seat)


def behind_before_last_game(match, seat):
    rounds = match.get("rounds") or []
    if len(rounds) < 2 or not against_people(match):
        return False
    before = rounds[:-1]
    totals = [sum((game.get("scores") or [])[p] if p < len(game.get("scores") or []) else 0 for game in before)
              for p in range(len(match.get("participants") or []))]
    if seat >= len(totals):
        return False
    return totals[seat] > min((points for p, points in enumerate(totals) if p != seat), default=totals[seat])


# name: (how it is earned, which games count ("pvp": against people; "any": any
# but pass & play; "count": any, until `need` of them pass; "pvp count": against
# people, until `need` of them pass; "match count": whole matches (a series, its
# test given the match and the seat), until `need` of them pass; "career": every game,
# in order), the test of one game (the saved game and the player's seat in it:
# passed, or how far along, 0 to 1; a counted flag's test may say how many times
# the game counts) or of a career, what it unlocks: (kind, which), and for a
# counted flag, how many games it needs)
FLAGS = {
    "Wait for my cue...": (
        "Win a PvP game where your only moves are flips of your own cards. No swaps. No Go Fish draws.",
        "pvp", lambda game, seat: won(game, seat) and only_hand_flips(seat_moves(game, seat)), ("emote", "rushing")),
    "Here we go...": (
        "Win a PvP game where you draw 5 Go Fish cards in a row and discard them all. No swaps. No flips of your own cards.",
        "pvp", lambda game, seat: five_draws_discarded(seat_moves(game, seat)) if won(game, seat) else 0, ("emote", "dragging")),
    "Let's go gambling!": (
        "Activate Angel Numbers' 777s in a game.",
        "any", lambda game, seat: "angel_numbers:777" in seat_rules(game, seat),
        ("theme", "poker")),
    "Adult swim": (
        f"Play {SOLO_RUN} solo games in a row against Golfbot.",
        "career", solo_run, ("theme", "pool")),
    "Black out!": (
        f"Activate Suited Rows and All in Black in the same hand {BLACK_HANDS} times.",
        "count", lambda game, seat: {"suited_rows:black", "all_in_color:black"} <= seat_rules(game, seat),
        ("theme", "focus"), BLACK_HANDS),
    "Cupid's porcelain throne": (
        f"Finish {HEART_FLUSHES} games with a heart flush in your final hand.",
        "count", lambda game, seat: "holdem:flush_hearts" in seat_rules(game, seat),
        ("emote", "giveheart"), HEART_FLUSHES),
    "Tear it up!": (
        f"Activate the Ripped 5 rule in {RIPPED_FIVES} games.",
        "count", lambda game, seat: "ripped_five" in seat_activated(game, seat),
        ("card", "ripped-5d"), RIPPED_FIVES),
    "Just one more game": (
        "Finish a game between 11pm and 6am.",
        "any", lambda game, seat: (((game.get("local_hours") or [])[seat:seat + 1] or [None])[0]) in NIGHT_HOURS,
        ("theme", "night")),
    "1, 2, 3 Fantastic 4s": (
        f"Finish {FANTASTIC_HANDS} games with Fantastic 4 active in your final hand.",
        "count", lambda game, seat: "four_kind:final" in seat_rules(game, seat),
        ("emote", "pogcat"), FANTASTIC_HANDS),
    "Washed?": (
        f"Lose {LOSSES} PvP games.",
        "pvp count", lambda game, seat: game.get("winner") is not None and game.get("winner") != seat,
        ("emote", "poop"), LOSSES),
}
FLAGS["Chat disabled for 3s."] = (
    "Send the same emote 3 times in a row within 2 seconds while a game is being played.",
    "any", lambda game, seat: bool(((game.get("emote_spam") or [])[seat:seat + 1] or [False])[0]),
    ("emote", "save"))
TAKE_FIVE = 5  # Take 5!: rules in play at once in a final hand
FLAGS["Take 5!"] = (
    f"Finish a game with {TAKE_FIVE} rules in play in your final hand.",
    "any", lambda game, seat: len((((game.get("modifier_counts") or [])[seat:seat + 1]) or [{}])[0] or {}) >= TAKE_FIVE,
    ("emote", "crocscreech"))
FLAGS["Good Sport"] = (
    "Play 5 minutes of Golf.",
    "career", time_spent, ("emote", "gg"))
RANKED_MATCHES = 3  # Join Ranked!: Ranked matches played
FLAGS["No longer a casual"] = (
    f"Play {RANKED_MATCHES} Ranked matches.",
    "match count", lambda match, seat: bool(match.get("rated")),
    ("emote", "ranked"), RANKED_MATCHES)
WATCHED_WINS = 3  # Under Pressure: games won with someone watching
FLAGS["Under Pressure"] = (
    f"Win {WATCHED_WINS} games with at least 1 spectator watching.",
    "count", lambda game, seat: game.get("winner") == seat and (game.get("spectators") or 0) >= 1,
    ("emote", "isit"), WATCHED_WINS)
# Give me a min: out of time on a move against another player (the move is made for you), or
# this long without a move against Golfbot, who has no clock
IDLE_SECONDS = 90
FLAGS["Give me a min"] = (
    "Run out of time on a move against another player, or go 90 seconds without making a move against Golfbot.",
    "any", lambda game, seat: bool(((game.get("long_waits") or [])[seat:seat + 1] or [False])[0]),
    ("emote", "brb"))
FLAGS["Good swap"] = (
    f"Activate JJ or QQ {ROYAL_PAIRS} times.",
    "count", royal_pairs, ("emote", "goodswap"), ROYAL_PAIRS)
FLAGS["I'm locked"] = (
    "Play a full Ranked series without sending a single emote.",
    "match count", quiet_series, ("emote", "locked"), 1)
FLAGS["Do you know?"] = (
    f"Win {COMEBACK_SERIES} PvP series after being down in overall points going into the last game.",
    "match count", series_comeback, ("emote", "doyouknow"), COMEBACK_SERIES)
FLAGS["Rain check"] = (
    "Void a Ranked series.",
    "match count", voided_series, ("emote", "gtg"), 1)
FLAGS["Under par"] = (
    "Finish a Ranked series with a negative total score.",
    "match count", under_par, ("emote", "goat"), 1)
FLAGS["I should've known"] = (
    f"Lose {LOSSES_FROM_BEHIND} PvP series after being down in overall points going into the last game.",
    "match count", series_lost_from_behind, ("emote", "shouldveknown"), LOSSES_FROM_BEHIND)
FLAGS[TUTORIAL_COMPLETE] = ("Finish the Tutorial.", "milestone", None, ("flag", None))
FLAGS[TUTORIAL_LOSS] = ("Lose a Tutorial game to Golfbot.", "milestone", None, ("flag", None))
FLAGS[RULE_PUZZLE_STUDY] = (
    f"Reach Level {RULE_PUZZLE_STUDY_LEVEL} in Rule Puzzles.", "milestone", None, ("emote", "study"))
FLAGS["On the bracket"] = (
    "Finish a game in a tournament.", "tournament", lambda game, seat: not game.get("forfeit"), ("flag", None))
FLAGS["Silly Goose"] = (
    f"Finish {SILLY_GEESE} PvP games with a Queen in your final hand without activating Q-Q.",
    "pvp count", silly_goose, ("card", "goose"), SILLY_GEESE)
FLAGS[FRONT_ROW] = (
    f"Spectate {GAMES_WATCHED} games to the end.", "milestone", None, ("emote", "popcorn"))
FLAGS[BINGE_WATCHER] = (
    "Watch a full Ranked series, from its first game to its last.", "milestone", None, ("emote", "tv"))
FLAGS[CALLED_IT] = (
    f"Find the best move in {BEST_MOVES_RUN} Rule Puzzles in a row.", "milestone", None, ("emote", "crystalball"))
FLAGS[DAILY_GRIND] = (
    f"Finish the Daily Puzzle {DAILY_RUN} days in a row.", "milestone", None, ("emote", "pencil"))
FLAGS["Ace of Clubs"] = (
    f"Play {ACE_OF_CLUBS_HOURS} hours of Golf.", "career", played_for(ACE_OF_CLUBS_HOURS * 3600), ("card", "club-ac"))
FLAGS[PUZZLE_MASTER] = (
    f"Get or tie for first place on the Daily Puzzle on {PUZZLE_TOP_DAYS} different days.", "milestone", None,
    ("card", "puzzle"))
FLAGS["Early bird"] = (
    "Finish a game between 5am and 8am.",
    "any", lambda game, seat: (((game.get("local_hours") or [])[seat:seat + 1] or [None])[0]) in MORNING_HOURS,
    ("flag", None))
FLAGS["Masked Bandit"] = (
    f"Activate J-J {MASKED_BANDITS} times in PvP games.",
    "pvp count", jack_pair, ("card", "raccoon"), MASKED_BANDITS)
FLAGS["A buck or two"] = (
    f"Stack a King and a 2 in the same column {BUCKS} times in PvP games.",
    "pvp count", king_two, ("card", "buck"), BUCKS)
COUNTED = ("count", "pvp count", "match count")  # the scopes counted up to a number of games
# a flag's card may be several, unlocked together: its name here, the designs it stands for
# Puzzle Master's puzzle card: one card a player's own, picked for them (see puzzle_design) from
# every card but the faces and the 5 of diamonds (the ripped 5's): a design for each of those
PUZZLE_CARDS = tuple(f"{rank}{suit}" for suit in "SHDC" for rank in ("A", "2", "3", "4", "5", "6", "7", "8", "9", "10")
                     if f"{rank}{suit}" != "5D")


def puzzle_design(player):
    """The card a player's puzzle card is (its design's id, "puzzle-7h"): the same one always,
    picked by their player id, and different from player to player."""
    card = PUZZLE_CARDS[int.from_bytes(sha256(f"puzzle-card:{player}".encode()).digest()[:8], "big") % len(PUZZLE_CARDS)]
    return f"puzzle-{card.lower()}"


CARD_SETS = {"puzzle": tuple(f"puzzle-{card.lower()}" for card in PUZZLE_CARDS),
             "goose": ("goose-qs", "goose-qc", "goose-qh", "goose-qd"),
             "raccoon": ("raccoon-js", "raccoon-jc", "raccoon-jh", "raccoon-jd"),
             "buck": ("buck-ks", "buck-kc", "buck-kh", "buck-kd")}
# a flag's emote, or theme, is for those who have earned it
FLAG_EMOTES = {flag[3][1]: name for name, flag in FLAGS.items() if flag[3][0] == "emote"}
FLAG_THEMES = {flag[3][1]: name for name, flag in FLAGS.items() if flag[3][0] == "theme"}
FLAG_CARDS = {design: name for name, flag in FLAGS.items() if flag[3][0] == "card"
              for design in CARD_SETS.get(flag[3][1], (flag[3][1],))}


def against_people(match):
    """A game between people: no Golfbot or CPU in any seat, and not pass & play."""
    if match.get("solo") or match.get("local"):
        return False
    seats = match.get("participants") or []
    return len(seats) >= 2 and all(isinstance(seat, dict) and seat.get("kind") != "bot" for seat in seats)


def counted_standing(times, need):
    """A milestone counted up to `need`, from when each thing counted happened (oldest first):
    (when the `need`th did, or None; how far along, 0 to 1)."""
    return (times[need - 1] if len(times) >= need else None, min(len(times), need) / need)


def standing(results, player, milestones=None):
    """How this player stands on every flag: {name: (when it was earned (the end of
    the game that earned it), or None; how far along, 0 to 1)}."""
    found = {name: [None, 0] for name in FLAGS}
    if not player:
        return {name: tuple(at) for name, at in found.items()}
    career = []  # every game they finished: (ended at, against Golfbot?, seconds it took)
    counted = {name: [] for name, flag in FLAGS.items() if flag[1] in COUNTED}  # when each passing game ended
    for match in results:
        if match.get("local"):
            continue  # (pass & play: one device, every seat; nobody's own game)
        seats = [seat.get("id") if isinstance(seat, dict) else None for seat in match.get("participants") or []]
        if player not in seats:
            continue
        seat = seats.index(player)
        people = against_people(match)
        previous = match.get("started_at")
        for game in match.get("rounds") or []:
            at = game.get("ended_at") or 0
            # (from its deal to its end; a game saved before deals were timed, from the
            # end of the one before it, as Most hours played counts them)
            started = game.get("started_at", previous)
            previous = at or previous
            took = min(max(at - started, 0), GAME_TIME_CAP) if at and isinstance(started, (int, float)) else 0
            career.append((at, bool(match.get("solo")), took))
            patch = _version(game.get("patch") or match.get("patch"))
            for name, (_, scope, test, *_) in FLAGS.items():
                if patch < COUNTED_FROM.get(name, ()):
                    continue  # (a game from before the flag was)
                if scope in ("count", "pvp count"):
                    # (a test may count more than once in a game: JJ and QQ both set off)
                    if scope == "count" or people:
                        counted[name].extend([at] * int(test(game, seat)))
                elif scope == "any" or (scope == "pvp" and people) or (scope == "tournament" and match.get("tournament")):
                    passed = float(test(game, seat))
                    mark = found[name]
                    mark[1] = max(mark[1], min(passed, 1))
                    if passed >= 1:
                        mark[0] = at if mark[0] is None else min(mark[0], at)
        # (a whole match counts once, when its last game ended; a series voided before a game
        # was finished, when it was voided)
        ended = [game.get("ended_at") or 0 for game in match.get("rounds") or []]
        if not ended and match.get("voided_at"):
            ended = [match["voided_at"]]
        for name, (_, scope, test, *_) in FLAGS.items():
            if scope == "match count" and ended and test(match, seat):
                counted[name].append(max(ended))
    for name, (_, scope, test, *rest) in FLAGS.items():
        if scope == "career":
            found[name] = list(test(sorted(career)))
        elif scope in COUNTED:
            need, times = rest[1], sorted(counted[name])
            found[name] = [times[need - 1] if len(times) >= need else None, min(len(times), need) / need]
        elif scope == "milestone" and milestones and name in milestones:
            found[name] = milestones[name]
    return {name: (at, 1 if at is not None else progress) for name, (at, progress) in found.items()}


def completion(results, milestones=None):
    """How many of the players have earned each flag: ({name: share, 0 to 1}, how many
    players there are). A player is anyone (not Golfbot or a CPU) who has finished a game
    that was not pass & play."""
    played = {}  # each player's matches (their flags are worked out from those alone)
    for match in results:
        if match.get("local") or not (match.get("rounds") or match.get("voided")):
            continue
        for seat in match.get("participants") or []:
            who = seat.get("id") if isinstance(seat, dict) else None
            if who and seat.get("kind") != "bot" and not str(who).startswith("bot:"):
                played.setdefault(who, []).append(match)
    milestones = milestones or {}
    for player in milestones:
        played.setdefault(player, [])
    counts = dict.fromkeys(FLAGS, 0)
    for player, matches in played.items():
        for name, (at, _) in standing(matches, player, milestones.get(player)).items():
            counts[name] += at is not None
    return {name: (count / len(played) if played else 0) for name, count in counts.items()}, len(played)


def earned(results, player, milestones=None):
    """The flags this player has earned: {name: when (the end of the first game that earned it)}."""
    return {name: at for name, (at, _) in standing(results, player, milestones).items() if at is not None}


def everyone_earned(results):
    """Each player's earned flags, {player: {name: when}}, for every player (as completion
    counts them) who has earned any."""
    played = {}
    for match in results:
        if match.get("local") or not (match.get("rounds") or match.get("voided")):
            continue
        for seat in match.get("participants") or []:
            who = seat.get("id") if isinstance(seat, dict) else None
            if who and seat.get("kind") != "bot" and not str(who).startswith("bot:"):
                played.setdefault(who, []).append(match)
    found = {player: earned(matches, player) for player, matches in played.items()}
    return {player: names for player, names in found.items() if names}


def unlocked(names, kind, player=None):
    which = [FLAGS[name][3][1] for name in names if name in FLAGS and FLAGS[name][3][0] == kind]
    if kind == "card":  # (one flag's card may be a set of them; the puzzle card, the one that is the player's own)
        which = [design for one in which
                 for design in ((puzzle_design(player),) if one == "puzzle" and player else () if one == "puzzle"
                                else CARD_SETS.get(one, (one,)))]
    return sorted(which)


def unlocked_emotes(names):
    return unlocked(names, "emote")
