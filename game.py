"""UI-independent rules and turn state for six-card Golf."""
from dataclasses import asdict, dataclass, replace
from itertools import combinations, permutations
from collections import Counter
from copy import copy
import random
from scoring import (score_adjustments, column_score, opponent_adjustment, color_multiplier, scoring_rule_keys,
                     scoring_subrule_keys, royal_ranks,
                     angel_divisor, angel_multiplier, ANGEL_RANKS, POISON_POINTS)


@dataclass(frozen=True)
class Card:
    """Immutable face rank/suit; scoring effects never change a card's base points."""
    rank: int
    suit: str
    deck: int = 0

    @property
    def label(self):
        return {1: "A", 11: "J", 12: "Q", 13: "K"}.get(self.rank, str(self.rank))

    @property
    def base_points(self):
        """Intrinsic Golf value: A=1, 2=-2, J/Q=10, K=0."""
        return -2 if self.rank == 2 else 0 if self.rank == 13 else min(self.rank, 10)

    @property
    def points(self):
        """Compatibility alias for base_points, never an adjusted layout value."""
        return self.base_points

    @property
    def red(self):
        return self.suit in "HD"

    @property
    def burned(self):
        """The empty place a burned card leaves (see BURNED): no card at all."""
        return self.rank == 0


# What is left in a hand where a card was burned (Burn a card): no card, no suit, worth
# nothing, and counted as face up. It matches nothing, makes no pattern, and is never moved
# anywhere but replaced, by a swap into its place.
BURNED = Card(0, "-")


@dataclass
class Slot:
    card: Card
    visible: bool = False


@dataclass
class Rules:
    royal_pairs: bool = False
    angel_numbers: bool = False
    king_queen: bool = False
    holdem: bool = False
    v10: bool = False
    tricky_straights: bool = False
    ripped_five: bool = False
    roman_fives: bool = False
    beggars: bool = False
    four_kind: bool = False
    poisoned_card: bool = False
    suited_rows: bool = False
    all_in_color: bool = False
    socialism: bool = False
    capitalism: bool = False
    colorblind: bool = False
    interlocking_tens: bool = False
    peeking_nines: bool = False
    burn_card: bool = False
    v3: bool = False
    royal_rows: bool = False
    v_color: bool = False
    # J-J / Q-Q limited to one of its two pairs: "J" (Jacks only) or "Q" (Queens only), as
    # Rule Draft deals them as two rules of their own; empty, both (everywhere else)
    royal_only: str = ""

RULE_OPTIONS = [
    ("royal_pairs", "J-J / Q-Q: bonus swap"),
    ("angel_numbers", "Angel numbers"),
    ("king_queen", "King-Queen: color scoring"),
    ("holdem", "Hold 'em"),
    ("v10", "V10 engine"),
    ("tricky_straights", "Tricky straights"),
    ("ripped_five", "The ripped 5"),
    ("roman_fives", "V2"),
    ("beggars", "Beggars Will be Choosers"),
    ("four_kind", "Fantastic 4"),
    ("poisoned_card", "Poisoned Card"),
    ("suited_rows", "Suited rows"),
    ("all_in_color", "All in red/black"),
    ("socialism", "Socialism"),
    ("capitalism", "Capitalism"),
    ("colorblind", "Colorblind"),
    ("interlocking_tens", "Interlocking 10s"),
    ("peeking_nines", "Peeking 9s"),
    ("burn_card", "Burn a card"),
    ("v3", "V3"),
    ("royal_rows", "Royal rows"),
    ("v_color", "V-Color"),
]
# the rules that grant a player something to do (a swap, a lock, a peek, a burn) rather
# than change a score: see GolfGame._offer_abilities
ABILITY_RULES = ("socialism", "capitalism", "interlocking_tens", "peeking_nines", "burn_card")
ABILITY_PHASES = ("socialism", "peek", "lock", "burn")  # (what each such ability's turn is called)
BURN_AT = 30  # Burn a card: the score showing that earns a player their one burn

# the parts each rule's activations are broken into in the stats ("rule:part"
# keys); a rule not listed here has none
SUBRULE_OPTIONS = {
    "royal_pairs": [("queens", "Queen-Queen"), ("jacks", "Jack-Jack")],
    "angel_numbers": [("666", "666"), ("777", "777"), ("888", "888"), ("999", "999")],
    "king_queen": [("same", "Same color"), ("mixed", "Different colors")],
    "holdem": [("flush", "Flush"), ("straight", "Straight"), ("full_house", "Full house"), ("four_kind", "Four of a kind")],
    "tricky_straights": [("up", "Ascending"), ("down", "Descending")],
    "beggars": [("right", "Guessed right"), ("wrong", "Guessed wrong"), ("passed", "Passed")],
    "four_kind": [("moved", "Moved into columns"), ("kept", "Left in place")],
    "suited_rows": [("red", "Red row"), ("black", "Black row")],
    "all_in_color": [("red", "All red"), ("black", "All black")],
    "v_color": [("red", "Red V"), ("black", "Black V")],
}

# 666, 777, 888 and 999 were four rules before they became Angel numbers; saved
# games, results and settings that name them read as Angel numbers.
LEGACY_RULE_KEYS = {'devils_row': 'angel_numbers', 'gamblers_row': 'angel_numbers',
                    'crazy_eights': 'angel_numbers', 'angels_row': 'angel_numbers'}


def upgrade_rule_values(values):
    """A rules dict with retired keys folded into the rule that replaced them."""
    upgraded = {}
    for key, value in values.items():
        key = LEGACY_RULE_KEYS.get(key, key)
        upgraded[key] = bool(upgraded.get(key)) or value
    return upgraded


def upgrade_rule_keys(keys):
    """A list of rule keys with retired keys renamed, each kept once, in order."""
    return list(dict.fromkeys(LEGACY_RULE_KEYS.get(key, key) for key in keys))


def upgrade_rule_counts(counts):
    """Per-rule counts with retired keys summed into the rule that replaced them."""
    upgraded = {}
    for key, value in counts.items():
        key = LEGACY_RULE_KEYS.get(key, key)
        upgraded[key] = upgraded.get(key, 0) + value
    return upgraded


def rules_dict(rules):
    """A table's rules as a dict, as saved and sent: each rule on or off, and J-J / Q-Q's
    one pair (royal_only) only where Rule Draft has set one."""
    values = asdict(rules)
    if not values.get("royal_only"):
        values.pop("royal_only", None)
    return values


