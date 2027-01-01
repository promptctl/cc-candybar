# Signal Foundry · X35 Measurement Harness

Measures first usable input, visible presentation cadence, latency, slow-motion physical eligibility, secondary view removal during submission, one-hour quiet rest/wake and final resource release for the installed V12 fitted board (`@promptctl/candymotion`).

## Deterministic reducer and correlation tests

```sh
node --test scripts/bench/signal-foundry/report.test.mjs scripts/bench/signal-foundry/run.test.mjs scripts/bench/signal-foundry/memory-evidence.test.mjs scripts/bench/signal-foundry/artwork-hash.test.mjs
```

These prove:
- On macOS, the native capture hash distinguishes red, green and blue changes inside the artwork crop. Alpha, row padding and pixels outside the crop do not affect it. The native fixture is skipped on other platforms.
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

## Replay independently attributed memory

The runner records the launched process tree's RSS for diagnosis. That tree does
not identify shared WebKit services or GPU allocations. Collect an independent
physical-footprint and GPU attribution trace during the run, using the host's
profiling tools. Review the trace to separate the application's process family,
shared WebKit services and GPU allocations without double counting. Record a
paired clock observation that maps the trace timestamps to the capture's
`host-monotonic-ms` clock. The capture cannot certify memory until that evidence
is supplied and reviewed.

Export the attributed measurements as `footprint-csv-v1` with the exact header
`ms,role,mib`. Use the roles `process-family`, `shared-webkit` and `gpu`.
Each timestamp needs one row for each role. Convert the profiler's timestamps
to the capture's host clock using the recorded clock alignment. Preserve the
original profiler export alongside the converted CSV. Include samples throughout
the active interval, at least every 10 seconds and within 10 seconds of both
ends. Zero is valid for a measured absence of allocations.

Create a JSON evidence file alongside the source files. Its fields are shown
below. Replace the example values with the actual capture and measurements.

```json
{
  "revision": "<full commit from manifest.json>",
  "captureSha256": "<sha256 of events.jsonl>",
  "clock": "host-monotonic-ms",
  "scope": "disjoint-physical-footprint",
  "method": "<profiler, process identities and attribution method>",
  "clockAlignment": "<paired timestamps and conversion used>",
  "sources": [
    {
      "path": "<exported trace file relative to this JSON>",
      "sha256": "<sha256 of the trace file>",
      "format": "footprint-csv-v1",
      "roles": ["process-family", "shared-webkit", "gpu"],
      "original": {
        "path": "<original profiler export>",
        "sha256": "<sha256 of the original export>"
      }
    }
  ]
}
```

The CSV contains the values used by the report. An illustrative excerpt looks
like this.

```csv
ms,role,mib
123,process-family,100
123,shared-webkit,20
123,gpu,30
```

Use multiple sources when the categories come from separate exports. Replay
into a new directory with

```sh
node scripts/bench/signal-foundry/replay-memory.mjs CAPTURE_DIR EVIDENCE_JSON NEW_DIR
```

Replay checks the revision, capture and source hashes, category coverage and
sample timing. It derives memory totals from the CSV, copies the source and
original profiler exports, and keeps the original event stream.
The report still applies all timing, hardware and duration gates. A human must
verify the trace's attribution and clock conversion. The replay checks their
declared provenance and coverage and cannot infer those facts from RSS.
