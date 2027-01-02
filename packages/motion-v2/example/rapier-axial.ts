import {
  accepted,
  current,
  skipContribution,
  whole,
} from "@promptctl/candymotion";
import {
  captureLoad,
  springForces,
  type Body,
  type BodyId,
  type BodyForce,
  type SpringAnchor,
} from "@promptctl/candymotion/rapier";
import { spring, close } from "./axial.js";
import { nativeCost, counted } from "./rapier-counters.js";
import { R, setup, expect, force } from "./rapier-load.js";
import { result } from "./result.js";

function anchor(local: BodyId, y = 0): SpringAnchor {
  return { frame: { local }, x: 0, y };
}
function block(x: number, y = 0, spin = 0): Body {
  return {
    id: Symbol(),
    x,
    y,
    motion: { kind: "dynamic", density: 4, spin },
    shape: { kind: "box", halfWidth: 0.25, halfHeight: 0.25 },
  };
}

for (const ms of [5, 10])
  for (const reverse of [false, true]) {
    // Equal centre speeds. Only spin separates the endpoints.
    const first = block(0, -0.25, 2),
      second = block(1.125, -0.5);
    const { w, port, read, state } = setup(
      reverse ? [second, first] : [first, second],
      ms,
    );
    const before = read(),
      left = before.member(first.id)!,
      right = before.member(second.id)!;
    const a = anchor(left, 0.25),
      b = anchor(right, 0.5);
    const pair = springForces(before, a, b, spring(80));
    close(pair.reading.separationSpeed.value, 0.5);
    close(pair.tension.value, 12);
    // Move the material origin without moving the centre or either mark.
    const shifted = springForces(
      {
        get(id) {
          const body = before.get(id)!;
          return {
            ...body,
            y: body.y - 0.125,
            mass: { ...body.mass!, centre: anchor(body.id, 0.125) },
          };
        },
      },
      anchor(left, 0.375),
      anchor(right, 0.625),
      spring(80),
    );
    close(shifted.tension.value, 12);
    result(
      w.edit((d) => {
        d.submit(port, "spring A", pair.a, captureLoad);
        d.submit(port, "spring B", pair.b, captureLoad);
        return [] as const;
      }),
    );
    const gate = result(
      w.connect(
        [
          {
            role: "still",
            accepts: (f: typeof before) => f.get(left)!.vx === 0,
          },
        ],
        { still: state },
      ),
    );
    const refused = w.time.advance(1);
    if (
      refused.accepted ||
      refused.transfers.length ||
      read() !== before ||
      w.time.tick.value !== 0
    )
      throw Error("partial spring");
    result(w.withdraw(gate));
    const step = w.time.advance(1);
    result(step);
    if (step.transfers.length !== 2) throw Error("missing paired delivery");
    for (const [id, pull, moment] of [
      [left, 12, -3],
      [right, -12, 6],
    ] as const) {
      const previous = before.get(id)!,
        now = read().get(id)!;
      expect(now.mass!.mass * (now.vx - previous.vx), (pull * ms) / 1000);
      expect(
        now.mass!.inertia * (now.spin - previous.spin),
        (moment * ms) / 1000,
      );
    }
    result(w.dispose());
  }

