import {
  pointVelocity,
  sampleField,
  type Field,
  type GrainId,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import type {
  Attachment,
  BodyId,
  ConnectionId,
  Pose,
} from "@promptctl/candymotion/rapier";

// [LAW:types-are-the-program] Compile these calls against the installed package declarations.
function publicControls<L extends symbol, R extends symbol, M extends symbol>(
  left: BodyId<L>,
  right: BodyId<R>,
  seam: ConnectionId<L>,
  pose: Pose<typeof left>,
  ink: Point<M>,
  light: Field<Quantity<"W/m²">>,
  accel: Field<Quantity<"m/s²">>,
  first: GrainId<L>,
  second: GrainId<R>,
) {
  const local: Point<{ local: typeof left }> = {
    frame: { local: left },
    x: 1,
    y: 0,
  };
  pointVelocity(pose, local);
  // @ts-expect-error A world or body-local physical point is required.
  pointVelocity(pose, ink);
  // @ts-expect-error The measured point belongs to a different body.
  pointVelocity(pose, { frame: { local: right }, x: 1, y: 0 });

  const attach = (joint: Attachment<L>) => joint;
  const settings = {
    kind: "pin",
    key: Symbol(),
    a: local,
    contacts: false,
  } as const;
  attach({ ...settings, b: local });
  // @ts-expect-error An endpoint from another solver is inadmissible.
  attach({ ...settings, b: { frame: { local: right }, x: 0, y: 0 } });
  // @ts-expect-error A seam identity is not a body identity.
  attach({ ...settings, b: { frame: { local: seam }, x: 0, y: 0 } });

  const readFirst = (grain: GrainId<L>) => grain;
  readFirst(first);
  // @ts-expect-error Local numbering does not license a different population's lifetime.
  readFirst(second);

  const worldPt: Point<"world"> = { frame: "world", x: 1, y: 0 };
  sampleField(light, worldPt, { unit: "simulation tick", value: 1 });
  // @ts-expect-error Physical sampling takes a simulation tick.
  sampleField(light, worldPt, { unit: "host ms", value: 1 });
  const readLamp = (field: Field<Quantity<"W/m²">>) => field;
  // @ts-expect-error Acceleration cannot supply irradiance.
  readLamp(accel);
}
