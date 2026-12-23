# WebKit statusline latency

The native client gives a poll 150 ms, including connection and any retry
with the session environment. A useful answer must arrive in time and carry
the current statusline. A quick error leaves the user without a working bar.

## Keeping terminal replies independent of the display

On December 22, a live WebKit call took 422 ms for a renderer turn measured
at 0 ms. The host waits for one answer before sending the next turn, so
even an acknowledgement for a previous frame can delay unrelated sessions.
The Mac helper now runs the same renderer on a dedicated JavaScriptCore
thread. The opener and panels still run in WebKit. Only their view requests
and change notifications cross the UI queue.

The direct-panel process test holds the panel and AppKit until both the
visible and background sessions have received their changed text and links.
This hold blocked delivery on `30042c5b1`. The native relay check also fills
the control pipe while terminal traffic continues.

In a fixed replay (`scripts/bench/webkit-terminal/`) with 19
sessions, one shown panel and a minute of warmup, each build answered 380
polls in 20 seconds. All sessions produced the same distinct text and links.

| Mac helper | Median | p95 | Maximum | Helper and WebContent CPU |
| --- | ---: | ---: | ---: | ---: |
| `30042c5b1` | 4.10 ms | 9.11 ms | 19.82 ms | 5.71 s |
| Dedicated thread with JIT | 5.52 ms | 8.14 ms | 9.55 ms | 2.90 s |

These are individual runs on an M4 Max. Collection activity varies between
runs. The same helper without the JIT entitlement used 9.27 CPU-seconds,
so the replay fixture and the release helper share the signing settings.
Use the live miss log for infrequent stalls beyond this short window.

## What the first benchmark missed

On December 21, 2026, the v1.305.2 development benchmark completed 1,500
warmed polls in a minute, with a maximum of 21.26 ms. It staggered 25
sessions over each second, reused their hook data and animated one panel.
The turn trace shows only 143 WebKit requests. The other polls mostly
exercised frame reuse. That run establishes the cost of a cache hit far
better than the cost of a burst of changed frames.

On the live host from 09:35:24 to 09:36:50 UTC, the daemon counted 2,476
requests. The miss log recorded 975 distinct poll IDs across 28 sessions.
In 532 of those records the sum of the poll's queue waits exceeded 150 ms.
In 237 the host first read the poll after its deadline. Of those, 118
also had over 150 ms of queue waits. The mailbox snapshot freezes at
loss, but the poll's own waits include work completed later. The median
context turn in the missed polls ran for 1 ms and
waited 88 ms to start. Waiting is a symptom. The time between handing a
turn to WebKit and receiving its answer includes both processes and the
transport.

## Why the median fell to 2 ms

At 09:38:48 UTC the native renderer crashed. In 25 macOS reports for the
same daemon, the helper trapped in `PanelStacking.refresh()` after AppKit
returned −1 for `windowNumber`. A deferred panel can be fitted before
WindowServer assigns it a number. Narrowing −1 to an unsigned window ID
trapped. Comparing the signed number to each row lets an unnumbered panel
go through its usual first placement. Skipping placement would leave it
waiting for the very action that gives it a number.

By 10:27 UTC the daemon's median was 2 ms, with 90,312 errors in 97,287
requests and the WebKit process down. Discard that interval for latency
comparisons. Keep it as an availability failure.

## Isolating the delay

With the signed comparison installed, the daemon and WebKit helper stayed
alive from 10:32:52 to 10:33:52 UTC. There were 29 recent moving
statuslines at the start. Counter differences showed 1,815 requests,
1,731 plain replies, 39 errors, 54 hang-ups and no late arrivals. The
renderer published these measurements on `cc-candybar.renderer.turn`.

| Turn | Count | p99 queue | p99 JavaScript | p99 round trip excluding JavaScript | Max round trip excluding JavaScript |
|---|---:|---:|---:|---:|---:|
| Context | 1,799 | 163 ms | 1 ms | 27 ms | 235 ms |
| Draw | 1,760 | 40 ms | 6 ms | 114 ms | 362 ms |
| Receipt | 1,760 | 42 ms | 1 ms | 7 ms | 58 ms |
| World state | 255 | 150 ms | 1 ms | 32 ms | 273 ms |

