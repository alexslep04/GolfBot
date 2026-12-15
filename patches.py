"""Release labels stored with results; older unlabelled games stay unlabelled."""
PATCH_VERSION = "1.7.0"

PATCH_NOTES = [{
    "version": PATCH_VERSION,
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "9 New Rules!", "notes": [
            "Socialism: after the opening flips, the highest score swaps one of their face-up cards with one of the lowest score's",
            "Capitalism: after the opening flips, the lowest score peeks at any one face-down card",
            "Colorblind: a hand with all four suits takes 4 points off",
            "Interlocking 10s: a column of 10s locks any card in place for the rest of the game, the top discard included",
            "Peeking 9s: a column of 9s lets you peek at any two face-down cards",
            "Burn a card: reach 30 points and burn any card out of the game, leaving an empty place (burn the top discard to bring back the one under it)",
            "V3: a V of three of the same rank is worth 0",
            "Royal rows: a King, Queen and Jack in a row adds 2 to your opponent's score for each red card and takes 2 off yours for each black one",
            "V-Color: a V all of one color moves its lowest card's points, onto your opponent's score if it's red or off yours if it's black",
            "Turn them on in custom games, and read up on them on the How to Play page",
        ]},
        {"title": "Rule Changes", "notes": [
            "Hold 'em and Tricky straights are no longer House rules. They're still there for custom games",
            "Beggars Will be Choosers: you have to guess now, a tie for highest goes to whoever showed it first, and you can save your guess for the rest of the game",
        ]},
        {"title": "Coming Soon", "notes": [
            "Rule Draft, a new limited-time mode: draft your rules, two at a time, before every game",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.6.0",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "New Flags and Custom Cards (super proud of these)!", "notes": [
            "A Buck or two: stack kings and twos in PvP games to unlock custom card designs for all 4 kings",
            "Silly Goose: hold Queens in your final hand but don't activate the Q-Q swap rule PvP games to unlock custom card designs for all 4 queens",
            "Masked Bandit: activate the J-J swap rule PvP games to unlock custom card designs for all 4 jacks",
        ]},
        {"title": "Introducing Limited Time Modes!", "notes": [
            "Puzzle Rush is out now! Race others to get the most puzzle points in 1 minute",
            "Puzzle Rush will be gone on December 20th, so get some games in",
            "More LTMs are coming soon!",
        ]},
        {"title": "Quality of Life", "notes": [
            "Locked cards and emotes now appear locked on the \"You\" page",
            "Updates to the tutorial make its design more inline with the rest of Golf and fix glitches",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.5.4",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "Rule Puzzle levels", "notes": [
            "Level up every 10 points and track your progress after each Rule Puzzle.",
        ]},
        {"title": "Tournament fix", "notes": [
            "The emote menu opens from the final standings.",
        ]},
        {"title": "Flags and emotes", "notes": [
            "Five new flags and two unlockable emotes, including Study at Rule Puzzle Level 10.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.5.3",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "Tutorial", "notes": [
            "Learn the game in a short scripted round against Golfbot, right under Solve Daily.",
        ]},
        {"title": "Quick Play", "notes": [
            "A new queue for casual games against other players, with nothing at stake.",
        ]},
        {"title": "More flags", "notes": [
            "Two new flags, Rain check and Under par, each with an emote to unlock.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.5.2",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "Ranked splits", "notes": [
            "Ranked now runs in two-week splits. Split 1 ends Sunday, December 13; from then on, MMR and game ratings start over every other Monday at midnight Eastern.",
            "The PvP leaderboard shows the split and when it ends. Your profile keeps your final MMR from the last split, and the Highest MMR record stays all time.",
            "A new patch no longer makes MMR less certain; only a split starts it over.",
        ]},
        {"title": "Invite links", "notes": [
            "Invite a friend from the Friends tab: whoever signs up through your link is your friend from the start.",
            "Spreading the gospel now counts the people who signed up through your invite links, starting from this patch.",
        ]},
        {"title": "Flags and emotes", "notes": [
            "Three new flags: Good swap, I'm locked and Do you know? Each unlocks an emote: \"Good swap!\", \"I'm locked\" and a face.",
            "A flag you have just earned waits on the home screen until you claim it.",
            "New text emote for everyone: \"Well played!\".",
        ]},
        {"title": "Small things", "notes": [
            "On the leaderboards, tap the leader or any row to open that player. Solo shows your best streak with your current one beside it.",
            "A new account's display name starts as its unique name; change it any time in Settings.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.5.1",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "Puzzles!", "notes": [
            "Get the best possible score (on average) in one move.",
            "PuzzleBot will judge your moves, and keep score of how often you find the best move and a top 3 move.",
            "Find puzzles in the \"Start a Game\" menu right now!",
        ]},
        {"title": "Rules", "notes": [
            "V2 now stacks: with both Vs totaling 10 at once, your final score is halved twice.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.5.0",
    # a line of its own, above the headings
    "intro": "New Home Screen UI! I hope you like it 🫡",
    "rules": {"revisions": [], "additions": []},
    "sections": [
        {"title": "Daily Puzzle", "notes": [
            "All new daily puzzle where players have a set amount of turns against PuzzleBot to achieve the highest difference in scores.",
            "Players' scores are displayed on a leaderboard for all to see!",
            "Puzzles are auto-generated.",
        ]},
        {"title": "Flags", "notes": [
            "Complete in-game achievements we're calling \"flags\" to receive rewards like skins, emotes, themes and more.",
            "More coming soon!",
        ]},
        {"title": "New Spectating UI", "notes": [
            "Renamed to \"Watch\".",
            "Watch game scores update live from the Watch tab without needing to refresh.",
            "Watch tournaments happen live with the new bracket UI, without needing to refresh.",
        ]},
        {"title": "Friends", "notes": [
            "Friend people and see their activity!",
        ]},
        {"title": "Profile Pages", "notes": [
            "View players' records, stats, flags and more on their profile pages.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.4.0",
    "rules": {"revisions": [], "additions": []},
    # this patch sorts its changes under headings
    "sections": [
        {"title": "Tournaments", "notes": [
            "Host a tournament from Play with Friends: single elimination, double elimination or round robin, seeded at random or by MMR.",
            "Empty spots go to AI opponents or byes. Matches can be Best of or Total points over 1, 3, 5 or 9 games, and a tournament can be Ranked.",
            "Invite players from the lobby, then follow the live bracket and watch any match from Spectate. Finished tournaments are kept in Match history.",
        ]},
        {"title": "Ranked", "notes": [
            "Ranked now runs on Glicko-2. Your MMR comes from the series you play, and every game also moves a separate game rating, shown in Advanced stats. Everyone starts at 1000.",
            "Leaving a Ranked series early now loses the series.",
            "After a Ranked series you can rematch the same opponent, once you both ask for it.",
        ]},
        {"title": "Records and stats", "notes": [
            "New records: AI vs. all players, Luck of the draw, Spreading the gospel, Quite the spectacle, Newest recruit and David vs. Goliath.",
            "Comeback rule no longer counts the Poisoned Card, and Beggars Will be Choosers counts toward Most common rule again.",
            "Under each record, your own best (or a note that the record is yours).",
            "Modifiers are now called rules everywhere.",
            "Advanced stats lists the records a player holds, and a player's card shows every record they are part of.",
            "New stats: how often you get the first turn, and your win rate with and without it.",
        ]},
        {"title": "Tables and invites", "notes": [
            "Host a Table has a Solo option: your own match and rules against Golfbot.",
            "After a series, anyone at the table can start the Rematch.",
            "You can invite someone who is playing Golfbot to your table; they leave that game to join.",
            "At big tables your tag counts down to your turn: Up in 3, Up in 2, Up next.",
        ]},
        {"title": "Spectate and Match history", "notes": [
            "Spectate shows the win streak of anyone playing Golfbot.",
            "Match history is split into PVP, Solo and Tournaments.",
            "Solo results keep two graphs: points through the game and points through the series.",
        ]},
        {"title": "Fixes and small things", "notes": [
            "Changing your display name now shows at your table straight away.",
            "Turn notifications switch on again.",
            "The notes for a new patch pop up the first time you open it.",
        ]},
    ],
    "changes": [],
}, {
    "version": "1.3.0",
    # this patch names its sections itself; older ones use the default headings
    "labels": {"revisions": "Reworked rules", "additions": "New Rules", "changes": "Gameplay"},
    "rules": {
        "revisions": [
            "The Ripped 5: the 5 of diamonds now cancels out any other 5 in the opposite row, regardless of whether or not it is in an already canceled-out column.",
            "Poisoned Card: going out first now adds 1 point instead of 2.",
            "Beggars Will be Choosers: at a table of three or more, only the player who comes next can guess.",
            "Roman 5s is now called V2.",
            "Suited rows is now part of House rules.",
        ],
        "additions": [
            "Angel numbers! 666, 777, 888 and 999 are now one rule. A face-up row of three 6s or 8s multiplies every opponent's final score by 6 or 8; three 7s or 9s divide your own by 7 or 9. Once earned, a number counts even if the row breaks.",
        ],
    },
    "changes": [
        "New themes! Original is still the goat tho 🙂‍↕️",
        "Auto Ranked! Turn on \"Join Ranked on open\" in settings to be placed into the Ranked queue as soon as you open Golf.",
        "Records! A new records tab has dropped in the leaderboard page.",
        "Score Previews! Preview your score before you confirm the move. This feature can be disabled for all players by the host of a PvP game.",
        "Players 5-8 now have their own colors! Orange, dark blue, dark green, and light purple.",
        "Profiles! Pick your avatar and display name once in Settings, and skip choosing them before every game.",
        "New text emotes! \"Good luck!\", \"Wow!\", \"What a save!\", \"Ofc!\" and \"Not my tempo.\"",
        "New emote! Cackling.",
        "Every guest now has their own stats profile. The leaderboards show all guests together as one Guest.",
        "New stat: average time spent on move.",
        "Notifications! Get alerted when it's your turn.",
        "High contrast cards! Turn them on in settings for orange diamonds and blue clubs.",
        "Practice is now Play Solo: one tap starts a House rules game against Golfbot, or picks up the one you left.",
        "Quickplay is now Ranked.",
        "New records: Biggest yapper, Longest 1v1 game, Bogey monster and It's a party.",
        "A game that has ended no longer shows in the Spectate list.",
        "The Solo leaderboard and Advanced stats now show all time.",
        "Settings follow your account to every device you sign in on.",
        "Spectate! Watch any game in play, solo games included, and cheer with emotes as a Spectator. You'll follow the players to their next game.",
    ],
}, {
    "version": "1.2.0",
    "rules": {"revisions": [], "additions": []},
    "changes": [
        "Elo updates after each completed Quickplay game.",
        "Leaderboards include PVP, Solo, and Advanced views.",
        "Practice supports saving and resuming games and tracking streaks.",
        "Voiding a game ends its series.",
        "Rule counts and examples make scoring easier to follow.",
        "The public game address is sleptsov.dev/golf; legacy /Golfgame links redirect to /golf.",
    ],
}, {
    "version": "1.1.2",
    "rules": {
        "revisions": [
            "V10 engine requires one 10, one Jack, and one Queen in either V, in any order. Repeated ranks no longer qualify.",
            "Roman 5s divides the final score by 2 instead of 3, rounded up. The qualifying V still totals 10 base Golf points.",
        ],
        "additions": [],
    },
    "changes": [
        "The Windows sharing helper now uses checksum-verified cloudflared 2026.10.3, including Cloudflare's certificate security fix.",
    ],
}, {
    "version": "1.1.1",
    "rules": {
        "revisions": [
            "4 of a Kind is no longer in House rules. It remains available in custom matches.",
            "Roman 5s divides by 3. Poisoned Card adds 2 points.",
        ],
        "additions": [
            "Suited rows: a single-suit row uses the middle card’s base Golf points. Red adds them to every opponent; black subtracts them from your score.",
            "All in red/black: six red cards double every opponent’s score; six black cards halve your score.",
            "All in red/black is included in House rules. Suited rows remains available only in custom matches.",
        ],
    },
    "changes": [
        "Join the 1v1 queue for a five-game Classic match with House rules.",
        "Fixed-length series use total points; equal totals are a draw.",
        "Many-player lobbies have randomized turn order and extra decks. The host starts with at least three players.",
        "Swipe between opponents. Rules that affect opponents apply to every other player.",
        "Desktop and mobile share the compact table layout. Double-tap Go Fish to draw; your drawn card sits on the pile.",
        "Rules start collapsed, your turn is highlighted, history is sorted by the latest game ending, and stats can be filtered by patch.",
        "The solo opponent is now named Golfbot.",
    ],
}]
