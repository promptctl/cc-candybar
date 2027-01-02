import { domEvent, sequence } from "./workload.mjs";
import { distribution, latency, limits, frameTiming, submissions } from "./report.mjs";

// [LAW:verifiable-goals] Only a read of the exact response scene can
// credit an input. A later animation cannot replace a missed observation.
export function canvasResponses(submitted, samples) {
  const seen = new Set();
  const responses = new Map(),
    physical = new Map(),
    fresh = [];
  for (const sample of samples) {
    const scene = submitted.get(String(sample.scene));
    if (seen.has(sample.scene)) continue;
    seen.add(sample.scene);
    if (!scene || !sample.changed || sample.ms < scene.ms) continue;
    fresh.push(sample.ms);
    for (const id of scene.responses) responses.set(id, sample.ms);
    for (const id of scene.physical) physical.set(id, sample.ms);
  }
  return { responses, physical, fresh };
}

// [LAW:one-source-of-truth] Use the same limits for browser observations.
// The endpoints here are DOM event creation and completed canvas readback.
export function canvasPacing(times, lo, hi) {
  const { minimum, gap, jitter, longest } = frameTiming(
    times,
    { ms: lo, end: hi },
    1000 / limits.freshHz,
  );
  return { changed: times.length, minimum, gaps: gap, jitter, longestStallMs: longest };
}

export function canvasPacingFailures(pacing) {
  const { minimum, gaps, jitter, longestStallMs } = pacing;
  const failures = [];
  if (minimum === null || minimum < limits.freshHz) failures.push("rolling canvas cadence");
  if (!gaps || gaps.p95 > limits.p95Gap || gaps.p99 > limits.p99Gap || longestStallMs > limits.worstGap)
    failures.push("canvas gaps");
  if (!jitter || jitter.p95 > limits.p95Jitter) failures.push("canvas jitter");
  return failures;
}

