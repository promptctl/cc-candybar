import {
  measurements,
  createTimedWorld,
  type Occurrence,
} from "@promptctl/candymotion";
import {
  assembly,
  contactOf,
  type Body,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { R } from "./rapier-load.js";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

const moving = (x: number): Body => ({
  id: Symbol(),
  x,
  y: 2,
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1 },
});
const floor: Body = {
  ...moving(0),
  y: -0.25,
  shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  motion: { kind: "fixed" },
};
const left = moving(-3),
  right = moving(3);

function run(refuse: boolean) {
  const w = createTimedWorld(Symbol(), step);
  const [state, port] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: -10 },
        bodies: [left, floor, right],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const a = read().member(left.id)!,
    b = read().member(right.id)!;
  const fast = result(w.subscribe(port)),
    slow = result(w.subscribe(port));
  let block = refuse;
  result(
    w.connect(
      [
        {
          role: "pair",
          accepts: (frame: AssemblyFrame) => !block || !frame.contacts.length,
        },
      ],
      { pair: state },
    ),
  );
  result(w.time.advance(55));
  const previous = read(),
    revision = w.revision;
  if (refuse) {
    const failed = w.time.elapse(ms(10));
    if (
      failed.accepted ||
      failed.occurrences.length ||
      failed.transfers.length ||
      fast.read().length ||
      w.revision !== revision ||
      read() !== previous ||
      w.time.tick.value !== 55
    )
      throw Error("unaccepted contact");
    block = false;
  }
  const impact = w.time.elapse(ms(refuse ? 0 : 10));
  result(impact);
  const early = fast.read(),
    first = read().contacts;
  if (
    impact.occurrences.length !== 2 ||
    early.length !== 2 ||
    first.length !== 2 ||
    impact.transfers.length !== 2 ||
    early[0]!.id === early[1]!.id
  )
    throw Error("two contacts");
  const struck = new Set<symbol>();
  const values = first.map((hit, i) => {
    const event = impact.occurrences[i]!,
      record = impact.transfers[i]!;
    if (
      event !== early[i] ||
      event.tick.value !== 56 ||
      event.origin !== port ||
      event.revision !== record.revision ||
      event.payload !== "solved" ||
      contactOf(event) !== hit ||
      record.kind !== "solved" ||
      record.amount !== hit ||
      hit.kind !== "solved" ||
      !hit.began
    )
      throw Error("wrong measurement");
    struck.add(hit.from);
    struck.add(hit.to);
    return hit.impulse.y;
  });
  if (!struck.has(a) || !struck.has(b)) throw Error("duplicated impact");
  const support = w.time.advance(1);
  result(support);
  const later = fast.read();
  if (
    later.length !== 2 ||
    support.occurrences.some(
      (e, i) =>
        e !== later[i] ||
        contactOf(e) !== read().contacts[i] ||
        first.includes(contactOf(e)!),
    )
  )
    throw Error("stale support");
  result(w.set(state, { kind: "replace", id: a, body: left }));
  const replacement = read().member(left.id)!;
  if (replacement === a || read().get(a)) throw Error("stale body");
  const next = w.time.advance(60);
  result(next);
  if (
    !next.occurrences.some((e) => {
      const c = contactOf(e);
      return (
        c?.kind === "solved" &&
        c.began &&
        (c.from === replacement || c.to === replacement)
      );
    })
  )
    throw Error("missing replacement");
  const expected: Occurrence[] = [
    ...impact.occurrences,
    ...support.occurrences,
    ...next.occurrences,
  ];
  result(w.dispose());
  const waiting = slow.read();
  if (
    waiting.length !== expected.length + 1 ||
    waiting.at(-1)?.kind !== "retirement" ||
    slow.read().length ||
    new Set(expected.map((e) => e.id)).size !== expected.length
  )
    throw Error("retirement");
  for (const [i, event] of expected.entries()) {
    const sample = contactOf(event);
    if (
      event !== waiting[i] ||
      sample?.interval.end.value !== event.tick.value ||
      sample.kind !== event.payload ||
      !Object.isFrozen(sample)
    )
      throw Error("lost slow measurement");
    if (
      i < 2 &&
      (sample !== first[i] ||
        sample.kind !== "solved" ||
        sample.impulse.y !== values[i] ||
        !Object.isFrozen(sample.patches[0]!.points[0]))
    )
      throw Error("borrowed data");
  }
  return expected
    .map((e) => contactOf(e))
    .map((c) =>
      c?.kind === "solved"
        ? [c.interval.end.value, c.impulse.x, c.impulse.y]
        : c?.kind,
    );
}
if (JSON.stringify(run(false)) !== JSON.stringify(run(true)))
  throw Error("different accepted history");

// A second solver can reuse one mutable measurement buffer and the same
// scalar label. Only a corresponding reader can interpret its evidence.
{
  const w = createTimedWorld(Symbol(), step);
  const sample = measurements((v: { speed: number }) => ({ ...v }));
  const row = { speed: 1 };
  const [owner] = result(
    w.edit(
      (d) =>
        [
          d.onInterval(() => {
            const stamp = { ...step, value: 8 };
            const first = sample.at(stamp, "solved", row);
            stamp.value = 2;
            row.speed = 2;
            return {
              needs: [],
              occurrences: [first, sample.at(stamp, "solved", row), "solved"],
            };
          }),
        ] as const,
    ),
  );
  const slow = result(w.subscribe(owner));
  const report = w.time.advance(1);
  result(report);
  row.speed = 99;
  const [a, b, c] = report.occurrences;
  if (
    !a ||
    !b ||
    !c ||
    contactOf(a) ||
    sample.read(c) ||
    a.offset.value !== 2 ||
    b.offset.value !== 8 ||
    sample.read(a)?.speed !== 2 ||
    sample.read(b)?.speed !== 1
  )
    throw Error("confused evidence");
  sample.read(a)!.speed = 33;
  result(w.dispose());
  const [retained] = slow.read();
  if (retained?.kind !== "occurrence" || sample.read(retained)?.speed !== 2)
    throw Error("rewritten sample");
}
