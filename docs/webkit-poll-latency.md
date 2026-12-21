# WebKit statusline latency

The native client gives a poll 150 ms, including connection and any retry
with the session environment. A useful answer must arrive in time and carry
the current statusline. A quick error leaves the user without a working bar.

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
In 237 the host first read the poll after its deadline. These groups can
overlap. The median context turn in the missed polls ran for 1 ms and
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
