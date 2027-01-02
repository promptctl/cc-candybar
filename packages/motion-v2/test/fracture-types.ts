import {
  centredSites,
  createTimedWorld,
  polyline,
  type Emitter,
  type Reading,
  type Spray,
  type AlongEmitter,
  type ShapedEmitter,
  type ShapedStreamingEmitter,
  type ControlledEmitter,
  type ControlledStreamingEmitter,
} from "@promptctl/candymotion";
import {
  fractureSites,
  sprayOnBreak,
  type AssemblyFrame,
  type BodyId,
  type FractureMotion,
  type Separation,
} from "@promptctl/candymotion/rapier";

declare const emitter: ShapedEmitter<symbol, symbol>;
declare const along: AlongEmitter<symbol>;
declare const split: Separation;
declare const motion: FractureMotion;
const world = polyline("world", [
  { id: Symbol(), at: { frame: "world", x: 0, y: 0 } },
  { id: Symbol(), at: { frame: "world", x: 4, y: 0 } },
]);
const stock = Symbol();
const material = polyline(
  stock,
  [
    { id: Symbol(), at: { frame: stock, x: 0, y: 0 } },
    { id: Symbol(), at: { frame: stock, x: 4, y: 0 } },
  ],
  2,
);
along.along(world, 4);
along.along([world, world], 4);
// Existing adapters can still implement the published interfaces.
declare const shaped: ShapedEmitter<symbol, symbol>;
declare const streaming: ShapedStreamingEmitter<symbol, symbol>;
declare const controlled: ControlledEmitter<symbol, symbol>;
declare const both: ControlledStreamingEmitter<symbol, symbol>;
const shapeAdapter: ShapedEmitter<symbol, symbol> = {
  grains: emitter.grains,
  emit: emitter.emit,
  spray: emitter.spray,
};
const streamAdapter: ShapedStreamingEmitter<symbol, symbol> = {
  grains: streaming.grains,
  emit: streaming.emit,
  spray: streaming.spray,
  stream: streaming.stream,
  sprayStream: streaming.sprayStream,
};
const controlAdapter: ControlledEmitter<symbol, symbol> = {
  grains: controlled.grains,
  emit: controlled.emit,
  spray: controlled.spray,
  setLimit: controlled.setLimit,
  read: controlled.read,
};
const bothAdapter: ControlledStreamingEmitter<symbol, symbol> = {
  grains: both.grains,
  emit: both.emit,
  spray: both.spray,
  stream: both.stream,
  sprayStream: both.sprayStream,
  setLimit: both.setLimit,
  read: both.read,
};
void [shapeAdapter, streamAdapter, controlAdapter, bothAdapter, shaped];
centredSites([material], 4);
const a = Symbol(),
  b = Symbol(),
  c = Symbol(),
  d = Symbol();
const p = polyline("world", [
  { id: a, at: { frame: "world", x: 0, y: 0 } },
  { id: b, at: { frame: "world", x: 1, y: 0 } },
]);
const q = polyline("world", [
  { id: c, at: { frame: "world", x: 3, y: 0 } },
  { id: d, at: { frame: "world", x: 6, y: 0 } },
]);
centredSites([p, q], 4);
along.along([p, q], 4);
fractureSites(split, 2, 4, motion);
// @ts-expect-error A material path requires a solved body to place it in world space.
along.along(material, 4);
// @ts-expect-error Independently moving sides need an explicit choice.
fractureSites(split, 2, 4, { kind: "sides", frame: {} });

// The automatic spray accepts a structural flight pair and a body from the
// assembly's scope. Its launch directions are in world coordinates.
const panelScope = Symbol("panel scope");
const otherScope = Symbol("other scope");
declare const timed: ReturnType<typeof createTimedWorld<symbol>>;
declare const panels: Reading<symbol, AssemblyFrame<typeof panelScope>>;
declare const panel: BodyId<typeof panelScope>;
declare const otherPanel: BodyId<typeof otherScope>;
declare const grains: Emitter<symbol, symbol>["grains"];
declare const localSpray: Spray<"local">;
sprayOnBreak(
  timed,
  { state: grains.state, launches: grains.launches },
  panels,
  panel,
);
// @ts-expect-error A carrier from another assembly cannot be selected.
sprayOnBreak(timed, grains, panels, otherPanel);
// @ts-expect-error A world spray cannot use a local bearing.
sprayOnBreak(timed, grains, panels, panel, 2, localSpray);
