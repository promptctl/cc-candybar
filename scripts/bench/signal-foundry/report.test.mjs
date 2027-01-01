import test from "node:test";
import assert from "node:assert/strict";
import { analyze, finalizeVerdict, rollingMinimum } from "./report.mjs";

const start = 1000,
  end = start + 300000;

// [LAW:behavior-not-structure] Both hosts have an independent opportunity
// stream. Use a 59.94 Hz control so a hard-coded 60-count test cannot pass.
function fixture(mode = "reference120", stride = 1) {
  const fixed = mode === "fixed60",
    hz = fixed ? 60000 / 1001 : 120;
  const periodMs = 1000 / hz;
  const config = {
    mode,
    cadenceMs: periodMs * stride,
    host: fixed ? "browser" : "native",
    machine: "M4 Max on mains standard power",
    display: fixed ? "fixed" : "built-in-2x",
    revision: "release-fixture",
    environment: {
      os: "macOS",
      browser: fixed ? "Chrome" : "WebKit",
      fonts: "board",
      dimensions: [1210, 600],
    },
    calibration: {
      clock: "monotonic",
      capture: "windowserver",
      periodMs,
      hz,
      errorMs: 0.1,
    },
  };
  const events = [];
  function record(kind, ms, fields = {}) {
    events.push({ kind, ms, ...fields });
  }
  record("open", 0);
  record("active", start, { name: "board", end });
  record("rateSwitch", start + 60000, { rate: 0.045 });
  record("rateSwitch", start + 120000, { rate: 1 });
  for (let phase = 0; phase < 30; phase++) {
    const ms = start + phase * 10000;
    record("interrupt", ms, { phase });
    record("dispatch", ms + 100, { phase });
    record("memory", ms + 500, { mib: 1536, gpuAttributed: true });
  }
  function press(input, inputKind, ms, accepted = true) {
    const surface = inputKind === "wheel" || input % 2 ? "workload" : "foundry";
    record("input", ms, { input, inputKind, surface, domMs: ms + 1 });
    if (accepted) record("accept", ms + 2, { input, routeId: "route-" + input });
  }
  press(201, "key", 50);
  press(202, "press", 100, false);
  press(203, "wheel", 150);
  const submissions = new Map();
  function picture(slot, ms) {
    const scene = slot + 1;
    record("opportunity", ms, { slot });
    if (slot > 0 && (slot - 1) % stride) {
      record("captureStatus", ms, { slot, status: "idle" });
      return;
    }
    record("layout", ms - 3);
    const work = Math.max(0, Math.floor((ms - start) / 10000));
    record("prepare", ms - 2, {
      scene,
      work: {
        foundrySteps: work,
        foundryDispatches: work,
        foundryRefits: work,
        foundryResizes: work,
        foundryReopens: work,
        foundrySubmissions: scene * 2,
        foundryCompletions: work,
      },
    });
    const s = {
      scene,
      fingerprint: "render" + scene,
      revision: scene,
      tick: Math.floor(
        (ms - Math.max(0, Math.min(60000, ms - start - 60000)) * 0.955) / 10,
      ),
      responses: [],
      physical: [],
    };
    record("submit", ms - 1, s);
    submissions.set(slot, s);
    record("present", ms, {
      slot,
      scene: String(scene),
      pixels: "seen" + scene,
      status: "complete",
    });
    if (slot === 1) record("viewRemoved", ms - 0.5, { scene });
  }
  picture(0, 500);
  submissions.get(0).responses.push(201, 203);
  const time = (i) => start + i * periodMs;
  let n = 0;
  while (time(n) < end) {
    picture(n + 1, time(n));
    n++;
  }
  record("rest", end, {
    quietSimulationMs: 3600000,
    physicalSteps: 0,
    recurringDraws: 0,
    wakeVerified: true,
  });
  picture(n + 1, end + 10);
  record("release", end + 20);
  for (let id = 0; id < 200; id++) {
    const i = 12 + id * (fixed ? 90 : 180);
    const ms = time(i) - 5,
      kind = ["press", "move", "wheel", "key"][id % 4];
    press(id, kind, ms);
    submissions.get(i + 1).responses.push(id);
    if (kind !== "press") continue;
    const slow = ms >= start + 60000 && ms < start + 120000;
    const eligible = ms + (slow ? 222.2 : 10);
    record("eligible", eligible, { input: id, delayMs: slow ? 10 / 0.045 : 0 });
    const j = Math.ceil((eligible + 1 - start) / (stride * periodMs)) * stride;
    submissions.get(j + 1).physical.push(id);
    record("effectReceipt", ms + 400, { input: id, routeId: "route-" + id, name: "dispatch" });
    record("external", ms + 500, { input: id, routeId: "route-" + id });
  }
  return { config, events };
}