def rules_from(values):
    """Rules from a saved dict, including ones saved before a rule was retired."""
    values = upgrade_rule_values(values)
    return Rules(**{key: value for key, value in values.items() if key in Rules.__dataclass_fields__})


# a puzzle hand is a set number of moves each (this many unless the puzzle says
# otherwise): PuzzleBot's last move ends it, and so does the player turning their
# last card face up, whatever moves are left (PuzzleBot doing so does not)
PUZZLE_MOVES = 5


class GolfGame:
    def __init__(self, seed=None, rules=None, multiplayer=False, first_player=0, player_count=2, turn_order=None,
                 puzzle=False, puzzle_moves=PUZZLE_MOVES, puzzle_face_up=2, puzzle_deal=None):
        # a puzzle is one hand against Golfbot from a seeded deck: the player always
        # goes first, each side starts with the same two cards face up, and the deck
        # never reshuffles (should it run out, the hand ends there). It runs a set
        # number of moves each (puzzle_moves), unless the player turns their last card
        # face up first: that ends it there, with no reply from PuzzleBot.
        # How many cards start face up is the puzzle's too (puzzle_face_up).
        if puzzle:
            player_count, first_player, turn_order, multiplayer = 2, 0, None, False
        elif type(player_count) is not int or not 2 <= player_count <= 32 or first_player not in range(player_count):
            raise ValueError("Choose 2–32 players and an existing first player.")
        if player_count > 2 and not multiplayer:
            raise ValueError("Many-player games require human players.")
        self.player_count = player_count
        self.turn_order = list(range(player_count)) if turn_order is None else list(turn_order)
        if sorted(self.turn_order) != list(range(player_count)):
            raise ValueError("Turn order must contain each player once.")
        self.multiplayer = multiplayer
        self.puzzle = puzzle
        if puzzle and not (1 <= puzzle_moves <= 20 and 0 <= puzzle_face_up <= 6):
            raise ValueError("A puzzle needs 1–20 moves each and 0–6 cards face up.")
        self.puzzle_moves = puzzle_moves if puzzle else None
        # a rule puzzle (see rule_puzzles.py) is a puzzle of ONE move, yours, at a table
        # dealt for it (puzzle_deal): PuzzleBot's hand lies face up and it makes no move
        self.one_move = bool(puzzle and puzzle_deal)
        self.first_player = first_player
        self.rules = replace(rules) if rules else Rules()
        self.rng = random.Random(seed)
        self.deck_count = 1 if player_count == 2 else 1 + player_count // 3
        self.draw_pile = [Card(rank, suit, deck) for deck in range(self.deck_count) for suit in "SHDC" for rank in range(1, 14)]
        self.rng.shuffle(self.draw_pile)
        self.players = [[Slot(self.draw_pile.pop()) for _ in range(6)] for _ in range(player_count)]
        self.discard_pile = [self.draw_pile.pop()]
        # who put the top discard there (its custom design is theirs); none for the one dealt
        self.discard_owner = None
        self.current = first_player
        self.phase = "setup"
        self.flipped = None
        self.held_card = None
        self.finisher = None
        self.final_player = None
        self.is_final_turn = False
        self.final_turn_queue = None
        self.turns = 0
        self.bot_moves = 0  # (a puzzle's: moves Golfbot has made)
        self.bonus_remaining = 0
        self.used_pairs = set()
        self.used_bonus_cards = set()
        self.activated_rules = [set() for _ in self.players]
        # which way each rule fired ("rule:part" keys, as SUBRULE_OPTIONS names them)
        self.activated_subrules = [set() for _ in self.players]
        self.scoring_reveal = False
        self.final_bonus_queue = []
        # Angel numbers each player has earned (6, 7, 8, 9); kept if the row breaks
        self.angels_earned = [set() for _ in self.players]
        self.four_offered = [set() for _ in self.players]
        self.arrange_pending = None
        self.guess_pending = None
        # the latest Beggars guess, for the table to report: who guessed what at whose card
        self.last_guess = None
        # Beggars: who has shown the highest card longest, and so has the guess when another
        # player's card ties it (None: nobody yet, or a tie from the opening flips); and each
        # player's guess saved for the rest of the game ("save choice and don't show again")
        self.beggar_leader = None
        self.saved_guess = [None] * self.player_count
        # The newer rules' abilities (see _offer_abilities): the one being used, as {"kind":
        # "socialism", "peek", "lock" or "burn", "player", "left": picks still to make,
        # "rule", "resume": the phase play goes back to, "finish": whether the turn then
        # finishes}; those earned with it, waiting their turn; the places locked by
        # Interlocking 10s ((player, index), or ("discard", None) for the top discard); the
        # face-down cards each player has peeked at; the column pairs of 10s and 9s that
        # have earned theirs; and who has had their burn
        self.ability = None
        self.ability_queue = []
        self.locked = set()
        self.peeked = [set() for _ in range(self.player_count)]
        self.used_columns = set()
        self.burns_used = set()
        self.burned_cards = []  # (the cards burned: out of the game, kept here only to be counted)
        self.message = "Select one of your cards and Flip. Reveal two to start."
        self.last_move = "Reveal two cards each to start."
        if self.one_move:
            card = lambda held: Card(held[0], held[1])
            self.players = [[Slot(card(held), index in puzzle_deal["up"]) for index, held in enumerate(puzzle_deal["hand"])],
                            # (all of PuzzleBot's face up, but where the puzzle leaves some down: opp_up)
                            [Slot(card(held), index in puzzle_deal.get("opp_up", range(6)))
                             for index, held in enumerate(puzzle_deal["opp"])]]
            self.discard_pile = [card(puzzle_deal["discard"])]
            self.draw_pile = [card(held) for held in puzzle_deal["deck"]]
        elif puzzle:
            # the opening cards are part of the puzzle: the same two each, every attempt
            for hand in self.players:
                for index in self.rng.sample(range(6), puzzle_face_up):
                    hand[index].visible = True
        if puzzle:
            self._record_scoring_effects()
            self.phase = "choose"
            self.message = "Your turn: Flip your card, Draw, or Swap with the discard."
            self.last_move = "The puzzle is dealt."

    def set_rule(self, key, enabled):
        if self.phase != "setup" or key not in {key for key, _ in RULE_OPTIONS}:
            raise ValueError("Choose rules during the opening reveal, before the game starts.")
        setattr(self.rules, key, bool(enabled))
        self.angels_earned = [set() for _ in self.players]
        self.activated_rules = [set() for _ in self.players]
        self.activated_subrules = [set() for _ in self.players]
        self._update_combos()

    def visible_count(self, player):
        return sum(slot.visible for slot in self.players[player])

    def next_player(self, player):
        return self.turn_order[(self.turn_order.index(player) + 1) % self.player_count]

    def players_from(self, player):
        index = self.turn_order.index(player)
        return self.turn_order[index:] + self.turn_order[:index]

    def opponents(self, player):
        return [p for p in self.turn_order if p != player]

    def score_divisor(self, player):
        divisor = score_adjustments(self.players[player], self.rules)[1]
        return divisor * angel_divisor(self.rules, self.angels_earned[player])

    def score(self, player, visible_only=False):
        total = column_score(self.players[player], self.rules, visible_only)
        adjustment, divisor = score_adjustments(self.players[player], self.rules, visible_only)
        total += adjustment
        total += sum(opponent_adjustment(self.players[p], self.rules, visible_only) for p in self.opponents(player))
        if self.rules.poisoned_card and self.finisher == player:
            total += POISON_POINTS
        if not visible_only:
            divisor *= angel_divisor(self.rules, self.angels_earned[player])
            for other in self.opponents(player):
                total *= angel_multiplier(self.rules, self.angels_earned[other])
                total *= color_multiplier(self.players[other], self.rules)
            total = (total + divisor - 1) // divisor
        return total

    def _record_scoring_effects(self):
        for player, layout in enumerate(self.players):
            self.activated_rules[player].update(scoring_rule_keys(layout, self.rules))
            self.activated_subrules[player].update(scoring_subrule_keys(layout, self.rules))

    def _update_combos(self, rows=None):
        """The Angel numbers the face-up rows earn (only `rows`, as (player, 0 or 1), if given)."""
        for player, layout in enumerate(self.players):
            for at, row in enumerate((layout[:3], layout[3:])):
                if not all(slot.visible for slot in row) or (rows is not None and (player, at) not in rows):
                    continue
                rank = row[0].card.rank
                if self.rules.angel_numbers and rank in ANGEL_RANKS and all(slot.card.rank == rank for slot in row):
                    self.angels_earned[player].add(rank)
                    self.activated_rules[player].add("angel_numbers")
                    self.activated_subrules[player].add(f"angel_numbers:{str(rank) * 3}")
        self._record_scoring_effects()

    def _settle(self, refs=()):
        """What the table proves once a move has put its cards where they go: the Angel
        numbers earned and who has gone out. A move played and a move previewed both come
        through here, so a preview can't promise what the move then doesn't do.

        At the final reveal the cards it turned up earn nothing by themselves, and nobody
        goes out: only a row a bonus swap puts a card in (`refs`, the two cards swapped)
        earns its Angel number. (A puzzle's reveal earns every row: see _resolve_scoring_reveal.)"""
        if self.scoring_reveal and not getattr(self, "puzzle", False):
            self._update_combos({(owner, index // 3) for owner, index in refs if owner not in ("draw", "discard")})
            return
        self._update_combos()
        self._mark_finish()
        self._track_beggar_leader()

    def _beggar_highest(self):
        """Each player's highest face-up card (base points; -3 with none face up), and the
        players who show the highest of them all."""
        highest = [max((slot.card.base_points for slot in layout if slot.visible and not slot.card.burned), default=-3)
                   for layout in self.players]
        return highest, [p for p, value in enumerate(highest) if value == max(highest)]

    def _track_beggar_leader(self):
        """Who shows the highest card, as the cards now lie: the one player alone at the top;
        at a tie, whoever was there first (if they still are); else nobody. The opening flips,
        turned at once, make whoever is alone at the top the first leader, and a tie there none."""
        if self.phase == "setup" or not self.rules.beggars:
            return
        _, leaders = self._beggar_highest()
        if len(leaders) == 1:
            self.beggar_leader = leaders[0]
        elif getattr(self, "beggar_leader", None) not in leaders:
            self.beggar_leader = None

    def _mark_finish(self):
        if getattr(self, "puzzle", False):
            return  # (a puzzle has no final turns: see _complete_turn for how it ends)
        if self.finisher is None:
            for player in self.players_from(self.current):
                if self.visible_count(player) == 6:
                    self.finisher = player
                    self.final_turn_queue = ([] if self.is_final_turn else
                                             [p for p in self.players_from(self.next_player(self.current)) if p != player])
                    self.final_player = self.final_turn_queue[0] if self.final_turn_queue else self.next_player(player)
                    if self.rules.poisoned_card:
                        self.activated_rules[player].add("poisoned_card")
                    break

    def reveal(self, index):
        if self.phase == "setup":
            self.opening_reveal(self.current, index)
            return
        if self.phase not in ("setup", "choose", "drawn") or index not in range(6):
            raise ValueError("You cannot flip a layout card right now.")
        slot = self.players[self.current][index]
        if slot.visible:
            raise ValueError("Choose a face-down card to flip.")
        if self.phase != "setup" and self.rules.beggars:
            self._track_beggar_leader()
            highest, leaders = self._beggar_highest()
            # (tied at the top: the guess is whoever's who showed that high a card first; tied
            # since the opening flips, nobody's)
            other = leaders[0] if len(leaders) == 1 else getattr(self, "beggar_leader", None)
            # at a table of three or more, only the next player in turn can be the one to guess
            in_line = other is not None and (self.player_count <= 2 or other == self.next_player(self.current))
            if other is not None and other != self.current and highest[other] > -3 and in_line:
                self.guess_pending = {"player": other, "target": index, "phase": self.phase}
                self.activated_rules[other].add("beggars")
                self.phase = "guess"
                self.message = "Beggars: guess the selected opponent card's rank."
                saved = (getattr(self, "saved_guess", None) or [None] * self.player_count)[other]
                if saved is not None:
                    # (their guess saved for the rest of the game: made for them at once)
                    self.submit_guess(saved, saved_guess=True)
                return
        self._reveal_now(index)

    def _reveal_now(self, index):
        slot = self.players[self.current][index]
        slot.visible = True
        self.flipped = index
        self.phase = "drawn_revealed" if self.held_card else "revealed"
        self._settle()
        self.message = ("Swap the revealed card with your draw, or Discard the draw."
                        if self.held_card else "Swap with the discard, Draw, or End turn.")
        self._offer_four(self.phase) or self._offer_abilities(self.phase)

    def opening_reveal(self, player, index):
        if (self.phase != "setup" or player not in range(self.player_count) or index not in range(6)
                or self.visible_count(player) >= 2 or (not self.multiplayer and player != 0)):
            raise ValueError("Reveal exactly two of your own cards to start.")
        slot = self.players[player][index]
        if slot.visible:
            raise ValueError("Choose a face-down card to flip.")
        slot.visible = True
        self._record_scoring_effects()
        if not self.multiplayer and self.visible_count(0) == 2:
            for other_index in self.rng.sample(range(6), 2):
                self.players[1][other_index].visible = True
        if all(self.visible_count(p) == 2 for p in range(self.player_count)):
            self.phase = "choose"
            self.current = self.first_player
            # (Beggars: whoever the opening flips put alone at the top shows the highest card
            # first; tied there, nobody does until one of them is alone at the top)
            self._track_beggar_leader()
            self.message = "Your turn: Flip your card, Draw, or Swap with the discard."
            self._deal_abilities()
        else:
            self.message = "Both players reveal two cards before play starts."

    @property
    def next_up(self):
        """Who plays after the turn in progress, or None when the round ends with it."""
        if self.phase in ("setup", "over"):
            return None
        if self.finisher is not None and self.final_turn_queue is not None:
            return self.final_turn_queue[0] if self.final_turn_queue else None
        if self.is_final_turn:
            return None
        return self.final_player if self.final_player is not None else self.next_player(self.current)

    @property
    def up_in(self):
        """For each seat, how many turns away its next turn is (1 = up next), or None if it
        is playing now or will not play again this game."""
        waits = [None] * self.player_count
        if self.phase in ("setup", "over"):
            return waits
        if self.finisher is not None and self.final_turn_queue is not None:
            upcoming = list(self.final_turn_queue)
        elif self.is_final_turn:
            upcoming = []
        elif self.final_player is not None:
            upcoming = [self.final_player]
        else:
            upcoming = self.players_from(self.next_player(self.current))[:-1]
        for wait, player in enumerate(upcoming, 1):
            waits[player] = wait
        return waits

    @property
    def decision_player(self):
        if self.phase in ("guess", "guess_trade"):
            return self.guess_pending["player"]
        if self.phase == "arrange":
            return self.arrange_pending["player"]
        if self.phase in ABILITY_PHASES:
            return self.ability["player"]
        return self.current

    def submit_guess(self, rank=None, save=False, saved_guess=False):
        """The Beggars guess at the card being flipped: a rank, which has to be chosen (there is
        no passing). `save`: guess the same, without being asked, for the rest of the game."""
        if self.phase != "guess" or rank not in range(1, 14):
            raise ValueError("Choose a card rank to guess.")
        pending = self.guess_pending
        if save:
            if not getattr(self, "saved_guess", None):
                self.saved_guess = [None] * self.player_count
            self.saved_guess[pending["player"]] = rank
        target = self.players[self.current][pending["target"]]
        correct = rank is not None and rank == target.card.rank
        self.activated_subrules[pending["player"]].add(
            "beggars:" + ("passed" if rank is None else "right" if correct else "wrong"))
        target.visible = True
        self.last_guess = {"player": pending["player"], "owner": self.current, "target": pending["target"],
                           "rank": rank, "card": target.card.rank, "correct": correct, "saved": saved_guess,
                           "count": (getattr(self, "last_guess", None) or {}).get("count", 0) + 1}
        self.flipped = pending["target"]
        self.phase = "drawn_revealed" if self.held_card else "revealed"
        self._settle()
        pending["resume"] = self.phase
        if correct and all(self.guess_trade_targets()):
            self.phase = "guess_trade"
            self.message = "Correct guess! Select your highest and their lowest visible card; Swap."
        else:
            self.last_move = "Beggars: passed." if rank is None else "Beggars: guess missed." if not correct else "Beggars: correct, but there was nothing to trade."
            self._resume_guess()

    def guess_trade_targets(self):
        if self.guess_pending is None:
            return [], []
        player = self.guess_pending["player"]
        own = [(player, i) for i, slot in enumerate(self.players[player]) if slot.visible and self.movable((player, i))]
        other = [(self.current, i) for i, slot in enumerate(self.players[self.current])
                 if slot.visible and self.movable((self.current, i))]
        if not own or not other:
            return [], []
        highest = max(self.table_slot(ref).card.base_points for ref in own)
        lowest = min(self.table_slot(ref).card.base_points for ref in other)
        return ([ref for ref in own if self.table_slot(ref).card.base_points == highest],
                [ref for ref in other if self.table_slot(ref).card.base_points == lowest])

    def guess_trade(self, first, second):
        if self.phase != "guess_trade":
            raise ValueError("There is no guessed-card trade pending.")
        own, other = self.guess_trade_targets()
        if not ((first in own and second in other) or (second in own and first in other)):
            raise ValueError("Choose the guesser's highest and the opponent's lowest eligible visible card.")
        a, b = self.table_slot(first), self.table_slot(second)
        self._put_slot(first, b)
        self._put_slot(second, a)
        self.last_move = "Beggars: correct guess and highest/lowest trade."
        self._settle()
        self._resume_guess()

    def _resume_guess(self):
        self.phase = self.guess_pending["resume"]
        self.guess_pending = None
        self.message = "Continue: Swap with the discard, Draw, or End turn." if self.phase == "revealed" else "Continue: Swap the revealed card with your draw, or Discard."
        self._offer_four(self.phase) or self._offer_abilities(self.phase)

    def arrangement_plan(self, player, rank, columns):
        if len(columns) != 2 or len(set(columns)) != 2 or any(c not in range(3) for c in columns):
            raise ValueError("Choose two distinct columns.")
        layout = self.players[player]
        matching = [slot for slot in layout if slot.visible and slot.card.rank == rank]
        if len(matching) < 4:
            return None
        destinations = [c + row * 3 for c in sorted(columns) for row in (0, 1)]
        remaining = [i for i in range(6) if i not in destinations]
        best, movement = None, 7
        for group in combinations(matching, 4):
            rest = [slot for slot in layout if slot not in group]
            for ordered in permutations(group):
                for leftover in permutations(rest):
                    plan = [None] * 6
                    for i, slot in zip(destinations + remaining, ordered + leftover):
                        plan[i] = Slot(slot.card, slot.visible)
                    moves = sum(old.card != plan[i].card for i, old in enumerate(layout))
                    # (a locked card, or a burned card's empty place, stays where it is)
                    if any(plan[i].card != old.card for i, old in enumerate(layout)
                           if old.card.burned or (player, i) in self._locked()):
                        continue
                    if moves < movement:
                        best, movement = plan, moves
        return best

    def _offer_four(self, resume, finish=False):
        if not self.rules.four_kind:
            return False
        for player in self.players_from(self.current):
            counts = Counter(slot.card.rank for slot in self.players[player] if slot.visible and not slot.card.burned)
            for rank, count in counts.items():
                if count >= 4 and rank not in self.four_offered[player]:
                    if not any(self.arrangement_plan(player, rank, cols) for cols in combinations(range(3), 2)):
                        continue
                    self.four_offered[player].add(rank)
                    self.activated_rules[player].add("four_kind")
                    self.arrange_pending = {"player": player, "rank": rank, "resume": resume, "finish": finish}
                    self.phase = "arrange"
                    self.message = "Fantastic 4: choose two columns, or keep the layout."
                    return True
        return False

    def arrange_four(self, columns=None):
        if self.phase != "arrange":
            raise ValueError("There is no four-of-a-kind rearrangement pending.")
        pending = self.arrange_pending
        player = pending["player"]
        self.activated_subrules[player].add("four_kind:" + ("kept" if columns is None else "moved"))
        if columns is not None:
            plan = self.arrangement_plan(player, pending["rank"], columns)
            if plan is None:
                raise ValueError("Those columns can't hold the four matching cards.")
            flipped_card = self.players[self.current][self.flipped].card if self.flipped is not None else None
            self.players[player] = plan
            if player == self.current and flipped_card is not None:
                self.flipped = next(i for i, slot in enumerate(plan) if slot.card == flipped_card)
            self.last_move = "Four matching cards were arranged into two columns."
        self.phase = pending["resume"]
        self.arrange_pending = None
        self._settle()
        if self._offer_four(self.phase, pending["finish"]):
            return
        if self._offer_abilities(self.phase, pending["finish"]):
            return
        if pending["finish"]:
            self._finish_turn()
        else:
            self.message = "Continue: Swap, Draw, or End turn." if self.phase == "revealed" else "Continue: Swap or Discard."

    # ---------- the newer rules' abilities: a swap, a lock, a peek, a burn ----------
    ABILITY_MESSAGES = {
        "socialism": "Socialism: swap one of your face-up cards for one of the lowest scorer's.",
        "peek": "Peek at a face-down card: only you will see it.",
        "lock": "Interlocking 10s: lock any card in place.",
        "burn": "Burn a card: take any card in a hand out of the game.",
    }

    def _deal_abilities(self):
        """Once the opening flips are in: Socialism's swap for the highest score showing (with
        the lowest), and Capitalism's peek for the lowest; none for a tie at that end."""
        if getattr(self, "puzzle", False) or not (self.rules.socialism or self.rules.capitalism):
            return
        scores = [self.score(p, visible_only=True) for p in range(self.player_count)]
        highs = [p for p, score in enumerate(scores) if score == max(scores)]
        lows = [p for p, score in enumerate(scores) if score == min(scores)]
        queue = self._ability_queue()
        if self.rules.socialism and len(highs) == 1 and len(lows) == 1 and highs != lows:
            queue.append({"kind": "socialism", "player": highs[0], "target": lows[0], "left": 1, "rule": "socialism"})
        if self.rules.capitalism and len(lows) == 1:
            queue.append({"kind": "peek", "player": lows[0], "left": 1, "rule": "capitalism"})
        self._next_ability(self.phase, False)

    def _ability_queue(self):
        if not hasattr(self, "ability_queue"):
            self.ability, self.ability_queue = None, []  # (a game saved before these rules)
            self.peeked = [set() for _ in range(self.player_count)]
            self.used_columns, self.burns_used = set(), set()
        return self.ability_queue

    def _earned_abilities(self, finish=False):
        """What the cards now earn, each once (never at the final reveal): a lock for each
        face-up column of two 10s, two peeks for each of two 9s, and a burn for a score
        showing of BURN_AT or more; the player whose turn it is first. (A puzzle earns none,
        but for a rule puzzle about Burn a card: your one move, once made, may earn your burn,
        used before every card is turned up: see rule_puzzles.Solver.ev.)"""
        self._ability_queue()
        players = self.players_from(self.current)
        if getattr(self, "puzzle", False):
            if not (getattr(self, "one_move", False) and finish and self.rules.burn_card and self.current == 0):
                return []
            players = [0]
        if self.scoring_reveal:
            return []
        found = []
        for player in players:
            layout = self.players[player]
            for rank, kind, rule in ((10, "lock", "interlocking_tens"), (9, "peek", "peeking_nines")):
                if not getattr(self.rules, rule):
                    continue
                for column in range(3):
                    top, bottom = layout[column], layout[column + 3]
                    if top.visible and bottom.visible and top.card.rank == bottom.card.rank == rank:
                        pair = frozenset((top.card, bottom.card))
                        if pair not in self.used_columns:
                            self.used_columns.add(pair)
                            found.append({"kind": kind, "player": player, "left": 2 if kind == "peek" else 1, "rule": rule})
            if (self.rules.burn_card and player not in self.burns_used
                    and self.score(player, visible_only=True) >= BURN_AT):
                self.burns_used.add(player)
                found.append({"kind": "burn", "player": player, "left": 1, "rule": "burn_card"})
        return found

    def _offer_abilities(self, resume, finish=False):
        """Hand out the abilities the cards have just earned, one at a time: True while one is
        waiting to be used (play goes back to `resume` once they all have been, and the turn
        finishes then if `finish`)."""
        self._ability_queue().extend(self._earned_abilities(finish))
        return self._next_ability(resume, finish)

    def _next_ability(self, resume, finish):
        while self.ability_queue:
            ability = self.ability_queue.pop(0)
            ability.setdefault("resume", resume)
            ability.setdefault("finish", finish)
            if not any(self.ability_refs(ability)):
                continue  # (nothing it could be used on: a peek with no card face down)
            self.ability = ability
            self.phase = ability["kind"]
            self.message = self.ABILITY_MESSAGES[ability["kind"]]
            self.activated_rules[ability["player"]].add(ability["rule"])
            return True
        return False

    def ability_refs(self, ability=None):
        """What the ability in use can pick: for Socialism, (its holder's face-up cards, the
        lowest scorer's); for a lock, peek or burn, ([the cards it can pick], [])."""
        ability = ability or self.ability
        if not ability:
            return [], []
        player, kind = ability["player"], ability["kind"]
        hands = [(p, i) for p in range(self.player_count) for i in range(6)]
        if kind == "socialism":
            up = lambda p: [(p, i) for i, slot in enumerate(self.players[p]) if slot.visible and self.movable((p, i))]
            own, other = up(player), up(ability["target"])
            return (own, other) if own and other else ([], [])
        if kind == "lock":
            refs = [ref for ref in hands if self.movable(ref)]
            if self.discard_pile and ("discard", None) not in self._locked():
                refs.append(("discard", None))
            return refs, []
        if kind == "peek":
            seen = self.peeked[player]
            return [(p, i) for p, i in hands if not self.players[p][i].visible
                    and (self.players[p][i].card is None or self.players[p][i].card not in seen)], []
        # (a burn: any card in a hand, or the top discard, which brings back the one under it)
        return [ref for ref in hands if self.movable(ref)] + ([("discard", None)] if self.movable(("discard", None)) else []), []

    def use_ability(self, first, second=None):
        """Use the ability in play on `first` (and, for Socialism's swap, `second`)."""
        ability = self.ability
        if self.phase not in ABILITY_PHASES or not ability:
            raise ValueError("There is nothing to use right now.")
        kind, player = ability["kind"], ability["player"]
        who = f"Player {player + 1}"
        if kind == "socialism":
            own, other = self.ability_refs()
            if not ((first in own and second in other) or (second in own and first in other)):
                raise ValueError("Pick one of your face-up cards and one of theirs.")
            a, b = self.table_slot(first), self.table_slot(second)
            self._put_slot(first, b)
            self._put_slot(second, a)
            self.last_move = f"{who} used Socialism to swap a card."
        else:
            if first not in self.ability_refs()[0]:
                raise ValueError("Pick one of the cards that are lit.")
            owner, index = first
            if kind == "lock":
                self._locked().add(first)
                self.last_move = f"{who} locked a card in place."
            elif kind == "peek":
                self.peeked[player].add(self.players[owner][index].card)
                self.last_move = f"{who} peeked at a face-down card."
            else:
                self.burn(first)
                self.last_move = f"{who} burned the top discard." if owner == "discard" else f"{who} burned a card."
            ability["left"] -= 1
            if ability["left"] > 0 and any(self.ability_refs()):
                return  # (another to pick: a second peek)
        self._ability_done()

    def burn(self, ref):
        """Take the card at `ref` (in a hand, or the top discard) out of the game: a hand is left
        an empty place; the discard pile, the card under it on top again."""
        owner, index = ref
        self._ability_queue()
        if not hasattr(self, "burned_cards"):
            self.burned_cards = []
        if owner == "discard":
            if not self.discard_pile:
                raise ValueError("There is no discard to burn.")
            # (whose design the card under it wears is not known any more: it wears the table's)
            self.burned_cards.append(self.discard_pile.pop())
            self.discard_owner = None
        else:
            card = self.players[owner][index].card
            if card.burned:
                raise ValueError("That card is already burned.")
            for seen in self.peeked:
                seen.discard(card)
            self.burned_cards.append(card)
            self.players[owner][index] = Slot(BURNED, True)
        # (for the table to show it burning: where, and how many burns there have been)
        self.last_burn = {"ref": list(ref), "count": (getattr(self, "last_burn", None) or {}).get("count", 0) + 1}

    def _ability_done(self):
        ability, self.ability = self.ability, None
        resume, finish = ability["resume"], ability["finish"]
        self.phase = resume
        self._settle()
        # (what it changed may earn more: a column of 10s swapped together, a score of 30)
        if self._offer_abilities(resume, finish):
            return
        if finish:
            self._finish_turn()
        elif resume == "bonus":
            self.message = "Bonus swap! Select any TWO table cards, then Swap."
        else:
            self.message = {"revealed": "Continue: Swap with the discard, Draw, or End turn.",
                            "drawn_revealed": "Continue: Swap the revealed card with your draw, or Discard.",
                            "drawn": "Swap your draw with a face-up card, Flip a hidden card, or Discard."}.get(
                resume, "Your turn: Flip your card, Draw, or Swap with the discard.")

    def _draw(self):
        if not self.draw_pile and getattr(self, "puzzle", False):
            raise ValueError("The deck is empty.")
        if not self.draw_pile and self.discard_pile:
            top = self.discard_pile[-1]
            self.draw_pile = self.discard_pile[:-1]
            self.rng.shuffle(self.draw_pile)
            self.discard_pile = [top]
        if not self.draw_pile:
            raise ValueError("No cards available to draw.")
        return self.draw_pile.pop()

    def draw(self):
        if self.phase not in ("choose", "revealed"):
            raise ValueError("You may draw once, before or after flipping your own card.")
        self.held_card = self._draw()
        self.phase = "drawn_revealed" if self.flipped is not None else "drawn"
        self.message = ("Swap the revealed card with your draw, or Discard the draw."
                        if self.flipped is not None else
                        "Swap your draw with a face-up card, Flip a hidden card, or Discard.")

    def targets(self):
        if self.phase == "choose":
            indexes = range(6)
        elif self.phase == "drawn":
            # A go-fish draw may replace any of your cards, face up or face down.
            indexes = range(6)
        elif self.phase in ("revealed", "drawn_revealed"):
            indexes = [self.flipped]
        else:
            indexes = []
        locked = self._locked()
        # (taking the discard: there has to be one, and it must not be locked in place)
        if not self.held_card and (not self.discard_pile or ("discard", None) in locked):
            return []
        # (a locked card stays where it is; a burned card's empty place can be filled)
        return [i for i in indexes if (self.current, i) not in locked]

    def swap(self, index, source=None):
        expected = "held" if self.held_card else "discard"
        if index not in self.targets() or source not in (None, expected):
            raise ValueError("Select an eligible card from your own layout.")
        incoming = self.held_card if self.held_card else self.discard_pile.pop()
        outgoing = self.players[self.current][index].card
        self.players[self.current][index] = Slot(incoming, True)
        self.held_card = None
        who = f"Player {self.current + 1}"
        if outgoing.burned:
            # (a burned card's empty place filled: nothing comes out of it to be discarded)
            self.last_move = f"{who} filled an empty place with {incoming.label}{incoming.suit}."
        else:
            self._to_discard(outgoing)
            self.last_move = f"{who} swapped {outgoing.label}{outgoing.suit} for {incoming.label}{incoming.suit}."
        self._finish_turn()

    def _to_discard(self, card):
        """A card onto the discard pile, by the player whose turn it is; a lock on the card it
        covers is gone (Interlocking 10s)."""
        self.discard_pile.append(card)
        self.discard_owner = self.current
        self._locked().discard(("discard", None))

    def preview(self, index=None, refs=None):
        """A copy of the table as it would stand once a swap (or a table trade) is played.

        Only what the face-up cards prove is worked out: combos and who
        has gone out. The turn does not advance and nothing hidden is turned
        over, so scoring the copy from its face-up cards gives nothing away.
        With neither argument the copy is the table as it is (a discard).
        """
        sim = copy(self)
        sim.players = [list(layout) for layout in self.players]
        sim.draw_pile, sim.discard_pile = list(self.draw_pile), list(self.discard_pile)
        sim.angels_earned = [set(ranks) for ranks in self.angels_earned]
        sim.activated_rules = [set(keys) for keys in self.activated_rules]
        sim.activated_subrules = [set(keys) for keys in self.activated_subrules]
        if refs is not None:
            first, second = refs
            if self.phase not in ("bonus", "guess_trade") or first == second:
                raise ValueError("Select two different table cards.")
            a, b = sim.table_slot(first), sim.table_slot(second)
            sim._put_slot(first, b)
            sim._put_slot(second, a)
        elif index is not None:
            if index not in self.targets():
                raise ValueError("Select an eligible card from your own layout.")
            incoming = self.held_card if self.held_card else self.discard_pile[-1]
            sim.players[self.current][index] = Slot(incoming, True)
        sim._settle(refs or ())
        return sim

    def discard(self):
        if self.phase not in ("drawn", "drawn_revealed"):
            raise ValueError("Draw a card before discarding it.")
        card = self.held_card
        self._to_discard(card)
        self.held_card = None
        who = f"Player {self.current + 1}"
        self.last_move = f"{who} discarded {card.label}{card.suit}."
        self._finish_turn()

    def end_turn(self):
        if self.phase != "revealed":
            raise ValueError("You may end without another action only after flipping your own card.")
        card = self.players[self.current][self.flipped].card
        who = f"Player {self.current + 1}"
        self.last_move = f"{who} revealed {card.label}{card.suit} and ended the turn."
        self._finish_turn()

    def _new_bonuses(self, player):
        count = 0
        for column in range(3):
            first, second = self.players[player][column], self.players[player][column + 3]
            enabled = first.card.rank in royal_ranks(self.rules)
            if first.visible and second.visible and enabled and first.card.rank == second.card.rank:
                pair = frozenset((first.card, second.card))
                if not pair & self.used_bonus_cards:
                    self.used_pairs.add(pair)
                    self.used_bonus_cards.update(pair)
                    self.activated_rules[player].add("royal_pairs")
                    self.activated_subrules[player].add("royal_pairs:" + ("queens" if first.card.rank == 12 else "jacks"))
                    count += 1
        return count

    def _collect_bonuses(self):
        self.bonus_remaining += self._new_bonuses(self.current)

    def _finish_turn(self):
        self._settle()
        if self._offer_four(self.phase, finish=True):
            return
        if self._offer_abilities(self.phase, finish=True):
            return
        self.flipped = None
        self._collect_bonuses()
        if self.bonus_remaining:
            self.phase = "bonus"
            self.message = ("Bonus swap! Select any TWO table cards, then Swap." if self.current == 0
                            else "Opponent earned a bonus swap and is thinking...")
        else:
            self._complete_turn()

    def table_refs(self):
        refs = [(player, index) for player in range(self.player_count) for index in range(6)]
        if self.draw_pile:
            refs.append(("draw", None))
        if self.discard_pile:
            refs.append(("discard", None))
        return refs

    def _locked(self):
        if not hasattr(self, "locked"):
            self.locked = set()  # (a game saved before Interlocking 10s)
        return self.locked

    def movable(self, ref):
        """Whether a table card can be moved (swapped, traded, burned): not one locked in
        place, nor a burned card's empty place."""
        owner, index = ref
        if ref in self._locked():
            return False
        if owner == "draw":
            return bool(self.draw_pile)
        if owner == "discard":
            return bool(self.discard_pile)
        card = self.players[owner][index].card
        return card is None or not card.burned

    def movable_refs(self):
        """The table cards a bonus swap can pick: every one there is but the locked and the burned."""
        return [ref for ref in self.table_refs() if self.movable(ref)]

    def table_slot(self, ref):
        if ref not in self.table_refs():
            raise ValueError("Choose an existing table card.")
        owner, index = ref
        if owner == "draw":
            return Slot(self.draw_pile[-1], False)
        if owner == "discard":
            return Slot(self.discard_pile[-1], True)
        slot = self.players[owner][index]
        return Slot(slot.card, slot.visible)

    def _put_slot(self, ref, slot):
        owner, index = ref
        if owner == "draw":
            self.draw_pile[-1] = slot.card
        elif owner == "discard":
            self.discard_pile[-1] = slot.card
            self.discard_owner = self.current
        else:
            self.players[owner][index] = Slot(slot.card, slot.visible)

    def bonus_swap(self, first, second):
        if self.phase != "bonus" or first == second:
            raise ValueError("Select two different table cards for the bonus swap.")
        if not (self.movable(first) and self.movable(second)):
            raise ValueError("A locked card, or an empty place, can't be swapped.")
        a, b = self.table_slot(first), self.table_slot(second)
        self._put_slot(first, b)
        self._put_slot(second, a)
        self.bonus_remaining -= 1
        self.last_move = f"Player {self.current + 1} used a bonus swap."
        # Visibility follows cards into layouts. Piles use their own orientation.
        self._settle((first, second))
        if self.scoring_reveal:
            self._resolve_scoring_reveal()
            return
        if self._offer_four("bonus", finish=True):
            return
        if self._offer_abilities("bonus", finish=True):
            return
        self._collect_bonuses()
        if self.bonus_remaining:
            self.message = (f"{self.bonus_remaining} bonus swap(s) left. Select two cards and Swap."
                            if self.current == 0 else "Opponent is taking another bonus swap...")
        else:
            self._complete_turn()

    def _complete_turn(self):
        self.turns += 1
        if getattr(self, "puzzle", False) and self.current == 1:
            self.bot_moves = getattr(self, "bot_moves", 0) + 1
        # (the player's turn that leaves all six of their cards face up, by a flip or a swap)
        out = getattr(self, "puzzle", False) and self.current == 0 and self.visible_count(0) == 6
        if getattr(self, "puzzle", False) and (getattr(self, "one_move", False) or out or not self.draw_pile or self.puzzle_moves_left == 0):
            # Golfbot's last move made, the player's last card turned up, or the deck spent:
            # the puzzle ends here, every card turned up and scored. (A rule puzzle about the
            # Poisoned Card: a move that turns your last card up is going out, and is poisoned:
            # see rule_puzzles.Solver.ev)
            poisoned = out and getattr(self, "one_move", False) and self.rules.poisoned_card
            self.finisher = 0 if poisoned else None
            if poisoned:
                self.activated_rules[0].add("poisoned_card")
            self.scoring_reveal = True
            self._resolve_scoring_reveal()
            return
        if self.finisher is not None and self.final_turn_queue is not None:
            if self.final_turn_queue:
                self.current = self.final_turn_queue.pop(0)
                self.is_final_turn = True
                self.phase = "choose"
                self.message = "Final turn: Flip, Draw, or Swap."
                return
            self.scoring_reveal = True
            self._resolve_scoring_reveal()
            return
        if self.is_final_turn:
            self.scoring_reveal = True
            self._resolve_scoring_reveal()
            return
        self.current = self.final_player if self.final_player is not None else self.next_player(self.current)
        self.is_final_turn = self.current == self.final_player
        self.phase = "choose"
        self.message = "Your turn: Flip your card, Draw, or Swap with the discard." if self.current == 0 else "Opponent is thinking..."
        if self.current == self.final_player:
            self.message = "Your FINAL turn: Flip, Draw, or Swap." if self.current == 0 else "Opponent's final turn..."

    @property
    def puzzle_moves_left(self):
        """A puzzle's moves Golfbot has still to make (None outside a puzzle)."""
        if not getattr(self, "puzzle", False) or getattr(self, "one_move", False):
            return None
        return max((getattr(self, "puzzle_moves", None) or PUZZLE_MOVES) - getattr(self, "bot_moves", 0), 0)

    def _resolve_scoring_reveal(self):
        # Reserve both players' earned swaps before either can break a pair.
        # Only Q-Q/J-J activate here; scoring reveals do not earn Angel numbers or Poison
        # (but a row a final bonus swap then puts a card in does earn its number: see _settle).
        # (A puzzle is the exception: its hand ends on the clock, not by someone going
        # out, so the rows its last reveal completes earn their Angel numbers too.)
        for layout in self.players:
            for slot in layout:
                slot.visible = True
        if getattr(self, "puzzle", False):
            self._update_combos()
        self._record_scoring_effects()
        # (a rule puzzle is one move of yours: PuzzleBot takes no swap of its own)
        for player in ([0] if getattr(self, "one_move", False) else self.players_from(self.current)):
            self.final_bonus_queue.extend([player] * self._new_bonuses(player))
        if self.final_bonus_queue:
            self.current = self.final_bonus_queue.pop(0)
            self.bonus_remaining = 1
            self.phase = "bonus"
            self.message = "Final reveal bonus: select any two table cards and Swap."
            return
        self.phase = "over"
        scores = [self.score(p) for p in range(self.player_count)]
        winners = [p for p, score in enumerate(scores) if score == min(scores)]
        self.message = f"Player {winners[0] + 1} wins." if len(winners) == 1 else "It's a draw!"

    def _visible_column(self, player, index, replacement=None):
        slot = self.players[player][index]
        partner = self.players[player][(index + 3) % 6]
        card = replacement if replacement is not None else slot.card
        if partner.visible and partner.card.rank == card.rank:
            return 0
        if partner.visible and self.rules.king_queen and {card.rank, partner.card.rank} == {12, 13}:
            return 5 if card.red == partner.card.red else 15
        return card.base_points + (partner.card.base_points if partner.visible else 0)

    def opponent_turn(self):
        """Basic baseline for rules stress tests; live solo games use bot.py search."""
        initial_turns = self.turns
        for _ in range(100):
            if self.decision_player != 1 or self.phase == "over":
                return
            self._opponent_step()
            if self.turns != initial_turns:
                return

    def _opponent_step(self):
        if self.phase in ABILITY_PHASES:
            # (any of them, whoever's: a pick at random, of what it can pick)
            own, other = self.ability_refs()
            self.use_ability(self.rng.choice(own), self.rng.choice(other) if other else None)
            return
        if self.phase == "guess":
            # A rank guess uses no knowledge of the selected hidden card.
            self.submit_guess(self.rng.randrange(1, 14))
            return
        if self.phase == "guess_trade":
            own, other = self.guess_trade_targets()
            self.guess_trade(self.rng.choice(own), self.rng.choice(other))
            return
        if self.phase == "arrange":
            pending = self.arrange_pending
            player, rank = pending["player"], pending["rank"]
            original = self.players[player]
            best, value = None, self.score(player, True)
            for columns in combinations(range(3), 2):
                plan = self.arrangement_plan(player, rank, columns)
                if plan:
                    self.players[player] = plan
                    candidate = self.score(player, True)
                    self.players[player] = original
                    if candidate < value:
                        best, value = columns, candidate
            self.arrange_four(best)
            return
        if self.current != 1:
            return
        if self.phase == "bonus":
            public = [ref for ref in self.movable_refs() if self.table_slot(ref).visible]
            best_pair, best_value = None, float("inf")
            for first, second in combinations(public, 2):
                a, b = self.table_slot(first), self.table_slot(second)
                self._put_slot(first, b)
                self._put_slot(second, a)
                value = self.score(1, True) - self.score(0, True)
                self._put_slot(first, a)
                self._put_slot(second, b)
                if value < best_value:
                    best_pair, best_value = (first, second), value
            self.bonus_swap(*best_pair)
            return
        if self.phase == "choose":
            hidden = [i for i, slot in enumerate(self.players[1]) if not slot.visible]
            if hidden:
                self.reveal(self.rng.choice(hidden))
            else:
                self.draw()
            return
        if self.phase == "revealed":
            targets = self.targets()
            if targets:
                index = targets[0]
                if self._visible_column(1, index, self.discard_pile[-1]) < self._visible_column(1, index):
                    self.swap(index)
                    return
                if self._visible_column(1, index) > 4:
                    self.draw()
                    return
            self.end_turn()
        elif self.phase == "drawn_revealed":
            targets = self.targets()
            if targets and self._visible_column(1, targets[0], self.held_card) < self._visible_column(1, targets[0]):
                self.swap(targets[0])
            else:
                self.discard()
        elif self.phase == "drawn":
            hidden = [i for i, slot in enumerate(self.players[1]) if not slot.visible]
            if hidden:
                self.reveal(self.rng.choice(hidden))
                return
            targets = self.targets()
            if targets:
                best = max(targets, key=lambda i: self._visible_column(1, i) - self._visible_column(1, i, self.held_card))
                if self._visible_column(1, best, self.held_card) < self._visible_column(1, best):
                    self.swap(best)
                    return
            self.discard()


def run():
    import uvicorn
    uvicorn.run("server:app", host="0.0.0.0", port=8000, workers=1)


if __name__ == "__main__":
    run()
