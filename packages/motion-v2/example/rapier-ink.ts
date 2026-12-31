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
  type Bearing,
  type Region,
  type Tick,
} from "@promptctl/candymotion";
import type { BodyId } from "@promptctl/candymotion/rapier";
import { lettering } from "./ink.js";
import { illuminateInk } from "./lit-mark.js";
import { closeTo } from "./light-probe.js";
import { front, mark, plate, type sheet } from "./plate.js";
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
  const { w, port, state, id, pull } = panel(
    { ...carrier, motion: { ...carrier.motion, spin: 3.5 } },
    [],
    pattern,
    100,
    { ...R, ...counted(R, () => cost) },
  );
  const printed = captureSurfacePoint(mark(3.5, 2));
  const material = mapCut(front, Symbol("result"), pattern.parts);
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
  const camera = result(w.install({ id: Symbol(), initial: 0 }));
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
          illuminateInk(fixed, tick, 1.5, [l], [])[0]!.result!.reflected.value,
        );
      },
    ),
  );

  function read(
    body: BodyId,
    region: Region<typeof sheet>,
    index: number,
    lamp: typeof main,
  ) {
    const local = plateFrame(region, carrier.shape.metresPerUnit).on(
      body,
      printed.local,
    );
    const spot = directionalSource(local, [1, 0]);
    const history: Array<{
      body: BodyId;
      tick: Tick;
      revision: number;
      angle: number;
      power: number;
      source: symbol;
      oblique: number;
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
          const placed = mountedSource(pose, spot);
          const reading = illuminateInk(
            placed,
            tick,
            index,
            [east, angled],
            [],
          )[0]!.result!;
          const [first, second] = reading.contributions;
          check(first && second, "lost a selected lamp");
          history.push({
            body,
            tick,
            revision,
            angle: pose.angle,
            power: reading.reflected.value,
            source: first.source,
            oblique: second.reflected.value,
          });
        },
      ),
    );
    return { local, history, meter };
  }
  const before = read(id, plate, 1.5, main);
  const saved = before.history[0]!;
  closeTo(saved.power, 0.676746851208851, 1e-12);
  closeTo(before.local.x, 1.5, 1e-12);
  result(w.time.advance(1));
  const turned = before.history[1]!;
  check(
    turned.tick.value === 1 &&
      turned.angle > 0 &&
      turned.oblique > 0 &&
      turned.power !== saved.power,
    "turning the plate did not change the reading",
  );
  const [failure] = result(pull("both"));
  const split = w.time.advance(1);
  result(split);
  const shares = split.bindings(failure)[0]!.result;
  const allocation = shares
    .map((ref) => result(w.read(ref)))
    .find((s) => s.material === pattern.idOf(piece.region))!;
  const child = allocation.body;
  const index = drawing(survivor.value)!;
  const after = read(child, piece.region, index, main);
  const next = after.history[0]!;
  closeTo(after.local.x, 1 / 3, 1e-12);
  check(
    next.body === child &&
      child !== id &&
      next.tick.value === 2 &&
      next.revision === split.revision &&
      next.source === saved.source &&
      next.angle > Math.PI / 6 &&
      next.oblique === 0,
    "wrong light on separated print",
  );
  const expected = reflectAt(
    { unit: "W/m²", value: 8 },
    Math.cos(next.angle),
    1.5,
  );
  closeTo(next.power, expected.reflected.value, 1e-12);
  check(
    !w.edit((d) => d.submit(port, "stale", impulse(id, centre(id)), copy))
      .accepted,
    "stale carrier",
  );

  const solves = cost.steps;
  result(w.set(camera, 2));
  check(
    after.history.length === 1 && idle.length === 1 && cost.steps === solves,
    "view changed lighting",
  );
  const replacement = result(
    w.replace(main, { id: key, initial: beam([1, 0]) }, (v) => v),
  );
  check(
    !w.read(main).accepted && !w.set(main, beam([-1, 0])).accepted,
    "retired lamp accepted",
  );
  const relit = read(child, piece.region, index, replacement);
  check(
    relit.history[0]!.source !== saved.source &&
      relit.history[0]!.power === 0 &&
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
  closeTo(saved.power, 0.676746851208851, 1e-12);
  closeTo(next.power, expected.reflected.value, 1e-12);
}
trial(false);
trial(true);
