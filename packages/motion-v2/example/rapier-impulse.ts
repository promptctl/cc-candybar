import { cut, measure, materialFrame } from "@promptctl/candymotion";
import type { Body } from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { result } from "./result.js";
import { copy, impulse, rectangle, setup, expect } from "./rapier-load.js";

function check(
  body: Body,
  x: number,
  y: number,
  rotate: boolean,
  world: boolean,
  speed: number,
  spin: number,
) {
  const { w, state, port, id, pose, read } = setup([body]);
  const roster = read().member;
  const point = world
    ? { frame: "world" as const, x: body.x + x, y: body.y + y }
    : { frame: { local: id }, x, y };
  const load = impulse(id, point);
  result(w.edit((d) => d.submit(port, "hand", load, copy)));
  point.y += 10;
  if (rotate) result(w.set(state, { kind: "rotate", id, angle: Math.PI / 2 }));
  result(w.calculate());
  const before = pose();
  const hit = w.time.advance(1);
  result(hit);
  const after = pose();
  const next = w.time.advance(1);
  result(next);
  if (
    read().member !== roster ||
    hit.transfers.length !== 1 ||
    next.transfers.length ||
    before.vx ||
    before.spin
  )
    throw Error("delivery interval");
  for (const p of [after, pose()]) {
    expect(p.vx, speed);
    expect(p.vy, 0);
    expect(p.spin, spin);
  }
  result(w.dispose());
}

for (const y of [0, 1000, 8192, 2 ** 24]) {
  check({ ...rectangle, y }, 0, 0.1, false, false, 0.5, -0.12);
  check({ ...rectangle, y }, 0, 0.1, false, true, 0.5, -0.12);
}
check(rectangle, 0, 0, false, true, 0.5, 0);
check(rectangle, 0, 0.5, false, true, 0.5, -0.6);
check(rectangle, 0.5, 0, true, false, 0.5, -0.6);
check(rectangle, 0.5, 0, true, true, 0.5, 0);
check({ ...rectangle, angle: Math.PI / 2 }, 0, 0.5, false, true, 0.5, -0.6);

const half = cut(plate, at(2, 0), at(2, 1)).find(
  (p) => measure(p.region).centroid.x > 2,
)!.region;
const part: Body = {
  ...rectangle,
  shape: { kind: "plate", region: half, metresPerUnit: 1 },
};
const mark = materialFrame(measure(half).centroid, 1).metres(at(3.5, 2));
check(part, mark.x, mark.y, false, false, 1 / 6, 0);
check(part, mark.x, mark.y, true, false, 1 / 6, -2 / 71);
check(part, mark.x, mark.y, true, true, 1 / 6, 0);

const { w, state, id, port, read } = setup([
  rectangle,
  { ...rectangle, id: Symbol(), x: 16 },
]);
const peer = setup();
const hit = impulse(id, { frame: { local: id }, x: 0, y: 0.5 });
const before = w.revision;
function badScreen() {
  w.edit((d) => {
    d.submit(
      port,
      "touch",
      // @ts-expect-error A screen coordinate lacks a conversion to physical metres.
      { ...hit, at: { frame: "screen", x: 7, y: 3 } },
      copy,
    );
    d.submit(
      port,
      "description",
      // @ts-expect-error A description key does not identify a live body.
      { ...hit, target: { id: rectangle.id, accepts: "N s" } },
      copy,
    );
  });
}
void badScreen;
if (
  w.edit((d) =>
    d.submit(
      port,
      "wrong",
      impulse(id, { frame: { local: peer.id }, x: 1, y: 1 }),
      copy,
    ),
  ).accepted ||
  w.edit((d) => {
    d.submit(port, "hand", hit, copy);
    d.set(state, { kind: "remove", id });
  }).accepted ||
  w.revision !== before ||
  !read().get(id)
)
  throw Error("invalid command");
result(w.edit((d) => d.submit(port, "hand", hit, copy)));
if (w.set(state, { kind: "remove", id }).accepted)
  throw Error("stranded input");
result(w.time.advance(1));
expect(read().get(id)!.spin, -0.6);
result(w.set(state, { kind: "remove", id }));
if (w.edit((d) => d.submit(port, "stale", hit, copy)).accepted)
  throw Error("retired target");
result(peer.w.dispose());
result(w.dispose());
