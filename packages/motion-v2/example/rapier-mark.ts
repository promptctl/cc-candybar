import { cut, mapCut, Region } from "@promptctl/candymotion";
import { loadRapier, lamina } from "@promptctl/candymotion/rapier";
import { at, front, mark, plate, sheet } from "./plate.js";

const R = await loadRapier();
const results = Symbol("halves");
const material = { metresPerUnit: 1, kilogramsPerSquareMetre: 1 };
function close(x: number, y: number) {
  if (!(Math.abs(x - y) <= 1e-5)) throw Error("mark " + x + " vs " + y);
}
function otherFrame(run: () => unknown) {
  try {
    run();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("foreign representation accepted");
}
for (const shift of [0, 10, 2 ** 53]) {
  const mapping = mapCut(
    front,
    results,
    cut(plate, at(2, 0), at(2, 1)),
    () => ({ frame: results, x: shift, y: 0 }),
  );
  const choice = mapping.survivors(mark(3.5, 2));
  if (choice.kind !== "unique") throw Error("mark was not retained");
  const selected = choice.value;
  const piece = mapping.pieces.find((p) => p.front.id === selected.face.id)!;
  const source = mapping.sourceAt(selected);
  if (!source || source === "new surface") throw Error("lost ink");
  const right = lamina(R, piece.region, material);
  const lever = right.metres(source.local);
  close(lever.x, 1 / 3);
  close(lever.y, 0);
  const world = new R.World({ x: 0, y: 0 });
  try {
    world.timestep = 0.01;
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setRotation(Math.PI / 2),
    );
    world.createCollider(right.collider, body);
    const pin = right.world(source.local, {
      ...body.translation(),
      angle: body.rotation(),
    });
    close(pin.x, 0);
    close(pin.y, 1 / 3);
  } finally {
    world.free();
  }
  const replacement = Symbol("halves");
  const foreign = { ...selected.face, representation: replacement } as const;
  // @ts-expect-error same key, wrong representation
  otherFrame(() => mapping.sourceAt({ ...selected, face: foreign }));
  // @ts-expect-error result coordinates are not body material
  otherFrame(() => right.world(selected.local, { x: 0, y: 0, angle: 0 }));
}
const block = new Region(sheet, [[at(0, 0), at(2, 0), at(2, 1), at(0, 1)]]);
const mapping = lamina(R, block, { ...material, metresPerUnit: 2 });
const pin = mapping.world(at(1.5, 1), { x: 7, y: -2, angle: Math.PI });
close(pin.x, 6);
close(pin.y, -3);
