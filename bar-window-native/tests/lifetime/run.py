"""Measure a real local WebKit peer and the lifetime of its attached panels."""
import argparse
import json
import os
import platform
import queue
import subprocess
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
NATIVE = HERE.parents[1]
STATE = {'session': 'lifetime', 'revision': 1, 'value': 'pending edit'}


class Peer:
    def __init__(self, executable, lock, policy, activity, trace):
        self.trace = trace
        self.sequence = 0
        self.messages = queue.Queue()
        self.trace_lock = threading.Lock()
        self.process = subprocess.Popen([str(executable), str(HERE / 'page.html'), str(lock), policy, activity],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        def receive():
            try:
                for line in self.process.stdout:
                    arrived = time.monotonic_ns() / 1e6
                    event = json.loads(line)
                    self.record(arrived, reply=event)
                    self.messages.put(event)
            except Exception as error:
                self.messages.put(error)
            finally:
                self.messages.put(None)
        self.reader = threading.Thread(target=receive, daemon=True)
        self.reader.start()

    def record(self, ms, **message):
        with self.trace_lock:
            self.trace.write(json.dumps({'pid': self.process.pid, 'ms': ms, **message}) + '\n')

    def receive(self, match, timeout):
        deadline = time.monotonic() + timeout
        while True:
            try:
                event = self.messages.get(timeout=max(0, deadline - time.monotonic()))
            except queue.Empty:
                raise TimeoutError('peer did not answer before its deadline') from None
            if event is None:
                raise EOFError('GUI peer disconnected')
            if isinstance(event, Exception):
                raise event
            if 'fatal' in event:
                raise RuntimeError(event['fatal'])
            if match(event):
                return event

    def ask(self, op, *, timeout=3, **args):
        self.sequence += 1
        request = {'id': self.sequence, 'op': op, 'nonce': str(self.sequence), **args}
        self.record(time.monotonic_ns() / 1e6, request=request)
        self.process.stdin.write(json.dumps(request) + '\n')
        self.process.stdin.flush()
        try:
            answer = self.receive(lambda e: e.get('id') == self.sequence, timeout)
        except TimeoutError as error:
            raise TimeoutError(f'{op} request {self.sequence} exceeded {timeout}s') from error
        if 'error' in answer:
            raise RuntimeError(f"{op}: {answer['error']}")
        return answer['value']

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
            raise
        finally:
            self.reader.join(timeout=2)
            self.process.stdout.close()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def settled_window(peer, op):
    deadline = time.monotonic() + 4
    while True:
        snapshot = peer.ask('windowState')
        if op in ('visible', 'reopen'):
            settled = snapshot['onScreen'] and not snapshot['occluded']
        elif op == 'covered':
            settled = snapshot['covered'] and snapshot['occluded']
        else:
            settled = not snapshot['onScreen']
        if settled or snapshot['screenLocked'] or time.monotonic() >= deadline:
            return snapshot
        time.sleep(0.05)


def run_case(executable, scratch, result, dwell, detached, trace):
    policy, activity = result['policy'], result['activity']
    state = dict(STATE)
    def start():
        peer = Peer(executable, scratch / 'peer.lock', policy, activity, trace)
        try:
            ready = peer.receive(lambda e: e.get('kind') == 'pageReady', 12)
            peer.ask('visible')
            initial = peer.ask('start', state=state)
            require(initial['identity'] == ready['identity'] and initial['value'] == state['value'], 'renderer failed to take host state')
            return peer, initial['identity']
        except BaseException:
            peer.close()
            # The native display check applies to every policy and activity.
            if peer.process.returncode == os.EX_UNAVAILABLE:
                raise SystemExit(os.EX_UNAVAILABLE) from None
            raise
    peer, identity = start()
    result.update(pid=peer.process.pid, identity=identity)
    try:
        separate = peer.ask('separate')
        require(separate == {'opener': False, 'store': 'undefined'}, 'an independent WKWebView unexpectedly shared the global')
        def attach_child():
            opened = peer.ask('child', timeout=12)
            require(opened['related'], 'related panel could not reference its owner store')
            state['revision'] += 1
            peer.ask('start', state=state)
            child = peer.ask('childRead')
            require(child['opener'] and child['revision'] == state['revision'] and child['value'] == f"{state['session']} {state['revision']} {state['value']}", 'related panel missed a live update')
            result.setdefault('attachments', []).append({'owner': peer.ask('windowState'), 'child': child})
            peer.ask('closeChild')
            require(not peer.ask('read')['related'], 'closed child retained its browsing context')
        attach_child()
        def read(**interval):
            try:
                start_time = time.monotonic()
                reading = peer.ask('read', timeout=1, **interval)
                require(reading['identity'] == identity and reading['nonce'] == str(peer.sequence)
                        and all(reading[k] == v for k, v in state.items()), 'stale or foreign terminal reply')
                return {**reading, 'latencyMs': round(1000 * (time.monotonic() - start_time), 2)}
            except TimeoutError:
                return None
        for op in ['visible', 'covered', 'hidden', 'closed', 'reopen']:
            peer.ask(op)
            # AppKit posts occlusion changes asynchronously; observe the actual transition.
            window = settled_window(peer, op)
            first = read()
            # Native host does no polling while WebKit is idle in this interval.
            begin_ms = time.time_ns() // 1_000_000
            time.sleep(detached if op == 'closed' else dwell)
            suppression = subprocess.check_output([executable, 'suppression', str(peer.process.pid)], text=True)
            interval = {'fromMs': begin_ms, 'untilMs': time.time_ns() // 1_000_000}
            samples = [read(**interval) for _ in range(3)]
            last = next((r for r in reversed(samples) if r), None)
            phase = {'op': op, 'window': window, 'first': first, 'reads': samples, 'idle': interval,
                     'coldAnswered': samples[0] is not None,
                     'guiSuppressedBeforeRead': json.loads(suppression)['suppressed'],
                     'timerDelta': last['timers'] if last else None,
                     'rafDelta': last['frames'] if last else None}
            result['phases'].append(phase)
            if op == 'closed':
                require(not window['attached'] and not window['ordered'], 'closed owner still has a window')
                attach_child()
                require(not peer.ask('windowState')['attached'] and read() is not None,
                        'auxiliary panel lost terminal service or reattached its detached owner')
                result['relatedReattachments'] = 2
            if op == 'hidden':
                require(window['attached'] and not window['ordered'], 'hidden owner must remain attached')
            if op in ('visible', 'reopen') or policy == 'none':
                if any(r is None for r in samples):
                    result['failures'].append(f'{policy} {activity} {op} terminal request timed out')
        result['visibleVerified'] = all(not p['window']['screenLocked'] and p['window']['onScreen'] and not p['window']['occluded']
                                        and p['reads'][-1] and p['reads'][-1]['visibility'] == 'visible' and (p['rafDelta'] or 0) > 0
                                        for p in result['phases'] if p['op'] in ('visible', 'reopen'))
        result['coverVerified'] = any(p['op'] == 'covered' and p['window']['covered'] and not p['window']['screenLocked']
                                      for p in result['phases'])
        # End the GUI process, independently of closing a panel. The host sees
        # EOF, retains its revision, and starts another peer on the same lock.
        peer.process.kill()
        try:
            peer.receive(lambda _: False, 4)
        except EOFError:
            result['disconnect'] = 'EOF'
        else:
            raise ValueError('host failed to observe GUI loss')
    finally:
        peer.close()
    replacement, new_identity = start()
    try:
        require(identity != new_identity, 'a new GUI process reported the retired renderer identity')
        recovered = replacement.ask('read')
        require(all(recovered[k] == v for k, v in state.items()), 'reconnected peer missed committed state')
        result['replacement'] = {'pid':replacement.process.pid, 'identity':new_identity, 'state':recovered}
    finally:
        replacement.close()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='new results directory')
    parser.add_argument('--dwell', type=float, default=2)
    parser.add_argument('--detached', type=float, default=15)
    parser.add_argument('--background-only', action='store_true',
                        help='skip display assertions on the hosted Mac (the fixture still opens windows)')
    args = parser.parse_args()
    require(args.dwell > 0 and args.detached > 0, 'positive observation intervals required')
    args.output.mkdir()
    report = {'os':platform.mac_ver(), 'revision':subprocess.check_output(['git','rev-parse','HEAD'],cwd=NATIVE,text=True).strip(),
              'power':subprocess.check_output(['pmset','-g','batt'],text=True).strip(), 'dwell':args.dwell,'detached':args.detached,
              'backgroundOnly':args.background_only,'cases':[]}
    sdk = subprocess.check_output(['xcrun','--sdk','macosx','--show-sdk-version'], text=True).strip()
    report['sdk'] = sdk
    policy_available = min(int(platform.mac_ver()[0].split('.')[0]), int(sdk.split('.')[0])) >= 14
    policies = ['default', 'throttle', 'none'] if policy_available else ['default']
    with tempfile.TemporaryDirectory() as tmp, (args.output / 'trace.jsonl').open('x', buffering=1) as trace:
        scratch = Path(tmp)
        executable = scratch / 'peer'
        sources = sorted(p for p in NATIVE.glob('*.swift') if p.name != 'main.swift')
        sources.append(NATIVE / 'tests' / 'TestDisplay.swift')
        defines = ['-D', 'HAS_INACTIVE_POLICY'] if policy_available else []
        subprocess.run(['swiftc','-O',*defines,'-o',executable,*sources,HERE/'main.swift'],check=True)
        for policy in policies:
            for activity in ['normal','active']:
                case = {'policy':policy, 'activity':activity, 'phases':[], 'failures':[]}
                try:
                    run_case(executable,scratch,case,args.dwell,args.detached,trace)
                except (OSError, EOFError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                    case['failures'].append(str(error))
                report['cases'].append(case)
                (args.output / 'report.json').write_text(json.dumps(report,indent=2)+'\n')
                print(policy, activity, case['failures'], 'visible / covered / hidden / closed / reopened',
                      [(p['op'],sum(s is not None for s in p['reads']),p['timerDelta'],p['rafDelta']) for p in case['phases']], flush=True)
    require(all(not c['failures'] for c in report['cases']), 'failed service or ownership checks; see retained report')
    if not args.background_only:
        require(all(c['visibleVerified'] and c['coverVerified'] for c in report['cases']),
                'visible or fully covered phase unverified; see retained report for window order, screen lock and page callbacks')


if __name__ == '__main__':
    main()