function modify(change, mode = "reference120", stride = 1) {
  const { config, events } = fixture(mode, stride);
  change(events, config);
  return analyze(events, config);
}

test("rolling half-open windows include both sides of every change and both ends", () => {
  assert.equal(rollingMinimum([0, 500, 1000, 1500], 0, 2000), 2);
  assert.equal(rollingMinimum([0, 500, 1500], 0, 2000), 1);
  assert.equal(rollingMinimum([0, 1, 1500, 1501], 0, 2000), 0);
  assert.equal(rollingMinimum([999], 0, 999), null);
});

for (const mode of ["reference120", "fixed60"]) {
  test(
    mode +
      " completes five minutes, with cold command, three rates and a later physical result",
    () => {
      const { config, events } = fixture(mode);
      const r = analyze(events, config);
      assert.deepEqual(
        [r.status, r.certified, r.calibrationStatus, r.missing, r.failures],
        ["pass", true, "calibrated", [], []],
      );
      assert.equal(r.lifetimeMs.firstUsableKey, 52);
      assert.ok(r.lifetimeMs.firstUsablePointer > r.lifetimeMs.firstPicture);
      assert.equal(r.stages.layoutToPrepareMs?.p95, 1);
      assert.equal(r.stages.prepareToSubmitMs?.p95, 1);
      assert.equal(r.stages.submitToVisibleMs?.p95, 1);
      assert.equal(r.latency.admissionMs?.p95, 1);
      assert.equal(r.latency.inputs, 200);
      assert.equal(r.latency.externalMs?.p95, 500);
      const phase = r.phases[0];
      assert.equal(phase.missed, 0);
      assert.equal(phase.minimumRollingSecond, mode === "fixed60" ? 59 : 120);
      const slow = phase.playback[1];
      assert.equal(slow.rate, 0.045);
      assert.equal(slow.latency.visibleMs.p99, 5);
      assert.ok(slow.latency.physicalMs.p99 > 220);
    },
  );
}

test("an external acknowledgment needs the matching receiver's receipt", () => {
  const missing = modify((events) => {
    events.find((e) => e.kind === "effectReceipt").routeId = "another-route";
  });
  assert.equal(missing.certified, false);
  assert.ok(missing.missing.includes("external completion belongs to the accepted displayed route"));
  const refused = modify((events) => {
    events.push({ kind: "externalFailure", ms: start + 1, reason: "receiver refused" });
  });
  assert.equal(refused.certified, false);
  assert.ok(refused.missing.includes("external effect delivery"));
});

test("cross-process receipt ordering respects the measured clock uncertainty", () => {
  function setReceiptOffset(events, delta) {
    const receipt = events.find((e) => e.kind === "effectReceipt");
    assert.ok(receipt);
    const accepted = events.find((e) => e.kind === "accept" && e.input === receipt.input);
    assert.ok(accepted);
    receipt.ms = accepted.ms + delta;
  }
  const within = modify((events) => setReceiptOffset(events, -0.05));
  assert.ok(!within.missing.includes("external completion belongs to the accepted displayed route"));
  const outside = modify((events) => setReceiptOffset(events, -0.2));
  assert.ok(outside.missing.includes("external completion belongs to the accepted displayed route"));
});

