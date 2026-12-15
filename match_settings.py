"""Versioned house presets; change the version for rule or scoring revisions."""
from game import Rules

HOUSE_VERSION = "14"  # 8: the ripped 5 reworked; 9: Poisoned Card +1; 10: Crazy 888 joins; 11: ripped 5 opposite row only; 12: Angel numbers; 13: Suited rows joins; 14: Hold 'em and Tricky straights leave
HOUSE_KEYS = frozenset({
    'royal_pairs', 'angel_numbers', 'king_queen',
    'v10', 'ripped_five', 'roman_fives',
    'poisoned_card', 'all_in_color', 'suited_rows',
})


def house_rules():
    # (the rules themselves, each on or off: not a setting of one, such as royal_only)
    return {key: key in HOUSE_KEYS for key, field in Rules.__dataclass_fields__.items() if field.type in (bool, "bool")}
