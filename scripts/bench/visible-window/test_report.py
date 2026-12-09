"""Replay small capture traces through the same reducer as the physical benchmark."""
import json
import tempfile
import unittest
from pathlib import Path

from report import summarize


class VisibleReport(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.case = Path(temporary.name)
        self.events = []
        self.event(0, 'display', clockOffsetMs=0, maxHz=120, scale=2, maxInterval=1 / 60)
        self.event(1, 'offer', offer=1, view='look', colours='a', bytes=1, rows=6)
        self.event(1, 'send', offer=1, revision=1, view='look', bytes=1)
        self.event(2, 'presented', revision=1)
        self.capture(3, 1)
        self.processes = [dict(pid=7, name='com.apple.WebKit.WebContent', cpuMs=1, rssKiB=2)]
        self.event(9, 'resources', processes=self.processes, gpu=None)
        self.fixture = dict(menu=True, effect='wheel')
        self.event(10, 'begin', fixture=self.fixture, unixMs=10, followerPid=1, panelPid=2)
        for rev, colour in [(2, 'a'), (3, 'b')]:
            at = 10 * rev
            self.event(at, 'offer', offer=rev, view='look', colours=colour, bytes=1, rows=6)
            self.event(at, 'send', offer=rev, revision=rev, view='look', bytes=1)
            self.event(at + 1, 'presented', revision=rev)
            self.capture(at + 2, rev)
        self.event(40, 'displayLink', ms=[12, 20, 28, 36])
        self.event(40, 'raf', samples=[[17, 16], [34, 17]])
        self.event(45, 'resources', processes=self.processes, gpu=None)
        self.event(46, 'end', unixMs=46)
        self.event(50, 'remainingWebKit', pids=[7])
        (self.case / 'stats.json').write_text(json.dumps({'after': {'pid': 3}}))
        diagnostics = [{'ms': 20, 'channel': 'cc-candybar.renderer.turn', 'detail': {'frames': 1, 'turnMs': 2, 'queuedMs': 1, 'hopMs': 0}},
                       {'ms': 20, 'channel': 'cc-candybar.renderer.write', 'detail': {'bytes': 5}}]
        (self.case / 'daemon-3.jsonl').write_text(json.dumps({'ms': 50, 'events': diagnostics}) + '\n')

    def event(self, received, kind, **fields):
        self.events.append(dict(receivedMs=received, kind=kind, **fields))

    def capture(self, ms, revision):
        self.event(ms, 'compositor', status=0, ms=ms, revision=revision)

    def report(self):
        (self.case / 'trace.jsonl').write_text(''.join(json.dumps(e) + '\n' for e in self.events))
        return summarize(self.case)

    def test_accepts_visible_motion_and_distinguishes_unattributed_cpu(self):
        result = self.report()
        self.assertEqual(result['errors'], [])
        self.assertEqual(result['colourSamplesDistinct'], 2)
        self.assertIsNone(result['estimatedWebKitCpuMsPerSecond'])
        self.events[-1]['pids'] = []
        self.assertEqual(self.report()['estimatedWebKitCpuMsPerSecond'], 0)

    def test_dropped_colour_change_cannot_establish_motion(self):
        self.events = [e for e in self.events if e['kind'] != 'compositor' or e['revision'] != 3]
        self.assertIn('the sampled bar colours did not change', self.report()['errors'])

    def test_blank_open_control_cannot_pass_on_a_warmup_sample(self):
        self.fixture['effect'] = 'none'
        for e in self.events:
            if e['kind'] == 'compositor' and e['ms'] >= 10:
                e['status'] = 2
                del e['revision']
        self.assertIn('compositor did not observe the window throughout the timed interval', self.report()['errors'])

    def test_same_view_cold_action_matches_on_colour_change(self):
        # A theme/speed change keeps the view name; its first frame is the
        # first shown frame whose colours differ from the input colours.
        self.event(5, 'action', label='▶', expected='look', colours='a')
        result = self.report()
        self.assertEqual(result['errors'], [])
        self.assertEqual(result['coldActions'],
                         [{'view': 'look', 'inputToFirstPresentationMs': 27}])

    def test_missing_page_clock_or_changed_view_invalidates_the_measurement(self):
        self.events = [e for e in self.events if e['kind'] != 'raf']
        next(e for e in self.events if e['kind'] == 'offer' and e['offer'] == 3)['view'] = 'closed'
        errors = self.report()['errors']
        self.assertIn('no WebKit animation callback in the measured interval', errors)
        self.assertIn('the window changed view during measurement', errors)