test("a 50 ms stall fails pacing while every rolling second still clears 60", () => {
  const r = modify((events) => {
    for (const e of events)
      if (e.kind === "present" && e.slot > 373 && e.slot < 379)
        e.pixels = "seen374";
  });
  assert.equal(r.status, "fail");
  assert.equal(r.certified, false);
  assert.equal(r.calibrationStatus, "calibrated");
  assert.equal(r.phases[0].longestStallMs, 50);
  assert.ok(r.failures.includes("board: pacing"));
  assert.ok(!r.failures.includes("board: fresh cadence"));
});

test("60 fresh pictures/s become 30 when every other new marker repeats the picture", () => {
  const { events, config } = fixture("reference120", 2);
  const control = analyze(events, config);
  assert.equal(
    control.status,
    "pass",
    JSON.stringify([control.failures, control.missing]),
  );
  assert.equal(control.phases[0].minimumRollingSecond, 60);
  for (const e of events)
    if (e.kind === "present" && e.slot % 4 === 3)
      e.pixels = "seen" + (e.slot - 1);
  const r = analyze(events, config);
  assert.equal(r.phases[0].minimumRollingSecond, 30);
  assert.equal(r.phases[0].fresh, 9000);
  assert.ok(r.failures.includes("board: fresh cadence"));
});

test("moving unrelated pixels over frozen submitted content cannot earn another fixed slot", () => {
  const r = modify((events) => {
    events.find((e) => e.kind === "submit" && e.scene === 302).fingerprint =
      "render301";
  }, "fixed60");
  assert.equal(r.status, "fail");
  assert.equal(r.certified, false);
  assert.equal(r.phases[0].missed, 1);
  assert.equal(r.presentations.repeated, 1);
});

test("three 100 ms later responses among 200 fail visible p99 alone on a smooth board", () => {
  const r = modify((events) => {
    const delayed = events.filter(
      (e) => e.kind === "submit" && [1, 2, 3].includes(e.responses[0]),
    );
    for (const e of delayed) {
      const later = events.find(
        (s) => s.kind === "submit" && s.scene === e.scene + 12,
      );
      later.responses.push(e.responses.pop());
    }
  });
  assert.equal(r.status, "fail");
  assert.equal(r.latency.inputs, 200);
  assert.equal(r.latency.visibleMs?.p95, 5);
  assert.equal(r.latency.visibleMs?.p99, 105);
  assert.ok(r.failures.includes("input visible latency"));
  assert.ok(!r.failures.includes("input acceptance latency"));
  assert.ok(!r.failures.includes("board: pacing"));
});

test("one late acceptance in the slow section fails its tail even if the aggregate passes", () => {
  const r = modify((events) => {
    const press = events.find((e) => e.kind === "accept" && e.input === 42);
    const original = events.find(
      (e) => e.kind === "submit" && e.responses.includes(42),
    );
    const later = events.find(
      (e) => e.kind === "submit" && e.scene === original.scene + 3,
    );
    press.ms += 25;
    later.responses.push(original.responses.pop());
  });
  assert.equal(r.status, "fail");
  assert.equal(r.latency.acceptanceMs?.p99, 2);
  assert.equal(r.phases[0].playback[1].latency.acceptanceMs.p99, 27);
  assert.deepEqual(r.failures, ["board 0.045× #2: input acceptance latency"]);
});

test("a response first seen after the active window still belongs to the initiating input", () => {
  const r = modify((events) => {
    events.push(
      { kind: "input", ms: end - 3, domMs: end - 2, input: 204, inputKind: "key" },
      { kind: "accept", ms: end - 1, input: 204 },
    );
    events.findLast((e) => e.kind === "submit").responses.push(204);
  });
  assert.equal(r.status, "pass");
  assert.equal(r.certified, true);
  assert.equal(r.latency.visibleMs?.max, 13);
});

