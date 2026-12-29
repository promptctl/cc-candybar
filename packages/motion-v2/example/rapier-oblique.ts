import { boundaryNormal, dividePlate, Region } from "@promptctl/candymotion";
import {
  onCarrier,
  separating,
  type AssemblyInput,
} from "@promptctl/candymotion/rapier";
import { at, plate, sheet } from "./plate.js";
import { copy, force, impulse, setup } from "./rapier-load.js";
import { carrier } from "./rapier-panel.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";

const diamond = new Region(sheet, [[at(0, 2), at(2, 0), at(4, 2), at(2, 4)]]);
function strike(
  slope: number | "vertical",
  reverse: boolean,
  angle: number,
  metresPerUnit: number,
  direction: 1 | -1,
) {
  const line = (x: number) =>
    slope === "vertical" ? at(2, x) : at(x, 2 + (x - 2) * slope);
  const region = slope === "vertical" ? diamond : plate;
  const division = dividePlate(
    region,
    line(reverse ? 4 : 0),
    line(reverse ? 0 : 4),
  );
  const shape = { ...carrier.shape, region, metresPerUnit };
  const { w, port, id, read } = setup([
    { ...carrier, x: 0.02, y: 5, angle, shape },
  ]);
  function step(load: AssemblyInput) {
    result(w.edit((d) => d.submit(port, "press", load, copy)));
    result(w.time.advance(1));
    return read();
  }
  const plan = onCarrier(id, division);
  const split = step(separating(force(id, centre(id), 0), plan));
  const [a, b] = division.parts.map(
    (part) => split.get(split.member(plan.key(part.id))!)!,
  );

  // [LAW:behavior-not-structure] For the shallow ring cut the direction
  // between centres is not the normal. Use the facing wall of b.
  const normal = boundaryNormal(division.parts[1].region, line(0.5));
  if (normal.kind !== "unique") throw Error("missing cut wall");
  const outward =
    slope !== 0.5
      ? Math.atan2(a.y - b.y, a.x - b.x)
      : b.angle + Math.atan2(normal.value.y, normal.value.x);
  const x = direction * Math.cos(outward),
    y = direction * Math.sin(outward);
  const frame = step({
    ...impulse(a.id, centre(a.id), x),
    y: { unit: "N s", value: y },
  });
  result(w.dispose());

  const first = frame.get(a.id)!,
    other = frame.get(b.id)!;
  const speed = 1 / ((region === diamond ? 4 : 6) * metresPerUnit ** 2);
  // Absolute f32 allowances in m, rad, m/s and rad/s for this fixture.
  const bound = 1e-5;
  if (direction === 1) {
    if (
      Math.hypot(other.x - b.x, other.y - b.y) > bound ||
      Math.abs(other.angle - b.angle) > bound ||
      Math.hypot(other.vx, other.vy) > bound ||
      Math.abs(other.spin) > bound ||
      Math.hypot(first.vx - x * speed, first.vy - y * speed) > bound
    )
      throw Error("outward impulse moved the other half");
  } else if (
    other.vx * x + other.vy * y < speed / 4 ||
    !frame.contacts.some((c) => c.kind === "solved")
  )
    throw Error("inward impulse failed to reach the other half");
  for (const c of frame.contacts)
    if (
      c.kind !== "overlap" &&
      c.patches.some((p) => p.points.some((q) => q.separation < -bound))
    )
      throw Error("penetrating oblique seam");
}

for (const slope of [1, 0.5, "vertical"] as const)
  for (const reverse of [false, true])
    for (const angle of [0, 0.3])
      for (const scale of [1, 0.95]) {
        strike(slope, reverse, angle, scale, 1);
        strike(slope, reverse, angle, scale, -1);
      }

// A vanishing wall cannot occupy the inbox. An ordinary shallow cut
// just above the hole still has a valid triangular cell.
const square = new Region(sheet, [[at(0, 0), at(4, 0), at(4, 4), at(0, 4)]]);
for (const region of [square, plate]) {
  const { w, read, id, port } = setup([
    { ...carrier, shape: { ...carrier.shape, region } },
  ]);
  const request = (from: number, to: number) => {
    const plan = onCarrier(id, dividePlate(region, at(0, from), at(4, to)));
    return w.edit((d) =>
      d.submit(port, "press", separating(force(id, centre(id), 0), plan), copy),
    );
  };
  const before = read(),
    revision = w.revision;
  if (region === square) {
    if (
      request(2 ** -34, 4).accepted ||
      w.revision !== revision ||
      before !== read()
    )
      throw Error("queued an unsupported cut");
    result(request(0, 4));
  } else result(request(2.83, 3.83));
  const advanced = w.time.advance(1);
  result(advanced);
  if (advanced.transfers.length !== 1 || read().get(id) || w.time.backlog)
    throw Error("could not replace invalid cut");
  result(w.dispose());
}
