"""Ranked splits: MMR starts over every two weeks.

A split ends at midnight, Eastern time, between a Sunday and a Monday, and the
next begins at once. The first split is everything up to Sunday, December 13th,
2026: split 2 begins Monday, December 14th at 00:00, split 3 two weeks later,
and so on. Each split is a fortnight of local days, so the clocks changing for
daylight saving does not move its midnight.
"""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ZONE_NAME = "America/New_York"
try:
    ZONE = ZoneInfo(ZONE_NAME)
except ZoneInfoNotFoundError:  # (no time zone data on this machine: Eastern Standard Time all year)
    ZONE = timezone(timedelta(hours=-5), "EST")
FIRST_RESET = date(2026, 12, 14)  # the Monday split 2 begins
LENGTH = 14  # days


def _midnight(day):
    """The moment a local day begins, as a timestamp."""
    return datetime.combine(day, time(), tzinfo=ZONE).timestamp()


def _reset_day(number):
    """The Monday split `number` (2 or more) begins."""
    return FIRST_RESET + timedelta(days=LENGTH * (number - 2))


def number(now):
    """Which split a moment falls in: 1 before the first reset, then one more every fortnight."""
    local = datetime.fromtimestamp(now, ZONE).date()
    if local < FIRST_RESET:
        return 1
    return 2 + (local - FIRST_RESET).days // LENGTH


def ends_at(split):
    """When split `split` ends (the next begins), as a timestamp."""
    return _midnight(_reset_day(split + 1))


def current(now):
    """The split a moment falls in: its number, when it began (None for the first) and when
    it ends (the next begins), as timestamps."""
    split = number(now)
    return {"number": split, "starts_at": _midnight(_reset_day(split)) if split > 1 else None,
            "ends_at": ends_at(split)}


def label(split):
    return f"Split {split}"
