import {
  accepted,
  captureGrainImpulse,
  createTimedWorld,
  flight,
  neighbors,
  type GrainImpulse,
  type Grains,
  type TimedEdit,
} from "@promptctl/candymotion";
import { constant, launch } from "./grain-seeds.js";
import { result } from "./result.js";

declare const console: { log(line: string): void };

function pulse([a, b]: [Grains, Grains]) {
  const hits: GrainImpulse[] = [];
  neighbors(b).between(a, { unit: "m", value: 1 }, (to, from) =>
    hits.push({ to, from, frame: "world", unit: "N s", x: 0.6, y: 0 }),
  );
  return hits;
}

// [LAW:nothing-unseen] Only position blocks are allocated by emission at
// rest. Measure slices of those blocks, excluding fresh velocity arrays,
// index construction and shallow copies of the block table.
function instrument(work: { copied: number }, emit: () => void) {
  const Native = Float64Array;
  class Coordinates extends Native {
    override slice(start?: number, end?: number) {
      const copied = super.slice(start, end);
      work.copied += copied.byteLength;
      return copied;
    }
  }
  globalThis.Float64Array = new Proxy(Native, {
    construct: (_, args) => Reflect.construct(Coordinates, args),
  });
  try {
    emit();
  } finally {
    globalThis.Float64Array = Native;
  }
}

// Count the inputs to each actual receiver reduction. The flight law
// samples the resulting velocity once per moving member.
function meter<W extends symbol>(
  draft: TimedEdit<W>,
  work: { inputs: number; reductions: number },
) {
  const receive = new Proxy(draft.receive, {
    apply(register, _, [outputs, receiver, ...args]) {
      const measured = {
        ...receiver,
        receive(batch: readonly unknown[]) {
          work.reductions++;
          work.inputs += batch.length;
          return receiver.receive(batch);
        },
      };
      return Reflect.apply(register, draft, [outputs, measured, ...args]);
    },
  });
  return { admit: draft.admit, receive };
}

function trial(far: number, partners: 1 | 2) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  function populate(kg: number, xs: number[], expectedVx: number) {
    const work = { inputs: 0, reductions: 0, steps: 0, samples: 0, copied: 0 };
    const rule = constant(0);
    const [state, , port] = result(
      w.edit((d) =>
        flight(
          meter(d, work),
          Symbol(),
          {
            ...rule,
            sample(dt, x, y, vx, vy) {
              if (vx !== expectedVx || vy !== 0)
                throw Error("wrong velocity before drift");
              work.samples++;
              return rule.sample(dt, x, y, vx, vy);
            },
          },
          undefined,
          { unit: "kg", value: kg },
        ),
      ),
    );
    const grains = xs.map((x, i) => ({
      ...launch(i, 0),
      at: { frame: "world" as const, x, y: 0 },
    }));
    instrument(work, () => result(w.set(state, { kind: "emit", grains })));
    work.copied = 0;
    return { state, port, work };
  }
  // Put the second partner beyond the distant rows to touch a second block.
  const xs = [0.5, ...Array.from({ length: far }, (_, i) => i + 3)];
  if (partners === 2) xs.push(-0.5);
  const a = populate(1, [0], partners * 0.6),
    b = populate(2, xs, -0.3);
  result(
    w.edit((d) => {
      d.transferEach(
        { from: b.port, to: a.port },
        { source: "pulse", decide: () => "once" },
        pulse,
        [0, 1],
        [
          accepted(a.state, (f) => f, Object.is),
          accepted(b.state, (f) => f, Object.is),
        ],
        (left, right) => [left, right],
        captureGrainImpulse,
      );
    }),
  );
  const { members, work } = result(w.inspect());
  const owners = [a, b].map((side) => {
    const installed = work.find(
      ({ kind, outputs }) =>
        kind === "receiver" &&
        outputs.some(({ target }) => target === side.state),
    );
    if (!installed) throw Error("missing flight owner");
    return { count: side.work, owner: installed.owner };
  });
  result(
    w.trace([], ({ evaluated }) => {
      for (const { count, owner } of owners)
        count.steps += evaluated.filter(
          (candidate) => candidate === owner,
        ).length;
    }),
  );
  const step = w.time.advance(1);
  result(step);
  const exchanges = step.transfers.length;
  for (const side of [a, b])
    if (
      side.work.inputs !== partners ||
      side.work.reductions !== 1 ||
      side.work.steps !== 1
    )
      throw Error("expected one batch per owner");
  if (
    a.work.samples !== 1 ||
    b.work.samples !== partners ||
    exchanges !== partners
  )
    throw Error("expected one kick per pair and one sample per moving grain");
  if (
    work.length !== 3 ||
    !a.work.copied ||
    !b.work.copied ||
    b.work.copied >= far * 16
  )
    throw Error("expected sparse updates from one sender and two owners");
  result(w.dispose());
  const observation = {
    far,
    partners,
    members: members.length,
    participants: work.length,
    exchanges,
    a: a.work,
    b: b.work,
  };
  console.log(JSON.stringify(observation));
  return observation;
}

for (const partners of [1, 2] as const) {
  const small = trial(108, partners),
    large = trial(216, partners);
  if (
    small.members !== large.members ||
    small.a.copied !== large.a.copied ||
    small.b.copied !== large.b.copied
  )
    throw Error("distant grains increased admissions or coordinate copies");
}