The renderer processes one turn at a time. A slow draw round trip can
hold up the next session's context. Of 59 round trips with over 40 ms
outside the turn, 11 overlapped a delayed host timer. A separate sample
of the renderer's WebContent main thread found 81 of 1,861 samples in
timer-driven full garbage collection. These observations alone do not
locate the missing time in an individual round trip.

## Where the next turn waited

On a private socket, 29 sessions each sent one poll per second. The
WebKit engine drew the native statusline with shimmer at 1×. Ten polls
arrived 4 ms apart, ten more 5 ms apart half a second later, with nine
spaced across the second.
Every poll changed the displayed model label. The client decoded the
ANSI output and required that poll's label within 150 ms. It kept the
arrival schedule even during stalls. Each run had one cold start failure
before the measured interval.

Temporary timestamps at the host write, Swift read, WebKit call, page
entry and reply, native reply and socket write separated the stages.
The page posts its answer to Swift. Separately, WebKit calls the
completion handler for the JavaScript invocation. The native reader
waited for this second signal even after the host had received the
answer and sent the next turn.

In 52 seconds, 57 of 1,508 changed polls failed. All 57 overlapped a
wait of at least 100 ms. Across the 17 such round trips, 2,693 of
2,728 ms elapsed between the next host write and the prior completion.
The previous turn was a context update 16 times and a ping once.
Optimizing the draw or changing the mailbox order would leave this
wait in place.

An experimental build let the socket reader continue once the main
thread submitted the line. Over the same first 52 rounds the client
p99 fell from 151.3 to 77.6 ms. One of 1,508 polls failed. Its reply
spent 148 ms between the page posting it and Swift receiving it. Both
runs kept the original daemon and renderer and produced a fresh answer
for each counted success.

Disabling inactive scheduling on just the renderer page left the same
delay in place. Two 68-second runs with the completion wait still in
place missed 39 of 1,972 polls on the default policy and 79 of 1,972 on
`.none`. Changing the policy alone left the completion wait in place.
This comparison doesn't establish which policy is faster.

The fix for that wait kept the default policy. Swift submits each socket
line on the main thread and listens for failures asynchronously. The host already
waits for the numbered reply before issuing the next turn. The separate
panel control stream still waits for completion. The relay test in
`bar-window-native/tests/relay/run.py` makes the first call's completion
depend on receiving a second line after the first reply.

## When polls arrive together

After installing the socket change, the live daemon and renderer stayed
up from 10:50:38 to 10:52:08 UTC. The daemon counted 2,729 requests and
1,189 hang-ups. There were 1,281 distinct missed poll IDs, 1,111 of
which never started a draw. In this interval the longest draw hop was
46 ms, yet the median context waited 47 ms. The estimated peak number
of contexts entering the mailbox in 150 ms each second rose from a
median of 12 in the earlier live sample to 24. Estimate enqueue time by
subtracting queue, hop and execution times from the turn timestamp.
Twenty-three sessions accounted for 1,146 of the misses.

With the installed helper on a private socket, six changed polls in
62 ms followed by 23 in 87 ms each second returned 1,740 fresh replies
in a minute. The p99 was 66.9 ms and the maximum 88.1 ms. That test
reproduces the timing of the two groups but skips pane discovery.

In the live interval, 46 of the 56 hops over 40 ms overlapped a delayed
host timer. A sample of the daemon caught 469 of 3,971 main-thread
samples in `__posix_spawn`. A subsequent 40-second Node CPU profile
attributed 2.4 seconds of sampled time to spawning `ps` from the pane
foreground check. Sixteen panes had unconfirmed claims. Each repeated
report could launch another process. Even when the result is awaited
asynchronously, starting the child runs on the thread that must read
WebKit's answer. The private run cannot measure that cost.

At 10:56:30 UTC a separate live minute on the same processes recorded
1,005 launches in `subprocesses.byCategory["process-fingerprint"]` and
54 hang-ups in 1,806 requests. That category includes other process
lookups too. The number of misses varied with the burst timing and
machine load.

