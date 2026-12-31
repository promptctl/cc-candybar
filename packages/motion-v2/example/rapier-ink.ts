import {
  accepted,
  captureSurfacePoint,
  directionalSource,
  incidentLight,
  mapCut,
  mountedSource,
  plateFrame,
  reflectAt,
  sameSurfacePoint,
  sameWorldPoint,
  type Bearing,
  type Region,
  type SurfacePoint,
  perspective,
} from "@promptctl/candymotion";
import type { BodyId } from "@promptctl/candymotion/rapier";
import { clear as clearBand } from "./filter-bands.js";
import { lettering } from "./ink.js";
import { illuminateInk } from "./lit-mark.js";
import { closeTo } from "./light-probe.js";
import { front, mark, plate, sheet } from "./plate.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { carrier, panel, patternFor } from "./rapier-panel.js";
import { R, copy, impulse } from "./rapier-load.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";
import { point, poseAt, samePose } from "./source-field.js";

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw Error(label);
}
function beam(direction: Bearing) {
  return incidentLight({
    kind: "parallel",
    id: Symbol("lamp"),
    direction,
    normal: { unit: "W/m²", value: 8 },
  });
}
function trial(reverse: boolean) {
  const cost = nativeCost();
  const pattern = patternFor(reverse);
  const { w, port, state, id, pull, plan, read } = panel(
    { ...carrier, motion: { ...carrier.motion, spin: 3.5 } },
    [],
    pattern,
    100,
    { ...R, ...counted(R, () => cost) },
  );
  const printed = captureSurfacePoint(mark(3.5, 2));
  const material = mapCut(front, sheet, pattern.parts);
  const drawing = lettering(material, () => 1.5, 1);
  const survivor = material.survivors(printed);
  check(survivor.kind === "unique", "ambiguous print");
  const piece = material.pieceFor(survivor.value.face)!;
  const original = material.sourceAt(survivor.value);
  check(
    original &&
      original !== "new surface" &&
      sameSurfacePoint(original, printed),
    "lost ink",
  );
  const edge = piece.walls[0]!;
  const bare = { face: edge.face, local: edge.start };
  const face = { face: piece.front, local: edge.start };
  check(drawing(face) === 1.5 && drawing(bare) === 1, "cut wall inherited ink");

  const key = Symbol("inspection lamp");
  const main = result(w.install({ id: key, initial: beam([-1, 0]) }, (v) => v));
  const side = result(
    w.install({ id: Symbol(), initial: beam([-1, Math.sqrt(3)]) }, (v) => v),
  );

  const neighbour = result(
    w.install({ id: Symbol(), initial: beam([-1, 0]) }, (v) => v),
  );
  const idle: number[] = [];
  const still = result(
    w.watch(
      [accepted(neighbour, (l) => l, Object.is)],
      (l) => l,
      ({ result: l, tick }) => {
        const fixed = directionalSource(point(0, 0), [1, 0]);
        idle.push(
          illuminateInk(fixed, tick, 1.5, [l], []).readings[0]!.result!
            .reflected.value,
        );
      },
    ),
  );

  function mount(
    body: BodyId,
    region: Region<typeof sheet>,
    point: SurfacePoint<typeof sheet>,
    index: number,
  ) {
    const surface = captureSurfacePoint(point);
    const local = plateFrame(region, carrier.shape.metresPerUnit).on(
      body,
      surface.local,
    );
    return { body, surface, index, spot: directionalSource(local, [1, 0]) };
  }
  function observe(
    { body, surface, index, spot }: ReturnType<typeof mount>,
    lamp: typeof main,
  ) {
    const history: Array<{
      readonly body: BodyId;
      readonly revision: number;
      readonly surface: typeof surface;
      readonly angle: number;
      readonly light: ReturnType<typeof illuminateInk>;
    }> = [];
    const meter = result(
      w.watch(
        [
          accepted(state, (f) => poseAt(f.get(body)), samePose),
          accepted(lamp, (l) => l, Object.is),
          accepted(side, (l) => l, Object.is),
        ],
        (pose, east, angled) => ({ pose, east, angled }),
        ({ result: { pose, east, angled }, tick, revision }) => {
          if (!pose) return;
          const light = illuminateInk(
            mountedSource(pose, spot),
            tick,
            index,
            [east, angled],
            [],
          );
          history.push(
            Object.freeze({
              body,
              revision,
              surface,
              angle: pose.angle,
              light,
            }),
          );
        },
      ),
    );
    return { history, meter };
  }
  function clear(sample: ReturnType<typeof observe>["history"][number]) {
    const reading = sample.light.readings.find(
      (r) => r.band === clearBand,
    )?.result;
    check(
      reading && reading.contributions.length === 2,
      "lost a selected light",
    );
    return reading;
  }
  const parent = mount(id, plate, printed, 1.5);
  const before = observe(parent, main);
  const saved = before.history[0]!;
  const [sun, fill] = clear(saved).contributions;
  check(sun && fill, "missing lamp");
  closeTo(clear(saved).reflected.value, 0.676746851208851, 1e-12);
  closeTo(parent.spot.at.x, 1.5, 1e-12);
  result(w.time.advance(1));
  const turned = before.history[1]!;
  check(
    turned.light.when.value === 1 &&
      turned.angle > 0 &&
      clear(turned).contributions.find((c) => c.source === fill.source)!
        .reflected.value > 0 &&
      clear(turned).reflected.value !== clear(saved).reflected.value,
    "turning the plate did not change the reading",
  );
  const [failure] = result(pull("both"));
  const split = w.time.advance(1);
  result(split);
  const shares = split.bindings(failure)[0]!.result;
  const allocation = shares.map((ref) => result(w.read(ref)));
  function follow(sample: SurfacePoint<typeof sheet>) {
    const part = material.pieceFor(sample.face);
    const index = drawing(sample);
    check(part && index !== undefined, "mark is outside the division");
    const name = pattern.idOf(part.region);
    const share = allocation.find((s) => s.material === name);
    check(share, "missing accepted material");
    return mount(share.body, part.region, sample, index);
  }
  const print = follow(survivor.value);
  const child = print.body;
  const after = observe(print, main);
  const next = after.history[0]!;
  closeTo(print.spot.at.x, 1 / 3, 1e-12);
  const solved = read();
  const right = solved.member(plan.key(pattern.idOf(piece.region)))!;
  const pose = solved.get(right)!;
  closeTo(next.light.at.x, pose.x + Math.cos(pose.angle) / 3, 1e-12);
  closeTo(next.light.at.y, pose.y + Math.sin(pose.angle) / 3, 1e-12);
  check(
    next.body === right &&
      child !== id &&
      next.light.when.value === 2 &&
      next.revision === split.revision &&
      sameSurfacePoint(next.surface, survivor.value) &&
      clear(next).contributions.some(
        (c) => c.source === sun.source && c.reflected.value > 0,
      ) &&
      next.angle > Math.PI / 6 &&
      clear(next).contributions.find((c) => c.source === fill.source)?.reflected
        .value === 0,
    "wrong light on separated print",
  );
  const expected = reflectAt(
    { unit: "W/m²", value: 8 },
    Math.cos(next.angle),
    1.5,
  );
  closeTo(clear(next).reflected.value, expected.reflected.value, 1e-12);
  check(
    !w.edit((d) => d.submit(port, "stale", impulse(id, centre(id)), copy))
      .accepted,
    "stale carrier",
  );

  // Compare two coatings at one real location with the same incident beams.
  const cutFace = observe(follow(face), main);
  const cutWall = observe(follow(bare), main);
  const coated = cutFace.history[0]!,
    raw = cutWall.history[0]!;
  check(
    coated.body === child &&
      raw.body === child &&
      !sameSurfacePoint(raw.surface, coated.surface) &&
      sameWorldPoint(raw.light.at, coated.light.at) &&
      clear(coated).reflected.value > 0 &&
      clear(raw).reflected.value === 0,
    "a coincident cut wall inherited the front coating",
  );
  cutFace.meter.unsubscribe();
  cutWall.meter.unsubscribe();
  const solves = cost.steps;
  const camera = result(w.install({ id: Symbol(), initial: 0 }));
  const pixels: number[] = [];
  const px = (value: number) => ({ unit: "px" as const, value });
  const eye = Symbol("camera");
  const view = result(
    w.watch(
      [accepted(camera)],
      (x) =>
        perspective(eye, [x, 0, 0], {
          width: px(300),
          height: px(200),
          focalLength: px(100),
        }).project([next.light.at.x, next.light.at.y, 5])!.x,
      ({ result: x }) => pixels.push(x),
    ),
  );

  result(w.set(camera, 2));
  check(
    !view.failure &&
      pixels.length === 2 &&
      pixels[0] !== pixels[1] &&
      after.history.length === 1 &&
      idle.length === 1 &&
      cost.steps === solves,
    "view changed lighting",
  );
  const replacement = result(
    w.replace(main, { id: key, initial: beam([1, 0]) }, (v) => v),
  );
  check(
    !w.read(main).accepted && !w.set(main, beam([-1, 0])).accepted,
    "retired lamp accepted",
  );
  const relit = observe(print, replacement);
  check(
    !clear(relit.history[0]!).contributions.some(
      (c) => c.source === sun.source,
    ) &&
      clear(relit.history[0]!).reflected.value === 0 &&
      cost.steps === solves,
    "reused lamp retargeted old reading",
  );
  result(w.time.advance(1));
  check(
    before.history.length === 2 &&
      after.history.length === 1 &&
      relit.history.length === 2 &&
      idle.length === 1 &&
      !still.failure &&
      !before.meter.failure &&
      !after.meter.failure &&
      !relit.meter.failure,
    "bad observation or unrelated work",
  );
  result(w.dispose());
  check(
    sameSurfacePoint(saved.surface, printed) &&
      clear(saved).contributions[0]!.source === sun.source &&
      next.light.when.value === 2,
    "retained material reading changed",
  );
  closeTo(clear(saved).reflected.value, 0.676746851208851, 1e-12);
  closeTo(clear(next).reflected.value, expected.reflected.value, 1e-12);
}
trial(false);
trial(true);
