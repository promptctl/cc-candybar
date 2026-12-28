import {
  accepted,
  current,
  claim,
  createTimedWorld,
  createWorld,
  portion,
  type Receiver,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol(),
  width = Symbol("width"),
  other = Symbol("width");
const w = createTimedWorld(scope, step);
const n = result(w.install({ id: Symbol(), initial: 3 })),
  slot = result(w.slot({ id: Symbol(), initial: 2 })),
  label = result(w.install({ id: Symbol(), initial: "red" }));
const provider = {
  [width]: n,
  [other]: slot,
  get label() {
    throw Error("read the extra endpoint");
  },
};
const first = result(w.connect([width, claim(other)], provider));
let calls = 0;
const twice = (n: number) => {
  calls++;
  return 2 * n;
};
const query = result(w.bind(twice, [width], provider, (v) => v));
const rows = result(
  w.install({ id: Symbol(), initial: [1, 0] }, (v) => v.slice()),
);
const out = result(w.install({ id: Symbol(), initial: 0 }));
const capacity: Receiver<number, number> = {
  receive: (values) => values.reduce((a, b) => a + b, 0),
};
const power = result(w.install({ id: Symbol(), initial: 0 }));
const [job, body, lamp] = result(
  w.edit((d) => {
    d.derive(
      portion<typeof scope, number[], number>(rows, {
        start: 1,
        end: 2,
        read: (v) => v[1]!,
        replace: (v, k: number) => [v[0]!, k],
      }),
      (v: number) => v,
      [0],
      [current(out)],
      (v) => v,
    );
    const job = d.derive(
      power,
      twice,
      [width],
      { [width]: accepted(n) },
      (v) => v,
    );
    const body = d.receive([out], capacity, {
      initial: 0,
      evolve(p, k) {
        const next = p + (k ?? 0);
        return { next, output: [next], needs: [] };
      },
    });
    const lamp = d.contribute(
      body,
      { source: "lamp", decide: () => "once" },
      (v: number) => v,
      [other],
      { [other]: current(power) },
      (v) => v,
    );
    return [job, body, lamp] as const;
  }),
);
const snapshot = w.inspect();
const prior = result(snapshot);
const old = prior.connections.filter((c) => c.owner === first);
const write = prior.work.find((c) => c.owner === job);
const route = prior.work.find((c) => c.owner === lamp);
const coverage = prior.work.find((c) => c.outputs[0]?.target === rows)
  ?.outputs[0]?.coverage;
if (
  snapshot.tick.value !== 0 ||
  snapshot.revision !== w.revision ||
  prior.members.length !== 12 ||
  !prior.members.some((m) => m.kind === "slot" && m.id === slot) ||
  !prior.members.some((m) => m.kind === "query" && m.id === query) ||
  prior.work.length !== 4 ||
  old.length !== 2 ||
  !old.some((c) => c.role === width && c.endpoint === n && !c.exclusive) ||
  !old.some((c) => c.role === other && c.endpoint === slot && c.exclusive) ||
  !prior.connections.some(
    (c) => c.owner === query && c.role === width && c.endpoint === n,
  ) ||
  write?.inputs[0]?.when !== "accepted" ||
  write.inputs[0].endpoint !== n ||
  write.outputs[0]?.target !== power ||
  !coverage ||
  coverage.start !== 1 ||
  coverage.end !== 2 ||
  "replace" in coverage ||
  route?.kind !== "contribution" ||
  route.to !== body ||
  route.inputs[0]?.when !== "current" ||
  route.inputs[0].endpoint !== power ||
  !prior.work.some(
    (c) => c.owner === body && c.kind === "receiver" && c.interval,
  ) ||
  calls
)
  throw Error("inspect selected work");
const acceptedSlot = result(w.claimAt(slot));
if (
  acceptedSlot?.owner !== first ||
  acceptedSlot.endpoints.length !== 2 ||
  !acceptedSlot.endpoints.every((a) =>
    old.some(
      (b) =>
        a.role === b.role &&
        a.endpoint === b.endpoint &&
        a.exclusive === b.exclusive,
    ),
  )
)
  throw Error("claim and view disagree");
// Reusing an observation as local scratch cannot edit the next one.
Object.assign(coverage, { start: 0 });
Object.assign(old[0]!, { exclusive: false, endpoint: label });
if (result(w.claimAt(slot))?.endpoints.some((e) => e.endpoint === label))
  throw Error("live claim data");
result(w.withdraw(label));
const before = w.revision;
if (
  w.connect([width], { [width]: undefined }).accepted ||
  w.revision !== before
)
  throw Error("missing role");
const [replacement] = result(
  w.edit((d) => {
    d.withdraw(first);
    return [d.connect([claim(other)], provider)] as const;
  }),
);
result(w.time.advance(1));
const after = w.inspect();
const now = result(after);
if (
  after.tick.value !== 1 ||
  after.revision !== w.revision ||
  result(w.claimAt(slot))?.owner !== replacement ||
  now.work.find((c) => c.outputs[0]?.target === rows)?.outputs[0]?.coverage
    ?.start !== 1 ||
  result(w.read(rows)).join() !== "1,6" ||
  now.members.some((m) => m.id === first || m.id === label) ||
  !now.connections.some(
    (c) => c.owner === replacement && c.endpoint === slot,
  ) ||
  !prior.members.some((m) => m.id === label) ||
  prior.connections.filter((c) => c.owner === first).length !== 2 ||
  Number(calls) !== 1 ||
  result(w.read(out)) !== 6
)
  throw Error("live and retained views");
let blocked = false;
result(
  w.watch(
    [accepted(n)],
    (v) => v,
    () => {
      const attempt = w.inspect();
      if (
        !attempt.accepted &&
        attempt.cause === "delivering observations" &&
        attempt.target === w.inspect
      )
        blocked = true;
    },
  ),
);
if (!blocked) throw Error("wrong inspection target");
result(w.dispose());
const closed = w.inspect();
if (
  closed.accepted ||
  closed.cause !== "disposed world" ||
  closed.target !== w.inspect
)
  throw Error("disposed inspection");
const plain = createWorld(scope).inspect();
if ("tick" in plain) throw Error("invented clock");
function invalid() {
  // @ts-expect-error Inspection grants identity alone.
  w.withdraw(prior.members[0]!.id);
  // @ts-expect-error A span cannot apply a patch.
  coverage?.replace([1, 2], 7);
}
void invalid;

const queue = createWorld(scope);
const signal = result(queue.install({ id: Symbol(), initial: 0 }));
const target = result(queue.install({ id: Symbol(), initial: 0 }));
const counts: number[] = [];
const control = result(
  queue.control(
    [accepted(signal)],
    (n) => n,
    (sample, respond) => {
      if (sample.result === 1)
        for (const value of [1, 2, 3])
          respond((d) => {
            counts.push(result(queue.inspect()).responses);
            d.set(target, value);
          });
    },
  ),
);
result(queue.set(signal, 1));
if (
  control.failure ||
  counts.join() !== "2,1,0" ||
  result(queue.read(target)) !== 3 ||
  result(queue.inspect()).responses !== 0
)
  throw Error("undispatched responses");
result(queue.dispose());
