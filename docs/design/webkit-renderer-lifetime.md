# WebKit renderer lifetime

A configured engine needs a GUI peer that owns a retained WKWebView for that engine's lifetime. The session follower owns placement. Opening a panel attaches a view for its session. Closing it releases the view and its DOM subscriptions. The renderer continues receiving host requests for configured surfaces. A crash or disconnect ends that generation. The host reports unavailability, reconnects a new generation, and sends the last committed session input before resuming delivery.

## What can share state

The native probe opens the production WindowPanel with a local page. Constructing another WKWebView from its configuration gave a fresh global without an opener or access to the renderer. A same-origin auxiliary view created by the owner's window.open and WKUIDelegate did have an opener. Its JavaScript global and document were distinct. The owner assigned its store to that global, confirmed JavaScript object identity, mutated the store in place and drew the updated revision into the child document. Two attach/close cycles preserved the owner's identity. The terminal-style test reads carry a unique nonce, session, revision and pending edit.

Use this relationship to mount a view for each selected session, under the renderer's own component tree. A React portal can target the related document. Scope selections and gesture handlers by session, release the portal on close and limit the delegate to an auxiliary blank document opened by its trusted local owner. Creating a WKWebView with the same configuration alone cannot attach a panel to the store.

The probe kills only its own GUI process after closing and reopening the panel. Its host observes EOF and restarts the GUI with the committed revision. The replacement reports a different JavaScript identity and the same pending edit. The product relay must associate replies and attached panels with the current generation. It must distinguish an unanswered request from a successfully painted frame.

## Background service

A terminal draw arrives through the host and native message boundary. It must work with every window closed. A visual animation belongs to the visible document's display clock. The two must be scheduled independently. On macOS 26.3 on battery, a retained view using the default inactive scheduling policy answered fresh requests after 30 seconds detached, with and without an activity assertion. Its page produced zero animation callbacks during those detached observations.

WebKit exposes inactiveSchedulingPolicy from macOS 14. Its default is suspend when idle and detached. The probe compares that default with throttle and none. The existing app targets macOS 12, where the optional API is unavailable. Keep host turns event-driven and bounded by the transport deadline across all supported versions. Use measurements before spending battery on an activity assertion or relying on a background timer. [WKPreferences documentation](https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy-swift.property)

## Observations

On an M2 Max running macOS 26.3 and SDK 26.5, on battery with the desktop locked, each condition left the retained owner detached for 120 seconds. The first terminal request after that interval had a one-second deadline. All six first requests returned their own nonce and current state. The table reports one cold observation per condition. The timer requested a callback every 100 ms. Counts exclude callbacks executed at or after the wake request.

| Inactive policy | GUI activity assertion | First terminal reply | Idle timer callbacks | Idle animation callbacks |
| --- | --- | ---: | ---: | ---: |
| Default | Off | 1.95 ms | 3 | 0 |
| Default | On | 3.29 ms | 4 | 0 |
| Throttle | Off | 1.40 ms | 120 | 0 |
| Throttle | On | 148.45 ms | 119 | 0 |
| None | Off | 1.11 ms | 120 | 0 |
| None | On | 0.99 ms | 120 | 0 |

The native GUI's process-suppression flag was clear before each cold read. This run observed WebKit background throttling without observing App Nap in that process. Across all phases, all 90 post-idle requests arrived within their deadline. Each replacement restored the host revision and each detached owner remained available after its auxiliary panel closed.

The unlocked macOS 26.7.2 CI desktop provided the visibility control. Each policy/activity pair registered page animation callbacks with the owner presented, zero during full occlusion and callbacks again after reopening. The first CI pass also caught an asynchronous AppKit occlusion notification. The driver waits for WindowServer and AppKit to confirm ordering before starting each sample. CI retains its report and event trace alongside the check. [Initial visibility experiment](https://github.com/promptctl/cc-candybar/actions/runs/48102885738)

Use the default scheduling policy and a host-driven request while the owner is detached. These measurements support that choice on the measured releases. Keep the one-second probe deadline visible, recheck on the oldest supported OS, and drive visible animation from the visible child's clock. The assert-on, throttle case illustrates how much a single wake can vary even when it succeeds.

## Reproduce

Run the WebKit panel lifetime suite locally on a Mac with an unlocked display, Xcode command line tools, Python 3, tmux and Google Chrome. Set `CHROME_BIN` if Chrome is installed elsewhere. The fixtures open and cover windows, so leave the display free during the run.

```sh
pnpm install --frozen-lockfile
pnpm test:webkit
```

The command builds the bundle and helpers, checks panel lifetime, stacking and relay recovery, then runs the packaged renderer tests and replays their recordings in headless Chrome. Pull requests and the regular test commands leave the visible suite out.

The command prints a fresh results directory before building. It keeps `lifetime/report.json` and `lifetime/trace.jsonl` there, alongside the [wheel metrics, window recording and live checkpoints](../../scripts/bench/visible-window/README.md#trace-the-production-wheel). Copy the results out of temporary storage to keep them between runs.

The report contains power source, OS, commit, native and JavaScript identities, request latency, timer and animation counts. The trace retains individual requests and replies. Each case measures visible, fully covered, ordered out, detached/closed and reopened states. The covering panel is opaque and contains the target in WindowServer order. Reopening attaches the retained view to a fresh window. Each case then kills the peer and initializes a replacement. A host-side read of the native process suppression flag samples the GUI peer while idle, before the first terminal request wakes it. This flag describes the GUI process. WebContent has its own scheduler.

The probe requires observed animation callbacks during visible phases. Check `dwell` and `detached` in `report.json` before comparing runs. These probes measure service and recovery. They cannot establish physical display refresh or end-to-end statusline latency.
