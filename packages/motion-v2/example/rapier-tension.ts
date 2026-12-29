import { createTimedWorld, overload } from "@promptctl/candymotion";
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
    const jet = { actuator: amber, force: copy(supplied) };
    const malformed = { ...jet.force, x: { unit: "N" as const, value: "12" } };
    if (
      // @ts-expect-error Refuse coercion even with an independent capture policy.
      w.edit((d) => d.submit(s.port, "invalid", malformed, (v) => v)).accepted
    )
      throw Error("coerced force");
    const tick = w.time.tick;
    const failure = overload(
      { connection: s.seam.id, axis: outward },
      jet,
      {
        start: tick,
        end: { unit: "simulation tick", value: tick.value + 1 },
        step,
      },
      breaks,
    );
    result(
      w.edit((d) => {
        d.submit(s.port, "cyan", force(s.cyan, centre(s.cyan), cyan), copy);
        if (other)
          d.submit(
            s.port,
            "extra",
            force(s.amber, centre(s.amber), other),
            copy,
          );
        d.submit(s.port, "amber", jet.force, copy);
      }),
    );
    const solved = w.time.advance(1);
    result(solved);
    const frame = s.read();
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
    result(w.dispose());
  }
}
