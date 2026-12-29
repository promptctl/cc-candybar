import { pointVelocity } from "@promptctl/candymotion";
import { R, expect } from "./rapier-load.js";
const native = new R.World({ x: 0, y: -10 });
try {
  const body = native.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(-4, 9)
      .setRotation(0.8)
      .setLinvel(3, -1)
      .setAngvel(-2),
  );
  native.createCollider(R.ColliderDesc.cuboid(1, 0.5), body);
  for (const [x, y] of [
    [-4, 9],
    [-4.5, 8.75],
    [-3.5, 8.5],
  ] as const) {
    const at = { frame: "world", x, y } as const;
    const direct = body.velocityAtPoint(at);
    const motion = body.linvel();
    const v = pointVelocity(
      { ...body.worldCom(), vx: motion.x, vy: motion.y, spin: body.angvel() },
      at,
    );
    expect(v.xPerSecond, direct.x);
    expect(v.yPerSecond, direct.y);
  }
} finally {
  native.free();
}

import type { BodyLoad, Frame } from "@promptctl/candymotion/rapier";
export function atLoad(frame: Frame, load: BodyLoad) {
  return pointVelocity(frame.get(load.target.id)!, load.at);
}