test("inverted acceptance, unsubmitted feedback and stale physical results earn no response", () => {
  const r = modify((events) => {
    const accept = events.find((e) => e.kind === "accept" && e.input === 0);
    accept.ms += 4;
    events.find((e) => e.kind === "present" && e.slot === 15).responses = [3];
    events.find((e) => e.kind === "submit" && e.physical.includes(40)).physical =
      [];
  });
  assert.equal(r.status, "unverified");
  assert.equal(r.certified, false);
  assert.ok(
    r.missing.includes(
      "accepted or eligible command before its submitted response",
    ),
  );
  assert.ok(r.missing.includes("response IDs match submission"));
  assert.ok(r.failures.includes("missing physical consequence"));
  assert.equal(r.latency.absentVisible, 1);
});

test("missing capture or calibration leaves incomplete smoke evidence unverified and uncalibrated", () => {
  const r = analyze(
    [
      { kind: "active", name: "smoke", ms: 1000, end: 9000 },
      { kind: "input", ms: 1200, domMs: 1201, input: 1, inputKind: "press" },
      { kind: "captureStatus", ms: 1202, status: "unavailable" },
    ],
    { mode: "fixed60" },
  );
  assert.equal(r.status, "unverified");
  assert.equal(r.certified, false);
  assert.equal(r.calibrationStatus, "uncalibrated");
  assert.equal(r.calibration, null);
  assert.ok(
    r.missing.includes("calibrated WindowServer capture and monotonic clock"),
  );
  assert.ok(r.missing.includes("smoke: incomplete capture"));
  assert.equal(r.latency.absentVisible, 1);
  assert.ok(r.failures.includes("input visible latency"));
  const empty = analyze([]);
  assert.equal(empty.status, "unverified");
  assert.equal(empty.certified, false);
  assert.equal(empty.calibrationStatus, "uncalibrated");
});

test("finalizeVerdict makes an uncalibrated certified pass unrepresentable", () => {
  const forced = finalizeVerdict({
    calibrationStatus: "uncalibrated",
    calibration: null,
    missing: [],
    failures: [],
  });
  assert.equal(forced.status, "unverified");
  assert.equal(forced.certified, false);
  assert.equal(forced.calibrationStatus, "uncalibrated");
  assert.ok(
    forced.missing.includes(
      "calibrated WindowServer capture and monotonic clock",
    ),
  );
});

test("a cold pointer press accepted before first picture fails its control", () => {
  const r = modify((events) => {
    events.push({ kind: "accept", ms: 102, input: 202 });
    events.find((e) => e.kind === "submit" && e.scene === 1).responses.push(202);
  });
  assert.equal(r.status, "fail");
  assert.equal(r.certified, false);
  assert.ok(r.failures.includes("pointer accepted without a displayed target"));
});

test("a five-minute fixed run cannot be established from a single declared opportunity", () => {
  const { config, events } = fixture("fixed60");
  const r = analyze(
    events.filter(
      (e) => !["opportunity", "present"].includes(e.kind) || e.slot <= 1,
    ),
    config,
  );
  assert.equal(r.status, "unverified");
  assert.equal(r.certified, false);
  assert.ok(r.missing.includes("board: calibrated opportunity coverage"));
  assert.equal(r.phases[0].missed, 0);
});

test("a virtual 60 Hz run cannot certify the built-in 120 Hz reference", () => {
  const r = modify((_events, config) => {
    config.mode = "reference120";
    config.display = "non-reference";
    config.calibration.hz = 120;
  }, "fixed60");
  assert.equal(r.status, "unverified");
  assert.equal(r.certified, false);
  assert.equal(r.calibrationStatus, "uncalibrated");
  assert.equal(r.calibration, null);
  assert.ok(r.missing.includes("M4 Max built-in 120 Hz 2× reference"));
  assert.ok(
    r.missing.includes("calibrated WindowServer capture and monotonic clock"),
  );
});

