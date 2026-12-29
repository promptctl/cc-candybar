import { current, type Advance, type Evolution } from "@promptctl/candymotion";
import { contactOf, type Body } from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { R } from "./rapier-load.js";
import { gap, sign } from "./rapier-mount.js";
import { result } from "./result.js";

// At 10 ms and 16 iterations allow 0.1 mm of separation and 0.001 rad
// of rotation away from the quarter turn, even under another body's weight.
function run(refuse?: "pose" | "dependent") {
  const failure = Error(refuse);
  const cost = nativeCost();
  let stop: number;
  const native = counted(R, () => cost);
  class World extends native.World {
    static override restoreSnapshot(data: Uint8Array) {
      const world = super.restoreSnapshot(data);
      const step = world.step.bind(world);
      world.step = (...args) => {
        step(...args);
        const joints = world.impulseJoints.getAll();
        if (joints.length !== 1 || joints[0]!.contactsEnabled())
          throw Error("lost native mount or pair policy");
        // Fail on the first pose read after the real solve, before there
        // is any prepared output whose discard could repair the damage.
        if (refuse === "pose" && cost.steps === stop)
          world.forEachRigidBody((body) => {
            body.translation = () => {
              throw failure;
            };
          });
      };
      return world;
    }
  }
  const {
    world,
    state,
    read,
    a,
    b,
    link: mount,
    submit,
    hit,
  } = sign({
    ...R,
    ...native,
    World,
  });
  const time = world.time;
  // The falling weight hits the exposed edge of the sign on tick 1.
  // Its real contact must survive suppression of the sign/bracket pair.
  const weight: Body = {
    id: Symbol(),
    x: 0.75,
    y: 1.2,
    shape: { kind: "box", halfWidth: 0.2, halfHeight: 0.2 },
    motion: { kind: "dynamic", density: 1, vy: -1 },
  };
  result(world.set(state, { kind: "add", body: weight }));
  const c = read().member(weight.id)!;
  const trigger: Evolution<boolean, boolean, boolean> = {
    initial: false,
    evolve(sent, landed) {
      if (refuse === "dependent" && cost.steps === stop) throw failure;
      return { next: sent || landed, output: landed && !sent, needs: [] };
    },
  };
  result(
    world.edit((d) => {
      d.transform(
        trigger,
        [0],
        [current(state, (f) => f.contacts, Object.is)],
        (contacts) => contacts.some((p) => p.kind === "solved" && p.began),
        (fire, edit) => (fire ? submit(edit) : undefined),
      );
    }),
  );
  const history: string[] = [];
  function record(span: Advance, strikes: number) {
    const frame = read();
    const bracket = frame.get(a)!,
      plate = frame.get(b)!;
    const inputs = span.transfers.filter((t) => t.kind === "contribution");
    if (
      frame.connection(mount.key)?.id !== mount.id ||
      mount.contacts ||
      !(
        gap(frame, mount) < 0.0001 &&
        Math.abs(plate.angle - bracket.angle - Math.PI / 2) < 0.001
      ) ||
      inputs.length !== strikes ||
      inputs.some(
        (t) =>
          t.source !== "strike" || t.interval.end.value !== span.tick.value,
      )
    )
      throw Error("changed mount, anchor, reference angle or strike");
    if (span.occurrences.length !== frame.contacts.length)
      throw Error("wrong contact count");
    const contacts = frame.contacts.map((p, i) => {
      if (
        !((p.from === b && p.to === c) || (p.from === c && p.to === b)) ||
        contactOf(span.occurrences[i]!) !== p
      )
        throw Error("lost weight contact or collided with bracket");
      return [p.from === b, p];
    });
    history.push(
      JSON.stringify([
        span.tick.value,
        world.revision,
        bracket,
        plate,
        frame.get(c),
        contacts,
      ]),
    );
  }

  // The control spends the same elapsed time but stops just before the
  // strike. All paths owe that one interval plus a 5 ms remainder.
  function strike(elapsed: number, prior: 0 | 1) {
    const before = read(),
      start = time.tick.value,
      restores = cost.restores;
    stop = cost.steps + prior + 1;
    const prefix = time.elapse(ms(elapsed), refuse ? prior + 1 : prior);
    if (refuse) {
      if (
        prefix.accepted ||
        prefix.cause !== "provider refused" ||
        prefix.error !== failure
      )
        throw Error("missed refusal at " + refuse);
    } else result(prefix);
    if (
      prefix.completed !== prior ||
      prefix.tick.value !== start + prior ||
      time.backlog !== 1 ||
      time.remainder.decimal !== "5"
    )
      throw Error("lost prefix or owed strike");
    if (prior) {
      if (
        prefix.transfers.length !== 1 ||
        prefix.transfers[0]?.kind !== "solved"
      )
        throw Error("missing landing");
      record(prefix, 0);
    } else if (
      prefix.transfers.length ||
      prefix.occurrences.length ||
      read() !== before
    )
      throw Error("published refused wake");

    const retry = time.elapse(ms(0));
    result(retry);
    if (
      retry.completed !== 1 ||
      retry.tick.value !== prefix.tick.value + 1 ||
      cost.restores !== restores + Number(!prefix.accepted) ||
      time.backlog ||
      time.remainder.decimal !== "5" ||
      read().get(b)!.sleeping
    )
      throw Error("strike retry");
    record(retry, 1);
  }

  function rest() {
    for (let i = 0; time.wake; i++) {
      if (i > 200) throw Error("sign failed to settle");
      const span = time.advance(1);
      result(span);
      record(span, 0);
    }
    if (!read().get(b)!.sleeping || !read().get(c)!.sleeping)
      throw Error("premature rest");
  }
  strike(25, 1);
  rest();
  const still = read(),
    steps = cost.steps;
  result(time.advance(360000));
  if (cost.steps !== steps || read() !== still) throw Error("quiet steps");
  result(hit());
  strike(10, 0);
  rest();
  result(world.dispose());
  return history.join("\n");
}

// [LAW:behavior-not-structure] Native history matters through a later
// contact, rest and fresh strike. All accepted samples must agree.
const control = run();
for (const refusal of ["pose", "dependent"] as const)
  if (run(refusal) !== control) throw Error("diverged after " + refusal);
