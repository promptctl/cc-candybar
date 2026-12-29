import { createTimedWorld } from "@promptctl/candymotion";
import {
  assembly,
  type AssemblyFrame,
  type Body,
  type BodyId,
  type Fasten,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { R, copy, force, impulse } from "./rapier-load.js";
import { result } from "./result.js";

const square = (x: number): Body => ({
  id: Symbol(),
  x,
  y: 0,
  shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1, vx: 1 },
});
const stop = (x: number): Body => ({ ...square(x), motion: { kind: "fixed" } });
const plate = square(-2),
  carriage = square(0),
  counterweight = square(2);
const bodies = [plate, carriage, counterweight, stop(-3.1), stop(3.1)];

const local = (id: BodyId, x: number) => ({ frame: { local: id }, x, y: 0 });
// [LAW:composability] Each author needs only the two live ends of their mount.
function mount(middle: BodyId, outer: BodyId, side: -1 | 1): Fasten {
  return {
    kind: "fasten",
    key: Symbol(),
    a: local(middle, side),
    b: local(outer, -side),
    angle: 0,
    contacts: false,
  };
}

function run(order: readonly Body[], rightFirst: boolean, refuse: boolean) {
  const counts = nativeCost();
  const fork = { ...R, ...counted(R, () => counts) };
  const gravity = { x: 0, y: 0 };
  const w = createTimedWorld(Symbol(), step);
  const [state, solver] = result(
    w.edit((d) =>
      assembly(d, fork, { gravity, bodies: order, solverIterations: 16 }),
    ),
  );
  const read = () => result(w.read(state));
  result(w.time.advance(4));
  const moving = read();
  const ids = bodies.map((b) => moving.member(b.id)!);
  const middle = moving.member(carriage.id)!;
  const left = mount(middle, moving.member(plate.id)!, -1),
    right = mount(middle, moving.member(counterweight.id)!, 1);
  const first = rightFirst ? right : left,
    second = rightFirst ? left : right;
  const outer = second.b.frame.local;
  const squares = [first.b.frame.local, middle, outer];
  function fasten(link: Fasten) {
    result(w.set(state, link));
    return read().connection(link.key)!.id;
  }
  const one = fasten(first),
    two = fasten(second);
  function check(frame: AssemblyFrame, speed: number) {
    if (
      one === two ||
      frame.connection(first.key)?.id !== one ||
      frame.connection(second.key)?.id !== two
    )
      throw Error("lost mount");
    for (const id of squares)
      if (!(Math.abs(frame.get(id)!.vx - speed) < 0.0001))
        throw Error(`expected each square at ${speed} m/s`);
  }
  check(read(), 1);
  if (!(moving.get(middle)!.x > 0)) throw Error("carriage never moved");

  // The 3 N s impulse is shared by 3 kg. A later 12 N over 10 ms
  // on the second mount's outer square adds another 0.04 m/s to all three.
  const kick = impulse(middle, local(middle, 0), 3);
  result(w.edit((d) => d.submit(solver, "push", kick, copy)));
  const push = w.time.advance(1);
  result(push);
  check(read(), 2);
  if (push.transfers.length !== 1) throw Error("missing carriage push");
  const load = force(outer, local(outer, 0), 12);
  result(w.edit((d) => d.submit(solver, "pull", load, copy)));
  if (refuse) {
    const before = read(),
      revision = w.revision;
    if (
      w.set(state, { ...first, b: second.b }).accepted ||
      read() !== before ||
      w.revision !== revision
    )
      throw Error("changed an occupied mount");
    let staged: AssemblyFrame | undefined;
    function accepts(frame: AssemblyFrame) {
      if (frame === before) return true;
      staged = frame;
      return false;
    }
    const veto = result(
      w.connect([{ role: "trial", accepts }] as const, { trial: state }),
    );
    const failed = w.time.elapse(ms(step.value));
    if (
      failed.accepted ||
      !staged ||
      failed.transfers.length ||
      read() !== before ||
      w.time.tick.value !== 5
    )
      throw Error("published refused pull");
    check(staged, 2.04);
    result(w.withdraw(veto));
  }
  const restores = counts.restores;
  const pull = w.time.elapse(ms(refuse ? 0 : step.value));
  result(pull);
  check(read(), 2.04);
  if (
    pull.transfers.length !== 1 ||
    pull.transfers[0]?.source !== "pull" ||
    counts.restores !== restores + Number(refuse)
  )
    throw Error("lost input or recovery");

  // The stops catch the assembly, then its rebound. Resolve the ends by
  // role to compare runs whose live identities necessarily differ.
  const poses = (frame: AssemblyFrame) => squares.map((id) => frame.get(id)!);
  const history: unknown[] = [poses(read())];
  let impact = false;
  while (w.time.wake) {
    if (w.time.tick.value > 300) throw Error("carriage never settled");
    const span = w.time.advance(1);
    result(span);
    if (span.transfers.some((t) => t.kind === "contribution"))
      throw Error("repeated pull");
    const frame = read();
    const contacts = frame.contacts.map((c) => {
      if (c.kind === "solved") impact = true;
      return [ids.indexOf(c.from), ids.indexOf(c.to), c];
    });
    history.push([poses(frame), contacts]);
  }
  check(read(), 0);
  if (!impact || poses(read()).some((p) => !p.sleeping))
    throw Error("expected impact and rest");
  result(w.dispose());
  return JSON.stringify(history);
}

for (const order of [bodies, [...bodies].reverse()])
  for (const rightFirst of [false, true])
    if (run(order, rightFirst, false) !== run(order, rightFirst, true))
      throw Error("refusal changed subsequent motion or contacts");
