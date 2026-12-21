"""Check attribution and incomplete captures without starting a renderer."""

import runpy
import unittest
from pathlib import Path


report = runpy.run_path(str(Path(__file__).with_name("sustained-report.py")))


def turn(ms, kind, renderer="main"):
    return dict(ms=ms, detail=dict(kind=kind, renderer=renderer, queuedMs=3, turnMs=1))


class Observer(unittest.TestCase):
    def test_timeout_and_late_success_each_miss_once(self):
        polls = [
            dict(start=0, end=151, timeout=True),
            dict(start=173, end=330),
            dict(start=346, end=352),
        ]
        turns = [
            turn(174, "request"),  # Previous request finished during this one.
            turn(180, "context"),
            turn(329, "request"),
            turn(347, "context"),
            turn(351, "request"),
        ]
        result = report["poll_summary"](polls, 150, "main", turns)
        self.assertEqual(result["deadlineMisses"], 2)
        self.assertEqual(result["timeouts"], 1)
        self.assertEqual(result["ambiguous"], 1)
        self.assertEqual(result["queueMs"]["p95"], 6)
        self.assertEqual(result["responseMs"]["p95"], 157)

    def test_wrong_renderer_is_not_a_valid_control(self):
        with self.assertRaisesRegex(ValueError, "wrong renderer"):
            report["poll_summary"](
                [dict(start=0, end=10)],
                150,
                "probe",
                [turn(1, "context"), turn(5, "request")],
            )
