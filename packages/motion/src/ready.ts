import * as rapier from "@dimforge/rapier2d-compat";

export { rapier };

// V8 specializes Rapier's entire step on the collider shapes it first sees.
// Introducing a polygon or compound at rupture can then synchronously
// recompile the step. Exercise Motion's shape families together once, before
// the first live world, with disjoint bodies and no retained solver state.
function prepareSolver() {
  const { ColliderDesc, RigidBodyDesc, ConvexPolygon } = rapier;
  const zero = { x: 0, y: 0 };
  const solver = new rapier.World(zero);
  const events = new rapier.EventQueue(true);
  try {
    const points = new Float32Array([0, 0, 1, 0, 0, 1]);
    const triangle = new ConvexPolygon(points, true);
    const shapes = [
      ColliderDesc.cuboid(0.5, 0.5),
      new ColliderDesc(triangle),
      ColliderDesc.compound([triangle], [zero], [0]),
    ];
    for (const [i, shape] of shapes.entries()) {
      const body = RigidBodyDesc.dynamic().setTranslation(3 * i, 0);
      solver.createCollider(shape, solver.createRigidBody(body));
    }
    solver.createSoftBody(
      rapier.SoftBodyDesc.grid({ x: 9, y: 0 }, { x: 0.5, y: 0.5 }, 3, 3)
        .setCellModel(rapier.SoftBodyCellModel.Corotational)
        .setSolver(rapier.SoftBodySolver.Fem),
    );
    const draft = rapier.World.restoreSnapshot(solver.takeSnapshot());
    try {
      draft.step(events);
    } finally {
      draft.free();
    }
  } finally {
    events.free();
    solver.free();
  }
}

// [LAW:no-shared-mutable-globals] exception: Rapier has one WASM module.
// Only this loader starts it. Concurrent devices share an attempt. On a
// failed attempt the next explicit device creation can try again.
let starting: Promise<void> | undefined;
export function ready() {
  starting ??= rapier
    .init()
    .then(prepareSolver)
    .catch((cause: unknown) => {
      starting = undefined;
      throw cause;
    });
  return starting;
}