test("250 ms missing at each end is visible even with perfect middle pacing", () => {
  const { config, events } = fixture();
  const r = analyze(
    events.filter(
      (e) =>
        e.kind !== "present" ||
        e.ms < start ||
        e.ms >= end ||
        (e.ms >= start + 250 && e.ms < end - 250),
    ),
    config,
  );
  assert.equal(r.status, "unverified");
  assert.equal(r.phases[0].uncaptured, 60);
  assert.ok(r.phases[0].gapsMs.max < 9);
  assert.ok(r.phases[0].longestStallMs >= 250);
  assert.ok(r.failures.includes("board: pacing"));
});

test("a reference stream without opportunities cannot establish coverage", () => {
  const { config, events } = fixture();
  const r = analyze(
    events.filter((e) => e.kind !== "opportunity"),
    config,
  );
  assert.equal(r.status, "unverified");
  assert.ok(r.missing.includes("board: calibrated opportunity coverage"));
  assert.equal(r.presentations.fresh, 0);
});

test("a duplicate slot cannot conceal a dropped capture or an out-of-order submission", () => {
  const r = modify((events) => {
    events.find((e) => e.kind === "present" && e.slot === 600).slot--;
    events.find((e) => e.kind === "submit" && e.scene === 1101).ms += 2;
  });
  assert.equal(r.status, "unverified");
  assert.equal(r.presentations.invalid, 2);
  assert.equal(r.phases[0].uncaptured, 2);
});

test("late slow motion fails even with prompt feedback and a healthy overall percentile", () => {
  const r = modify((events) => {
    const shown = events.find(
      (e) => e.kind === "submit" && e.physical.includes(40),
    );
    events
      .find((e) => e.kind === "submit" && e.scene === shown.scene + 30)
      .physical.push(shown.physical.pop());
  });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.failures, ["board 0.045× #2: slow physical response"]);
  assert.equal(r.latency.visibleMs?.max, 5);
});

test("omitting a required rate, interruption or last-user release cannot certify delivery", () => {
  const { events, config } = fixture("fixed60");
  const r = analyze(
    events.filter(
      (e) =>
        e.kind !== "rateSwitch" &&
        e.kind !== "release" &&
        !(e.kind === "interrupt" && e.phase === 12),
    ),
    config,
  );
  assert.equal(r.status, "unverified");
  assert.ok(r.missing.includes("0.045× press with a physical result"));
  assert.ok(r.missing.includes("interruption and dispatch every ten seconds"));
  assert.ok(
    r.missing.includes("final submitted picture observed before resource release"),
  );
});

test("measured memory, idle and wake violations remain separate from missing evidence", () => {
  const r = modify((events) => {
    events.find((e) => e.kind === "memory").mib = 2049;
    const rest = events.find((e) => e.kind === "rest");
    rest.recurringDraws = 1;
    rest.wakeVerified = false;
  }, "fixed60");
  assert.equal(r.status, "fail");
  assert.equal(r.certified, false);
  assert.equal(r.memoryPeakMiB, 2049);
  assert.ok(r.failures.includes("memory budget"));
  assert.ok(r.failures.includes("rest performed recurring work"));
  assert.ok(r.failures.includes("first relevant input did not wake"));
});

test("a duplicate rest record cannot conceal recurring work or certify rest", () => {
  const r = modify((events) => {
    events.push({
      kind: "rest",
      ms: end + 5,
      quietSimulationMs: 3600000,
      physicalSteps: 4,
      recurringDraws: 2,
      wakeVerified: false,
    });
  }, "fixed60");
  assert.equal(r.status, "unverified");
  assert.equal(r.certified, false);
  assert.ok(r.missing.includes("one-hour quiet and wake control"));
});

test("synthetic pictures cannot certify missing Foundry lifecycle work", () => {
  const r = modify((events) => {
    for (const e of events) {
      if (e.kind === "prepare") e.work.foundrySteps = 0;
    }
  });
  assert.equal(r.certified, false);
  assert.ok(r.missing.includes("physics, dispatch, refit, resize and shared output recovery exercised"));
});
