# Signal Foundry · X35 Measurement Harness

Measures first usable input, visible presentation cadence, latency, slow-motion physical eligibility, secondary view removal during submission, one-hour quiet rest/wake and final resource release for the installed V12 fitted board (`@promptctl/candymotion`).

## Deterministic reducer and correlation tests

```sh
node --test scripts/bench/signal-foundry/report.test.mjs scripts/bench/signal-foundry/run.test.mjs
```

These prove:
- Half-open rolling 1-second windows evaluate entry and exit boundaries.
- A 50 ms stall fails pacing independently of rolling fresh cadence.
- Halving a 60 fps stream by duplication fails fresh cadence (`30/s < 60/s`).
- Delaying 3 of exactly 200 inputs by 100 ms fails visible p99 alone.
- Inverted chronology, missing opportunity coverage, smoke runs, virtual 60 Hz claiming 120 Hz reference, and uncalibrated capture always yield `status: "unverified"` and `certified: false`.
- Commanded pointer movement is matched to its OS timestamp and position. Incidental movement remains in the trace and invalidates the run if it changes the board.

The mounted browser control test exercises the displayed Foundry routes and the independently fitted workload through trusted input. Build the library first and make Chrome available through `CANDYMOTION_CHROME` if it is installed outside the standard locations.

```sh
npm --prefix packages/motion-v2 run build
node --test scripts/bench/signal-foundry/board-browser.test.mjs
```

## Native WebKit and standalone browser runs (macOS)

```sh
# 8-second smoke capture (always flagged unverified: smoke cannot certify 5-minute limits)
node scripts/bench/signal-foundry/run.mjs native reference120 /tmp/sf-native-smoke --smoke
node scripts/bench/signal-foundry/run.mjs browser fixed60 /tmp/sf-browser-smoke --smoke

# Full 5-minute capture (requires Screen Recording + Accessibility permissions)
node scripts/bench/signal-foundry/run.mjs native reference120 /tmp/sf-native-ref120
node scripts/bench/signal-foundry/run.mjs browser reference120 /tmp/sf-browser-ref120
node scripts/bench/signal-foundry/run.mjs native fixed60 /tmp/sf-native-fixed60
node scripts/bench/signal-foundry/run.mjs browser fixed60 /tmp/sf-browser-fixed60
```

Each run packs and installs `@promptctl/candymotion` into an isolated temporary directory with the pinned Rapier solver. Both hosts paint the public Foundry projection beside the V12 fitted and printed workload (`measured-board.ts` and `measured-board-host.ts`). Input resolves against the completed picture and the reported route identifies the actual dispatched carrier. The local effect receiver records a dispatch receipt before acknowledging it to the host. The report checks that the acknowledgment belongs to the accepted route. A separate Swift process captures WindowServer `displayTime` and `CADisplayLink` opportunities. The run writes `events.jsonl`, `normalized.jsonl`, `manifest.json`, and `report.json`.

Any missing calibration, hardware mismatch (such as non-standard AC power mode or virtual display), incomplete capture, or unattributed GPU memory leaves `status: "unverified"`, `certified: false`, and explicit `missing` reasons.
