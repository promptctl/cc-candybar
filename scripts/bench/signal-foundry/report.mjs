// [LAW:verifiable-goals] Only captured artwork with a new scene identity earns
// a presentation. Host submissions and animation callbacks never earn one.
export const limits = Object.freeze({
  freshHz: 60,
  p95Gap: 16.67,
  p99Gap: 16.67,
  worstGap: 25,
  p95Jitter: 2,
  accept95: 8,
  accept99: 16.67,
  visible95: 33.34,
  visible99: 50,
  memoryMiB: 2048,
});

export function distribution(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.ceil((sorted.length * p) / 100) - 1] ?? 0;
  return {
    count: sorted.length,
    p50: rank(50),
    p95: rank(95),
    p99: rank(99),
    max: sorted.at(-1) ?? 0,
  };
}

// The count in [x,x+width) can fall only just after a sample leaves on
// the left. Include simultaneous arrivals on the right. Work in elapsed
// native nanoseconds to avoid a rounded ms addition losing an exact tie.
export function rollingMinimum(times, start, end, width = 1000) {
  if (end - start < width) return null;
  const ns = (ms) => Math.round(ms * 1e6);
  const span = ns(width),
    last = ns(end - start) - span;
  const stamps = times
    .filter((t) => start <= t && t < end)
    .map((t) => ns(t - start));
  let right = 0;
  while (right < stamps.length && (stamps[right] ?? Infinity) < span) right++;
  let minimum = right;
  for (
    let left = 0;
    left < stamps.length && (stamps[left] ?? Infinity) < last;
    left++
  ) {
    const bound = (stamps[left] ?? 0) + span;
    while (right < stamps.length && (stamps[right] ?? Infinity) <= bound)
      right++;
    minimum = Math.min(minimum, right - left - 1);
  }
  return minimum;
}

// The normalized trace joins three independent streams. All ms are on the
// calibrated monotonic host clock, including timestamps from other processes.
//
//   input(input, inputKind, domMs) at OS delivery -> accept(input)
//     -> submit.responses (visible result or immediate feedback)
//     -> eligible(input, delayMs) -> submit.physical (actual motion)
//   external(input) records completion independently of either picture.
//   layout -> prepare(scene) -> submit(scene, fingerprint, revision, tick)
//     -> present(scene, pixels, status='complete', slot)
//   opportunity(slot) -> one present or a positively observed captureStatus
//     (slot, status='idle'). An absent sample cannot certify a repeated image.
//
// open precedes delayed-picture probes. active(name, end) declares [ms,end).
// rateSwitch(rate) changes the initial 1x rate. viewRemoved(scene) identifies
// the outstanding submission. rest precedes the final picture and release.
// memory(mib, gpuAttributed=true) covers the entire process family and GPU.
const stamp = (n) => Number.isSafeInteger(n) && n >= 0;
const text = (s) => typeof s === "string" && s.length > 0;
const inside = (e, w) => w.ms <= e.ms && e.ms < w.end;
const picture = (scene) =>
  stamp(scene) || text(scene) ? String(scene) : undefined;

