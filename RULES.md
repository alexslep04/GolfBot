# Golf rules

The single source of truth for Golf. Match creation defaults to **House rules**: enable every optional rule below except **Hold 'em**, **Tricky straights**, **Beggars Will be Choosers** and **Fantastic 4**. Those four stay off. **All in red/black** and **Suited rows** are included in House rules. The preset and random first-player setting are locked. Turn House rules off to customize; in custom solo games, rules remain editable until the second opening flip. Multiplayer rules stay fixed after creation. The How to Play page and hover help read the first paragraph under each marked rule below. A rule's **sub rules** are shown under it in the app as stickers of their own, so that paragraph does not repeat them.

**Match length:** choose a single game; Best of 3, 5, or 9 (first to 2, 3, or 5 wins); a fixed 3-, 5-, or 9-game series (lowest total points wins, equal totals draw); or **Continuous**. Fixed series play every scheduled game, including after a player builds a lead. Continuous has no win target; ready up until someone leaves. After everyone leaves, most game wins decides Continuous; lower total points breaks a tie. Equal wins and points means no winner. Completed games count in stats; unfinished games do not. In solo, leaving closes Golfbot's seat too.

**Classic queue:** two queued players both accept a five-game series with House rules and random first player. Lowest total points wins; equal totals draw. You may play Golfbot while waiting. Accepting alone does not interrupt solo; switching after both accept discards only the unfinished game. Declined, expired, or offline offers are canceled.

**Many players:** 3–30 human players; the host starts the lobby. Randomize turn order each game. Use 2 decks for 3–5 players, 3 for 6–8, 4 for 9–11, and so on: `1 + floor(players / 3)` decks. Duplicate cards are separate physical cards. Opponent effects apply to **every other player**, regardless of the hand being viewed. Show the current player's hand, or the next player's hand on your own turn; swipe to browse other hands. The view resets on the next turn.

**Official stats:** the House rules filter counts games explicitly started with a locked house preset. Saved results retain the preset version in use at the time. Older unmarked games and custom games remain available with the filter off.

## Base version

**Terms:** each player has a **6-card hand**. Drawing from the **go-fish pile** is called **going fish**. Discards go face up onto the top of the **discard pile**. Diamonds and hearts are **red**; clubs and spades are **black**, whatever colors the cards are drawn in.

**Start:** shuffle 52 cards. Deal each player six face-down cards in two rows of three. The rest form the go-fish pile; flip its top card to start the discard pile. Each player reveals any two of their own cards. The dealer plays first; turns alternate.

Custom 1v1 matches can start with host, guest, alternate, random, previous winner, or previous loser. In solo, guest means Golfbot. Alternate starts with the host and changes each game. Winner/loser falls back to alternate after a tie. House rules and many-player games use random starts.

### 1. Flip one of your hidden cards

- **1.1:** Swap the revealed card with the top discard; end the turn.
- **1.2:** Keep the revealed card and end the turn.
- **1.3:** Go fish, then either replace the revealed card with the draw or discard the draw and keep the revealed card. End the turn.

### 2. Go fish first

- **2.1:** Swap the draw with any card in your hand, face up or face down; discard the replaced card and end the turn.
- **2.2:** Reveal one hidden card, then either replace that card with the draw or discard the draw and keep the revealed card. End the turn.
- **2.3:** Discard the draw immediately and end the turn, leaving your hand unchanged.

Path 2.1 follows the author's clarification: the swap uses the go-fish card, not the discard pile. Path 2.3 retains the previously approved immediate-discard option.

### 3. Swap with the discard pile first

Replace any one of your cards with the top discard, discard the replaced card, and end the turn.

Normal replacements enter face up. After flipping a card during a turn, only that newly revealed card may be replaced. A swap, discard, or End turn completes the normal action; resolve earned bonus swaps afterward. Drawing alone does not end a turn.

## Ending and scoring

When a player has all six cards face up, finish the current turn and bonuses, then give **every other player one final turn**, in turn order. An ending cannot be canceled. If a bonus finishes a non-acting player, the acting player also receives a fresh final turn. Finally reveal all hidden cards and resolve unused Q-Q/J-J swaps for everyone before scoring, starting with the last acting player. Other interactive or earned abilities do not activate from these reveals. Earned swaps remain if a pair breaks; fresh unused pairs may earn swaps. Reveal cards brought in face down before checking pairs again. Lowest score wins; equal lowest scores tie.

| Card | Points |
| --- | ---: |
| Ace | 1 |
| 2 | -2 |
| 3–10 | Rank |
| Jack, Queen | 10 |
| King | 0 |

Two cards of the same rank in a column score zero, regardless of suit. Breaking the pair restores their normal points. Empty go-fish piles are refilled by shuffling the discards except the current top card. Round upward once after all final-score operations, including negative totals.