The host now collects checks for 75 ms and starts one fresh `ps`
listing. Grouping the sampled launch times into 75 ms windows suggested
about three launches per second. Doubling the delay saved fewer than
one additional launch per second. Each pane still checks its own
foreground, ancestry and claims. A later report can recover a failed
lookup, and a check arriving after launch waits for a new listing.

From 11:03:48 to 11:05:18 UTC the combined build kept 29 moving
statuslines, the original daemon and the original helper. It completed
2,639 draws and 2,642 receipts in the trace. Turns can cross either end
of the recording. The surrounding stats reads counted 208 process
fingerprints in 90.6 seconds, down from 1,005 in 60.6 seconds (2.3/s
versus 16.6/s). The same 16 panes still reported unconfirmed claims.
There were 75 hang-ups in 2,728 requests, 68 errors and zero late
arrivals. The hang-up rate was 2.7% versus 3.0% in the comparison
minute. The launch reduction is clear. The live samples still miss the
150 ms goal and cannot establish a precise effect on latency.

Window followers also started 132 times in that 90-second sample.
The daemon log shows a single session reporting from two different
panes in alternation. A change of target retires the session's follower
and starts another. Those launches and the initial follower per session
are separate from the foreground proof.

## Placement on the shared observer

Before switching builds the daemon had 29 live Node window followers
and each had an `awk` child. The daemon had started 2,340 followers in
1,251 seconds. The same session was still alternating between two panes
after the change. The new host read their different printed heights
from one tmux connection, with no placement processes. The old daemon
tried to start the retired command during the brief interval between
replacing the bundle and its automatic restart.

On December 21 from 11:25:28 to 11:26:58 UTC the new daemon and WebKit
helper kept the same PIDs and 29 moving native statuslines. The trace
counted 2,700 context turns, 2,700 requests and 2,700 receipts. The
longest queue wait was 70 ms. The surrounding stats reads, 90.5 seconds
apart, counted 2,730 requests and 2,730 plain completions. There were
zero errors, late arrivals, hang-ups, timeouts or thrown background
tasks. The miss log had no entries in the interval. This measures live
delivery. The private run above checked the text of changed frames.

In the preceding 90-second recording six queue peaks had occurred 15
seconds apart. None of the nine round trips of at least 40 ms without
a corresponding host timer stall across the two earlier live samples
fell outside that phase. The new trace contained one 41 ms round trip
with host timer delay. The evidence establishes that this workload can
meet its budget. It does not isolate the cause of every earlier stall.

The first ten seconds after restart were different. There were 128
hang-ups among 294 requests while the renderers and facts warmed up.
The steady-state trace started at daemon age 25 seconds. During that
trace Node's process launch diagnostics still saw 284 `ps`, 63 Git,
268 tmux, two `launchctl` and one `footprint` launches. These numbers
cover this daemon's own children. They exclude launch attempts before
the trace and commands in other processes.

## First poll in a Git checkout inside tmux

On December 21 a private daemon used two independent Git repositories and
two panes on a private tmux server. Each request changed the displayed
model label. A Node client checked the label after decoding the ANSI
response. A preload recorded the daemon's child process starts and the
socket end callback on the same monotonic clock.

For the second session, with WebKit running, two Git reads and a tmux name
read started 2, 4 and 7 ms after arrival. The configured reply took 65 ms.
With the collector reading cached values until delivery, the new session's
configured two-row reply flushed at 41 ms. The first Git read began 1.05 ms
after the flush, the second at 2.84 ms and tmux at 7.07 ms. The branch was
pending. Both runs returned four more changed frames with the same daemon
and helper PIDs. This pair tests launch ordering. It cannot establish a
typical latency improvement.