function calibratedPeriod(config, need) {
  const {
    calibration: c,
    mode,
    cadenceMs,
    host,
    machine,
    display,
    revision,
    environment,
  } = config;
  need(
    ["native", "browser"].includes(host) &&
      text(revision) &&
      text(display) &&
      text(machine) &&
      environment?.os &&
      environment.browser &&
      environment.fonts &&
      environment.dimensions,
    "host and revision manifest",
  );
  need(!environment?.smoke, "full capture beyond smoke");
  need(
    mode === "reference120" || mode === "fixed60",
    "declared reference120 or fixed60 mode",
  );
  if (mode === "reference120")
    need(
      display === "built-in-2x" &&
        machine === "M4 Max on mains standard power",
      "M4 Max built-in 120 Hz 2× reference",
    );
  const targetHz = mode === "fixed60" ? 60 : 120;
  const valid = Boolean(
    c?.clock === "monotonic" &&
      c.capture === "windowserver" &&
      Number.isFinite(c.periodMs) &&
      c.periodMs > 0 &&
      Number.isFinite(c.errorMs) &&
      c.errorMs >= 0 &&
      c.errorMs < c.periodMs / 2 &&
      Number.isFinite(c.hz) &&
      Math.abs(c.hz - targetHz) <= 1 &&
      Math.abs(1000 / c.periodMs - targetHz) <= 1 &&
      Math.abs(c.periodMs - 1000 / c.hz) <= c.errorMs,
  );
  need(valid, "calibrated WindowServer capture and monotonic clock");
  need(
    Number.isFinite(cadenceMs) &&
      cadenceMs > 0 &&
      (!valid ||
        mode !== "fixed60" ||
        Math.abs(cadenceMs - c.periodMs) <= c.errorMs),
    "declared steady cadence",
  );
  return { period: valid ? c.periodMs : undefined, calibrated: valid };
}

function unique(rows, key, need) {
  const index = new Map();
  for (const row of rows) {
    const id = key(row);
    if (id === undefined || index.has(id))
      need(false, "unique " + row.kind + " identity");
    else index.set(id, row);
  }
  return index;
}

export function submissions(events, need) {
  let layout, prepared, previous;
  const submitted = new Map();
  const fitting = [],
    painting = [];
  const lifecycle = [
    "foundrySteps",
    "foundryDispatches",
    "foundryRefits",
    "foundryResizes",
    "foundryReopens",
    "foundrySubmissions",
    "foundryCompletions",
  ];
  let work;
  for (const e of events) {
    if (e.kind === "layout") layout = e;
    if (e.kind === "prepare") {
      prepared = e;
      const next = e.work;
      const valid = lifecycle.every(
        (key) => stamp(next?.[key]) && (!work || next[key] >= work[key]),
      );
      need(valid, "ordered real Foundry lifecycle work");
      if (valid) work = next;
    }
    if (e.kind !== "submit") continue;
    const id = picture(e.scene);
    if (id === undefined || submitted.has(id)) {
      need(false, "unique submitted scene");
      continue;
    }
    if (
      layout &&
      prepared &&
      layout.ms <= prepared.ms &&
      picture(prepared.scene) === id
    ) {
      fitting.push(prepared.ms - layout.ms);
      painting.push(e.ms - prepared.ms);
    } else need(false, "layout and preparation of each submission");
    need(text(e.fingerprint), "submitted content fingerprint");
    need(
      stamp(e.revision) &&
        stamp(e.tick) &&
        (!previous ||
          (e.revision >= previous.revision && e.tick >= previous.tick)),
      "ordered accepted source stamps",
    );
    submitted.set(id, e);
    previous = e;
    layout = prepared = undefined;
  }
  need(
    work && lifecycle.every((key) => work[key] > 0),
    "physics, dispatch, refit, resize and shared output recovery exercised",
  );
  return {
    submitted,
    foundryWork: work ?? null,
    layoutToPrepareMs: distribution(fitting),
    prepareToSubmitMs: distribution(painting),
  };
}

