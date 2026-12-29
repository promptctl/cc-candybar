import {
  dividePlate,
  current,
  locate,
  Region,
  centroid,
  mapCut,
  plateFrame,
  worldPoint,
  type Face,
} from "@promptctl/candymotion";
import {
  onCarrier,
  separating,
  type AssemblyFrame,
  type Body,
} from "@promptctl/candymotion/rapier";
import { at, plate, front, mark, sheet } from "./plate.js";
import { support } from "./anchor.js";
import { result } from "./result.js";
import { ms } from "./drive.js";
import { R, setup, expect, force, impulse, copy } from "./rapier-load.js";
import { centre } from "./rapier-star.js";
import { carrier, cracks, panel, patternFor } from "./rapier-panel.js";
import { pictures } from "./pictures.js";
import { counted, nativeCost } from "./rapier-counters.js";

const mount = {
  id: Symbol("support"),
  x: 8,
  y: 5,
  motion: { kind: "fixed" },
  shape: { kind: "box", halfWidth: 0.25, halfHeight: 0.25 },
} satisfies Body;
const drawing = Symbol("printed");
function held(
  shared: boolean,
  reverse: boolean,
  retry: boolean,
  viewed: boolean,
) {
  const cost = nativeCost();
  const t = panel(carrier, [mount], patternFor(reverse), 10, {
    ...R,
    ...counted(R, () => cost),
  });
  const { w, state, port, id, read, plan } = t;
  const supportId = read().member(mount.id)!;
  const key = Symbol("rivet");
  const pattern = plan.division;
  const source = shared ? mark(2, 0.5) : mark(3.5, 2);
  const map = mapCut(front, drawing, pattern.parts, () => ({
    frame: drawing,
    x: 10,
    y: 0,
  }));
  const right = pattern.parts.find((p) => centroid(p.region).x > 2)!;
  const preferred = map.pieces.find((p) => p.region === right.region)!.front;
  const local = plateFrame(plate, 1);
  const a = local.on(id, source.local);
  const b = { frame: { local: supportId }, x: a.x - mount.x, y: a.y - mount.y };
  result(
    w.set(state, {
      kind: "pin",
      key,
      a: reverse ? b : a,
      b: reverse ? a : b,
      contacts: false,
    }),
  );
  const pin = read().connection(key)!;
  // Read the final selection directly. The split consumes it, so the
  // same pin remains unmarked in both solves, including on a late retry.
  const [signals] = result(
    w.edit((d) => {
      const total = d.install({ id: Symbol(), initial: 0 });
      const relay = d.receive(
        [total],
        {
          receive: (charges: readonly number[]) =>
            charges.reduce((a, b) => a + b, 0),
        },
        {
          initial: 0,
          evolve: (n: number, q: number | undefined) => {
            const next = n + (q ?? 0);
            return { next, output: [next] as const, needs: [] };
          },
        },
      );
      d.contribute(
        relay,
        { source: "pin selection", decide: () => "once" },
        (marked: boolean) => (marked ? 2 : 1),
        [0],
        [
          current(
            state,
            (f) => f.connection(key),
            (a, b) => marked(a) === marked(b),
          ),
        ],
        marked,
      );
      function marked(p: ReturnType<AssemblyFrame["connection"]>) {
        return p?.kind === "pin" && (reverse ? p.b : p.a).follows !== undefined;
      }
      return [total] as const;
    }),
  );
  function select(choice?: Face<typeof drawing>) {
    const match = support(source, map, choice);
    if (!match.split) return false;
    const face = map.pieceFor(match.anchor.face)!;
    const part = pattern.idOf(face.region);
    const original = map.sourceAt(match.anchor);
    if (!original || original === "new surface") throw Error("missing print");
    result(
      w.set(state, {
        kind: "follow",
        id: pin.id,
        split: plan,
        part,
        at: original.local,
      }),
    );
    return true;
  }
  const before = read();
  if (shared && (select() || read() !== before)) throw Error("guessed a side");
  const history = pictures(w, state, (frame, stamp) => ({ frame, stamp }));
  const observed: Array<ReturnType<typeof history.read>> = [];
  const view = viewed ? history.observe((p) => observed.push(p)) : undefined;
  result(w.time.elapse(ms(30)));
  const [job] = result(t.pull("both"));
  const reader = result(w.subscribe(job));
  // The clamps cancel against a centre force. The remaining 3 N s right
  // through the pivot must be resisted by the original pin during this solve.
  result(
    w.edit((d) => {
      d.submit(port, "balance", force(id, centre(id), -24), copy);
      d.submit(port, "at pin", impulse(id, a, 3), copy);
    }),
  );
  const ink = result(w.install({ id: Symbol(), initial: "blue" }));
  const picture = history.read(),
    old = t.graph();
  const initialJoints = cost.joints;
  function veto(elapsed: number) {
    const frame = read(),
      revision = w.revision,
      count = observed.length;
    const failed = w.time.elapse(ms(elapsed));
    if (
      failed.accepted ||
      w.revision !== revision ||
      read() !== frame ||
      w.time.tick.value !== 3 ||
      read().connection(key)?.id !== pin.id ||
      !read().get(id) ||
      observed.length !== count ||
      t.graph() !== old ||
      failed.transfers.length ||
      failed.occurrences.length ||
      reader.read().length ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "5"
    )
      throw Error("partial release");
  }
  if (retry && shared) {
    veto(15);
    if (cost.joints !== initialJoints)
      throw Error("joint on an unchosen front");
  }
  const snapshots = cost.snapshots;
  if (!select(shared ? preferred : undefined) || cost.snapshots !== snapshots)
    throw Error("selection advanced the solver");
  if (retry) {
    let saw = false;
    const stop = result(
      w.connect(
        [
          {
            role: "plate",
            accepts: (f: AssemblyFrame) => {
              if (f.get(id)) return true;
              saw =
                f.connection(key)?.id === pin.id &&
                !!f.member(plan.key(right.id));
              return false;
            },
          },
        ],
        { plate: state },
      ),
    );
    veto(shared ? 0 : 15);
    if (!saw || cost.joints !== initialJoints + 1)
      throw Error("missed provisional native pin");
    result(w.withdraw(stop));
  }
  result(w.set(ink, "red"));
  const paid = w.time.elapse(ms(retry ? 0 : 15));
  result(paid);
  const final = read();
  const link = final.connection(key)!;
  const pivot = reverse ? link.b : link.a;
  const other = reverse ? link.a : link.b;
  const child = final.member(plan.key(right.id))!;
  const failures = reader
    .read()
    .flatMap((e) => (e.kind === "occurrence" ? [cracks.read(e)!] : []));
  if (
    link.id !== pin.id ||
    pivot.frame.local !== child ||
    other.frame.local !== supportId ||
    !picture.frame.get(id) ||
    picture.frame.connection(key) !== pin ||
    picture.stamp.tick !== 3 ||
    final.get(id) ||
    result(w.read(ink)) !== "red" ||
    w.time.tick.value !== 4 ||
    w.time.backlog ||
    w.time.remainder.decimal !== "5" ||
    paid.bindings(job).length !== 1 ||
    failures.length !== 2 ||
    failures.some((f) => f.interval.end.value !== 4) ||
    result(w.read(signals)) !== 1 ||
    paid.transfers.length !== 5 ||
    !paid.transfers.some((t) => t.source === "at pin")
  )
    throw Error("lost identity or load");
  expect(pivot.x, shared ? -7 / 6 : 1 / 3);
  expect(pivot.y, shared ? -1.5 : 0);
  const ids = pattern.parts.map((p) => read().member(plan.key(p.id))!);
  const trace: unknown[] = [];
  function sample() {
    const f = read(),
      p = f.get(child)!;
    const fixed = worldPoint(f.get(supportId)!, other),
      moving = worldPoint(p, pivot);
    // A loaded native joint can stretch briefly. Require sub-0.1 mm
    // error on the 4 m sheet, and exact equality separately on replay.
    if (!(Math.hypot(moving.x - fixed.x, moving.y - fixed.y) < 1e-4))
      throw Error("lost the pivot");
    trace.push([w.time.tick.value, ids.map((i) => f.get(i)), f.contacts]);
  }
  // Without the supporting reaction the children would carry 3 N s.
  for (const i of ids) expect(final.get(i)!.vx, 0);
  sample();
  while (w.time.wake && w.time.tick.value < 150) {
    result(w.time.advance(1));
    sample();
  }
  if (w.time.wake || !ids.every((i) => read().get(i)!.sleeping))
    throw Error("held parts did not settle");
  const hit = impulse(child, centre(child), shared ? 3 : 0);
  result(
    w.edit((d) =>
      d.submit(
        port,
        "strike",
        { ...hit, y: { unit: "N s", value: shared ? 0 : 3 } },
        copy,
      ),
    ),
  );
  if (retry) {
    const sleeping = read();
    const reject = result(
      w.connect(
        [
          {
            role: "rest",
            accepts: (f: AssemblyFrame) => f.get(child)!.sleeping,
          },
        ],
        { rest: state },
      ),
    );
    if (w.time.elapse(ms(5)).accepted || read() !== sleeping)
      throw Error("published refused strike");
    result(w.withdraw(reject));
  }
  const strike = w.time.elapse(ms(retry ? 0 : 5));
  result(strike);
  if (
    strike.transfers.filter((t) => t.source === "strike").length !== 1 ||
    Math.abs(read().get(child)!.spin) < 0.01
  )
    throw Error("missing rotation");
  sample();
  for (let i = 0; i < 9; i++) {
    result(w.time.advance(1));
    sample();
  }
  if (viewed && observed.at(-1)?.frame !== read())
    throw Error("missed accepted picture");
  view?.unsubscribe();
  result(w.set(state, { kind: "release", id: pin.id }));
  if (read().connection(key) || !read().get(child))
    throw Error("lost original pin authority");
  result(w.dispose());
  return JSON.stringify(trace);
}
for (const shared of [true, false])
  for (const reverse of [true, false]) {
    const reference = held(shared, reverse, false, false);
    if (held(shared, reverse, true, true) !== reference)
      throw Error("different handoff after refusal");
  }