export function canvasReport(events, manifest) {
  const rows = (kind) => events.filter((e) => e.kind === kind);
  const missing = rows("error").map((e) => e.reason),
    failures = [];
  const need = (ok, name) => {
    if (!ok) missing.push(name);
  };
  const check = (ok, name) => {
    if (!ok) failures.push(name);
  };
  const { submitted, ...cost } = submissions(events, need);
  const samples = rows("canvas");
  const { responses, physical, fresh } = canvasResponses(submitted, samples);
  const active = rows("active")[0],
    rest = rows("rest")[0];
  const start = active?.ms,
    end = active?.end;
  const switches = rows("rateSwitch");
  const accepted = new Map(rows("accept").map((e) => [e.input, e]));
  const inputs = rows("input");
  const cold = inputs.filter((e) => e.ms < fresh[0]);
  const first = rows("open")[0]?.ms;
  need(Number.isFinite(first) && first <= fresh[0] && fresh[0] <= start, "first canvas");
  need(
    samples.every(
      (sample, i) =>
        submitted.get(String(sample.scene))?.ms <= sample.ms &&
        (!i || (sample.scene > samples[i - 1].scene && sample.ms >= samples[i - 1].ms)),
    ),
    "ordered canvas reads of known submissions",
  );
  need(manifest.duration === (manifest.smoke ? 8000 : 300000), "capture duration");
  need(
    cold.some((e) => e.inputKind === "key" && accepted.has(e.input)) &&
      cold.some((e) => e.inputKind === "wheel") &&
      cold.some((e) => e.inputKind === "press") &&
      cold.every((e) => e.inputKind !== "press" || !accepted.has(e.input)),
    "cold input gate",
  );
  need(
    active &&
      end - start === manifest.duration &&
      rest?.ms >= end &&
      rows("release")[0]?.ms >= samples.at(-1)?.ms &&
      samples.at(-1)?.ms >= rest.ms &&
      samples.at(-1)?.scene === rows("submit").at(-1)?.scene,
    "complete capture through final scene and release",
  );
  need(
    switches.length === 2 &&
      switches[0]?.rate === 0.045 &&
      switches[1]?.rate === 1 &&
      switches[0].ms === start + manifest.duration * 0.2 &&
      switches[1].ms === start + manifest.duration * 0.4,
    "rate switches",
  );
  need(rows("viewRestored")[0]?.ms > rows("viewRemoved")[0]?.ms, "secondary view recovery");
  if (rest)
    check(
      rest.quietSimulationMs === 3600000 &&
        rest.physicalSteps === 0 &&
        rest.recurringDraws === 0 &&
        rest.wakeVerified,
      "quiet hour and wake",
    );
  const live = inputs.filter((e) => start <= e.ms && e.ms < end);
  const actions = rows("command").filter((e) => e.live && e.inputKind !== "keyUp");
  const expected = sequence(manifest.duration).filter((e) => e.kind !== "keyUp");
  const planned = actions.filter((e) => !e.travel);
  need(
    planned.length === expected.length && expected.every((a, i) => planned[i].inputKind === a.kind),
    "complete input schedule",
  );
  const mismatches = [];
  const selected = new Map();
  for (const [kind, type] of domEvent) {
    const commands = actions.filter((a) => a.inputKind === kind);
    const observed = live.filter((e) => e.eventType === type);
    if (
      commands.length !== observed.length ||
      !commands.every((command, i) => {
        const input = observed[i];
        if (command.routeId && (kind === "press" || kind === "up"))
          selected.set(input.input, command.routeId);
        return (
          Number.isFinite(input.eventMs) &&
          (!type.startsWith("pointer") || (input.cssX === command.cssX && input.cssY === command.cssY))
        );
      })
    )
      mismatches.push(type);
  }
  need(!mismatches.length, "unmatched browser input " + mismatches.join(", "));
  check(
    [...selected].every(([input, route]) => accepted.get(input)?.routeId === route),
    "aimed Foundry route",
  );
  need((manifest.smoke || live.length >= 200) && actions.length > 0, "active inputs");
  need(
    ["foundry", "workload"].every((s) => live.some((e) => e.surface === s && accepted.has(e.input))),
    "both workloads accepted input",
  );
  const effects = rows("external");
  const receipts = rows("effectReceipt");
  need(
    effects.length &&
      receipts.length === effects.length &&
      new Set(effects.map((e) => e.input)).size === effects.length &&
      !rows("externalFailure").length &&
      effects.every(
        (e) =>
          accepted.get(e.input)?.routeId === e.routeId &&
          receipts.some((r) => r.input === e.input && r.routeId === e.routeId),
      ),
    "dispatch receipt",
  );
  const memory = rows("processMemory").map(
    (e) => e.processes.reduce((sum, p) => sum + p.rssKiB, 0) / 1024,
  );
  need(memory.length && memory.every((m) => m > 0), "process RSS samples");
  const traces = {
    accepts: accepted,
    visible: responses,
    physical,
    eligible: new Map(rows("eligible").map((e) => [e.input, e])),
    external: new Map(effects.map((e) => [e.input, e])),
  };
  const overall = canvasPacing(
    fresh.filter((ms) => start <= ms && ms < end),
    start,
    end,
  );
  if (active) for (const reason of canvasPacingFailures(overall)) failures.push("whole run " + reason);
  function phase(rate, lo, hi) {
    const times = fresh.filter((ms) => lo <= ms && ms < hi);
    const pacing = canvasPacing(times, lo, hi);
    const name = rate + "x at " + (lo - start) / 1000 + "s ";
    const attempts = live
      .filter((e) => lo <= e.ms && e.ms < hi)
      .map((e) => ({ ...e, domMs: e.ms, ms: e.eventMs }));
    const { visibleMs, absentVisible, ...costs } = latency(
      traces,
      attempts,
      name,
      rate,
      1000 / limits.freshHz,
      (ok, reason) => check(ok, reason.replace("visible", "canvas")),
      need,
    );
    need(attempts.length && pacing.minimum !== null && costs.physicalMs, name + "samples");
    for (const reason of canvasPacingFailures(pacing)) failures.push(name + reason);
    return {
      rate,
      durationMs: hi - lo,
      ...pacing,
      ...costs,
      canvasMs: visibleMs,
      absentCanvas: absentVisible,
    };
  }
  const phases =
    active && switches.length === 2
      ? [
          phase(1, start, switches[0].ms),
          phase(0.045, switches[0].ms, switches[1].ms),
          phase(1, switches[1].ms, end),
        ]
      : [];
  return {
    scope: "headless-canvas",
    certified: false,
    status: missing.length ? "incomplete" : manifest.smoke ? "smoke" : failures.length ? "fail" : "pass",
    missing: [...new Set(missing)],
    failures: [...new Set(failures)],
    firstCanvasMs: fresh[0] - first,
    overall,
    phases,
    cost,
    rest,
    commands: actions.length,
    driverDelayMs: distribution(actions.map((a) => a.ms - a.targetMs)),
    unacceptedByType: Object.fromEntries(
      [...domEvent.values()].map((type) => [
        type,
        live.filter((e) => e.eventType === type && !accepted.has(e.input)).length,
      ]),
    ),
    inputs: live.length,
    effects: effects.length,
    samples: samples.length,
    unchanged: samples.length - fresh.length,
    unsampled: submitted.size - samples.length,
    readbackMs: distribution(samples.map((e) => e.readMs)),
    processTreeRssMiB: distribution(memory),
  };
}