// [LAW:one-source-of-truth] The captured marker identifies a submission. Only
// the submission knows which commands and physical consequences it painted.
function observe(events, submitted, slots, period, need) {
  const captured = new Set(),
    supplied = new Set();
  const fresh = [],
    first = new Map();
  let previous,
    repeated = 0,
    invalid = 0,
    count = 0;
  for (const e of events) {
    const idle = e.kind === "captureStatus" && e.status === "idle";
    if (e.kind !== "present" && !idle) continue;
    count++;
    const slot = slots.get(e.slot);
    const aligned =
      slot &&
      !captured.has(e.slot) &&
      (!period || Math.abs(slot.ms - e.ms) < period / 2);
    if (idle) {
      if (aligned) {
        captured.add(e.slot);
        repeated++;
      } else invalid++;
      continue;
    }
    const id = picture(e.scene);
    const submit = submitted.get(id);
    if (
      !aligned ||
      !submit ||
      submit.ms > e.ms ||
      !text(submit.fingerprint) ||
      e.status !== "complete" ||
      !text(e.pixels)
    ) {
      invalid++;
      continue;
    }
    captured.add(e.slot);
    if (e.responses !== undefined)
      need(
        Array.isArray(e.responses) &&
          e.responses.length === (submit.responses ?? []).length &&
          e.responses.every((v, i) => v === submit.responses[i]),
        "response IDs match submission",
      );
    if (
      first.has(id) ||
      previous?.fingerprint === submit.fingerprint ||
      previous?.pixels === e.pixels
    ) {
      repeated++;
    } else {
      fresh.push({ ms: e.ms, submit });
      supplied.add(e.slot);
    }
    if (!first.has(id)) first.set(id, e.ms);
    need(
      !previous || previous.ms <= submit.ms,
      "captured submissions in presentation order",
    );
    previous = {
      ms: submit.ms,
      fingerprint: submit.fingerprint,
      pixels: e.pixels,
    };
  }
  need(
    first.size > 0 && !invalid,
    "complete pictures linked to prior submissions and distinct display slots",
  );
  return { fresh, first, captured, supplied, count, repeated, invalid };
}

function controls(
  rows,
  windows,
  submitted,
  observed,
  inputs,
  accepts,
  need,
  check,
) {
  const open = rows("open")[0]?.ms,
    release = rows("release")[0]?.ms;
  const first = observed.first.values().next().value;
  const last = rows("submit").at(-1);
  const final = observed.first.get(picture(last?.scene));
  need(
    rows("firstPicture").every((e) => e.ms === first),
    "first picture matches capture",
  );
  const probes = inputs.filter((e) => e.ms >= open && e.ms < first);
  const usable = (kind) =>
    inputs
      .filter((e) => e.inputKind === kind)
      .map((e) => accepts.get(e.input)?.ms)
      .filter(Number.isFinite)
      .sort((a, b) => a - b)[0];
  const key = usable("key"),
    pointer = usable("press"),
    wheel = usable("wheel");
  need(
    rows("open").length === 1 &&
      open < first &&
      ["key", "wheel", "press"].every((k) =>
        probes.some((e) => e.inputKind === k),
      ),
    "delayed first picture with key, wheel and press attempts",
  );
  need(
    key >= open && pointer >= open && wheel >= open,
    "first usable key, pointer and wheel",
  );
  if (key !== undefined && first !== undefined)
    check(key < first, "keyboard before first picture");
  check(
    !probes.some((e) => e.inputKind === "press" && accepts.has(e.input)),
    "pointer accepted without a displayed target",
  );
  need(
    rows("viewRemoved").some((e) => {
      const id = picture(e.scene);
      return (
        submitted.get(id)?.ms <= e.ms && e.ms <= observed.first.get(id)
      );
    }),
    "secondary view removed during submission",
  );
  const rests = rows("rest");
  const rest = rests[0];
  need(
    rests.length === 1 &&
      rest &&
      rest.ms >= windows.at(-1)?.end &&
      rest.quietSimulationMs >= 3600000 &&
      typeof rest.wakeVerified === "boolean",
    "one-hour quiet and wake control",
  );
  if (rest) {
    check(
      rest.physicalSteps === 0 && rest.recurringDraws === 0,
      "rest performed recurring work",
    );
    check(rest.wakeVerified === true, "first relevant input did not wake");
  }
  need(
    rows("release").length === 1 && rest?.ms <= last?.ms && final <= release,
    "final submitted picture observed before resource release",
  );
  return {
    open,
    firstUsableKey: key,
    firstUsablePointer: pointer,
    firstUsableWheel: wheel,
    firstPicture: first,
    finalPresentation: final,
    release,
  };
}