The first session on each fresh daemon timed out at 152 ms. Neither counts
as a successful draw. In the second trace the daemon started a Node renderer,
its independent awk guard and WebKit before settling the lost request.
The Git and tmux commands and the fact launcher's own guard followed that
failed write. There was no startup ps or footprint call. The preload sees
Node launches. It cannot count descendants created inside WebKit or by tmux.
See [the accounting boundaries](https://github.com/promptctl/cc-candybar/blob/main/docs/render-path-subprocess-accounting.md).

A separate run used the installed Rust client against the isolated socket.
A macOS process filter watched the client from exec through exit. It
detected a fork in a positive control and none in the four client runs.
The first cold call printed a backup with a timeout. That backup **also
contained the new model label**. The check therefore required both the
label and a prefix present only in the test layout. The first session on
the running service returned both in 38.5 ms including the monitor. Its
environment handshake and output flush preceded the two Git commands,
the tmux name read and the subsequent foreground check. The next two
changed answers took 13.8 and 12.6 ms with the same WebKit process.

## Foreground checks under sustained load

The first clean interval missed a later regression. With 29 moving clients
on the same Mac, a subsequent 90 seconds recorded 2,729 requests, 14
hangups and 293 starts of `ps`. The daemon and WebKit PIDs stayed up.
There were 11 starts within one two-second timeout window. The 75 ms
batch grouped nearby requests but allowed successive listings to overlap.
The spawn trace measured time to *start* each child. It missed the time
those children spent competing for CPU.

One complete listing of 1,962 processes took 2.32 seconds, including
2.13 seconds of system time. Dropping the unused start date took 3.65
seconds and limiting the five fields to processes with terminals took
6.16 seconds. These individual samples under varying load all exceeded
the two-second deadline. They do not isolate the cost of a particular
field or explain every late poll.

The pane check needs one terminal's parents and process groups. On this
host a direct `KERN_PROC_TTY` read took 0.22 ms for one terminal and
3.39 ms in total for 29 distinct terminals with 81 processes. A full
kernel snapshot took about 1 ms but would need filtering and batching.
The per-terminal read fits the common single check and avoids launching
a child. The same private terminal test checks a real foreground process,
rejection on another terminal and handoff to the next session.

## Terminal observations on the WebKit main queue

On December 21 at 21:55 UTC, a five-minute live interval on v1.311.1
with 29 native statuslines recorded 226 hang-ups in 8,999 requests.
The surrounding turn trace had a maximum context hop of 321 ms and a
maximum timed context of 6 ms. A hop includes waiting for the native
main thread to submit the call and to receive the answer.

To isolate that wait, the production relay echoed a line about every
12 ms on a private socket. One unplaced panel observed the ten real
attaching clients. It never opened a document or drew a statusline.
Temporary timestamps at socket read, main queue entry and synchronous
terminal reads showed a 252 ms wait for main during a 260 ms refresh.
Finding the accessible window took 135 ms and measuring its grid took
123 ms. Notifications such as AXUIElementDestroyed reached multiple
observers together. A separate timing of the on-screen window list and
owner lookup reached 88 ms after startup.

The helper now registers and handles Accessibility events, samples
terminal geometry and retires observers on one shared observation
thread. The main thread supplies display metadata and owns the panels.
Window order is read asynchronously, with at most one query per panel.
A move, hide or newly completed drawing invalidates an outstanding result.

In two 105-second echo intervals, both helpers located one measured
visible grid and nine hidden tabs. The original answered 7,168 echoes
with p99 12.3 ms and maximum 339.6 ms. The candidate answered 7,718
with p99 1.8 ms and maximum 20.6 ms. Each echo waited for the previous
reply. This isolates the bridge and leaves the actual statusline and
its 150 ms budget to the changed-label and live checks.

The candidate also ran the 29-session changed-label schedule above for
52 seconds, checking a configured template prefix and the current label.
The first cold-start request timed out during setup. All 1,508 measured
requests returned both strings in budget, with p99 54.4 ms and maximum
78.2 ms. The daemon and helper PIDs remained stable.

## Suspension between socket replies

With the completion wait gone and terminal observations off main,
the detached renderer still served 29 live sessions on v1.313.0.
In 15 seconds, 101 of 1,503 main-thread samples caught WebKit
preparing to suspend. Of those, 96 were in a synchronous call to
RunningBoard for remaining runtime that can delay the next socket turn.

On macOS 14 and later the socket owner uses normal scheduling
(`.none`) even when detached. The panel opener keeps WebKit's default.
In a private echo with no viewers, switching only this preference
removed the prepare-to-suspend calls from the sample. Across 891
echoes per setting, p99 went from 16.5 to 6.4 ms.

Three private helpers then echoed concurrently for 102 seconds under
heavy load. Each started with the same ten terminal viewers and waited
37 ms after a reply before sending its next request. All reported a
visible grid and nine hidden tabs. The candidate also reported one
unavailable viewer. The viewer events had no timestamps.

| Build | Echoes | p99 | Over 150 ms | Maximum |
|---|---:|---:|---:|---:|
| v1.311.1 | 2,057 | 109.9 ms | 17 | 848.1 ms |
| v1.313.0 | 2,091 | 70.2 ms | 14 | 719.0 ms |
| v1.313.0 with normal scheduling | 2,156 | 64.8 ms | 9 | 584.5 ms |

These are bridge round trips. The helpers do no panel painting or
statusline drawing. The sample cannot attribute an individual long wait.

## Waiting for the terminal socket

Five warmed sessions missed a poll in the same second on v1.327.1.
The 119 ms draw ended about 400 ms before the next queue formed. Two
context exchanges took 35 and 63 ms, including 19 and 54 ms outside the
renderer turns. Another 17 ms elapsed between them. Those wall times alone
cannot identify a blocked thread or tell how much CPU it used.

The helper used to wait for separate dispatch workers to read each message
and write each answer. Its JavaScriptCore run loop now handles both directly.
In an isolated Mac helper, occupying the reply queue for 54 ms as one
session changed left a second session queued for 57 ms. It missed its
remaining 47 ms. With the same queue occupied and the new transport, the
second session received changed text and a working action in 4.8 ms. The
action changed only that session. This reproduces a way to lose the poll.
The original worker schedule is unknown.

With 28 warmed sessions changing once per second for 20 seconds, both
helpers delivered all 560 first attempts. The p95 went from 8.7 to 6.6 ms
in this sample. The renderer still runs one turn at a time. With a separate
119 ms pause inside a draw, another session received its own clickable frame
in 138 ms with the full 150 ms budget. A client with only 47 ms left missed.

In `poll-misses.log`, compare `turnMs` with `threadCpuMs` on a WebKit turn.
The latter counts CPU on the renderer thread during the answer. In the
short-budget pause probe the pair was 126 and 3.45 ms. `hopMs` covers the
rest of the exchange, including encoding, transport and decoding.
`hostThreadCpuMs` covers all host thread activity during the round trip,
including work for other sessions. It can overlap the renderer's work.
`gapMs` and `gapHostThreadCpuMs` describe the interval after the preceding
top-level turn landed when more work was already queued. A missing CPU
measurement is unknown. A large wall-to-CPU difference alone cannot
distinguish a blocking call from time waiting to run.

## How to check a live interval

1. Read `cc-candybar daemon-stats --json` at both ends. Check the build,
   daemon PID, WebKit PID, active client ages and renderer activity.
   Look for exits and starts in `daemon.log`. A down or replaced renderer
   invalidates a steady-state comparison.
2. Difference request counters, including `errored`, `hungUpOn`,
   `arrivedLate` and `timedOut`. The counters can overlap. The duration
   percentiles cover the daemon lifetime and cannot be subtracted.
3. Read `poll-misses.log` and its rotations for the interval. Count each
   poll ID once per daemon. A turn can appear in many waiting polls'
   mailbox histories. Count it once per renderer and start time. A missing
   turn duration means no duration was observed.
4. Compare changed frames as well as cache hits. Check that the renderer
   actually produced the expected new content before counting a fast reply.
   A client's local backup statusline can appear during a daemon failure.
5. Difference `subprocesses.byCategory` and divide by elapsed time
   between the reads. The counter covers the daemon's metered launcher.
   Early startup and child processes' own launches require separate
   observation.
