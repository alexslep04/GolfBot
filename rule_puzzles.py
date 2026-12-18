"""Rule puzzles: one move, one rule, and the lowest margin against PuzzleBot you can get from it.

A rule puzzle is a table dealt for the purpose (see make_deal): your six cards with
some of them face up (two at least), a discard, and PuzzleBot's hand face up beside
them. One rule is in play, and the cards are set out so that it matters. You make ONE
move (any a turn allows: swap with the discard, flip a card first, go fish), PuzzleBot
makes none, and then every card is turned up and scored. The aim is the lowest margin:
your score less PuzzleBot's, so lower is better, as a score in Golf is (-5: ahead by 5).
So PuzzleBot's hand counts: a move that costs it points (a row of 6s, a red suited row,
a card of yours swapped for one of its own) is worth as much as one that saves you the same.

A move's worth here is that margin, YOUR POINTS OVER PUZZLEBOT'S, and players are told
it as it is (see step and grade).

Since a move may turn up or draw a card nobody has seen, a move is judged on the margin
it gives ON AVERAGE, over every card that could have come (see Solver): a lucky draw
does not make a poor move a good one, nor an unlucky one spoil the best. A puzzle is
got right (correct) by making the best play, every decision of the turn. A player has
two scores: how often they made the best move, and how often a move among the best three.

Each puzzle made is checked (see generate): it has one best first move, clear of the
next, and its rule is what makes that move the best (or worth what it is). A deal whose
cards set up some OTHER rule's move, one that is not in play (see lookalike), is mostly
thrown back: it reads as a puzzle about the wrong rule.
"""
import random
import time
from collections import Counter
from itertools import combinations, permutations
from math import perm

# the rules a puzzle may be about (the others need an opponent who moves).
# The Poisoned Card's puzzles leave one card of yours face down: a move that turns it up
# goes out, for a point more (see Solver.ev), and the question is whether to. Some of
# PuzzleBot's cards are face down there too, as they would be mid-game (see make_deal):
# what they may be is averaged over.
# Burn a card's: a move that brings the score showing to BURN_AT earns a burn, of any card on
# the table (see Solver.ev), and the question is whether to get there, and what to burn:
# PuzzleBot's hand is often dealt a pair of high cards, or a -2, worth burning (see _plant_opp).
# J-J / Q-Q's ("royal_pairs"): every card face up, a Jack or Queen of yours to pair, and the
# bonus swap a pair earns may be spent on PuzzleBot's hand (see RoyalSolver).
RULES = ("angel_numbers", "king_queen", "holdem", "v10", "tricky_straights",
         "ripped_five", "roman_fives", "suited_rows", "all_in_color", "poisoned_card",
         "colorblind", "v3", "royal_rows", "burn_card", "royal_pairs")
# The rules a player's puzzles are about: the House rules among them always, and those of the
# rest (the add-ons) the player has chosen in the puzzle's rules tag (see pool).
from match_settings import HOUSE_KEYS  # noqa: E402
HOUSE = tuple(rule for rule in RULES if rule in HOUSE_KEYS)
ADDONS = tuple(rule for rule in RULES if rule not in HOUSE_KEYS)


def pool(addons=()):
    """The rules a player's puzzles may be about: every House rule, and the add-ons chosen."""
    return HOUSE + tuple(rule for rule in ADDONS if rule in set(addons or ()))


POISON = 1  # (scoring.POISON_POINTS: what going out costs with the Poisoned Card in play)
COLORBLIND = 4  # (scoring.COLORBLIND_POINTS: all four suits in a hand take this off)
ROYAL_ROW = 2  # (scoring.ROYAL_ROW_POINTS: each card of a K-Q-J row moves this many)
BURN_AT = 30  # (game.BURN_AT: the score showing that earns the burn)
BURNED = (0, "-")  # a burned card's empty place: worth nothing, in no pattern
POISON_CLOSE = 2.5  # a Poisoned Card puzzle that goes out: how near the best move that does not must come
BP = (0, 1, -2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 10, 0)  # base Golf points by rank
ROWS = ((0, 1, 2), (3, 4, 5))
VS = ((0, 4, 2), (3, 1, 5))
DECK = tuple((rank, suit) for suit in "SHDC" for rank in range(1, 14))
POSITIONS = ("top left", "top middle", "top right", "bottom left", "bottom middle", "bottom right")
SUIT_SIGNS = {"S": "♠", "H": "♥", "D": "♦", "C": "♣"}
SAMPLES = 320  # the hidden cards a move is averaged over, when they cannot all be counted
SPARES = 3
TOLERANCE = 0.02  # moves this close (in points on average) are as good as each other
TOP = 3  # the best moves a result lists
MIN_GAP = 0.4  # how far the best first move must stand clear of the next
MIN_RULE = 1.0  # how much the rule must be worth to the best move, in points on average
LOOKALIKE = 3.0  # how many points a rule not in play would seem to offer for the deal to read as its setup
LOOKALIKES_KEPT = 0.15  # the share of such deals that are let through all the same
LOOKALIKE_WORLDS = 24  # the ways the face-down cards may fall that a setup must hold in to be a sure one
WEEK = 7 * 24 * 3600


def red(card):
    return card[1] in "HD"


def card_name(card):
    return {1: "A", 11: "J", 12: "Q", 13: "K"}.get(card[0], str(card[0])) + SUIT_SIGNS[card[1]]


def _direction(ranks):
    for ace in (1, 14):
        a, b, c = (ace if rank == 1 else rank for rank in ranks)
        if b - a == 1 and c - b == 1:
            return 1
        if b - a == -1 and c - b == -1:
            return -1
    return 0


def _poker(cards):
    """Whether five of the six make a flush, a straight, a full house or four of a kind."""
    suits = [card[1] for card in cards]
    if max(suits.count(suit) for suit in "SHDC") >= 5:
        return True
    ranks = [card[0] for card in cards]
    counts = sorted(Counter(ranks).values(), reverse=True)
    if counts[0] >= 4 or (counts[0] == 3 and counts[1] >= 2):
        return True
    have = set(ranks)
    return {1, 10, 11, 12, 13} <= have or any(all(rank in have for rank in range(low, low + 5)) for low in range(1, 10))


def attack(cards, rule=None, earned=()):
    """What a hand does to the other's score with one rule in play: (points added to it,
    what it is then multiplied by). `earned` as for hand_score."""
    added, times = 0, 1
    if rule == "tricky_straights":
        for row in ROWS:
            if _direction([cards[i][0] for i in row]) == 1:
                added += BP[cards[row[2]][0]]
    elif rule == "suited_rows":
        for a, b, c in ROWS:
            suit = cards[a][1]
            if suit in "HD" and cards[b][1] == suit and cards[c][1] == suit:
                added += BP[cards[b][0]]
    elif rule == "all_in_color":
        if all(card[1] in "HD" for card in cards):
            times = 2
    elif rule == "angel_numbers":
        for rank in (6, 8):
            if rank in earned or any(all(cards[i][0] == rank for i in row) for row in ROWS):
                times *= rank
    elif rule == "royal_rows":
        for row in ROWS:
            if sorted(cards[i][0] for i in row) == [11, 12, 13]:
                added += ROYAL_ROW * sum(red(cards[i]) for i in row)
    return added, times


ATTACKS = ("tricky_straights", "suited_rows", "all_in_color", "angel_numbers", "royal_rows")  # the rules attack answers to
NO_HIT = (0, 1)


def margin(own, opp, rule=None, earned=()):
    """Your points over PuzzleBot's once every card is counted (lower is better): each
    hand's score with what the other does to it."""
    return (hand_score(own, rule, earned, attack(opp, rule) if rule in ATTACKS else NO_HIT)
            - hand_score(opp, rule, (), attack(own, rule, earned) if rule in ATTACKS else NO_HIT))


