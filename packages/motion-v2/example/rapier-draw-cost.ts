import { claim, createWorld, sampleStock } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { printedStock } from "./printed-stock.js";
import { result } from "./result.js";

const R = await loadRapier();
const sets = printedStock();
const samples = sets.flatMap((side, index) =>
  side.map((patch, i) => ({
    ...patch,
    incoming: index === 1,
    key: index + "/" + i,
  })),
);
const stock = sampleStock(
  Symbol(),
  "print",
  samples.map((s) => s.key),
);
function score(key: string) {
  return stock.draw(813, stock.member(key)!, {
    name: "release",
    occurrence: 0,
  });
}
const ranked = sets.map((_, side) =>
  samples
    .filter((s) => Number(s.incoming) === side)
    .sort((a, b) => score(a.key) - score(b.key)),
);
const reverse = [...samples].reverse();
const reordered = sampleStock(
  Symbol(),
  "print",
  reverse.map((s) => s.key),
);
for (const { key } of reverse) {
  if (
    reordered.draw(813, reordered.member(key)!, {
      name: "release",
      occurrence: 0,
    }) !== score(key)
  )
    throw Error("reordering remapped a print");
}

// Count a contact once, even when both participants are awake. A broad
// phase pair without a touching manifold is not a measured contact.
function measure(world: InstanceType<typeof R.World>) {
  let active = 0,
    contacts = 0;
  world.forEachActiveRigidBody(() => {
    active++;
  });
  world.forEachCollider((a) =>
    world.contactPairsWith(a, (b) => {
      if (a.handle >= b.handle) return;
      let touching = false;
      world.contactPair(a, b, (m) => {
        for (let i = 0; i < m.numContacts(); ++i)
          if (m.contactDist(i) <= 0) touching = true;
      });
      if (touching) contacts++;
    }),
  );
  return { active, contacts };
}

for (const [free, approaching] of [
  [326, 0],
  [2322, 25],
] as const) {
  const moving = new Set([
    ...ranked[0].slice(0, free),
    ...ranked[1].slice(0, approaching),
  ]);
  const mechanics = new R.World({ x: 0, y: -9.81 });
  const claims = createWorld(Symbol());
  const slots = [...moving]
    .filter((p) => p.incoming)
    .map(({ key }) => result(claims.slot({ id: Symbol(), initial: key })));
  result(
    claims.edit((d) => {
      for (const slot of slots)
        d.connect([claim("destination")], { destination: slot });
    }),
  );
  const changed = slots.filter((s) => result(claims.claimAt(s))).length;
  for (const patch of samples) {
    if (patch.incoming && !moving.has(patch)) continue;
    const descriptor = moving.has(patch)
      ? R.RigidBodyDesc.dynamic()
      : R.RigidBodyDesc.fixed();
    const x = (patch.plate % 6) * 92 + patch.x + (patch.incoming ? 0.5 : 0);
    const y = Math.floor(patch.plate / 6) * 32 + patch.y;
    const body = mechanics.createRigidBody(descriptor.setTranslation(x, y));
    mechanics.createCollider(R.ColliderDesc.cuboid(1, 1), body);
  }
  const saved = mechanics.takeSnapshot();
  mechanics.step();
  const proposed = measure(mechanics);
  // Refuse after the actual step. Rebuild the exact pre-step population
  // and compare the next accepted step with the discarded proposal.
  const retry = R.World.restoreSnapshot(saved);
  retry.step();
  const accepted = measure(retry);
  if (
    accepted.active !== moving.size ||
    accepted.contacts === 0 ||
    changed !== approaching ||
    JSON.stringify(proposed) !== JSON.stringify(accepted)
  )
    throw Error("incorrect recovery or missing contacts");
  console.log(
    JSON.stringify({
      free,
      supported: sets[0].length - free,
      approaching,
      waiting: sets[1].length - approaching,
      printed: samples.length,
      triangles: samples.reduce((n, s) => n + s.ink.length, 0),
      ...accepted,
      changedClaims: changed,
      snapshotBytes: saved.byteLength,
      restoredBodies: retry.bodies.len(),
      reorders: 1,
      refusedSteps: 1,
      retries: 1,
    }),
  );
  retry.free();
  mechanics.free();
  result(claims.dispose());
}
