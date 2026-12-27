import type { Device, Frame } from "@promptctl/motion";
import { createScenes } from "../../site/ui/motion-scenes";
import {
  mountBenchHost as mount,
  type HostKind,
} from "../../site/ui/motion-hosts";
import { handClock, land, nextFrame, send, until } from "./runner";

const hz = 120;
const period = 1000 / hz;
const display = handClock(0);
const benches: {
  kind: HostKind;
  root: HTMLElement;
  device: Device;
  read: () => Frame<string>;
}[] = [];

export const mountBenchHost: typeof mount = (
  kind,
  root,
  device,
  keys,
  setup,
  activate,
) => {
  const host = mount(kind, root, device, keys, setup, activate, display.clock);
  function read() {
    const view = host.world.presentation.get();
    if (view.state === "failed" || view.state === "stale") throw view.error;
    if (view.state !== "current") throw Error(`${kind} is ${view.state}`);
    return view.frame;
  }
  benches.push({ kind, root, device, read });
  return host;
};

function summary(costs: number[]) {
  const sorted = costs.slice().sort((a, b) => a - b);
  const p = (fraction: number) =>
    sorted[Math.ceil(sorted.length * fraction) - 1]!;
  return {
    turns: costs.length,
    firstMs: costs[0],
    medianMs: p(0.5),
    p95Ms: p(0.95),
    worstMs: p(1),
    worstTurn: costs.indexOf(p(1)) + 1,
    overBudget: costs.filter((cost) => cost > period).length,
  };
}

async function measure() {
  const query = new URLSearchParams(location.search);
  const host = query.get("host");
  const rows = Number(query.get("rows"));
  const contacts = query.get("contacts")!;
  const turns = rows === 1 ? 552 : 2 * hz;
  if (host !== "strip" && host !== "panel")
    throw Error("Expected the host to strike");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1210,
    height: 850 + (rows - 1) * 220,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const ready = (kind: HostKind) =>
    document.querySelector<HTMLButtonElement>(
      `#${kind} [data-action=shatter-row]:enabled`,
    );
  const waitForBenches = () =>
    until("both fracture benches to accept input", () => {
      display.turn(period);
      const error = document.querySelector('[role="alert"]');
      if (error) throw Error(error.textContent!);
      return benches.length === 2 && !!ready("strip") && !!ready("panel");
    });
  await waitForBenches();
  const selector =
    document.querySelector<HTMLSelectElement>("#fracture-contacts")!;
  if (selector.value !== contacts) {
    benches.length = 0;
    selector.value = contacts;
    selector.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForBenches();
  }
  if (selector.value !== contacts)
    throw Error("Collision setting did not apply");
  // [LAW:composability] Duplicate the real scene and camera on the same
  // device. Each row has its own Rapier world and its own Shatter row edit.
  const extraStrikes: (() => void)[] = [];
  if (rows > 1) {
    const { root, device } = benches.find((b) => b.kind === host)!;
    const scene = createScenes().fracture;
    const contactMode = scene.knobs.find((k) => k.id === selector.id);
    if (contactMode?.kind !== "choice")
      throw Error("Missing collision selector");
    contactMode.write(contacts);
    const extra = Array.from({ length: rows - 1 }, () => {
      const stage = document.createElement("div");
      stage.className = root.className;
      root.after(stage);
      const bench = scene.mountBench(
        host,
        stage,
        device,
        () => {},
        (error) => {
          throw error;
        },
      );
      bench.world.presentation.subscribe(() => {
        const view = bench.world.presentation.get();
        if (view.state === "current") bench.onFrame(view.frame);
      });
      return () =>
        bench.snapshot().actions.find((a) => a.id === "shatter-row")!;
    });
    await until("all stress rows to accept input", () => {
      display.turn(period);
      return extra.every((action) => !action().disabled);
    });
    for (const action of extra) extraStrikes.push(action().run);
  }
  const readyMs = performance.now();
  document.getElementById(host)!.scrollIntoView({ block: "start" });
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) {
    await nextFrame();
    display.turn(period);
  }

  const button = ready(host)!;
  const runs = benches.map((bench) => ({
    ...bench,
    before: bench.read(),
  }));
  const struck = runs.filter((b) => b.kind === host);
  if (struck.length !== rows) throw Error(`Expected ${rows} ${host} rows`);
  const costs: number[] = [],
    simulation: number[] = [],
    submission: number[] = [],
    copy: number[] = [];
  let firstDebrisMs: number | undefined;
  let firstSecondEnd = 0;
  let end = 0;
  let next = performance.now();
  const start = next;
  button.click();
  for (const strike of extraStrikes) strike();
  const clickMs = performance.now() - start;
  // [LAW:verifiable-goals] Each turn delivers one 120 Hz deadline to both
  // hosts. Time their combined work with the independent wall clock through
  // both canvas copies. The first turn includes the synchronous strike.
  for (let turn = 1; turn <= turns; turn++) {
    if (turn > 1)
      await new Promise((done) => setTimeout(done, next - performance.now()));
    const began = turn === 1 ? start : performance.now();
    display.turn(period);
    end = performance.now();
    if (turn === hz) firstSecondEnd = end;
    next = Math.max(next + period, end);
    let simulated = 0,
      submitted = 0,
      copied = 0,
      broken = 0;
    for (const { kind, before, read, root } of runs) {
      const frame = read();
      const elapsedTicks = Math.round(
        (frame.simulatedSeconds - before.simulatedSeconds) * hz,
      );
      if (
        elapsedTicks !== turn ||
        frame.omittedSeconds !== before.omittedSeconds
      )
        throw Error(
          `${kind} turn ${turn} advanced to tick ${elapsedTicks}, omitted ${frame.omittedSeconds}s`,
        );
      if (kind !== host) continue;
      if (turn === 1) {
        if (!root.hasAttribute("data-motion-presented"))
          throw Error(`${host} did not paint`);
        if (frame.pieces.some((piece) => piece.status === "detached")) broken++;
      }
      simulated += frame.simulationMs;
      submitted += frame.submissionMs;
      copied += frame.copyMs;
    }
    if (broken === rows) firstDebrisMs = end - start;
    costs.push(end - began);
    simulation.push(simulated);
    submission.push(submitted);
    copy.push(copied);
  }
  const perRow = struck.map(
    ({ read }) =>
      read().pieces.filter((piece) => piece.status === "detached").length,
  );
  const detached = perRow.reduce((sum, count) => sum + count, 0);
  const minimum = host === "strip" ? 261 : 237;
  if (perRow.some((count) => count < minimum))
    throw Error(
      `${host} expected at least ${minimum} pieces per row, got ${perRow}`,
    );
  if (firstDebrisMs !== costs[0])
    throw Error(`${host} did not show the break on the first turn`);
  return JSON.stringify(
    {
      host,
      contacts,
      rows,
      turns,
      detached,
      perRow,
      readyMs,
      clickMs,
      firstDebrisMs,
      combined: {
        firstTenMs: costs.slice(0, 10),
        overBudget: costs.filter((cost) => cost > period).length,
        firstSecond: summary(costs.slice(0, hz)),
        sustained: summary(costs.slice(hz)),
        sustainedTurnsPerSecond: (1000 * (turns - hz)) / (end - firstSecondEnd),
      },
      struckHost: {
        simulation: summary(simulation),
        submission: summary(submission),
        copy: summary(copy),
      },
    },
    (_key, value) => (typeof value === "number" ? +value.toFixed(2) : value),
    2,
  );
}

land(measure());