**Matches:** best of N means first to (N + 1) / 2 wins. Tied games give no wins and may extend the match. Both players mark ready for each new game. After a finished match the host may offer a rematch, with the guest marking ready again.

## Selectable rules

### Queen-Queen and Jack-Jack bonus swaps
<!-- rule: royal_pairs -->

A face-up pair in a column swaps any two table cards (hands or pile tops), at turn end or the final reveal. Each Jack or Queen counts once per game, so a pair needs two unused ones.

Sub rules: Jack pair. Queen pair.

### Angel numbers
<!-- rule: angel_numbers -->

A face-up row of three 6s, 7s, 8s or 9s earns its number, once each per player. Divisions round up. Kept if the row breaks, and numbers stack. Not earned at the final reveal.

Sub rules: 666: every opponent's final score ×6. 777: your final score ÷7. 888: every opponent's final score ×8. 999: your final score ÷9.

### King-Queen Column
<!-- rule: king_queen -->

A King and a Queen in one column, scored by their suits' colors (♦♥ red, ♣♠ black).

Sub rules: Same color: 5 points. Different colors: 15 points.

### Hold 'em
<!-- rule: holdem -->

Five cards making any of these: -5, once per hand. Aces low or high; straights do not wrap.

Sub rules: Flush. Straight. Full house. Four of a kind.

### V10 engine
<!-- rule: v10 -->

10, J and Q on either V, any order, no repeats: final score ÷5 (rounded up), once.

### Tricky straights
<!-- rule: tricky_straights -->

A row of three consecutive ranks moves its rightmost card's base points. Per row. Aces low or high. Before divisions.

Sub rules: Ascending: added to your opponent's score. Descending: subtracted from your score.

### The ripped 5
<!-- rule: ripped_five -->

5♦ zeroes itself and one 5 in the other row, any column, even if already paired in its own. Column pairs first, then the leftmost uncanceled 5.

### V2
<!-- rule: roman_fives -->

A V totaling 10 **base points**: final score ÷2, rounded up. Both Vs: ÷4. A=1, 2=-2, J/Q=10, K=0. Column cancellations and other effects are ignored.

### Beggars Will be Choosers
<!-- rule: beggars -->

Before an opponent's card flips, whoever shows the highest card must guess its rank. Right: their highest face-up card swaps with that opponent's lowest. 3+ players: only the next player in turn, if they hold the highest. Tied highest: whoever showed it first guesses; tied since the opening flips, nobody does. Tied trade cards: guesser picks.

### Fantastic 4
<!-- rule: four_kind -->

Four face-up cards of a rank: move them into any two columns, or leave them. Once per rank per player. Hidden cards stay hidden; the turn resumes. Extra decks: the four that move least.

### Poisoned Card
<!-- rule: poisoned_card -->

First to have all six cards face up: +1, before divisions. Once, even if a bonus swap later hides a card. Not at the final reveal.

### Suited rows
<!-- rule: suited_rows -->

A row of one suit (♦♥ red, ♣♠ black) moves its middle card's base points. Per row. Before multipliers and divisions.

Sub rules: Red row: added to every opponent's final score. Black row: subtracted from your final score.

### All in red/black
<!-- rule: all_in_color -->

Six cards of one color (♦♥ red, ♣♠ black). Final hand only, once per player, after additions, before rounding.

Sub rules: All red: every opponent's final score ×2. All black: your final score ÷2.

### Socialism
<!-- rule: socialism -->

After the opening flips, the player with the highest score showing swaps one of their face-up cards with one of the lowest-scoring player's face-up cards. It has to be made. A tie at either end: no swap.

### Capitalism
<!-- rule: capitalism -->

After the opening flips, the player with the lowest score showing peeks at one face-down card in any hand, without showing anyone. It has to be made. A tie for lowest: no peek.

### Colorblind
<!-- rule: colorblind -->

A hand holding all four suits: -4 points.

### Interlocking 10s
<!-- rule: interlocking_tens -->

A face-up column of two 10s locks any one card on the table in place (any hand, or the top of the discard pile; not the go-fish pile), straight away. It has to be used. Nothing moves a locked card for the rest of the game: no swap, bonus swap, trade, burn or rearranging. A locked discard is free again once a card is discarded on top of it.

### Peeking 9s
<!-- rule: peeking_nines -->

A face-up column of two 9s lets you peek at any two face-down cards on the table, without showing anyone, straight away. It has to be used.

### Burn a card
<!-- rule: burn_card -->

Once your score showing reaches 30 or more, you burn one card from any hand, straight away, once per game: it leaves the game, and its place is left empty. An empty place counts as a face-up card worth 0 that matches nothing; a swap can fill it with a new card. A hand of face-up cards and empty places has gone out.

