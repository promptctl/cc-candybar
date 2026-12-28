import { loadRapier } from "@promptctl/candymotion/rapier";
import { horizontal } from "./horizontal.js";

// [LAW:one-way-deps] The application selects and owns the solver.
const rapier = await loadRapier();
const world = new rapier.World({ x: 0, y: 0 });
try {
  world.timestep = 0.25;
  const moving = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic().setLinvel(3, 0),
  );
  const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
  world.step();
  if (
    horizontal(moving.translation()) !== 0.75 ||
    horizontal(fixed.translation()) !== 0
  )
    throw Error("position after step");
} finally {
  world.free();
}
