import { accepted } from "@promptctl/candymotion";
import {
  copy,
  impulse,
  force,
  setup,
  expect,
  rectangle,
} from "./rapier-load.js";
import { result } from "./result.js";

const body = { ...rectangle, x: 0 };
function sustain(ms: number, height: number) {
  const { w, port, id, pose } = setup([body], ms);
  const point = { frame: "world" as const, x: pose().x, y: pose().y + height };
  const [source] = result(
    w.edit((d) => {
      const power = d.install({ id: Symbol(), initial: 4 });
      return [
        d.contribute(
          port,
          { source: "wind", decide: () => "repeat" },
          (n: number) => force(id, point, n),
          [0],
          [accepted(power)],
          (n) => n,
          copy,
        ),
      ] as const;
    }),
  );
  const intervals = 250 / ms;
  const before = pose();
  const pushed = w.time.advance(intervals);
  result(pushed);
  if (
    pushed.transfers.length !== intervals ||
    pushed.transfers.some((t) => t.source !== "wind")
  )
    throw Error("force duration");
  const after = pose();
  expect(after.vx, 0.5);
  expect(after.vy, 0);
  expect(after.spin, -1.2 * height);
  // Four semi-implicit substeps per native step, a = 2 m/s².
  expect(after.x - before.x, 0.25 * (0.25 + ms / 4000));
  result(w.withdraw(source));
  const free = w.time.advance(1);
  result(free);
  if (free.transfers.length) throw Error("extra force");
  expect(pose().vx, 0.5);
  expect(pose().spin, after.spin);
  expect(pose().x - after.x, (0.5 * ms) / 1000);
  result(w.dispose());
}
for (const ms of [10, 5]) {
  sustain(ms, 0);
  sustain(ms, 0.5);
}
const { w, port, id, pose } = setup([body], 100);
const point = { frame: "world" as const, x: pose().x, y: pose().y };
const before = pose();
result(w.edit((d) => d.submit(port, "push", force(id, point), copy)));
const one = w.time.advance(1);
result(one);
if (one.transfers.length !== 1) throw Error("one interval");
expect(pose().x - before.x, 0.0125);
expect(pose().vx, 0.2);
result(w.time.advance(1));
expect(pose().vx, 0.2);
result(w.dispose());
{
  const { w, port, id, pose } = setup([body]);
  const first = pose();
  result(w.edit((d) => d.submit(port, "hit", impulse(id, point), copy)));
  const struck = w.time.advance(25);
  result(struck);
  if (struck.transfers.length !== 1) throw Error("a single hit");
  expect(pose().vx, 0.5);
  expect(pose().x - first.x, 0.125);
  result(w.dispose());
}

// Individually finite submissions can sum outside native precision.
// A balanced retry is possible without entering a damaged solver.
for (const [quantity, density, height, values] of [
  [impulse, 1, 0, [2e20]],
  [force, 1, 0, [2e38, 2e38]],
  [force, 1, 1.5, [1.5e38, 1.5e38]],
  [force, 1, 0, [2e38]],
  [force, 0.001, 0, [1e20]],
] as const) {
  const { w, port, id, pose } = setup([
    { ...body, motion: { kind: "dynamic", density } },
  ]);
  const start = pose();
  function push(n: number) {
    result(
      w.edit((d) =>
        d.submit(
          port,
          "large",
          quantity(id, { ...point, y: point.y + height }, n),
          copy,
        ),
      ),
    );
  }
  values.forEach(push);
  const refused = w.time.advance(1);
  if (
    refused.accepted ||
    refused.cause !== "provider refused" ||
    refused.transfers.length ||
    pose() !== start ||
    w.time.tick.value !== 0
  )
    throw Error("overflow reported as delivery");
  values.forEach((value) => push(-value));
  const retry = w.time.advance(1);
  result(retry);
  if (retry.transfers.length !== 2 * values.length || pose().vx || pose().spin)
    throw Error("lost cancellation");
  result(w.dispose());
}

// Each speed fits alone. Their combined squared speed would overflow.
{
  const { w, port, id, pose } = setup([body]);
  const start = pose();
  const send = (sign: number) =>
    result(
      w.edit((d) => {
        d.submit(port, "kick", impulse(id, point, sign * 3.6e19), copy);
        d.submit(port, "force", force(id, point, sign * 6e20), copy);
      }),
    );
  send(1);
  const failed = w.time.advance(1);
  if (failed.accepted || failed.transfers.length || pose() !== start)
    throw Error("combined speed");
  send(-1);
  const retry = w.time.advance(1);
  result(retry);
  if (retry.transfers.length !== 4 || pose().vx) throw Error("mixed recovery");
  result(w.dispose());
}
