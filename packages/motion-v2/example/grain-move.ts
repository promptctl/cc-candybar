import {
  accepted,
  captureDisplacement,
  createTimedWorld,
  population,
  type Displacement,
  type Grains,
  type GrainId,
} from "@promptctl/candymotion";
import { addressed, emission } from "./grain-rows.js";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

const cloud = Symbol("powder");
type Id = GrainId<typeof cloud>;
function run(packed: boolean, veto: boolean) {
  const w = createTimedWorld(Symbol(), step);
  const [state, port] = result(
    w.edit((d) => population(d, cloud, packed ? undefined : addressed())),
  );
  const [other] = result(
    w.edit((d) => population(d, cloud, packed ? addressed() : undefined)),
  );
  const read = () => result(w.read(state));
  const peer = () => result(w.read(other));
  result(w.time.advance(1));
  const source = result(w.install({ id: Symbol(), initial: 3 }));
  const seed = Array.from({ length: result(w.read(source)) }, (_, i) =>
    emission(i, i + 1, i),
  );
  result(w.set(state, { kind: "emit", grains: seed }));
  result(w.set(other, { kind: "emit", grains: seed }));
  result(w.withdraw(source));
  let copies = 0;
  const template = addressed();
  const counted = {
    ...template,
    copy() {
      copies++;
      return template.copy();
    },
  };
  const invalid = w.edit((d) => {
    d.set(source, 4);
    return population(d, cloud, counted);
  });
  if (invalid.accepted || invalid.cause !== "inactive reference" || copies)
    throw Error("early allocation");
  if (w.time.wake) throw Error("membership work");
  const old = read(),
    a = old.member(0)!,
    b = old.member(1)!,
    c = old.member(2)!;
  const held = old.get(c)!,
    peerId = peer().member(2)!;
  const history: number[] = [];
  result(
    w.watch(
      [accepted(state, (f) => f.get(c)?.x, Object.is)],
      (x) => x,
      (sample) => history.push(sample.result!),
    ),
  );
  // @ts-expect-error A reading has no authority to replace population state.
  if (w.set(state, old).accepted) throw Error("replayed an old frame");
  const move = { id: c, frame: "world" as const, dx: 2, dy: 0 };
  const submit = (id: Id) =>
    w.edit((d) =>
      d.submit(port, "shift", { ...move, id }, captureDisplacement),
    );
  for (const first of [true, false]) {
    const clash = w.edit((d) => {
      if (first) d.submit(port, "shift", move, captureDisplacement);
      d.set(state, { kind: "retire", id: c });
      if (!first) d.submit(port, "shift", move, captureDisplacement);
    });
    if (clash.accepted || read() !== old)
      throw Error("retired a pending target");
  }
  if (submit(peerId).accepted) throw Error("foreign target");
  const queued = w.edit((d) =>
    d.submit(port, "shift", move, captureDisplacement),
  );
  result(queued);
  move.dx = 8;
  const remove = (id: Id) => w.set(state, { kind: "retire", id });
  if (remove(c).accepted || submit(c).accepted)
    throw Error("lost pending target");
  result(remove(b));
  result(w.set(state, { kind: "emit", grains: [emission(1, 3, -1)] }));
  const first = read(),
    replacement = first.member(1)!;
  if (
    remove(b).accepted ||
    submit(b).accepted ||
    first.get(b) ||
    first.get(replacement)?.y !== -1
  )
    throw Error("retargeted");
  const visit = (frame: Grains<typeof cloud>) => {
    const rows: Id[] = [];
    frame.visit((id) => rows.push(id));
    return rows;
  };
  // Addressing the original physical row now changes the wrong grain.
  if (
    packed &&
    (visit(old)[2] !== c ||
      visit(first)[1] !== c ||
      visit(first)[2] !== replacement)
  )
    throw Error("tail did not move");

  if (veto) {
    let proposed: number | undefined;
    const guard = result(
      w.connect(
        [
          {
            role: "cloud",
            accepts(f: Grains<typeof cloud>) {
              const x = f.get(c)?.x;
              if (x === 3) return true;
              proposed = x;
              return false;
            },
          },
        ] as const,
        { cloud: state },
      ),
    );
    const revision = w.revision;
    const refusal = w.time.elapse(ms(15));
    if (
      refusal.accepted ||
      proposed !== 5 ||
      refusal.transfers.length ||
      w.revision !== revision ||
      first !== read() ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "5" ||
      history.join() !== "3"
    )
      throw Error("published refused shift " + history);
    result(w.withdraw(guard));
  }
  result(remove(replacement));
  result(remove(a));
  const extra = Array.from({ length: 32 }, (_, i) =>
    emission(i + 10, 3, 10 + i),
  );
  result(
    w.set(state, {
      kind: "emit",
      grains: [emission(1, 3, -2), emission(0, 3, -3), ...extra],
    }),
  );
  if (packed && visit(read())[0] !== c) throw Error("did not move twice");
  const paid = w.time.elapse(ms(veto ? 0 : 15));
  result(paid);
  const [r] = paid.transfers;
  if (
    paid.transfers.length !== 1 ||
    r?.kind !== "contribution" ||
    r.to !== port ||
    r.origin.kind !== "submission" ||
    r.origin.revision !== queued.revision ||
    (r.amount as Displacement).id !== c ||
    (r.amount as Displacement).dx !== 2 ||
    r.interval.start.value !== 1 ||
    r.interval.end.value !== 2 ||
    paid.completed !== 1 ||
    w.time.remainder.decimal !== "5" ||
    history.join() !== "3,5"
  )
    throw Error("receipt " + history);
  const next = w.time.elapse(ms(5));
  result(next);
  const frame = read();
  if (
    frame.member(2) !== c ||
    frame.get(c)?.x !== 5 ||
    frame.get(c)?.y !== 2 ||
    frame.get(replacement) ||
    frame.get(a) ||
    first.get(c)?.x !== 3 ||
    peer().get(peerId)?.x !== 3 ||
    next.completed !== 1 ||
    next.transfers.length ||
    history.join() !== "3,5" ||
    w.time.wake
  )
    throw Error("repeated motion");
  let visited = 0;
  frame.visit((id, x, y) => {
    if ((id !== c && x !== 3) || (y === 2 && id !== c))
      throw Error("moved another row");
    visited++;
  });
  if (visited !== 35) throw Error("incomplete membership");
  result(w.dispose());
  if (held.x !== 3 || old.get(c)?.x !== 3 || frame.get(c)?.x !== 5)
    throw Error("lost retained values");
}
for (const packed of [true, false])
  for (const veto of [true, false]) run(packed, veto);