function traceInputs(rows, windows, submitted, observed, need, check, clockErrorMs) {
  const inputs = rows("input");
  const key = (e) => (stamp(e.input) ? e.input : undefined);
  const incoming = unique(inputs, key, need);
  const accepts = unique(rows("accept"), key, need);
  const eligible = unique(rows("eligible"), key, need);
  const external = unique(rows("external"), key, need);
  const receipts = unique(rows("effectReceipt"), key, need);
  need(!rows("externalFailure").length, "external effect delivery");
  for (const e of inputs)
    need(
      !e.unmatched && Number.isFinite(e.domMs) && e.ms <= e.domMs,
      "OS input linked to admission",
    );
  for (const [id, a] of accepts)
    need(incoming.get(id)?.domMs <= a.ms, "admission before acceptance");
  for (const e of [...external.values(), ...eligible.values()])
    need(
      accepts.get(e.input)?.ms <= e.ms,
      "accepted input before eligibility or external completion",
    );
  for (const [id, effect] of external) {
    const receipt = receipts.get(id);
    need(
      text(effect.routeId) && effect.routeId === accepts.get(id)?.routeId &&
        receipt?.routeId === effect.routeId && text(receipt?.name) &&
        accepts.get(id)?.ms <= receipt.ms + clockErrorMs &&
        receipt.ms <= effect.ms + clockErrorMs,
      "external completion belongs to the accepted displayed route",
    );
  }
  for (const id of receipts.keys())
    need(external.has(id), "external receipt acknowledged");
  const visible = new Map(),
    physical = new Map();
  const displayed = new Map(observed.fresh.map((e) => [e.submit, e.ms]));
  for (const s of submitted.values()) {
    function link(ids, prior, result) {
      if (!Array.isArray(ids)) {
        need(false, "submission command list");
        return;
      }
      for (const id of ids) {
        if (!(prior.get(id)?.ms <= s.ms)) {
          need(false, "accepted or eligible command before its submitted response");
          continue;
        }
        if (displayed.has(s) && !result.has(id))
          result.set(id, displayed.get(s));
      }
    }
    link(s.responses ?? [], accepts, visible);
    link(s.physical ?? [], eligible, physical);
  }
  const active = inputs.filter((e) => windows.some((w) => inside(e, w)));
  need(
    active.length >= 200 &&
      ["press", "move", "wheel", "key"].every((k) =>
        active.some((e) => e.inputKind === k),
      ),
    "at least 200 active inputs including press, move, wheel and key",
  );
  need(
    active.some((e) => external.has(e.input)),
    "external completion recorded separately",
  );
  need(
    ["foundry", "workload"].every((surface) =>
      active.some((e) => e.surface === surface && accepts.has(e.input))),
    "both displayed Foundry and fitted workload receive input",
  );
  for (const e of active)
    if (e.surface === "foundry" && accepts.has(e.input))
      need(text(accepts.get(e.input)?.routeId), "displayed Foundry route identity");
  const lifetimeMs = controls(
    rows,
    windows,
    submitted,
    observed,
    inputs,
    accepts,
    need,
    check,
  );
  return { active, accepts, eligible, visible, physical, external, lifetimeMs };
}

