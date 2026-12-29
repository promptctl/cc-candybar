import {
  createTimedWorld,
  current,
  type Evolution,
} from "@promptctl/candymotion";
import { actuation, type AssemblyFrame } from "@promptctl/candymotion/rapier";
import { failures, jets, stops } from "./rapier-comets.js";
import { star, centre } from "./rapier-star.js";
import { result } from "./result.js";
import { R, force, copy, expect } from "./rapier-load.js";
import { amber, breaks } from "./jet.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { ms } from "./drive.js";

type Fault = "none" | "stepped" | "opened" | "departed" | "conflict";
function flight(dt: number, fault: Fault) {
  const counts = nativeCost();
  const fork = counted(R, () => counts);
  let reject = false,
    checked = 0,
    decisions = 0;
  class World extends fork.World {
    override step(...args: Parameters<InstanceType<typeof R.World>["step"]>) {
      super.step(...args);
      this.impulseJoints.forEach((j) => {
        if (j.contactsEnabled()) throw Error("lost the seam's contact policy");
        checked++;
      });
      if (reject) throw Error("after the native step");
    }
  }
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: dt });
  const s = star(w, { ...R, ...fork, World }, stops);
  const { time } = w;
  const { seam, read, state, cyan, amber: right } = s;
  result(time.advance(1));
  const [rule, attempt, load] = result(
    jets(s, (q) => {
      decisions++;
      return breaks(q);
    }),
  );
  const early = result(w.subscribe(rule)),
    late = result(w.subscribe(rule));
  const history: string[] = [];
  const names = new Map<symbol, string>([
    [cyan, "cyan"],
    [right, "amber"],
    ...stops.map((stop, i) => [read().member(stop.id)!, String(i)] as const),
  ]);
  let veto = false;
  let sawOpen = false;
  result(
    w.connect(
      [
        {
          role: "stock",
          accepts: (frame: AssemblyFrame) => {
            if (!veto) return true;
            sawOpen = !frame.connection(seam.key);
            return false;
          },
        },
      ],
      { stock: state },
    ),
  );
  const record = () => {
    const frame = read();
    const left = frame.get(cyan)!,
      other = frame.get(right)!;
    const hits = frame.contacts.map((hit) => ({
      ...hit,
      from: names.get(hit.from),
      to: names.get(hit.to),
    }));
    history.push(JSON.stringify([time.tick.value, left, other, hits]));
    return [left.vx, other.vx] as const;
  };
  function advance(phase: "jets" | "burst") {
    const opening = phase === "jets";
    const delay = ms(dt * (opening ? 1.5 : 1));
    const refuse = opening
      ? fault === "stepped" || fault === "opened" || fault === "conflict"
      : fault === "departed";
    if (!refuse) return time.elapse(delay);
    // A second writer would see the evolved value, but has no authority
    // to overwrite even a single part of that owner's proposal.
    const conflict =
      fault === "conflict"
        ? result(
            w.edit(
              (d) =>
                [
                  d.transform(
                    {
                      initial: undefined,
                      evolve(next, v: number) {
                        return { next, output: v, needs: [] };
                      },
                    } satisfies Evolution<undefined, number, number>,
                    [0],
                    [current(state, (f) => f.get(cyan)!.vx)],
                    (v) => v,
                    (_, e) => {
                      e.set(state, { kind: "release", id: seam.id });
                      return undefined;
                    },
                  ),
                ] as const,
            ),
          )[0]
        : undefined;
    const before = read(),
      revision = w.revision,
      tick = time.tick.value,
      activity = counts.steps;
    const tested = result(w.read(attempt));
    reject = fault === "stepped";
    veto = fault === "opened" || fault === "departed";
    const failed = time.elapse(delay);
    if (
      failed.accepted ||
      (conflict && failed.cause !== "conflicting writes") ||
      (veto && !sawOpen) ||
      counts.steps !== activity + 1 ||
      time.tick.value !== tick ||
      w.revision !== revision ||
      read() !== before ||
      result(w.read(attempt))?.tick !== tested?.tick ||
      time.backlog !== 1 ||
      time.remainder.decimal !== String(dt / 2) ||
      failed.occurrences.length ||
      failed.transfers.length ||
      early.read().length
    )
      throw Error("rejected interval changed the accepted prefix");
    reject = veto = false;
    if (conflict) result(w.withdraw(conflict));
    return time.elapse(ms(0));
  }
  const first = advance("jets");
  result(first);
  const [left, v] = record();
  expect(left, dt / 500);
  expect(v, dt / 500);
  const found = early.read();
  if (found[0]?.kind !== "occurrence") throw Error("no failure");
  const cause = failures.read(found[0]);
  if (
    !cause ||
    cause.connection !== seam.id ||
    cause.actuator !== amber ||
    cause.pull.unit !== "N" ||
    cause.pull.value !== 12 ||
    cause.interval.start.value !== 1 ||
    cause.interval.end.value !== 2 ||
    cause.interval.step.value !== dt ||
    found.length !== 1 ||
    found[0] !== first.occurrences[0] ||
    first.occurrences.length !== 1 ||
    first.transfers.length !== 2 ||
    read().connection(seam.key) ||
    time.backlog ||
    checked < 2
  )
    throw Error("wrong failure or intact joint");
  const held = result(w.read(load));
  result(w.set(load, held));
  const next = advance("burst");
  result(next);
  const [a, b] = record();
  expect(a, -2 + dt / 500);
  expect(b, 2 + dt / 500);
  if (
    next.transfers.length !== 2 ||
    next.transfers.some((t) => t.source !== "burst") ||
    early.read().length
  )
    throw Error("wrong response to opening");
  const impacts = new Set<symbol>();
  while (time.wake) {
    if (history.length > 600) throw Error("never came to rest");
    const span = time.advance(1);
    result(span);
    if (span.transfers.some((t) => t.kind === "contribution"))
      throw Error("repeated a command");
    record();
    for (const contact of read().contacts)
      if (contact.kind === "solved" && Math.abs(contact.impulse.x) > 1)
        for (const id of [cyan, right])
          if (contact.from === id || contact.to === id) impacts.add(id);
  }
  const rest = counts.steps;
  result(time.advance(360000));
  if (
    impacts.size !== 2 ||
    counts.steps !== rest ||
    !read().get(cyan)?.sleeping ||
    !read().get(right)?.sleeping ||
    decisions !== (fault === "none" || fault === "departed" ? 1 : 2) ||
    early.read().length
  )
    throw Error("lost landing or repeated work");
  const stale = actuation(force(right, centre(right)), seam);
  if (
    w.edit((d) => d.submit(s.port, "stale", stale, copy)).accepted ||
    time.wake
  )
    throw Error("stale release");
  result(w.dispose());
  const retained = late.read();
  if (
    retained.length !== 2 ||
    retained[1]?.kind !== "retirement" ||
    retained[0] !== found[0] ||
    failures.read(found[0]) !== cause
  )
    throw Error("lost accepted failure");
  return history;
}
for (const dt of [10, 5]) {
  const clean = flight(dt, "none");
  for (const fault of ["stepped", "opened", "departed", "conflict"] as const) {
    const retry = flight(dt, fault);
    if (
      clean.length !== retry.length ||
      retry.some((sample, i) => sample !== clean[i])
    )
      throw Error("recovery diverged through impact");
  }
}