// These material points coincide in the native f32 pin descriptor. The
// original material, not that rounded descriptor, determines ownership.
for (const side of [-1, 1]) {
  const pattern = dividePlate(plate, at(1.5, 0), at(1.5, 4));
  const t = panel(carrier, [mount], pattern);
  const { w, state, id, read, plan } = t;
  const key = Symbol();
  const point = at(1.5 + side * Number.EPSILON, 0.5);
  const own = pattern.parts.find(
    (p) => locate(p.region, point) === "material",
  )!;
  const wrong = pattern.parts.find((p) => p !== own)!;
  const source = plateFrame(plate, 1);
  const a = source.on(id, point);
  const b = centre(read().member(mount.id)!);
  const pin = { kind: "pin", a, b, key, contacts: false } as const;
  result(w.set(state, pin));
  const old = read().connection(key)!;
  const correct = {
    kind: "follow",
    id: old.id,
    at: point,
    part: own.id,
    split: plan,
  } as const;
  if (
    w.set(state, { ...correct, part: wrong.id }).accepted ||
    w.set(state, { ...correct, part: wrong.id, at: at(1.5, 0.5) }).accepted
  )
    throw Error("moved a pin across the seam");
  result(w.set(state, correct));
  result(w.set(state, { kind: "release", id: old.id }));
  result(w.set(state, pin));
  if (w.set(state, correct).accepted || read().connection(key)?.id === old.id)
    throw Error("resurrected pin");
  result(w.dispose());
}

