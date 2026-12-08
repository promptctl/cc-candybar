# WebKit renderer lifetime

A configured engine needs a GUI peer that owns a retained WKWebView for that engine's lifetime. The session follower owns placement. Opening a panel attaches a view for its session. Closing it releases the view and its DOM subscriptions. The renderer continues receiving host requests for configured surfaces. A crash or disconnect ends that generation. The host reports unavailability, reconnects a new generation, and sends the last committed session input before resuming delivery.

## What can share state

The native probe opens the production WindowPanel with a local page. Constructing another WKWebView from its configuration gave a fresh global without an opener or access to the renderer. A same-origin auxiliary view created by the owner's window.open and WKUIDelegate did have an opener. Its JavaScript global and document were distinct. The owner assigned its store to that global, confirmed JavaScript object identity, mutated the store in place and drew the updated revision into the child document. Two attach/close cycles preserved the owner's identity. The terminal-style test reads carry a unique nonce, session, revision and pending edit.

Use this relationship to mount a view for each selected session, under the renderer's own component tree. A React portal can target the related document. Scope selections and gesture handlers by session, release the portal on close and limit the delegate to an auxiliary blank document opened by its trusted local owner. Creating a WKWebView with the same configuration alone cannot attach a panel to the store.

The probe kills only its own GUI process after closing and reopening the panel. Its host observes EOF and restarts the GUI with the committed revision. The replacement reports a different JavaScript identity and the same pending edit. The product relay must associate replies and attached panels with the current generation. It must distinguish an unanswered request from a successfully painted frame.

## Background service

A terminal draw arrives through the host and native message boundary. It must work with every window closed. A visual animation belongs to the visible document's display clock. The two must be scheduled independently. On macOS 26.3 on battery, a retained view using the default inactive scheduling policy answered fresh requests after 30 seconds detached, with and without an activity assertion. Its page produced zero animation callbacks during those detached observations.

WebKit exposes inactiveSchedulingPolicy from macOS 14. Its default is suspend when idle and detached. The probe compares that default with throttle and none. The existing app targets macOS 12, where the optional API is unavailable. Keep host turns event-driven and bounded by the transport deadline across all supported versions. Use measurements before spending battery on an activity assertion or relying on a background timer. [WKPreferences documentation](https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy-swift.property)

## Reproduce

On a logged-in Mac with an unlocked display, run the following command with a fresh output directory.

```sh
python3 bar-window-native/tests/lifetime/run.py /tmp/candybar-webkit-lifetime --dwell 2 --detached 120
```

The report contains power source, OS, commit, native and JavaScript identities, request latency, timer and animation counts. The trace retains individual requests and replies. Each case measures visible, fully covered, ordered out, detached/closed and reopened states. The covering panel is opaque and contains the target in WindowServer order. Reopening attaches the retained view to a fresh window. Each case then kills the peer and initializes a replacement. A host-side read of the native process suppression flag samples the GUI peer while idle, before the first terminal request wakes it. This flag describes the GUI process. WebContent has its own scheduler.

Use `--background-only` on a locked desktop to verify service and recovery. The report still records visibility and covering-window evidence for each case. The full command requires an unlocked display and observed animation callbacks during visible phases. Neither command measures physical display refresh or end-to-end statusline latency. The visible-window benchmark and the production engine checkpoint measure those separately.
