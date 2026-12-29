import { pictures } from "./pictures.js";
import {
  createTimedWorld,
  cut,
  materialFrame,
  measure,
  type Sample,
  type Tick,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyFrame,
  type Body,
  type BodyId,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { step } from "./drive.js";
import { playback } from "./host.js";
import { result } from "./result.js";
const region = cut(plate, at(2, 0), at(2, 1)).find(
  (p) => measure(p.region).centroid.x > 2,
)!.region;
export const local = materialFrame(measure(region).centroid, 1);
export const mark = local.metres(at(3.5, 2));
export const part = {
  id: Symbol("piece"),
  x: 0,
  y: 4.7,
  shape: { kind: "plate", region, metresPerUnit: 1 },
  motion: { kind: "dynamic", density: 1 },
} as const;
export const platform = {
  id: Symbol("floor"),
  x: 0,
  y: -0.25,
  shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  motion: { kind: "fixed" },
} as const;
export function hit(id: BodyId, amount = 24): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    x: { unit: "N s", value: 0 },
    y: { unit: "N s", value: amount },
    at: { frame: { local: id }, x: mark.x, y: mark.y },
  };
}
export function drop(
  fork: Parameters<typeof assembly>[1],
  start: number,
  others: readonly Body[] = [],
) {
  const world = createTimedWorld(Symbol(), step);
  const [state, solver] = result(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: -10 },
        bodies: [part, platform, ...others],
      }),
    ),
  );
  const initial = result(world.read(state));
  const id = initial.member(part.id)!,
    base = initial.member(platform.id)!;
  const control = playback(world.time, start);
  function picture({
    tick,
    revision,
    result: frame,
  }: Sample<AssemblyFrame> & { tick: Tick }) {
    return {
      tick: tick.value,
      revision,
      box: frame.get(id),
      support: frame.get(base),
      contacts: frame.contacts,
    };
  }
  const frames = pictures(world, state, picture);
  return {
    ...control,
    ...frames,
    world,
    state,
    solver,
    id,
    strike: control.input(() => {
      result(
        world.edit((d) => d.submit(solver, "strike", hit(id), captureLoad)),
      );
    }),
    dispose() {
      result(world.dispose());
    },
  };
}
export type PartPicture = ReturnType<ReturnType<typeof drop>["read"]>;

export const outline = {
  contours: region.contours.map((loop) => loop.map((p) => local.metres(p))),
  mark,
  span: { width: 10, height: 9.6 },
};
export function impacts() {
  let response: number | undefined;
  return {
    record({
      contacts,
      box,
      support,
    }: Pick<PartPicture, "contacts" | "box" | "support">) {
      const began = contacts.find(
        (c) =>
          c.kind === "solved" &&
          c.began &&
          ((c.from === box?.id && c.to === support?.id) ||
            (c.to === box?.id && c.from === support?.id)),
      );
      if (began) response = began.interval.end.value;
    },
    get response() {
      return response;
    },
  };
}