{
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const stars = [star(world, R), star(world, R)];
  const readers = stars.map((s) => {
    const [rule] = result(jets(s));
    return [
      result(world.subscribe(rule)),
      result(world.subscribe(rule)),
    ] as const;
  });
  const flight = world.time.advance(2);
  result(flight);
  const first = readers.map(([fast]) => fast.read()[0]!);
  if (
    first[0] === first[1] ||
    first[0]!.id === first[1]!.id ||
    flight.transfers.length !== 8
  )
    throw Error("merged equal failures");
  for (const i of [1, 0]) {
    const second = readers[i]![1].read();
    if (
      second.length !== 1 ||
      second[0]?.kind !== "occurrence" ||
      second[0] !== first[i] ||
      failures.read(second[0])?.connection !== stars[i]!.seam.id
    )
      throw Error("retargeted failure");
  }
  result(world.dispose());
}

// A surviving test and even a second identical force are insufficient.
// Only the force actually delivered with the opening can launch the burst.
for (const substitute of ["absent", "force", "opening"]) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const s = star(w, R);
  const [rule, , load, supply] = result(jets(s));
  const cursor = result(w.subscribe(rule));
  const request = result(w.read(load));
  result(w.withdraw(supply));
  const other =
    substitute === "absent"
      ? undefined
      : actuation(request.force, substitute === "opening" ? s.seam : undefined);
  if (other) result(w.edit((d) => d.submit(s.port, "other", other, copy)));
  const span = w.time.advance(2);
  result(span);
  if (
    span.transfers.length !== 1 + Number(!!other) ||
    span.occurrences.some((e) => failures.read(e)) ||
    cursor.read().length ||
    s.read().connection(s.seam.key) !==
      (substitute === "opening" ? undefined : s.seam)
  )
    throw Error("a different jet triggered the burst");
  expect(s.read().get(s.amber)!.vx, other ? 0.02 : -0.04);
  result(w.dispose());
}

