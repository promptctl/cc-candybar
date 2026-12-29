import { accepted, createTimedWorld } from "@promptctl/candymotion";
import { testPull, type Attempt } from "./drive-load.js";
import {
  type ConnectionId,
  type BodyForce,
} from "@promptctl/candymotion/rapier";
import { amber, breaks, outward } from "./jet.js";
import { centre, star } from "./rapier-star.js";
import { R, force, copy, expect } from "./rapier-load.js";
import { result } from "./result.js";

for (const ms of [10, 5]) {
  const step = { unit: "simulation ms", value: ms } as const;
  for (const [selected, other, cyan] of [
    [9, 0, -8],
    [10, 0, -8],
    [12, 0, -8],
    [-12, 0, -8],
    [10, 2, -8],
    [9, 12, -8],
    [12, 0, -12],
  ] as const) {
    const w = createTimedWorld(Symbol(), step);
    const s = star(w, R);
    result(w.time.advance(1));
    const row = { unit: "N" as const, value: 0 };
    let reads = 0;
    const supplied = {
      ...force(s.amber, centre(s.amber), selected),
      get x() {
        reads++;
        row.value = selected;
        return row;
      },
      get y() {
        reads++;
        row.value = 0;
        return row;
      },
    };
    const jet = {
      actuator: amber,
      force: copy(supplied),
      capture: (f: BodyForce) => copy(f),
    };
    const malformed = { ...jet.force, x: { unit: "N" as const, value: "12" } };
    if (
      // @ts-expect-error Refuse coercion even with an independent capture policy.
      w.edit((d) => d.submit(s.port, "invalid", malformed, (v) => v)).accepted
    )
      throw Error("coerced force");
    const [trial, load] = result(
      w.edit((d) => {
        d.submit(s.port, "cyan", force(s.cyan, centre(s.cyan), cyan), copy);
        if (other)
          d.submit(
            s.port,
            "extra",
            force(s.amber, centre(s.amber), other),
            copy,
          );
        const link = s.seam;
        const tested = testPull(
          d,
          accepted(s.state, (f) =>
            f.connection(link.key)?.id === link.id ? link.id : undefined,
          ),
          jet,
          outward,
          breaks,
        );
        d.contribute(
          s.port,
          { source: "amber", decide: () => "once" },
          (p: Attempt<ConnectionId, BodyForce>) => p.force,
          [0],
          [tested.attempt],
          (p) => p!,
          copy,
        );
        return [tested.trial, tested.load] as const;
      }),
    );
    result(w.calculate());
    if (result(w.read(trial))) throw Error("calculation invented an interval");
    const solved = w.time.advance(1);
    result(solved);
    const frame = s.read();
    const { failure } = result(w.read(trial))!;
    if (
      reads !== 2 ||
      !!failure !== (selected === 12) ||
      (failure &&
        (failure.connection !== s.seam.id ||
          failure.actuator !== amber ||
          failure.interval.end.value !== w.time.tick.value ||
          failure.pull.value !== 12)) ||
      frame.connection(s.seam.key) !== s.seam ||
      solved.transfers.length !== (other ? 3 : 2)
    )
      throw Error("failure decision lost its own input");
    for (const id of [s.cyan, s.amber]) {
      const pose = frame.get(id)!;
      expect(pose.vx, ((cyan + selected + other) * ms) / 2000);
      expect(pose.spin, 0);
    }
    const first = result(w.read(load));
    result(w.set(load, first));
    const skipped = w.time.advance(1);
    result(skipped);
    if (skipped.transfers.length || result(w.read(trial))?.tick !== 2)
      throw Error("a copied input fired twice");
    result(w.set(load, { ...first, id: Symbol() }));
    const next = w.time.advance(1);
    result(next);
    if (next.transfers.length !== 1 || result(w.read(trial))?.tick !== 4)
      throw Error("lost a fresh command");
    result(w.dispose());
  }
}
