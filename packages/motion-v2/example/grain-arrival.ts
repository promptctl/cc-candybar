import {
  captureLaunch,
  createTimedWorld,
  flight,
  accepted,
  type GrainRows,
  type VisitRow,
  type Launch,
  type Flight,
} from "@promptctl/candymotion";
import { ms } from "./drive.js";
import { result } from "./result.js";
import { addressed } from "./grain-rows.js";
import { constant, launch } from "./grain-seeds.js";

// A queued birth owns its number until acceptance. A computed sender
// can be withdrawn independently after a failed joint proposal.
const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
const [state, port] = result(w.edit((d) => flight(d, Symbol(), constant(0))));
result(w.time.advance(1));
const read = () => result(w.read(state));
const empty = read();
const installed = w.revision;
for (const grains of [null, undefined, false, 0]) {
  // @ts-expect-error A caller issuing an emission must supply an iterable.
  const invalid = w.set(state, { kind: "emit", grains });
  if (
    invalid.accepted ||
    w.revision !== installed ||
    read() !== empty ||
    w.time.wake
  )
    throw Error("accepted missing launch list");
}
result(w.set(state, { kind: "emit", grains: [] }));
if (read() !== empty || w.time.wake)
  throw Error("empty emission changed flight");
const send = (seed: Launch) =>
  w.edit((d) => {
    d.submit(port, "first", seed, captureLaunch);
    return [] as const;
  });
const start = read(),
  grain = launch(0, 2),
  other = launch(0, -3);
if (
  w.edit((d) => {
    d.submit(port, "first", grain, captureLaunch);
    d.submit(port, "second", other, captureLaunch);
    return [] as const;
  }).accepted ||
  w.time.wake
)
  throw Error("accepted competing launches");
const speed = { ...grain.velocity };
result(send({ ...grain, velocity: speed }));
speed.xPerSecond = 100;
const revision = w.revision;
if (
  send(other).accepted ||
  w.set(state, { kind: "emit", grains: [other] }).accepted ||
  w.revision !== revision ||
  read() !== start
)
  throw Error("lost pending birth");
const [source, competing] = result(
  w.edit((d) => {
    const source = d.install({ id: Symbol(), initial: 0 });
    return [
      source,
      d.contribute(
        port,
        { source: "second", decide: () => "once" },
        (n: number) => launch(n, -3),
        ["number"],
        { number: accepted(source) },
        (n) => n,
        captureLaunch,
      ),
    ] as const;
  }),
);
const failed = w.time.elapse(ms(100));
if (
  failed.accepted ||
  failed.transfers.length ||
  w.time.backlog !== 1 ||
  read() !== start
)
  throw Error("partial launch");
result(w.withdraw(competing));
result(w.withdraw(source));
const birth = w.time.elapse(ms(0));
result(birth);
const first = read(),
  id = first.member(0)!;
if (
  !id ||
  first.get(id)?.x !== 0 ||
  first.velocity(id)?.xPerSecond !== 2 ||
  birth.transfers.length !== 1 ||
  birth.transfers[0]?.source !== "first" ||
  send(other).accepted
)
  throw Error("lost issued birth");
const next = w.time.advance(1);
result(next);
if (next.transfers.length || read().get(id)?.x !== 0.2)
  throw Error("spent birth twice");
result(w.dispose());

// Flight and birth write the same proposed layout. No provider callback
// can mutate that layout after the synchronous visit returns.
for (const size of [108, 216]) {
  let copies = 0,
    visits = 0,
    writes = 0;
  let delayed: VisitRow | undefined;
  function storage(rows = addressed()): GrainRows {
    return {
      ...rows,
      copy() {
        copies++;
        return storage(rows.copy());
      },
      put(n, x, y) {
        writes++;
        rows.put(n, x, y);
      },
      visit(accept) {
        delayed = accept;
        rows.visit((n, x, y) => {
          visits++;
          accept(n, x, y);
        });
      },
    };
  }
  const clock = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 250,
  });
  const [cloud, inlet] = result(
    clock.edit((d) => flight(d, Symbol(), constant(-2), storage())),
  );
  const frame = () => result(clock.read(cloud));
  result(
    clock.set(cloud, {
      kind: "emit",
      grains: Array.from({ length: size }, (_, i) => launch(i, 1)),
    }),
  );
  const old = frame(),
    id = old.member(0)!;
  const veto = result(
    clock.connect(
      [
        { role: "cloud", accepts: (value: Flight) => !value.member(size) },
      ] as const,
      { cloud },
    ),
  );
  result(
    clock.edit((d) => {
      d.submit(inlet, "new", launch(size, 2), captureLaunch);
      return [] as const;
    }),
  );
  function finished() {
    if (!delayed) throw Error("missing traversal");
    try {
      delayed(0, 50, 60);
    } catch {
      return;
    }
    throw Error("provider retained a flight update");
  }
  for (const refused of [true, false]) {
    copies = visits = writes = 0;
    const report = clock.time.elapse(ms(refused ? 250 : 0));
    if (
      report.accepted === refused ||
      copies !== 1 ||
      visits !== size ||
      writes !== size + 1
    )
      throw Error("expected one proposed position layout");
    finished();
    if (refused) {
      if (frame() !== old || old.get(id)?.x !== 0)
        throw Error("changed old layout");
      result(clock.withdraw(veto));
    }
  }
  const after = frame();
  if (
    after.get(id)?.x !== 0.25 ||
    after.get(after.member(size)!)?.x !== 0 ||
    old.get(id)?.x !== 0
  )
    throw Error("changed accepted layout");
  result(clock.dispose());
}