export function latency(traces, inputs, name, rate, cadence, check, need) {
  const admitted = [],
    accepted = [],
    visible = [],
    physical = [],
    eligible = [],
    after = [],
    external = [];
  const { accepts, eligible: due } = traces;
  for (const e of inputs) {
    const id = e.input,
      a = accepts.get(id),
      v = traces.visible.get(id);
    if (e.domMs >= e.ms) admitted.push(e.domMs - e.ms);
    if (a && a.ms >= e.ms) accepted.push(a.ms - e.ms);
    if (v >= a?.ms) visible.push(v - e.ms);
    if (traces.external.has(id))
      external.push(traces.external.get(id).ms - e.ms);
    const solve = due.get(id);
    if (!solve) continue;
    eligible.push(solve.ms - e.ms);
    const shown = traces.physical.get(id);
    if (!(shown >= solve.ms)) continue;
    physical.push(shown - e.ms);
    after.push(shown - solve.ms);
    if (rate) {
      need(
        Number.isFinite(solve.delayMs) &&
          solve.delayMs >= 0 &&
          solve.delayMs <= 10 / rate,
        "at most one accepted interval of interpolation delay",
      );
      if (rate === 0.045)
        check(
          shown - solve.ms <= cadence + solve.delayMs,
          name + "slow physical response",
        );
    }
  }
  const acceptanceMs = distribution(accepted),
    visibleMs = distribution(visible);
  const physicalMs = distribution(physical);
  const absentAccept = inputs.length - accepted.length,
    absentVisible = inputs.length - visible.length;
  if (inputs.length) {
    check(
      !absentAccept &&
        acceptanceMs !== null &&
        acceptanceMs.p95 <= limits.accept95 &&
        acceptanceMs.p99 <= limits.accept99,
      name + "input acceptance latency",
    );
    check(
      !absentVisible &&
        visibleMs !== null &&
        visibleMs.p95 <= limits.visible95 &&
        visibleMs.p99 <= limits.visible99,
      name + "input visible latency",
    );
    check(
      eligible.length === physical.length,
      name + "missing physical consequence",
    );
    if (rate === 1 && physicalMs)
      check(
        physicalMs.p95 <= limits.visible95 &&
          physicalMs.p99 <= limits.visible99,
        name + "physical response latency",
      );
  }
  return {
    inputs: inputs.length,
    admissionMs: distribution(admitted),
    acceptanceMs,
    visibleMs,
    absentAccept,
    absentVisible,
    eligibilityMs: distribution(eligible),
    physicalMs,
    afterEligibilityMs: distribution(after),
    externalMs: distribution(external),
  };
}

function rates(window, switches, need) {
  let start = window.ms,
    rate = 1;
  const phases = [];
  for (const e of switches) {
    if (e.ms >= window.end) break;
    need(e.rate === 1 || e.rate === 0.045, "known playback rate");
    if (e.rate === rate) continue;
    if (start < e.ms) {
      phases.push({ ms: start, end: e.ms, rate });
      start = e.ms;
    }
    rate = e.rate;
  }
  phases.push({ ms: start, end: window.end, rate });
  return phases;
}

// [LAW:verifiable-goals] Coverage starts at the declared boundary. Looking
// only between consecutive observations hides a missing beginning or end.
export function frameTiming(times, w, cadenceMs) {
  const gaps = times.slice(1).map((t, i) => t - (times[i] ?? t));
  const gap = distribution(gaps);
  const jitter = distribution(gaps.map((g) => Math.abs(g - cadenceMs)));
  const longest = times.length
    ? Math.max(
        (times[0] ?? w.ms) - w.ms,
        w.end - (times.at(-1) ?? w.end),
        gap?.max ?? 0,
      )
    : w.end - w.ms;
  const minimum = rollingMinimum(times, w.ms, w.end);
  return { gap, jitter, longest, minimum };
}