### V3
<!-- rule: v3 -->

A V of three cards of one rank: each of them is worth 0.

### Royal rows
<!-- rule: royal_rows -->

A row holding a King, a Queen and a Jack, one of each, in any order: each red card in it adds 2 to every opponent's score, and each black card takes 2 off yours.

### V-Color
<!-- rule: v_color -->

A V of three cards of one color moves its lowest card's base points: a red V adds them to every opponent's score, a black V takes them off yours.

Sub rules: Red V. Black V.

## Shared conventions

- Both Vs count: **top-left + bottom-middle + top-right**, or **bottom-left + top-middle + bottom-right**.
- **Face rank** identifies the card (A=1, J=11, Q=12, K=13). **Base Golf points** are its unmodified value from the scoring table. **Adjusted hand score** includes column cancellations and rule effects. Effects change the hand score, never a card's rank or base points; each rule checks its own conditions independently.
- Patterns use ranks and suits even when column scoring cancels their points. Tricky straights use ranks for order and Golf points for the adjustment; Aces may be 1 or 14 for order, but still score 1.
- Score columns first, including ripped-5 cancellation and King-Queen values. Apply all additions and subtractions, then incoming Angel 666/888 and All in red multiplications and own Angel 777/999, V2, V10 engine, and All in black divisions. Effects from different opponents stack. Round upward once at the end, including negative totals. Conditions always use unmodified card ranks, suits, and base points.
- Visible totals exclude hidden cards and final divisions. The effects panel also shows a provisional total after divisions proven by visible cards; it is not an evaluation of hidden cards or win chance.
- The ripped 5 is the first uncanceled 5 in the opposite row from left to right. The 5 of diamonds rips one even when it is already in a column pair; no other card can be canceled twice.
- Beggars compares Golf point values, guesses ranks only, and includes the newly revealed card when finding the lowest visible card. A guess cannot be passed; a miss simply continues the reveal. A guesser may save their guess for the rest of the game, and it is then made for them each time without asking. The acting player continues their original turn after a trade.
- Four-of-a-kind rearrangements keep the newly revealed physical card as the turn's replacement target. Initial opening flips do not activate interactive abilities. Final scoring reveals activate only unused J-J/Q-Q bonuses; they do not earn Angel numbers, 4 of a Kind, Beggars, Poisoned Card, Interlocking 10s, Peeking 9s or Burn a card.
- Abilities earned at once (Fantastic 4 first, then a lock, a peek, a burn, in that order, the player whose turn it is first) are each used before play goes on, by whoever earned them. A burned card's empty place is in no pattern, column pair or V, and cannot be picked for a swap, bonus swap, trade, lock or burn; only a swap into it fills it.
- A bonus swap carries visibility into a hand; the go-fish pile stays face down and the discard pile face up. Unused pairs created by a bonus may earn another bonus. Empty piles have no card to select.
- V2 keeps the approved **V total of 10** interpretation from the merged game, rather than three cards each worth 10.

V2 examples: `A-4-A / 5-J-A` qualifies via the bottom-left, top-middle, and bottom-right cards: 5+4+1=10, despite the right-column Aces canceling. `8-4-2 / 3-4-10` qualifies via top-left, bottom-middle, and top-right: 8+4+(-2)=10, despite the middle-column 4s canceling. With only V2 enabled, both final scores are 10 (20/2 and 19/2, rounded up).

## Revised draft rules — not selectable yet

### Joker Swap (54-card version)

A joker grants one swap of any two table cards. Resolve the swap, then continue a normal turn. A dealt joker is removed from the game and replaced from either pile before resolving its swap. This prototype uses 52 cards and the Queen/Jack substitutes instead.

### UNO

When a hand totals 1, opponents can call Uno to skip its owner's next turn. Calling Uno first protects the owner.

### Go Fish side hand

Deal each player four additional cards they may inspect. Before a turn, ask for a specific opponent side-hand card. If present, exchange it for a side-hand card of your choice; the trade consumes the turn. Otherwise play normally. A normal swap may exchange a main-hand card with a side-hand card.

### Black Out

Each card may be inspected once and marked as seen; showing it to opponents is optional. Claiming an ability reveals its cards for the game. Incorrect claims have no specified penalty. Reveal everything for final scoring.

### Field Goal

A player finishing within 3 points of an opponent may try a paper-football field goal from 3 ft. Success changes their score to the opponent's, creating a tie.

### Gambler's Row dice variants

After Angel 777, one die subtracts twice its result; two dice subtract their sum. Dice are not used in the prototype.

### Unfinished ideas

Ideas include a single immovable card, turning cards face down again, and inspecting an opponent's hidden card.