// Force multiplicity is physical. Firing one request or opening one
// connection twice would give two consequences a single cause.
for (const mode of ["single", "independent", "repeated", "conflict"] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const counts = nativeCost();
  const s = star(w, { ...R, ...counted(R, () => counts) });
  const { cyan, amber, seam, port, read } = s;
  const point = centre(amber);
  const x = { unit: "N" as const, value: 12 };
  const input = { ...force(amber, point), x };
  const link = { id: seam.id, key: seam.key };
  const first = actuation(input, mode === "repeated" ? undefined : link);
  const second =
    mode === "repeated"
      ? first
      : actuation(input, mode === "conflict" ? link : undefined);
  for (const base of [{}, Object.create(Object.getPrototypeOf(first))]) {
    const counterfeit = Object.assign(base, first, { force: input });
    if (w.edit((d) => d.submit(port, "copy", counterfeit, copy)).accepted)
      throw Error("a mutable copy impersonated the firing");
  }
  const clash = mode === "repeated" || mode === "conflict";
  const initial = w.revision;
  if (
    clash &&
    w.edit((d) => {
      d.submit(port, "first", first, copy);
      d.submit(port, "second", second, copy);
    }).accepted
  )
    throw Error("admitted competing requests together");
  if (w.revision !== initial) throw Error("retained part of a refused batch");
  result(
    w.edit((d) => {
      d.submit(port, "cyan", force(cyan, centre(cyan), -8), copy);
      d.submit(port, "first", first, copy);
      if (mode === "independent") d.submit(port, "second", second, copy);
    }),
  );
  const accepted = w.revision;
  if (clash && w.edit((d) => d.submit(port, "second", second, copy)).accepted)
    throw Error("admitted an irreconcilable later submission");
  if (w.revision !== accepted || counts.steps)
    throw Error("invalid request consumed work");
  x.value = 2;
  point.frame.local = cyan;
  link.key = Symbol();
  const span = w.time.advance(1);
  result(span);
  const independent = mode === "independent";
  if (
    span.transfers.length !== (independent ? 3 : 2) ||
    !!read().connection(seam.key) !== (mode === "repeated") ||
    copy(first) !== first ||
    !read().applied(first) ||
    read().applied(second) !== (independent || first === second) ||
    first.force.x.value !== 12 ||
    !Object.isFrozen(first.force.at.frame)
  )
    throw Error("lost firing identity");
  for (const id of [cyan, amber])
    expect(read().get(id)!.vx, independent ? 0.08 : 0.02);
  result(w.dispose());
}

// The second sender here is computed. Withdrawing it resolves the
// conflict without withdrawing the accepted direct input or the receiver.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const counts = nativeCost();
  const s = star(w, { ...R, ...counted(R, () => counts) });
  const [rule, , , supply] = result(jets(s));
  const cursor = result(w.subscribe(rule));
  const direct = actuation(force(s.amber, centre(s.amber), 12), s.seam);
  result(w.edit((d) => d.submit(s.port, "direct", direct, copy)));
  const trial = w.time.elapse(ms(10));
  if (
    trial.accepted ||
    counts.steps ||
    trial.transfers.length ||
    cursor.read().length ||
    !s.read().connection(s.seam.key)
  )
    throw Error("two openings reached the simulation");
  result(w.withdraw(supply));
  const retry = w.time.elapse(ms(0));
  result(retry);
  if (
    retry.transfers.length !== 2 ||
    s.read().connection(s.seam.key) ||
    !s.read().applied(direct) ||
    cursor.read().length
  )
    throw Error("lost the accepted request");
  expect(s.read().get(s.amber)!.vx, 0.02);
  result(w.dispose());
}