function measure(w, name, context) {
  const { observed, opportunities, memory, config, period, need, check } =
    context;
  const duration = w.end - w.ms;
  const slots = opportunities.filter((e) => inside(e, w));
  const times = observed.fresh.filter((e) => inside(e, w)).map((e) => e.ms);
  const { gap, jitter, longest, minimum } = frameTiming(times, w, config.cadenceMs);
  const missed = slots.filter((e) => !observed.supplied.has(e.slot)).length;
  const uncaptured = slots.filter((e) => !observed.captured.has(e.slot)).length;
  if (period) {
    const slack = config.calibration.errorMs;
    const firstSlot = slots[0];
    const lastSlot = slots.at(-1);
    need(
      slots.length >= Math.floor((duration - slack) / period) &&
        slots.length <= Math.ceil((duration + slack) / period) &&
        firstSlot !== undefined &&
        lastSlot !== undefined &&
        firstSlot.ms - w.ms <= period + slack &&
        w.end - lastSlot.ms <= period + slack &&
        slots.every(
          (e, i) =>
            i === 0 ||
            (e.slot === slots[i - 1].slot + 1 &&
              Math.round((e.ms - slots[i - 1].ms) / period) === 1),
        ),
      name + ": calibrated opportunity coverage",
    );
  }
  need(uncaptured === 0, name + ": capture loss");
  if (config.mode === "reference120") {
    check(
      minimum === null
        ? times.length >= Math.floor((duration * limits.freshHz) / 1000)
        : minimum >= limits.freshHz,
      name + ": fresh cadence",
    );
    check(
      longest <= limits.worstGap &&
        (!gap ||
          (gap.p95 <= limits.p95Gap &&
            gap.p99 <= limits.p99Gap &&
            (jitter === null || jitter.p95 <= limits.p95Jitter))),
      name + ": pacing",
    );
  }
  if (config.mode === "fixed60")
    check(missed === 0, name + ": missed display opportunity");
  const samples = memory.filter((e) => inside(e, w));
  need(samples.length > 0, name + ": attributed process-family and GPU memory");
  return {
    name,
    start: w.ms,
    end: w.end,
    rate: w.rate,
    fresh: times.length,
    freshHz: (times.length * 1000) / duration,
    minimumRollingSecond: minimum,
    gapsMs: gap,
    longestStallMs: longest,
    jitterMs: jitter,
    opportunities: slots.length,
    missed,
    uncaptured,
    memoryPeakMiB: samples.length
      ? Math.max(...samples.map((e) => e.mib))
      : null,
  };
}

// [LAW:single-enforcer] [LAW:no-silent-failure] Make it unrepresentable to
// produce a certified or passing verdict when calibration or required evidence
// is missing. Preserve measured failures separately from missing calibration.
export function finalizeVerdict(
  result,
  extraMissing = [],
  { invalidateCalibration = false } = {},
) {
  const missing = [...new Set([...result.missing, ...extraMissing])];
  const calibrated =
    !invalidateCalibration &&
    result.calibrationStatus === "calibrated" &&
    result.calibration !== null;
  if (!calibrated && !missing.length) {
    missing.push("calibrated WindowServer capture and monotonic clock");
  }
  if (missing.length) {
    return Object.freeze({
      ...result,
      status: "unverified",
      certified: false,
      calibrationStatus: calibrated ? "calibrated" : "uncalibrated",
      calibration: calibrated ? result.calibration : null,
      rawCalibration: calibrated
        ? undefined
        : result.rawCalibration ?? result.calibration ?? null,
      missing,
    });
  }
  if (result.failures.length) {
    return Object.freeze({
      ...result,
      status: "fail",
      certified: false,
      calibrationStatus: "calibrated",
      missing: [],
    });
  }
  return Object.freeze({
    ...result,
    status: "pass",
    certified: true,
    calibrationStatus: "calibrated",
    missing: [],
    failures: [],
  });
}

