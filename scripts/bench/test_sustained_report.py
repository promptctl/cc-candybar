"""Check attribution and incomplete captures without starting a renderer."""

import json
import runpy
import tempfile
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


class Window(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        panel = dict(visible=True, covered=False, screenLockStatus="unlocked")
        stats = dict(
            samples=0,
            paletteWrites=0,
            frames=0,
            frameBytes=0,
            views=0,
            samplesInHiddenDocument=0,
        )
        self.readings = [
            dict(
                at=i * 10000,
                rows=[
                    dict(
                        name="com.apple.WebKit.WebContent",
                        pid=7,
                        cpuMs=i * 1500,
                        rssKiB=1024 * (10 + i),
                    ),
                ],
            )
            for i in range(4)
        ]
        self.data = dict(
            before=panel,
            after=dict(panel),
            start=dict(at=0, stats=stats),
            end=dict(
                at=30000,
                stats=dict(stats, samples=2, paletteWrites=4),
                sampleTimes=[12, 37],
                sampleCosts=[5, 6],
            ),
            readings=self.readings,
            pids=[],
            host="fixture",
            release="test",
            effect="wheel",
            speed="10x",
            budgetMs=150,
            polls=[dict(ms=10, ok=True)],
        )

    def analyze(self):
        (self.directory / "loops.json").write_text(json.dumps(self.data))
        return report["window_report"](self.directory, "loops")

    def test_exclude_transient_webcontent(self):
        self.readings[0]["rows"].append(dict(self.readings[0]["rows"][0], pid=8))
        result = self.analyze()
        self.assertEqual(result["excludedTransientProcesses"], 1)
        self.assertEqual(result["gapMs"]["p99"], 25)
        self.assertEqual(
            result["processes"]["com.apple.WebKit.WebContent-7"],
            dict(corePct=15, rssMiB=[10, 11, 12, 13]),
        )

    def test_two_continuous_webcontent_processes_are_ambiguous(self):
        for sample in self.readings:
            sample["rows"].append(dict(sample["rows"][0], pid=8))
        with self.assertRaisesRegex(ValueError, "ambiguous process"):
            self.analyze()

    def test_required_pid_missing_in_the_middle(self):
        self.data["pids"] = [7]
        self.readings[1]["rows"].clear()
        with self.assertRaisesRegex(ValueError, "disappeared"):
            self.analyze()

    def test_hidden_samples_invalidate_the_interval(self):
        self.data["end"]["stats"]["samplesInHiddenDocument"] = 1
        with self.assertRaisesRegex(ValueError, "hidden paint"):
            self.analyze()
