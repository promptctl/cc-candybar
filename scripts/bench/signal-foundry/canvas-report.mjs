import { domEvent, sequence } from "./workload.mjs";
import { distribution, limits, rollingMinimum, submissions } from "./report.mjs";

// [LAW:verifiable-goals] Only a read of the exact response scene can
// credit an input. A later animation cannot replace a missed observation.
export function canvasResponses(submitted, samples) {
  const seen = new Set();
  const responses = new Map(), physical = new Map(), fresh = [];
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

export function canvasReport(events, manifest) {
  const rows = (kind) => events.filter(e => e.kind === kind);
  const missing = rows("error").map(e => e.reason), failures = [];
  const need = (ok, name) => { if (!ok) missing.push(name); };
  const check = (ok, name) => { if (!ok) failures.push(name); };
  const { submitted, ...cost } = submissions(events, need);
  const samples = rows("canvas");
  const { responses, physical, fresh } = canvasResponses(submitted, samples);
  const active = rows("active")[0], rest = rows("rest")[0];
  const start = active?.ms, end = active?.end;
  const switches = rows("rateSwitch");
  const accepted = new Map(rows("accept").map(e => [e.input, e]));
  const inputs = rows("input");
  const cold = inputs.filter(e => e.ms < fresh[0]);
  const first = rows("open")[0]?.ms;
  need(cold.some(e => e.inputKind === "key" && accepted.has(e.input)) &&
    cold.some(e => e.inputKind === "wheel") &&
    cold.some(e => e.inputKind === "press") &&
    cold.every(e => e.inputKind !== "press" || !accepted.has(e.input)), "cold input gate");
  need(active && end - start === manifest.duration && rest?.ms >= end &&
    rows("release")[0]?.ms >= rest.ms && samples.at(-1)?.scene === rows("submit").at(-1)?.scene,
    "complete capture through final scene and release");
  need(switches.length === 2 && switches[0]?.rate === 0.045 && switches[1]?.rate === 1, "rate switches");
  need(rows("viewRestored")[0]?.ms > rows("viewRemoved")[0]?.ms, "secondary view recovery");
  if (rest) check(rest.quietSimulationMs === 3600000 && rest.physicalSteps === 0 &&
    rest.recurringDraws === 0 && rest.wakeVerified, "quiet hour and wake");
  const live = inputs.filter(e => start <= e.ms && e.ms < end);
  const actions = rows("command").filter(e => e.live && e.inputKind !== "keyUp");
  const expected = sequence(manifest.duration).filter(e => e.kind !== "keyUp");
  const planned = actions.filter(e => !e.travel);
  need(planned.length === expected.length && expected.every((a,i) => planned[i].inputKind === a.kind),
    "complete input schedule");
  const mismatches = [];
  for (const [kind, type] of domEvent) {
    const commands = actions.filter(a => a.inputKind === kind);
    const observed = live.filter(e => e.eventType === type);
    if (commands.length !== observed.length || !commands.every((command,i) => {
      const input = observed[i];
      return Number.isFinite(input.eventMs) &&
        (!type.startsWith("pointer") || (input.cssX === command.cssX && input.cssY === command.cssY));
    })) mismatches.push(type);
  }
  need(!mismatches.length, "unmatched browser input " + mismatches.join(", "));
  need((manifest.smoke || live.length >= 200) && actions.length > 0, "active inputs");
  need(["foundry","workload"].every(s => live.some(e => e.surface === s && accepted.has(e.input))),
    "both workloads accepted input");
  const effects = rows("external");
  need(effects.length && !rows("externalFailure").length && effects.every(e =>
    accepted.get(e.input)?.routeId === e.routeId &&
    rows("effectReceipt").some(r => r.input === e.input && r.routeId === e.routeId)), "dispatch receipt");
  const memory = rows("processMemory").map(e => e.processes.reduce((sum, p) => sum + p.rssKiB, 0) / 1024);
  need(memory.length && memory.every(m => m > 0), "process RSS samples");
  function phase(rate, lo, hi) {
    const times = fresh.filter(ms => lo <= ms && ms < hi);
    const minimum = rollingMinimum(times, lo, hi);
    const gaps = distribution(times.slice(1).map((ms, i) => ms - times[i]));
    const attempts = live.filter(e => lo <= e.ms && e.ms < hi);
    const admissions = attempts.filter(e => accepted.has(e.input));
    const latency = (timestamp) => distribution(admissions.map(e => timestamp(e.input) - e.eventMs).filter(Number.isFinite));
    const acceptanceMs = latency(id => accepted.get(id).ms);
    const canvasMs = latency(id => responses.get(id));
    const physicalMs = latency(id => physical.get(id));
    const eligible = rows("eligible").filter(e => admissions.some(a => a.input === e.input));
    const eligibilityToCanvasMs = distribution(eligible.map(e => physical.get(e.input) - e.ms).filter(Number.isFinite));
    const missed = admissions.length - (canvasMs?.count ?? 0);
    check(eligible.length === (eligibilityToCanvasMs?.count ?? 0), rate + "x missing physical responses");
    need(acceptanceMs && canvasMs && minimum !== null, rate + "x samples");
    check(minimum !== null && minimum >= limits.freshHz, rate + "x rolling canvas cadence");
    check(gaps && gaps.p99 <= limits.p99Gap && gaps.max <= limits.worstGap, rate + "x canvas gaps");
    check(acceptanceMs && acceptanceMs.p95 <= limits.accept95 && acceptanceMs.p99 <= limits.accept99,
      rate + "x browser input acceptance");
    check(!missed && canvasMs && canvasMs.p95 <= limits.visible95 && canvasMs.p99 <= limits.visible99,
      rate + "x canvas response");
    return { rate, durationMs: hi - lo, changed: times.length, minimum, gaps, inputs: attempts.length,
      accepted: admissions.length, missed, acceptanceMs, canvasMs, physicalMs, eligibilityToCanvasMs };
  }
  const phases = active && switches.length === 2 ? [
    phase(1, start, switches[0].ms), phase(0.045, switches[0].ms, switches[1].ms),
    phase(1, switches[1].ms, end),
  ] : [];
  return {
    scope: "headless-canvas", certified: false,
    status: missing.length ? "incomplete" : manifest.smoke ? "smoke" : failures.length ? "fail" : "pass",
    missing, failures, firstCanvasMs: fresh[0] - first, phases, cost, rest,
    commands: actions.length, inputs: live.length, effects: effects.length,
    samples: samples.length, unchanged: samples.length - fresh.length,
    unsampled: submitted.size - samples.length, readbackMs: distribution(samples.map(e => e.readMs)),
    processTreeRssMiB: distribution(memory),
  };
}