function response(ms: number, drive: number, length = 1.125, balance = false) {
  const cost = nativeCost();
  const first = block(0),
    second = block(length),
    other = block(0, 10);
  const { w, read, state, port } = setup([first, second, other], ms, {
    ...R,
    ...counted(R, () => cost),
  });
  const a = anchor(read().member(first.id)!),
    b = anchor(read().member(second.id)!);
  const law = spring(80);
  type Snapshot = ReturnType<typeof read>;
  let evaluations = 0;
  function loads(f: Snapshot) {
    evaluations++;
    return springForces(f, a, b, law);
  }
  function sameEnds(previous: Snapshot, next: Snapshot) {
    return [a, b].every(({ frame }) => {
      const p = previous.get(frame.local)!,
        q = next.get(frame.local)!;
      return (
        p === q ||
        (p.x === q.x &&
          p.y === q.y &&
          p.angle === q.angle &&
          p.spin === q.spin &&
          p.vx === q.vx &&
          p.vy === q.vy &&
          p.mass === q.mass)
      );
    });
  }
  const initial = springForces(read(), a, b, law);
  const [power] = result(
    w.edit((d) => {
      const external = d.install({ id: Symbol(), initial: drive });
      const pair = d.install({ id: Symbol(), initial }, (p) => p);
      d.derive(
        whole(pair, Object.is),
        loads,
        [0],
        [accepted(state, (f) => f, sameEnds)],
        (f) => f,
      );
      for (const side of ["a", "b"] as const) {
        d.contribute(
          port,
          { source: "elastic " + side, decide: () => "repeat" },
          (f: BodyForce) => f,
          [0],
          [current(pair, (p) => p, Object.is)],
          (p) => (p.tension.value ? p[side] : skipContribution),
          captureLoad,
        );
      }
      d.contribute(
        port,
        { source: "drive", decide: () => "repeat" },
        (n: number) => force(b.frame.local, b, n),
        [0],
        [accepted(external)],
        (n) => n || skipContribution,
        captureLoad,
      );
      if (balance)
        d.contribute(
          port,
          { source: "opposing drive", decide: () => "repeat" },
          (n: number) => force(a.frame.local, a, -n),
          [0],
          [accepted(external)],
          (n) => n,
          captureLoad,
        );
      return [external] as const;
    }),
  );
  const gap = () => loads(read()).reading.length.value;
  if (balance) {
    const run = w.time.advance(4);
    result(run);
    if (
      evaluations !== 1 ||
      run.transfers.length !== 16 ||
      read().get(b.frame.local)!.vx !== 0 ||
      gap() !== length
    )
      throw Error("lost equilibrium");
  } else if (length === 1) {
    result(w.time.advance(1000));
    if (
      w.time.wake ||
      !read().get(a.frame.local)!.sleeping ||
      !read().get(b.frame.local)!.sleeping
    )
      throw Error("unloaded wake");
    const steps = cost.steps;
    result(w.time.advance(10000));
    if (steps !== cost.steps) throw Error("quiet work");
    const elsewhere = read().member(other.id)!;
    result(
      w.edit((d) => {
        d.submit(
          port,
          "unrelated",
          force(elsewhere, anchor(elsewhere), 10),
          captureLoad,
        );
        return [] as const;
      }),
    );
    const before = evaluations;
    result(w.time.advance(4));
    if (!(read().get(elsewhere)!.vx > 0) || evaluations !== before)
      throw Error("unrelated motion woke the spring");
    result(w.set(power, 4));
    result(w.time.advance(2));
    if (!(gap() > 1 && read().get(a.frame.local)!.vx > 0))
      throw Error("missed wake");
  } else {
    const outcome = w.time.advance(100 / ms);
    result(outcome);
    if (
      outcome.transfers.filter((t) => t.source === "elastic a").length !==
      100 / ms
    )
      throw Error("fixed intervals");
  }
  const distance = gap();
  result(w.dispose());
  return distance;
}
for (const ms of [5, 10]) {
  const free = response(ms, 0),
    driven = response(ms, 8);
  if (!(1 < free && free < driven && driven < 1.125))
    throw Error("free and driven unloading");
  response(ms, 0, 1);
  response(ms, 10, 1.125, true);
}

// Common drift must cancel before spin is projected onto the diagonal.
for (const vx of [0, 2 ** 54]) {
  const moving = (x: number, y: number, spin: number): Body => ({
    ...block(x, y),
    motion: { kind: "dynamic", density: 8, spin, vx },
  });
  const first = moving(0, -0.25, 4),
    second = moving(0.75, 1.25, -2);
  const { read, w } = setup([first, second]);
  const frame = read();
  const pair = springForces(
    frame,
    anchor(frame.member(first.id)!, 0.25),
    anchor(frame.member(second.id)!, -0.25),
    { ...spring(20), damping: { unit: "N s/m", value: 5 } },
  );
  close(pair.reading.separationSpeed.value, 0.3);
  close(pair.tension.value, 6.5);
  result(w.dispose());
}