export function analyze(events, config = {}) {
  const missing = new Set(),
    failures = new Set();
  const need = (present, reason) => {
    if (!present) missing.add(reason);
  };
  const check = (passes, reason) => {
    if (!passes) failures.add(reason);
  };
  const { period, calibrated } = calibratedPeriod(config, need);
  const ordered = events
    .filter((e) => Number.isFinite(e?.ms))
    .sort((a, b) => a.ms - b.ms);
  need(ordered.length === events.length, "finite monotonic timestamps");
  const rows = (kind) => ordered.filter((e) => e.kind === kind);
  const windows = rows("active").filter(
    (e) => Number.isFinite(e.end) && e.ms < e.end,
  );
  need(
    windows.length === rows("active").length &&
      windows.every((w, i) => !i || windows[i - 1].end <= w.ms),
    "valid nonoverlapping active intervals",
  );
  need(
    windows.some((w) => w.end - w.ms >= 300000),
    "five-minute active sequence",
  );
  const opportunities = rows("opportunity");
  const slots = unique(
    opportunities,
    (e) => (stamp(e.slot) ? e.slot : undefined),
    need,
  );
  const { submitted, foundryWork, layoutToPrepareMs, prepareToSubmitMs } = submissions(
    ordered,
    need,
  );
  const observed = observe(ordered, submitted, slots, period, need);
  const traces = traceInputs(rows, windows, submitted, observed, need, check,
    config.calibration?.errorMs ?? 0);
  const memory = rows("memory").filter(
    (e) => e.gpuAttributed === true && Number.isFinite(e.mib) && e.mib > 0,
  );
  need(
    memory.length && memory.length === rows("memory").length,
    "attributed process-family and GPU memory",
  );
  const memoryPeakMiB = memory.length
    ? Math.max(...memory.map((e) => e.mib))
    : null;
  if (memoryPeakMiB !== null)
    check(memoryPeakMiB <= limits.memoryMiB, "memory budget");
  const context = {
    observed,
    opportunities,
    memory,
    config,
    period,
    need,
    check,
  };
  const phases = windows.map((w) => {
    need(
      !rows("captureStatus").some((e) => inside(e, w) && e.status !== "idle"),
      w.name + ": incomplete capture",
    );
    const sections = rates(w, rows("rateSwitch"), need);
    if (w.end - w.ms >= 300000) {
      for (const rate of [1, 0.045]) {
        need(
          traces.active.some((e) => {
            const due = traces.eligible.get(e.input);
            if (
              !due ||
              e.inputKind !== "press" ||
              !sections.some(
                (p) => p.rate === rate && inside(e, p) && inside(due, p),
              )
            )
              return false;
            return (
              rate === 1 ||
              Math.abs(due.ms - e.ms - 10 / rate) <= config.cadenceMs
            );
          }),
          rate + "× press with a physical result",
        );
      }
      const interrupts = rows("interrupt").filter((e) => inside(e, w));
      const dispatches = rows("dispatch");
      for (let start = w.ms; start + 10000 <= w.end; start += 10000) {
        const cue = interrupts.find(
          (e) => start <= e.ms && e.ms < start + 10000,
        );
        need(
          cue &&
            dispatches.some(
              (e) =>
                e.ms > cue.ms && e.ms < cue.ms + 10000 && e.phase === cue.phase,
            ),
          "interruption and dispatch every ten seconds",
        );
      }
    }
    // Include the whole window, so a rate switch cannot hide a stall. Also
    // inspect the tails within each rate even if the longer run masks them.
    return {
      ...measure(w, w.name, context),
      playback: sections.map((section, i) => {
        const name = w.name + " " + section.rate + "× #" + (i + 1);
        const inputs = traces.active.filter((e) => inside(e, section));
        need(inputs.length, name + ": active inputs");
        return {
          ...measure(section, name, context),
          latency: latency(
            traces,
            inputs,
            name + ": ",
            section.rate,
            config.cadenceMs,
            check,
            need,
          ),
        };
      }),
    };
  });
  const overall = latency(
    traces,
    traces.active,
    "",
    undefined,
    undefined,
    check,
    need,
  );
  return finalizeVerdict({
    failures: [...failures],
    missing: [...missing],
    phases,
    calibrationStatus: calibrated ? "calibrated" : "uncalibrated",
    calibration: calibrated ? config.calibration : null,
    rawCalibration: calibrated ? undefined : config.calibration ?? null,
    cadenceMs: config.cadenceMs,
    stages: {
      layoutToPrepareMs,
      prepareToSubmitMs,
      submitToVisibleMs: distribution(
        observed.fresh.map((frame) => frame.ms - frame.submit.ms),
      ),
    },
    foundryWork,
    rest: rows("rest")[0],
    presentations: {
      captured: observed.count,
      fresh: observed.fresh.length,
      repeated: observed.repeated,
      invalid: observed.invalid,
    },
    lifetimeMs: traces.lifetimeMs,
    latency: overall,
    memoryPeakMiB,
  });
}