// Choosing a future destination is observable, but the resting physical
// attachment has not changed. A subsequent real release does require work.
{
  const cost = nativeCost();
  const s = panel(carrier, [mount], patternFor(), 10, {
    ...R,
    ...counted(R, () => cost),
  });
  const { state, read, w, plan, id } = s;
  const key = Symbol("future"),
    point = at(3.5, 2);
  const a = plateFrame(plate, 1).on(id, point);
  const b = {
    frame: { local: read().member(mount.id)! },
    x: a.x - mount.x,
    y: a.y - mount.y,
  };
  result(w.set(state, { kind: "pin", key, a, b, contacts: false }));
  const bound = result(w.install({ id: Symbol(), initial: false }));
  result(
    w.edit((d) => {
      d.derive(
        bound,
        (v: boolean) => v,
        [0],
        [
          current(state, (f) => {
            const pin = f.connection(key);
            return pin?.kind === "pin" && pin.a.follows !== undefined;
          }),
        ],
        (v) => v,
      );
    }),
  );
  result(w.time.advance(100));
  if (result(w.read(bound))) throw Error("unassigned pin");
  const old = read(),
    pin = old.connection(key)!;
  if (w.time.wake || !old.get(id)?.sleeping)
    throw Error("expected quiet attachment");
  const picked = plan.division.parts.find(
    (p) => locate(p.region, point) === "material",
  )!.id;
  const selections: unknown[] = [];
  const view = pictures(w, state, (f) => f.connection(key)).observe((p) =>
    selections.push(p),
  );
  const steps = cost.steps,
    snapshots = cost.snapshots;
  const follow = {
    kind: "follow",
    id: pin.id,
    split: plan,
    part: picked,
    at: point,
  } as const;
  result(w.set(state, follow));
  const changed = read().connection(key);
  result(w.time.advance(360000));
  if (
    changed?.kind !== "pin" ||
    !result(w.read(bound)) ||
    changed.a.follows?.part !== picked ||
    selections.at(-1) !== changed ||
    read().get(id) !== old.get(id) ||
    steps !== cost.steps ||
    snapshots !== cost.snapshots ||
    w.time.wake
  )
    throw Error("selection disturbed sleeping plate");
  result(w.set(state, follow));
  if (read().connection(key) !== changed || w.time.wake)
    throw Error("repeated selection changed the pin");
  result(w.set(state, { kind: "release", id: pin.id }));
  result(w.time.advance(1));
  if (cost.steps !== steps + 1) throw Error("missed release");
  view.unsubscribe();
  result(w.dispose());
}

// Move the opening while preserving area, density, representation and
// the carrier's description. The nominally identical load is now stale.
{
  const rect = (x: number, y: number, n: number) => [
    at(x, y),
    at(x + n, y),
    at(x + n, y + n),
    at(x, y + n),
  ];
  const changed = new Region(sheet, [rect(0, 0, 4), rect(1.25, 1, 2)]);
  const { w, read, id, port } = setup([
    { ...carrier, shape: { ...carrier.shape, region: changed } },
  ]);
  const old = read();
  const submit = (pattern: ReturnType<typeof patternFor>) =>
    w.edit((d) =>
      d.submit(
        port,
        "split",
        separating(force(id, centre(id)), onCarrier(id, pattern)),
        copy,
      ),
    );
  if (submit(patternFor()).accepted || read() !== old)
    throw Error("stale source paid out");
  result(submit(dividePlate(changed, at(2, 0), at(2, 4))));
  result(w.time.advance(1));
  if (read().get(id)) throw Error("fresh partition refused");
  result(w.dispose());
}
