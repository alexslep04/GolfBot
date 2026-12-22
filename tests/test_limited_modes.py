"""Rule Bonanza and Fog of War: limited-time modes queued for as Quick Play is."""
import unittest
from unittest.mock import patch

import drops
import limited_modes
from game import RULE_OPTIONS, Rules
from match_settings import house_rules

CLOSED = {'open': False, 'opens_in': 0, 'closes_in': 0, 'days': 7, 'released': False}


class ModeTests(unittest.TestCase):
    def test_there_are_two_and_neither_is_released(self):
        self.assertEqual(list(limited_modes.MODES), ['bonanza', 'fog'])
        self.assertEqual([mode.name for mode in limited_modes.MODES.values()], ['Rule Bonanza', 'Fog of War'])
        for mode in limited_modes.MODES.values():
            self.assertFalse(mode.RELEASED)
            self.assertEqual(mode.window(mode.OPENS_AT + 60), CLOSED)
            self.assertTrue(mode.window(mode.OPENS_AT - 60, always=True)['open'])
            # (and nobody is told it is out)
            self.assertFalse([key for key in drops.due(mode.OPENS_AT + 60) if key.startswith('ltm:') and mode.key in key])
        self.assertEqual(list(limited_modes.windows(0, always=True)), ['bonanza', 'fog'])

    def test_released_each_is_out_for_a_week_and_announced(self):
        for key, drop, title, body in (
                ('bonanza', 'ltm:rule_bonanza:2027-01-04', 'Rule Bonanza is out now!', 'A limited-time mode: Every rule in the game, all at once.'),
                ('fog', 'ltm:fog_of_war:2027-01-04', 'Fog of War is out now!', "A limited-time mode: Play without ever seeing your opponent's cards.")):
            mode = limited_modes.MODES[key]
            with patch.object(mode, 'RELEASED', True):
                before = mode.window(mode.OPENS_AT - 60)
                self.assertEqual((before['open'], before['opens_in'], before['released']), (False, 60, True))
                self.assertTrue(mode.window(mode.OPENS_AT)['open'])
                self.assertFalse(mode.window(mode.CLOSES_AT)['open'])
                self.assertEqual(mode.CLOSES_AT - mode.OPENS_AT, 7 * 86400)
                self.assertNotIn(drop, drops.due(mode.OPENS_AT - 1))
                told = drops.due(mode.OPENS_AT + 1)[drop]
                self.assertEqual((told['title'], told['body'], told['tag']), (title, body, f"golf-ltm-{drop.split(':')[1]}"))

    def test_bonanza_deals_every_rule_and_fog_the_house_rules(self):
        rules = limited_modes.MODES['bonanza'].rules()
        self.assertEqual({key for key, on in vars(rules).items() if on is True}, {key for key, _ in RULE_OPTIONS})
        self.assertEqual(rules.royal_only, '')
        self.assertEqual(limited_modes.MODES['fog'].rules(), Rules(**house_rules()))
        self.assertEqual((limited_modes.MODES['bonanza'].house_rules, limited_modes.MODES['fog'].house_rules), (False, True))
        # (the rules are read when a game is dealt: one added to the game later is dealt too)
        with patch('game.RULE_OPTIONS', RULE_OPTIONS[:3]):
            dealt = limited_modes.MODES['bonanza'].rules()
            self.assertEqual({key for key, on in vars(dealt).items() if on is True}, {key for key, _ in RULE_OPTIONS[:3]})