def hand_score(cards, rule=None, earned=(), hit=NO_HIT):
    """A hand's final score with one rule in play (or none), every card counted: what
    GolfGame.score gives it. `earned` is the Angel numbers it earned along the way (they
    stay, should the row break); `hit` is what the other hand does to it (see attack)."""
    total = 0
    if rule in ("ripped_five", "v3"):
        # (a burned card's empty place pairs with nothing)
        canceled = {i for column in (0, 1, 2) if cards[column][0] == cards[column + 3][0] and cards[column][0]
                    for i in (column, column + 3)}
        if rule == "v3":
            # (a V of three of one rank: each worth 0, a card in a column pair too)
            canceled.update(i for v in VS if len({cards[i][0] for i in v}) == 1 and cards[v[0]][0] for i in v)
        diamond = next((i for i in range(6) if cards[i] == (5, "D")), None) if rule == "ripped_five" else None
        if diamond is not None:
            other = next((i for i in range(6) if i not in canceled and i // 3 != diamond // 3 and cards[i][0] == 5), None)
            if other is not None:
                canceled.update((diamond, other))
        total = sum(BP[cards[i][0]] for i in range(6) if i not in canceled)
    else:
        royal = rule == "king_queen"
        for column in (0, 1, 2):
            first, second = cards[column], cards[column + 3]
            if first[0] == second[0] and first[0]:
                continue
            if royal and first[0] + second[0] == 25:  # (a King and a Queen)
                total += 5 if (first[1] in "HD") == (second[1] in "HD") else 15
            else:
                total += BP[first[0]] + BP[second[0]]
    divisor = 1
    if rule == "holdem":
        if _poker(cards):
            total -= 5
    elif rule == "tricky_straights":
        for row in ROWS:
            if _direction([cards[i][0] for i in row]) == -1:
                total -= BP[cards[row[2]][0]]
    elif rule == "suited_rows":
        for a, b, c in ROWS:
            suit = cards[a][1]
            if suit in "SC" and cards[b][1] == suit and cards[c][1] == suit:
                total -= BP[cards[b][0]]
    elif rule == "roman_fives":
        # (V2 stacks: each V that adds up to 10 halves the score)
        divisor = 2 ** sum(BP[cards[a][0]] + BP[cards[b][0]] + BP[cards[c][0]] == 10 for a, b, c in VS)
    elif rule == "v10":
        if any({cards[a][0], cards[b][0], cards[c][0]} == {10, 11, 12} for a, b, c in VS):
            divisor = 5
    elif rule == "all_in_color":
        if all(card[1] in "SC" for card in cards):
            divisor = 2
    elif rule == "angel_numbers":
        for rank in (7, 9):
            if rank in earned or any(all(cards[i][0] == rank for i in row) for row in ROWS):
                divisor *= rank
    elif rule == "colorblind":
        if {card[1] for card in cards if card[0]} >= set("SHDC"):
            total -= COLORBLIND
    elif rule == "royal_rows":
        for row in ROWS:
            if sorted(cards[i][0] for i in row) == [11, 12, 13]:
                total -= ROYAL_ROW * sum(not red(cards[i]) for i in row)
    total = (total + hit[0]) * hit[1]
    return (total + divisor - 1) // divisor


def spot(owner, index, card=None):
    """A card on the table, as a move's words name it: whose hand, where in it, and what it is if it shows."""
    return {"owner": owner, "slot": index, "card": card_name(card) if card else None}


def parts(action, node, discard=None, held=None, hidden=(), hands=None, flipped=None, plan=None):
    """A move in pieces: words, the cards it names ({"card": "7♣"}, for a result to draw
    each with its suit's symbol) and, as spot() gives them, the cards on the table it means
    (drawn as a little hand with that card marked). `hands` is each hand's cards as they
    lie (a face-down card is not named), `flipped` the slot turned up this move.

    A turn that turns a face-down card up is told whole, the flip and what is done after
    it ("Flip ... then swap with discard", "Flip ... and don't swap"). So is a card put
    straight on a face-down one, which comes to flipping it and then swapping. `plan` is
    what a flip is best followed by, whatever card it shows ("swap", "keep" or "draw"; None
    if that depends on the card: "Flip ..., then decide"); for a card put on a face-down one,
    "blind" says the two are not the same here (a flip would earn something first)."""
    def at(owner, index):
        down = owner == 0 and index in hidden and index != flipped
        return spot(owner, index, None if down or not hands else hands[owner][index])
    named = lambda words, card: [f"{words} (", {"card": card_name(card)}, ")"]
    # (told short: no "your" or "the"; the little hand's color says whose a card is)
    kind = action[0]
    if kind == "burn":
        owner, index = action[1]
        return (["Burn discard"] if owner == "discard" else ["Burn ", at(0, index)] if owner == 0
                else ["Burn PuzzleBot's ", at(1, index)])
    if kind == "bonus":
        told = ["Bonus swap: "]
        for n, (owner, index) in enumerate(action[1]):
            told += [" with "] if n else []
            told += (["discard"] if owner == "discard" else ["top of go-fish pile"] if owner == "draw"
                     else [at(owner, index)] if owner == 0 else ["PuzzleBot's ", at(owner, index)])
        return told
    if kind == "pass":
        return ["Bonus swap: nothing that changes either hand"]
    if node in ("choose", "drawn"):
        pile, card = ("discard", discard) if node == "choose" else ("draw", held)
        if kind in ("swap", "flip"):
            index = action[1]
            down = index in hidden and index != flipped
            flip = ["Flip ", at(0, index)]
            if kind == "swap" and not down:
                return [*named(f"Swap {pile}", card), " with ", at(0, index)]
            if kind == "swap" and plan == "blind":
                return [*named(f"Swap {pile}", card), " with face-down ", at(0, index)]
            if kind == "swap" or plan == "swap":
                return [*flip, *named(f" then swap with {pile}", card)]
            if plan == "keep":
                return [*flip, " and don't swap"] if node == "choose" else [*flip, *named(" and discard draw", held)]
            return [*flip, " then go fish"] if plan == "draw" else [*flip, ", then decide"]
        return ["Go fish"] if kind == "draw" else named("Discard draw", held)
    # a card was turned up this move: what is done once it shows
    flip = ["Flip ", at(0, flipped)] if flipped is not None else ["Flip a card"]
    if node == "revealed":
        return ([*flip, *named(" then swap with discard", discard)] if kind == "swap"
                else [*flip, " and don't swap"] if kind == "end" else [*flip, " then go fish"])
    return [*flip, *named(" then swap with draw", held)] if kind == "swap" else [*flip, *named(" and discard draw", held)]


def plain(pieces):
    """A move's pieces in words alone ("Swap discard (7♣) with top left card (K♥)")."""
    return "".join(piece if isinstance(piece, str) else piece["card"] if "slot" not in piece
                   else f"{POSITIONS[piece['slot']]} card" + (f" ({piece['card']})" if piece["card"] else "")
                   for piece in pieces)


def describe(action, node, discard=None, held=None, hidden=(), hands=None, flipped=None, plan=None):
    """A move in words, as the result tells it ("Swap discard (7♣) with top left card (K♥)")."""
    return plain(parts(action, node, discard, held, hidden, hands, flipped, plan))


class Solver:
    """What each move is worth, in your points over PuzzleBot's on average, from what the table shows.

    The cards nobody has seen (your face-down cards and the go-fish pile) are equally
    likely to be any of the unseen ones. A move that turns one up is worth the average,
    over each card it could be, of the best that can be done once it shows. Where the
    hidden cards left are too many to count every way they could fall, the same
    `samples` ways are used for every move, so moves are compared like for like."""

    OPP_WAYS = 1500  # the ways PuzzleBot's face-down cards may fall that its score is averaged over, at most

    def __init__(self, hand, up, opp, discard, rule, seed=0, samples=SAMPLES, memo=None, opp_up=None):
        self.rule, self.discard, self.samples = rule, discard, samples
        # PuzzleBot's face-down cards (`opp_up`: those face up; None, all of them), unknown as yours are
        self.opp_hidden = [] if opp_up is None else [i for i in range(6) if i not in set(opp_up)]
        if self.opp_hidden and (rule in ATTACKS or rule == "burn_card"):
            raise ValueError("PuzzleBot's cards may lie face down only where its hand does nothing to yours")
        # PuzzleBot's hand: what it does to your score, and its own score while yours leaves it alone
        self.opp = tuple(None if i in self.opp_hidden else card for i, card in enumerate(opp))
        self.opp_hit = attack(self.opp, rule) if rule in ATTACKS else NO_HIT
        self.hidden = [i for i in range(6) if i not in up]
        # (only what is face up is read: the hidden cards are not the solver's to know)
        self.base = [hand[i] if i in up else None for i in range(6)]
        seen = {card for card in self.base if card} | {card for card in self.opp if card} | {discard}
        self.unseen = [card for card in DECK if card not in seen]
        rng = random.Random(seed)
        self.worlds = [rng.sample(self.unseen, len(self.hidden) + SPARES) for _ in range(samples)]
        self.opp_score = self.opp_expected(random.Random(seed + 1)) if self.opp_hidden else hand_score(self.opp, rule)
        self.memo = dict(memo or {})
        self.poison = rule == "poisoned_card"
        self.burns = rule == "burn_card"

    def opp_expected(self, rng):
        """PuzzleBot's score on average over the cards its face-down ones may be. (Its hand
        does nothing to yours here, so the margin is your score less this: the cards yours
        may turn out to be are not taken from those its may, a difference of a card in forty.)"""
        cards, k = list(self.opp), len(self.opp_hidden)
        ways = perm(len(self.unseen), k)
        fills = (permutations(self.unseen, k) if ways <= self.OPP_WAYS
                 else (rng.sample(self.unseen, k) for _ in range(self.OPP_WAYS)))
        total = count = 0
        for fill in fills:
            for slot, card in zip(self.opp_hidden, fill):
                cards[slot] = card
            total += hand_score(cards, self.rule)
            count += 1
        return total / count

    def worth(self, cards, earned=()):
        """Your points over PuzzleBot's with your hand as `cards`."""
        rule = self.rule
        own = hand_score(cards, rule, earned, self.opp_hit)
        if rule not in ATTACKS:
            return own - self.opp_score
        hit = attack(cards, rule, earned)
        return own - (self.opp_score if hit == NO_HIT else hand_score(self.opp, rule, (), hit))

    def goes_out(self, assign=()):
        """Whether a move leaving the cards in `assign` ((slot, card), ...) turns your last
        face-down card up: going out, which the Poisoned Card makes a point dearer."""
        return bool(self.hidden) and {slot for slot, _ in assign} >= set(self.hidden)

    def showing(self, assign=()):
        """Your score showing once the cards in `assign` are in place (and so face up): every
        face-up card, but for a column of two alike, as GolfGame.score(visible_only) counts it."""
        cards = list(self.base)
        for slot, card in assign:
            cards[slot] = card
        total = 0
        for column in (0, 1, 2):
            top, bottom = cards[column], cards[column + 3]
            if not (top and bottom and top[0] == bottom[0] and top[0]):
                total += (BP[top[0]] if top else 0) + (BP[bottom[0]] if bottom else 0)
        return total

    def burn_options(self, assign=(), earned=(), exclude=None):
        """Burn a card: what each card there is to burn leaves the margin at, on average, with the
        cards in `assign` in place: one of yours (face down, all you know of it is the odds), one
        of PuzzleBot's, or the discard (which changes neither hand)."""
        plain = self.ev(assign, earned, exclude, burn=False)
        found = {("burn", ("discard", None)): plain}
        for slot in range(6):
            burned = tuple(sorted({**dict(assign), slot: BURNED}.items()))
            found[("burn", (0, slot))] = self.ev(burned, earned, exclude, burn=False)
        for slot in range(6):
            opp = list(self.opp)
            opp[slot] = BURNED
            found[("burn", (1, slot))] = plain + self.opp_score - hand_score(opp, self.rule)
        return found

    def ev(self, assign=(), earned=(), exclude=None, burn=True):
        """Your points over PuzzleBot's on average with the cards in `assign` ((slot, card), ...)
        in place, every other face-up card where it is, and the rest unseen (but for `exclude`).
        (A card placed is a card turned up: placing your last face-down one goes out, under the
        Poisoned Card; bringing your score showing to BURN_AT earns a burn, under Burn a card,
        and the best one is made.)"""
        if burn and self.burns and self.showing(assign) >= BURN_AT:
            key = ("burn", assign, earned, exclude)
            if key not in self.memo:
                self.memo[key] = min(self.burn_options(assign, earned, exclude).values())
            return self.memo[key]
        key = (assign, earned, exclude)
        if key in self.memo:
            return self.memo[key]
        cards = list(self.base)
        taken = {exclude} if exclude else set()
        for slot, card in assign:
            cards[slot] = card
            taken.add(card)
        free = [i for i in self.hidden if cards[i] is None]
        worth, total = self.worth, 0
        pool = [card for card in self.unseen if card not in taken]
        ways = perm(len(pool), len(free))
        if ways <= self.samples:
            for fill in permutations(pool, len(free)):
                for i, card in zip(free, fill):
                    cards[i] = card
                total += worth(cards, earned)
            value = total / ways
        else:
            first_spare = len(self.hidden)
            slots = [(n, i) for n, i in enumerate(self.hidden) if cards[i] is None]
            for world in self.worlds:
                spare = first_spare
                for n, i in slots:
                    card = world[n]
                    if card in taken:  # (seen now: the next unseen card stands in for it)
                        while world[spare] in taken:
                            spare += 1
                        card = world[spare]
                        spare += 1
                    cards[i] = card
                total += worth(cards, earned)
            value = total / len(self.worlds)
        if self.poison and self.goes_out(assign):
            value += POISON
        self.memo[key] = value
        return value

    def place(self, slot, card, earned=()):
        return self.ev(((slot, card),), earned)

    def flip_earned(self, slot, card):
        """The Angel number a flipped card earns by completing its row (kept if the card is then swapped away):
        a 7 or 9 for your own score, a 6 or 8 against PuzzleBot's."""
        if self.rule != "angel_numbers" or card[0] not in (6, 7, 8, 9):
            return ()
        row = ROWS[slot // 3]
        return (card[0],) if all(i == slot or (self.base[i] and self.base[i][0] == card[0]) for i in row) else ()

    def after_flip(self, slot, card, pick=min, held=None):
        """The moves once `slot` shows `card` (holding `held`, if you went fish first)."""
        earned, keep = self.flip_earned(slot, card), self.place(slot, card)
        if held is not None:
            return {("swap", slot): self.place(slot, held, earned), ("discard",): keep}
        others = [draw for draw in self.unseen if draw != card]
        return {("swap", slot): self.place(slot, self.discard, earned), ("end",): keep,
                ("draw",): sum(pick(self.place(slot, draw, earned), keep) for draw in others) / len(others)}

    def after_draw(self, held, pick=min):
        """The moves holding `held`, drawn before anything else."""
        options = {("discard",): self.ev((), (), held)}
        for slot in range(6):
            options[("swap", slot)] = self.place(slot, held)
        others = [card for card in self.unseen if card != held]
        for slot in self.hidden:
            options[("flip", slot)] = sum(pick(self.after_flip(slot, card, pick, held).values()) for card in others) / len(others)
        return options

    def root(self, pick=min):
        options = {("swap", slot): self.place(slot, self.discard) for slot in range(6)}
        for slot in self.hidden:
            options[("flip", slot)] = sum(pick(self.after_flip(slot, card, pick).values()) for card in self.unseen) / len(self.unseen)
        options[("draw",)] = sum(pick(self.after_draw(card, pick).values()) for card in self.unseen) / len(self.unseen)
        return options

    def options(self, game):
        """The moves at the table as it stands, and what each is worth: (node, {move: value})."""
        phase = game.phase
        held = (game.held_card.rank, game.held_card.suit) if game.held_card else None
        if phase == "choose":
            return phase, getattr(self, "known_root", None) or self.root()
        if phase == "drawn":
            return phase, self.after_draw(held)
        if phase == "burn":
            # (the move made: the cards it changed, now face up, and what was thrown away)
            assign = tuple((slot, (game.players[0][slot].card.rank, game.players[0][slot].card.suit)) for slot in range(6)
                           if (slot in self.hidden and game.players[0][slot].visible)
                           or (slot not in self.hidden and self.base[slot] != (game.players[0][slot].card.rank, game.players[0][slot].card.suit)))
            top = game.discard_pile[-1] if game.discard_pile else None
            thrown = (top.rank, top.suit) if top and (top.rank, top.suit) != self.discard and not assign else None
            return phase, self.burn_options(assign, (), thrown)
        card = game.players[0][game.flipped].card
        return phase, self.after_flip(game.flipped, (card.rank, card.suit), min, held)


class RoyalSolver:
    """The Jack-Jack and Queen-Queen puzzles: every card of yours is face up, so only the
    go-fish pile is unseen. A pair made in a column earns a swap of any two table cards
    (and a pair that swap makes, another); each is worth the best table it can lead to:
    your hand's points over PuzzleBot's, since a swap may give it a card of yours."""

    def __init__(self, hand, up, opp, discard, rule="royal_pairs", seed=0, samples=SAMPLES, memo=None):
        self.rule, self.discard, self.hidden = rule, discard, []
        self.hand, self.opp = tuple(hand), tuple(opp)
        self.unseen = [card for card in DECK if card not in set(hand) | set(opp) | {discard}]
        self.memo = dict(memo or {})

    @staticmethod
    def new_pairs(own, used):
        """The unused Jack-Jack and Queen-Queen columns in a hand: (how many, the cards used once they are counted)."""
        count = 0
        for column in (0, 1, 2):
            first, second = own[column], own[column + 3]
            if first[0] == second[0] and first[0] in (11, 12) and first not in used and second not in used:
                used = used | {first, second}
                count += 1
        return count, used

    def swaps(self, own, opp, top, pool):
        """Every bonus swap that changes a hand, yours or PuzzleBot's, as (the two table cards,
        the outcomes it may have): an outcome is (chance, your hand, PuzzleBot's, the discard,
        the unseen cards)."""
        found = []
        for a, b in combinations(range(6), 2):
            hand = list(own)
            hand[a], hand[b] = hand[b], hand[a]
            found.append((((0, a), (0, b)), [(1, tuple(hand), opp, top, pool)]))
            # (two of PuzzleBot's own: a pair of its broken up, say)
            other = list(opp)
            other[a], other[b] = other[b], other[a]
            found.append((((1, a), (1, b)), [(1, own, tuple(other), top, pool)]))
        for a in range(6):
            for b in range(6):
                hand, other = list(own), list(opp)
                hand[a], other[b] = other[b], hand[a]
                found.append((((0, a), (1, b)), [(1, tuple(hand), tuple(other), top, pool)]))
            hand = list(own)
            hand[a] = top
            found.append((((0, a), ("discard", None)), [(1, tuple(hand), opp, own[a], pool)]))
            if pool:
                outcomes = []
                for card in pool:
                    hand = list(own)
                    hand[a] = card
                    outcomes.append((1 / len(pool), tuple(hand), opp, top, tuple(other for other in pool if other != card)))
                found.append((((0, a), ("draw", None)), outcomes))
            # (a card of PuzzleBot's for the discard, or for whatever the go-fish pile gives it)
            other = list(opp)
            other[a] = top
            found.append((((1, a), ("discard", None)), [(1, own, tuple(other), opp[a], pool)]))
            if pool:
                outcomes = []
                for card in pool:
                    other = list(opp)
                    other[a] = card
                    outcomes.append((1 / len(pool), own, tuple(other), top, tuple(left for left in pool if left != card)))
                found.append((((1, a), ("draw", None)), outcomes))
        return found

    def value(self, own, opp, top, pool, used, remaining, pick=min, depth=0):
        """The hand's worth with `remaining` bonus swaps still to take (after any just earned)."""
        earned, used = self.new_pairs(own, used)
        remaining += earned
        if remaining <= 0 or depth >= 3:
            return hand_score(own) - hand_score(opp)
        return pick(self.bonus_options(own, opp, top, pool, used, remaining, pick, depth).values())

    def bonus_options(self, own, opp, top, pool, used, remaining, pick=min, depth=0):
        key = (own, opp, top, pool, frozenset(used), remaining, pick is min)
        if key not in self.memo:
            # (a swap that leaves both hands as they are: the discard with the go-fish pile)
            options = {("pass",): self.value(own, opp, top, pool, used, remaining - 1, pick, depth + 1)}
            for refs, outcomes in self.swaps(own, opp, top, pool):
                options[("bonus", refs)] = sum(chance * self.value(hand, other, discard, left, used, remaining - 1, pick, depth + 1)
                                               for chance, hand, other, discard, left in outcomes)
            self.memo[key] = options
        return self.memo[key]

    def settled(self, own, top, pool, pick=min):
        """A hand's worth once the turn's own move is made (any pair it made earns its swap)."""
        return self.value(own, self.opp, top, pool, frozenset(), 0, pick)

    def after_draw(self, held, pick=min):
        pool = tuple(card for card in self.unseen if card != held)
        options = {("discard",): self.settled(self.hand, held, pool, pick)}
        for slot in range(6):
            hand = list(self.hand)
            hand[slot] = held
            options[("swap", slot)] = self.settled(tuple(hand), self.hand[slot], pool, pick)
        return options

    def root(self, pick=min):
        pool, options = tuple(self.unseen), {}
        for slot in range(6):
            hand = list(self.hand)
            hand[slot] = self.discard
            options[("swap", slot)] = self.settled(tuple(hand), self.hand[slot], pool, pick)
        options[("draw",)] = sum(pick(self.after_draw(card, pick).values()) for card in self.unseen) / len(self.unseen)
        return options

    def options(self, game):
        phase = game.phase
        if phase == "choose":
            return phase, getattr(self, "known_root", None) or self.root()
        if phase == "drawn":
            return phase, self.after_draw((game.held_card.rank, game.held_card.suit))
        # a bonus swap: the table as it stands (every card of both hands is face up)
        own = tuple((slot.card.rank, slot.card.suit) for slot in game.players[0])
        opp = tuple((slot.card.rank, slot.card.suit) for slot in game.players[1])
        top = (game.discard_pile[-1].rank, game.discard_pile[-1].suit)
        pool = tuple(card for card in self.unseen if card not in set(own) | set(opp) | {top})
        used = frozenset((card.rank, card.suit) for card in game.used_bonus_cards)
        return phase, self.bonus_options(own, opp, top, pool, used, game.bonus_remaining)


def solver_for(spec, memo=None):
    kind = RoyalSolver if spec["rule"] == "royal_pairs" else Solver
    more = {"opp_up": spec["opp_up"]} if kind is Solver and spec.get("opp_up") is not None else {}
    solver = kind(spec["hand"], set(spec["up"]), spec["opp"], spec["discard"], spec["rule"], spec["seed"],
                  spec.get("samples", SAMPLES), memo if memo is not None else spec.get("memo"), **more)
    solver.known_root = spec.get("root")  # (worked out when the puzzle was made)
    return solver


def step(solver, game, action, index=None, refs=None):
    """A move about to be made at a puzzle's table, marked: what it is worth against the
    best there is at that point, or None if it is not one to mark. As players are told it:
    "value" and "best_value" are margins against PuzzleBot on average (your score less its:
    lower is better), "top" the best three moves there were, best first (each
    {"text", "parts", "value", "yours"}), and "place" where the move made came among all
    "moves" (1 for the best; moves as good as each other share a place). A move's "parts"
    are its words with the cards it means set apart (see parts). Moves that come to the
    same thing, a face-down card flipped and then swapped or swapped unseen, are one (see gather)."""
    node, options = solver.options(game)
    key = action_key(action, index, refs)
    if key not in options:
        if ("pass",) not in options or key[0] != "bonus":
            return None
        key = ("pass",)
    low = min(options.values())
    held = (game.held_card.rank, game.held_card.suit) if game.held_card else None
    top = game.discard_pile[-1]
    # (a face-down card of PuzzleBot's is not named: it is not yours to know)
    hands = [[(slot.card.rank, slot.card.suit) if owner == 0 or slot.visible else None for slot in hand]
             for owner, hand in enumerate(game.players[:2])]
    down = [slot for slot in solver.hidden if slot != game.flipped] if node in ("choose", "drawn") else []
    plans = {move: flip_plan(solver, move, options, held) for move in options if move[0] in ("swap", "flip") and move[1] in down}
    moves = gather(options, down)
    mine = next(n for n, (keys, _) in enumerate(moves) if key in keys)
    # (the Poisoned Card's: a move that turns your last face-down card up says it goes out)
    out = lambda move: (getattr(solver, "poison", False) and node in ("choose", "drawn") and move[0] in ("swap", "flip")
                        and solver.goes_out(((move[1], None),)))
    hidden = [slot for slot in range(6) if not game.players[0][slot].visible] if node == "burn" else solver.hidden
    pieces = lambda n: parts(moves[n][0][0], node, (top.rank, top.suit), held, hidden, hands, game.flipped,
                             plans.get(moves[n][0][0])) + ([" (goes out)"] if out(moves[n][0][0]) else [])
    place = lambda n: 1 + sum(value < moves[n][1] - TOLERANCE for _, value in moves)
    return {"node": node, "action": key[0], "loss": max(0.0, options[key] - low), "chosen": plain(pieces(mine)), "best": plain(pieces(0)),
            "value": told(options[key]), "best_value": told(low), "place": place(mine), "moves": len(moves),
            "parts": pieces(mine),
            "top": [{"text": plain(pieces(n)), "parts": pieces(n), "value": told(moves[n][1]), "place": place(n),
                     "yours": n == mine} for n in range(min(TOP, len(moves)))]}


def gather(options, down=()):
    """A node's moves as they are told, best first: [((move, ...), value), ...]. A flip of a
    face-down card and the pile's card put straight on it are told as one move where they
    come to the same (the flip is best followed by the swap, whatever it shows)."""
    taken, found = set(), []
    for move in sorted(options, key=options.get):  # (the first of equals stays first)
        if move in taken:
            continue
        twin = ({"flip": "swap", "swap": "flip"}[move[0]], move[1]) if move[0] in ("flip", "swap") and move[1] in down else None
        same = twin in options and abs(options[twin] - options[move]) <= TOLERANCE
        # (told as the flip: it is the one whose words say all of the move)
        keys = (move, twin) if same and move[0] == "flip" else (twin, move) if same else (move,)
        taken.update(keys)
        found.append((keys, options[move]))
    return found


def flip_plan(solver, move, options, held=None):
    """How a move on a face-down card is told (see parts). For a flip: what is best done once
    the card shows, if that is the same whatever it is ("swap", "keep" or "draw"), else None.
    For the pile's card put straight on it: "blind" if that is not worth what flipping and
    then swapping is (a flipped card may earn something before it goes), else None."""
    kind, slot = move
    cards = [card for card in solver.unseen if card != held]
    after = [solver.after_flip(slot, card, min, held) for card in cards]
    if kind == "swap":
        flipped = sum(found[("swap", slot)] for found in after) / len(after)
        return "blind" if abs(flipped - options[move]) > TOLERANCE else None
    always = {"swap", "end", "discard", "draw"}
    for found in after:
        low = min(found.values())
        always &= {key[0] for key, value in found.items() if value <= low + TOLERANCE}
    return next((name for kind, name in (("swap", "swap"), ("end", "keep"), ("discard", "keep"), ("draw", "draw")) if kind in always), None)


def told(worth):
    """A move's worth as players are told it: the margin against PuzzleBot (your score less its:
    lower is better), to a tenth."""
    return round(worth, 1) + 0.0  # (never "-0.0")


REF_ORDER = {0: 0, 1: 1, "discard": 2, "draw": 3}


def action_key(action, index=None, refs=None):
    """A table move ("swap", "flip", "draw", "discard", "end_turn", "pick") as the solver names it."""
    if action == "pick" and refs:
        owner, slot = refs[0]
        return ("burn", ("discard", None) if owner == "discard" else (owner, slot))
    if refs is not None:
        # (a hand's card first, yours before PuzzleBot's: as RoyalSolver.swaps names them)
        first, second = sorted((tuple(ref) for ref in refs), key=lambda ref: (REF_ORDER[ref[0]], ref[1] or 0))
        if first[0] not in (0, 1):
            return ("pass",)  # (the two piles: neither hand changes)
        return ("bonus", (first, second))
    if action in ("swap", "flip"):
        return (action, index)
    return {"draw": ("draw",), "discard": ("discard",), "end_turn": ("end",)}[action]


# ---------- dealing a puzzle around its rule ----------
def _take(deck, rng, want=lambda card: True):
    """Take a random card that fits from the cards left (None if there is none)."""
    fits = [card for card in deck if want(card)]
    if not fits:
        return None
    card = rng.choice(fits)
    deck.remove(card)
    return card


def _plant(rule, rng, deck):
    """The cards that set the rule up: ({slot: card} face up in your hand, the discard or None).
    The discard is the card the rule wants most of the time; now and then it is not,
    and the pile (or leaving well alone) is the question. Where a rule has a side that
    costs PuzzleBot points (a row of 6s or 8s, a row running up, a red suited row, a hand
    all red), that side is set up some of the time, in place of the one that saves yours."""
    hand, discard, key = {}, None, rng.random() < 0.65
    against = rng.random() < 0.4
    if rule in ("angel_numbers", "tricky_straights", "suited_rows"):
        row = rng.choice(ROWS)
        there = rng.sample(row, 2)
        if rule == "angel_numbers":
            rank = rng.choice((6, 8) if against else (7, 9))
            wanted = {slot: (lambda card, rank=rank: card[0] == rank) for slot in row}
        elif rule == "tricky_straights":
            high = rng.randint(3, 14)  # (a row running down from it, or up to it: an Ace may be high)
            ranks = [1 if rank == 14 else rank for rank in (high, high - 1, high - 2)][::-1 if against else 1]
            wanted = {slot: (lambda card, rank=rank: card[0] == rank) for slot, rank in zip(row, ranks)}
        else:
            suit = rng.choice("HD" if against else "SC")
            wanted = {slot: (lambda card, suit=suit: card[1] == suit) for slot in row}
        for slot in there:
            hand[slot] = _take(deck, rng, wanted[slot])
        last = next(slot for slot in row if slot not in there)
        discard = _take(deck, rng, wanted[last]) if key else None
    elif rule in ("v10", "roman_fives"):
        v = rng.choice(VS)
        there = rng.sample(v, 2)
        if rule == "v10":
            ranks = rng.sample((10, 11, 12), 3)
            for slot, rank in zip(there, ranks):
                hand[slot] = _take(deck, rng, lambda card, rank=rank: card[0] == rank)
            discard = _take(deck, rng, lambda card: card[0] == ranks[2]) if key else None
        else:
            first = _take(deck, rng)
            second = _take(deck, rng, lambda card: any(BP[first[0]] + BP[card[0]] + BP[rank] == 10 for rank in range(1, 14)))
            hand[there[0]], hand[there[1]] = first, second
            discard = _take(deck, rng, lambda card: BP[first[0]] + BP[second[0]] + BP[card[0]] == 10) if key else None
    elif rule == "king_queen":
        column = rng.randrange(3)
        king, queen = rng.sample((column, column + 3), 2)
        shape = rng.choice(("queen", "king", "mixed"))
        if shape == "mixed":  # a King over a Queen of the other color: 15 points to be rid of
            hand[king] = _take(deck, rng, lambda card: card[0] == 13)
            hand[queen] = _take(deck, rng, lambda card: card[0] == 12 and red(card) != red(hand[king]))
            discard = _take(deck, rng, lambda card: card[0] in (12, 13) and red(card) == red(hand[king])) if key else None
        else:
            there, rank, other = (king, 13, 12) if shape == "queen" else (queen, 12, 13)
            hand[there] = _take(deck, rng, lambda card: card[0] == rank)
            same = rng.random() < 0.7  # (the other color makes it 15: a trap)
            discard = _take(deck, rng, lambda card: card[0] == other and (red(card) == red(hand[there])) == same) if key else None
    elif rule == "holdem":
        shape = rng.choice(("flush", "flush", "straight", "full_house"))
        slots = rng.sample(range(6), 4)
        if shape == "flush":
            suit = rng.choice("SHDC")
            for slot in slots:
                hand[slot] = _take(deck, rng, lambda card: card[1] == suit)
            discard = _take(deck, rng, lambda card: card[1] == suit) if key else None
        elif shape == "straight":
            low = rng.randint(1, 10)
            ranks = rng.sample([1 if rank == 14 else rank for rank in range(low, low + 5)], 5)
            for slot, rank in zip(slots, ranks):
                hand[slot] = _take(deck, rng, lambda card, rank=rank: card[0] == rank)
            discard = _take(deck, rng, lambda card: card[0] == ranks[4]) if key else None
        else:
            three, two = rng.sample(range(1, 14), 2)
            for slot, rank in zip(slots, (three, three, three, two)):
                hand[slot] = _take(deck, rng, lambda card, rank=rank: card[0] == rank)
            discard = _take(deck, rng, lambda card: card[0] == two) if key else None
    elif rule == "ripped_five":
        slot = rng.randrange(6)
        if rng.random() < 0.5:  # the 5 of diamonds is yours: another 5 is wanted across from it
            hand[slot] = _take(deck, rng, lambda card: card == (5, "D"))
            discard = _take(deck, rng, lambda card: card[0] == 5) if key else None
        else:
            hand[slot] = _take(deck, rng, lambda card: card[0] == 5 and card[1] != "D")
            discard = _take(deck, rng, lambda card: card == (5, "D")) if key else None
    elif rule == "all_in_color":
        slots = rng.sample(range(6), rng.choice((4, 5, 5, 6)))
        odd = rng.choice(slots)
        for slot in slots:
            hand[slot] = _take(deck, rng, lambda card, slot=slot: red(card) == ((slot == odd) != against))
        discard = _take(deck, rng, lambda card: red(card) == against) if key else None
    elif rule == "poisoned_card":
        # (one card of yours stays face down, see make_deal: a low discard tempts you to put it
        # there and go out, a high card showing to keep it and stay in)
        discard = _take(deck, rng, lambda card: BP[card[0]] <= 4) if key else None
        if rng.random() < 0.6:
            hand[rng.randrange(6)] = _take(deck, rng, lambda card: BP[card[0]] >= 7)
    elif rule == "colorblind":
        # (three suits showing, the fourth on the discard)
        suits = rng.sample("SHDC", 4)
        for slot, suit in zip(rng.sample(range(6), 3), suits):
            hand[slot] = _take(deck, rng, lambda card, suit=suit: card[1] == suit)
        discard = _take(deck, rng, lambda card: card[1] == suits[3]) if key else None
    elif rule == "v3":
        v, rank = rng.choice(VS), rng.randint(3, 13)
        for slot in rng.sample(v, 2):
            hand[slot] = _take(deck, rng, lambda card: card[0] == rank)
        discard = _take(deck, rng, lambda card: card[0] == rank) if key else None
    elif rule == "royal_rows":
        row, ranks = rng.choice(ROWS), rng.sample((11, 12, 13), 3)
        for slot, rank in zip(rng.sample(row, 2), ranks):
            hand[slot] = _take(deck, rng, lambda card, rank=rank: card[0] == rank)
        discard = _take(deck, rng, lambda card: card[0] == ranks[2]) if key else None
    elif rule == "burn_card":
        # (high cards showing, one in each column so none cancel, and a high discard: near
        # enough BURN_AT that a move may reach it, or be kept from it)
        # (7s to 9s: a ten-pointer of PuzzleBot's, see _plant_opp, may be the better burn)
        for column in rng.sample((0, 1, 2), rng.choice((2, 3, 3))):
            hand[column + 3 * rng.randrange(2)] = _take(deck, rng, lambda card: 7 <= BP[card[0]] <= 9)
        discard = _take(deck, rng, lambda card: BP[card[0]] >= 6) if key else None
    elif rule == "royal_pairs":
        rank, slot = rng.choice((11, 12)), rng.randrange(6)
        hand[slot] = _take(deck, rng, lambda card: card[0] == rank)
        discard = _take(deck, rng, lambda card: card[0] == rank) if key else None
    return hand, discard


def _plant_opp(rule, rng, deck):
    """The cards set out in PuzzleBot's hand for a rule: {slot: card}. Burn a card's: most of
    the time a column of two high cards alike (worth nothing while they pair: burn one and
    PuzzleBot has its points back) or a -2 (burned, worth nothing either), so a burn of
    PuzzleBot's may be worth more than one of yours. J-J / Q-Q's: now and then a pair of its
    for a bonus swap to break up, or a -2 to take from it."""
    odds = {"burn_card": (0.65, 0.85, (9, 10, 10, 11, 11, 12, 12)), "royal_pairs": (0.35, 0.6, (6, 7, 8, 9, 10))}
    if rule not in odds:
        return {}
    paired, low, ranks = odds[rule]
    hand, roll = {}, rng.random()
    if roll < paired:
        column, rank = rng.randrange(3), rng.choice(ranks)
        for slot in (column, column + 3):
            hand[slot] = _take(deck, rng, lambda card: card[0] == rank)
    elif roll < low:
        hand[rng.randrange(6)] = _take(deck, rng, lambda card: card[0] == 2)
    return hand


def _quiet(opp, rule):
    """Whether PuzzleBot's hand leaves your score alone under the rule (it only sits there:
    what your move does to ITS score is the puzzle's to ask, not the other way round)."""
    return attack(opp, rule) == NO_HIT


def make_deal(rule, rng):
    """A table set up around a rule: the planted cards face up, at least two of yours showing,
    and everything face down dealt at random from what is left."""
    deck = list(DECK)
    planted, discard = _plant(rule, rng, deck)
    if any(card is None for card in planted.values()):
        return None
    count = (6 if rule == "royal_pairs" else 5 if rule == "poisoned_card"
             else max(len(planted), rng.choice((2, 3, 3, 4, 4, 4, 5, 5, 6))))
    up = set(planted) | set(rng.sample([i for i in range(6) if i not in planted], count - len(planted)))
    theirs = _plant_opp(rule, rng, deck)
    if any(card is None for card in theirs.values()):
        return None
    rng.shuffle(deck)
    dealt = 6 - len(theirs)
    for _ in range(20):
        fill = iter(deck[:dealt])
        opp = [theirs.get(slot) or next(fill) for slot in range(6)]
        if _quiet(opp, rule):
            break
        rng.shuffle(deck)
    else:
        return None
    deck = deck[dealt:]
    hand = [planted.get(slot) or deck.pop() for slot in range(6)]
    deal = {"rule": rule, "hand": hand, "up": sorted(up), "opp": opp, "discard": discard or deck.pop(), "deck": deck,
            "seed": rng.getrandbits(48)}
    if rule == "poisoned_card":
        # (PuzzleBot mid-game: some of its cards still face down, any of them, as many as four)
        deal["opp_up"] = sorted(rng.sample(range(6), rng.choice((2, 3, 3, 4, 4, 5))))
    return deal


def _best(options):
    low = min(options.values())
    return [action for action, value in options.items() if value <= low + TOLERANCE]


def analyze(deal, samples=SAMPLES):
    """A deal as a puzzle: what each first move is worth, the best and the worst that can
    be made of it, and what the rule is worth to the best move. None if it is no puzzle:
    no one best move clear of the rest, or the rule has no part in it."""
    solver = solver_for({**deal, "samples": samples}, {})
    root = solver.root()
    best = _best(root)
    low = root[best[0]]
    # (moves that come to the same thing, a card put on either of two like cards, are one answer)
    rest = [value for action, value in root.items() if value > low + TOLERANCE]
    if not rest or min(rest) - low < MIN_GAP or len(best) > 2:
        return None
    worst = max(solver.root(max).values())
    if worst - low < 2:
        return None
    # without the rule: is the best move still the best, and worth the same?
    vanilla = solver_for({**deal, "rule": None, "samples": min(samples, 120)}, {}).root()
    if deal["rule"] == "poisoned_card":
        # (going out always costs its point, so that alone says nothing: the question has to be
        # whether to. Either the point turns the best move from one that goes out to one that
        # stays in, or the best move still goes out with a move that stays in close behind it)
        out = {move for move in root if move[0] in ("swap", "flip") and solver.goes_out(((move[1], None),))}
        stays = [value for move, value in root.items() if move not in out]
        turned = bool(set(_best(vanilla)) & out) and not set(best) & out
        close = set(best) <= out and stays and min(stays) - low < POISON_CLOSE
        if not (turned or close):
            return None
    elif set(_best(vanilla)) & set(best) and abs(vanilla[best[0]] - low) < MIN_RULE:
        return None
    puzzle = {**deal, "samples": samples, "root": root, "best": best, "best_value": low, "worst_value": worst,
              "memo": solver.memo}
    puzzle["spread"] = spread(puzzle)  # (how hard it is: see difficulty)
    return puzzle


def lookalike(puzzle):
    """How strongly a puzzle's cards set up a rule that is NOT in play, in points: the most
    any other rule would surely be worth to a move that is not the best one (the discard put
    on a card of yours, or left where it is), over what it would be worth to the best move.

    A King and a Queen in a column, a 10 and a Jack in a V with the Queen on the discard:
    with V10 not in play these are nothing, but they look like the move to make. Only what
    the cards showing make sure of counts (it holds however the face-down ones fall), and
    only where it points away from the best move: a setup the best move makes too misleads
    nobody. What a hand would do to PuzzleBot's score counts as it does in a margin."""
    hand, opp, discard = puzzle["hand"], tuple(puzzle["opp"]), puzzle["discard"]
    hidden = [slot for slot in range(6) if slot not in puzzle["up"]]
    seen = {hand[slot] for slot in puzzle["up"]} | set(opp) | {discard}
    unseen = [card for card in DECK if card not in seen]
    rng = random.Random(puzzle["seed"])
    falls = [rng.sample(unseen, len(hidden)) for _ in range(LOOKALIKE_WORLDS if hidden else 1)]
    # (the ways the discard may lie: 0 where it is, or on your card slot + 1; a best move
    # that flips or goes fish leaves the cards showing as they are)
    best = {move[1] + 1 if move[0] == "swap" else 0 for move in puzzle["best"]}
    found = 0.0
    for rule in RULES:
        if rule in (puzzle["rule"], "royal_pairs"):  # (a pair cancels with or without its bonus swap)
            continue
        alone = hand_score(opp, rule)
        saved = [[] for _ in range(7)]
        for fall in falls:
            cards = list(hand)
            for slot, card in zip(hidden, fall):
                cards[slot] = card
            for way in range(7):
                laid = list(cards)
                if way:
                    laid[way - 1] = discard
                worth = hand_score(laid) - hand_score(laid, rule)
                if rule in ATTACKS:
                    hit = attack(laid, rule)
                    if hit != NO_HIT:
                        worth += hand_score(opp, rule, (), hit) - alone
                saved[way].append(worth)
        sure = max(min(each) for each in saved)
        found = max(found, sure - max(sum(saved[way]) / len(falls) for way in best))
    return found


def generate(rule=None, seed=None, samples=SAMPLES, tries=400):
    """A checked puzzle about `rule` (any, if None): see analyze. A deal that reads as a
    setup for a rule not in play (see lookalike) is thrown back, but for a few let
    through. None if `tries` deals gave none."""
    rng = random.Random(seed)
    for _ in range(tries):
        deal = make_deal(rule or rng.choice(RULES), rng)
        puzzle = deal and analyze(deal, samples)
        if puzzle and lookalike(puzzle) >= LOOKALIKE and rng.random() >= LOOKALIKES_KEPT:
            continue
        if puzzle:
            return puzzle
    return None


def new_game(spec):
    """The table a puzzle is played at: its rule alone in play, one move of yours, then the scores."""
    from game import RULE_OPTIONS, GolfGame, rules_from
    rules = rules_from({key: key == spec["rule"] for key, _ in RULE_OPTIONS})
    return GolfGame(rules=rules, puzzle=True, puzzle_deal=spec)


def public(spec):
    """A puzzle as its player is told of it before a move is made (nothing of what is hidden, or
    best): and how hard it is for them, where it was dealt for their level (see difficulty)."""
    found = {"rule": spec["rule"], "face_up": len(spec["up"])}
    if spec.get("difficulty"):
        found["difficulty"] = spec["difficulty"]
        found["paid"] = list(DIFFICULTY_POINTS[spec["difficulty"]])
    return found


def slips(steps):
    """Where a play first left the best line, and where it gave points up again after that (each
    a step's marks, or None): a draw from the go-fish pile that was not the best move, and then
    the card it gave put somewhere other than the best place for it."""
    off = [made for made in steps if made["loss"] > TOLERANCE]
    return (off[0] if off else None), (off[1] if len(off) > 1 else None)


def joined(slip, then):
    """A play that left the best line and gave points up again after, told as one move, in
    pieces (see parts): "Go fish then discard draw (K♠)". A flip's own words already say what
    was done once the card showed ("Flip ... (4♠) and don't swap"), so after one they stand alone."""
    rest = list(then["parts"])
    if slip.get("action") == "flip" and then["node"] in ("revealed", "drawn_revealed"):
        return rest
    if rest and isinstance(rest[0], str):
        rest[0] = rest[0][:1].lower() + rest[0][1:]
    return [*slip["parts"], " then ", *rest]


def grade(spec, steps):
    """A finished puzzle's marks from the moves made (each {"loss": points given up on average,
    "place": where it came among the moves there were, ...}): the loss in all, whether it was
    the best play (correct), whether it was among the best three (where the play first left
    the best line, the move made there was one of the three best, and every move after it the
    best there was then: a draw from the go-fish pile among the best three, put where it does
    least good, is not), and the margin against PuzzleBot the play gave on average beside the
    best there was (see told)."""
    loss = sum(made["loss"] for made in steps)
    best = loss <= TOLERANCE
    slip, then = slips(steps)
    return {"loss": round(loss, 2), "best": best,
            "top3": best or slip is None or (slip.get("place", TOP + 1) <= TOP and then is None),
            "expected": told(spec["best_value"] + loss), "best_expected": told(spec["best_value"])}


POINTS_PER_LEVEL = 10  # the points each of the first levels takes to climb out of...
LEVEL_STEP, LEVELS_PER_STEP = 2, 10  # ...and LEVEL_STEP more for each LEVELS_PER_STEP levels after (11 to 20: 12 each)
BEST_MOVE_POINTS = 3  # (a puzzle with no difficulty, as a Puzzle Rush's or one from before difficulties: see DIFFICULTY_POINTS)
OTHER_TOP_THREE_POINTS = 1


def points(best, top3):
    """The Rule Puzzle points for `best` best moves among `top3` moves in the best three
    (at a puzzle with no difficulty: see earned)."""
    return best * BEST_MOVE_POINTS + (top3 - best) * OTHER_TOP_THREE_POINTS


# ---------- difficulty ----------
# A puzzle is as hard as its best move is near the others: its SPREAD is how far the best
# move stands from its closest rivals, on average (see spread). Each player is dealt puzzles
# for their level: every LEVELS_PER_STEP levels the PAR spread, what a "medium" puzzle is
# then, comes down a step (as a share, PAR_EASIEST at levels 1 to 10 to PAR_HARDEST from
# level 141 on), and each puzzle's difficulty is drawn from odds that lean harder as the
# level climbs (see DIFFICULTY_ODDS), so no two puzzles in a row need be alike. A puzzle's
# difficulty is where its spread falls against the par of the level it is dealt at: the
# same puzzle may be "hard" at level 5 and "easy" at level 120.
DIFFICULTIES = ("easy", "medium", "hard", "expert", "impossible")
# what each is worth: (the best move, the 2nd best, the 3rd best)
DIFFICULTY_POINTS = {"easy": (3, 1, 1), "medium": (3, 1, 1), "hard": (4, 2, 1), "expert": (5, 2, 1),
                     "impossible": (10, 3, 1)}
RIVALS = 3  # the closest other moves a puzzle's spread is taken over (the 2nd, 3rd and 4th best)
PAR_EASIEST, PAR_HARDEST = 5.0, 2.8  # a medium puzzle's spread at levels 1 to 10, and from TOP_STEP on
TOP_STEP = 14  # (levels 141 and on: the step where puzzles stop getting harder)
# the spread each difficulty takes at least, as a share of the level's par ("impossible": any less)
DIFFICULTY_FLOORS = (("easy", 1.45), ("medium", 0.8), ("hard", 0.55), ("expert", 0.36))
# how often each difficulty is dealt (in parts) at levels 1 to 10, and from TOP_STEP on: the
# steps between go from one to the other evenly. Expert and impossible puzzles come in only
# as the levels climb, and are rare until the highest
DIFFICULTY_ODDS = {"easy": (50, 6), "medium": (37, 22), "hard": (13, 33), "expert": (0, 25), "impossible": (0, 14)}


def spread(spec):
    """How far a puzzle's best move stands from its RIVALS closest other first moves, on
    average, in points: the less, the harder it is to tell the best move from the rest.
    (Moves that come to the same thing count once: see gather.)"""
    if "spread" in spec:
        return spec["spread"]
    root = spec["root"]
    low = min(root.values())
    down = [slot for slot in range(6) if slot not in spec["up"]]
    rest = [value - low for _, value in gather(root, down) if value > low + TOLERANCE][:RIVALS]
    return round(sum(rest) / len(rest), 3) if rest else 0.0


def step_of(level):
    """Which step of difficulty a level is on: 0 for levels 1 to 10, 1 for 11 to 20, ..., TOP_STEP at most."""
    return min(max(int(level or 1) - 1, 0) // LEVELS_PER_STEP, TOP_STEP)


def par(level):
    """A medium puzzle's spread at a level (see spread): less, step by step, as the level climbs."""
    return PAR_EASIEST * (PAR_HARDEST / PAR_EASIEST) ** (step_of(level) / TOP_STEP)


def difficulty(spec, level):
    """How hard a puzzle is for a player at `level`: where its spread falls against that level's par."""
    found, mark = spread(spec), par(level)
    return next((name for name, floor in DIFFICULTY_FLOORS if found >= floor * mark), "impossible")


def difficulty_window(name, level):
    """The spreads a puzzle of difficulty `name` has at `level`: (at least, less than)."""
    mark, floors = par(level), dict(DIFFICULTY_FLOORS)
    harder = DIFFICULTIES[DIFFICULTIES.index(name) - 1] if name != "easy" else None
    return floors.get(name, 0.0) * mark, floors[harder] * mark if harder else float("inf")


def difficulty_odds(level):
    """How often each difficulty is dealt at `level`, as parts: {name: parts}."""
    share = step_of(level) / TOP_STEP
    return {name: low + (high - low) * share for name, (low, high) in DIFFICULTY_ODDS.items()}


def pick(specs, level, rng=random, last=None):
    """The puzzle to deal a player at `level`, of `specs` (made ahead): a difficulty drawn from
    the level's odds, then, of the puzzles of that difficulty, one about a rule chosen evenly
    from those that have one (so the rules still come round), and not the rule of the puzzle
    the player had `last` while another has one. If none is of that difficulty, the nearest to
    it. (spec, whether it was of the difficulty drawn); (None, False) with none."""
    if not specs:
        return None, False
    odds = difficulty_odds(level)
    wanted = rng.choices(DIFFICULTIES, weights=[odds[name] for name in DIFFICULTIES])[0]
    low, high = difficulty_window(wanted, level)
    fits = [spec for spec in specs if low <= spread(spec) < high]
    fits = [spec for spec in fits if spec["rule"] != last] or fits
    if fits:
        rule = rng.choice(sorted({spec["rule"] for spec in fits}))
        return rng.choice([spec for spec in fits if spec["rule"] == rule]), True
    # (how far a spread is from the window, as a share: the nearest is the least off)
    off = lambda found: max(low / found if found < low else found / high if found >= high else 1, 1) if found > 0 else float("inf")
    return min([spec for spec in specs if spec["rule"] != last] or specs, key=lambda spec: off(spread(spec))), False


def earned(name, best, top3, place=None):
    """The Rule Puzzle points a puzzle earns: the best move, the 2nd best or the 3rd best (`place`,
    where the play first left the best line), each as its difficulty pays (see DIFFICULTY_POINTS;
    with none, a medium's)."""
    paid = DIFFICULTY_POINTS.get(name) or DIFFICULTY_POINTS["medium"]
    if best:
        return paid[0]
    if not top3:
        return 0
    return paid[2] if place == 3 else paid[1]


# (what a level's bar holds is given to the app as LEVEL_CURVE, which works levels out the same way: web/board.js, pzLevelAt)
LEVEL_CURVE = {"per_level": POINTS_PER_LEVEL, "level_step": LEVEL_STEP, "levels_per_step": LEVELS_PER_STEP}


def level_cost(level):
    """The points it takes to climb from `level` to the next: POINTS_PER_LEVEL, and LEVEL_STEP
    more for every LEVELS_PER_STEP levels before it (1 to 10: 10 each; 11 to 20: 12...)."""
    return POINTS_PER_LEVEL + LEVEL_STEP * ((level - 1) // LEVELS_PER_STEP)


def level_start(level):
    """The points that make `level` (level 1: none)."""
    steps, rest = divmod(level - 1, LEVELS_PER_STEP)
    # (each whole run of levels at its own cost, then the levels of the run under way)
    return (LEVELS_PER_STEP * (POINTS_PER_LEVEL * steps + LEVEL_STEP * steps * (steps - 1) // 2)
            + rest * (POINTS_PER_LEVEL + LEVEL_STEP * steps))


def level_of(total):
    """The level `total` points make: level 1 with none, one more each time a level's cost is met."""
    level = 1
    while level_start(level + LEVELS_PER_STEP) <= total:  # (a run of levels at a time, then one at a time)
        level += LEVELS_PER_STEP
    while level_start(level + 1) <= total:
        level += 1
    return level


def level_progress(total, got):
    """A player's Rule Puzzle points (`total`, with the puzzle just recorded) and what that one earned."""
    return {"total": total, "earned": got, **LEVEL_CURVE}


# (a result's points in SQL: as recorded, or, from before puzzles had a difficulty, as a medium's)
EARNED_SQL = f"COALESCE(earned, CASE WHEN best=1 THEN {BEST_MOVE_POINTS} WHEN top3=1 THEN {OTHER_TOP_THREE_POINTS} ELSE 0 END)"


class PuzzleResults:
    """Every rule puzzle each player has finished: when, its rule, and how well they played it."""

    def __init__(self, history):
        self.db, self.lock = history.connection, history.lock
        self.progress_saves = 0
        with self.lock, self.db:
            self.db.execute('CREATE TABLE IF NOT EXISTS rule_puzzle_results (id INTEGER PRIMARY KEY, player TEXT NOT NULL, '
                            'at REAL NOT NULL, rule TEXT NOT NULL, accuracy REAL NOT NULL, best INTEGER NOT NULL, loss REAL NOT NULL)')
            self.db.execute('CREATE INDEX IF NOT EXISTS rule_puzzle_results_player ON rule_puzzle_results (player, at)')
            # whether the move was among the best three: kept since the scores were (a puzzle
            # from before is known to be one only if it was the best move, and is otherwise
            # left out of that score)
            if 'top3' not in {row[1] for row in self.db.execute('PRAGMA table_info(rule_puzzle_results)')}:
                self.db.execute('ALTER TABLE rule_puzzle_results ADD COLUMN top3 INTEGER')
                self.db.execute('UPDATE rule_puzzle_results SET top3=1 WHERE best=1')
            # how hard each puzzle was for the player, and the points it earned (see earned): kept
            # since puzzles had a difficulty (one from before earned as a medium does: EARNED_SQL)
            columns = {row[1] for row in self.db.execute('PRAGMA table_info(rule_puzzle_results)')}
            if 'earned' not in columns:
                self.db.execute('ALTER TABLE rule_puzzle_results ADD COLUMN earned INTEGER')
            if 'difficulty' not in columns:
                self.db.execute('ALTER TABLE rule_puzzle_results ADD COLUMN difficulty TEXT')

    def record(self, player, rule, best, top3, loss, now=None, got=None, difficulty=None):
        """A puzzle finished. `got`: the points it earned (see earned; None: as a medium's), at `difficulty`."""
        if got is None:
            got = earned(difficulty, best, top3)
        with self.lock, self.db:
            # ("accuracy", from when a puzzle had one: 100 for the best move, or 0)
            self.db.execute('INSERT INTO rule_puzzle_results (player, at, rule, accuracy, best, top3, loss, earned, difficulty) '
                            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                            (player, time.time() if now is None else now, rule, 100.0 if best else 0.0,
                             int(bool(best)), int(bool(best or top3)), loss, got, difficulty))
            if got:
                self.progress_saves += 1

    def level_standing(self, level, player=None):
        """Each player's first time reaching this level and progress toward it."""
        target = level_start(level)
        where, params = (" AND player=?", (player,)) if player is not None else ("", ())
        with self.lock:
            rows = self.db.execute(f"""
                SELECT player, MIN(CASE WHEN points>=? THEN at END), MAX(points)
                FROM (
                    SELECT player, at,
                           SUM({EARNED_SQL}) OVER (
                               PARTITION BY player ORDER BY at, id ROWS UNBOUNDED PRECEDING
                           ) AS points
                    FROM rule_puzzle_results WHERE (best=1 OR top3=1){where}
                )
                GROUP BY player
            """, (target, *params)).fetchall()
        return {owner: (at, min(points / target, 1)) for owner, at, points in rows}

    def best_runs(self, need, player=None):
        """Called it: each player's longest run of puzzles in a row answered with the best
        move, against `need`: {player: (when a run first reached it, or None; how far along
        their longest run got, 0 to 1)}."""
        where, params = (" WHERE player=?", (player,)) if player is not None else ("", ())
        with self.lock:
            rows = self.db.execute(f'SELECT player, at, best FROM rule_puzzle_results{where} ORDER BY player, at, id',
                                   params).fetchall()
        found, owner, run = {}, None, 0
        for who, at, best in rows:
            if who != owner:
                owner, run = who, 0
            run = run + 1 if best else 0
            reached, longest = found.get(who, (None, 0))
            found[who] = (at if reached is None and run >= need else reached, max(longest, run))
        return {who: (reached, min(longest / need, 1)) for who, (reached, longest) in found.items()}

    def board(self):
        """Everyone with Rule Puzzle points, most first (of two with as many, whoever got there
        first): {"id", "points", "level", "puzzles", "best_score", "top3_score", "at"}, the
        scores as stats gives them, over every puzzle the player has finished."""
        share = lambda count, of: round(100 * count / of, 1) if of else None
        with self.lock:
            rows = self.db.execute(
                f'SELECT player, COUNT(*), COALESCE(SUM(best), 0), COALESCE(SUM(top3), 0), COUNT(top3), '
                f'MAX(CASE WHEN best=1 OR top3=1 THEN at END), COALESCE(SUM({EARNED_SQL}), 0) FROM rule_puzzle_results GROUP BY player').fetchall()
        found = []
        for player, puzzles, best, top3, known, at, total in rows:
            if total > 0:
                found.append({"id": player, "points": total, "level": level_of(total), "puzzles": puzzles,
                              "best_score": share(best, puzzles), "top3_score": share(top3, known), "at": at})
        return sorted(found, key=lambda row: (-row["points"], row["at"] or 0, row["id"]))

    def level(self, player):
        """A player's Rule Puzzle level and the points behind it: {"level", "points"}, and LEVEL_CURVE."""
        with self.lock:
            total, = self.db.execute(f'SELECT COALESCE(SUM({EARNED_SQL}), 0) FROM rule_puzzle_results WHERE player=?',
                                     (player,)).fetchone()
        return {"level": level_of(total), "points": total, **LEVEL_CURVE}

    def stats(self, player, now=None):
        """A player's scores over every puzzle and over the last seven days: {"all": {...},
        "week": {...}}, each {"puzzles", "best", "best_score", "top3", "top3_of", "top3_score"}.
        The best move score is the share of puzzles where the best move was made, the top 3
        score the share where the move was among the best three (of the "top3_of" puzzles
        that is known for); each is a percentage, None with no puzzles to go on."""
        now = time.time() if now is None else now
        share = lambda count, of: round(100 * count / of, 1) if of else None
        found = {}
        with self.lock:
            for name, since in (("all", 0), ("week", now - WEEK)):
                puzzles, best, top3, known = self.db.execute(
                    'SELECT COUNT(*), COALESCE(SUM(best), 0), COALESCE(SUM(top3), 0), COUNT(top3) '
                    'FROM rule_puzzle_results WHERE player=? AND at>=?', (player, since)).fetchone()
                found[name] = {"puzzles": puzzles, "best": best, "best_score": share(best, puzzles),
                               "top3": top3, "top3_of": known, "top3_score": share(top3, known)}
        return found
