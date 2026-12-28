// The optional Rapier entry point is separate so geometry and other
// providers require neither WebAssembly nor a browser.
import * as R from "@promptctl/rapier2d-compat";
import type { Flight } from "./flight.js";

export const initializeRapier = (): Promise<void> => R.init();

export interface Plane {
  readonly gravity: number;
  readonly floor: number;
  readonly restitution: number;
  readonly friction: number;
  readonly drag: number;
  readonly metresPerUnit: number;
}

export function rapierFlight({
  gravity,
  floor,
  restitution,
  friction,
  drag,
  metresPerUnit: k,
}: Plane): Flight {
  const world = new R.World({ x: 0, y: gravity * k });
  // Flight bodies see the receiving plane. Particle-to-particle exchange
  // comes from the participating medium rather than hard disc contacts.
  world.createCollider(
    R.ColliderDesc.halfspace({ x: 0, y: -1 })
      .setTranslation(0, floor * k)
      .setCollisionGroups(0x00010002)
      .setFriction(friction)
      .setRestitution(restitution),
  );
  return {
    gravity,
    launch({ mass, radius }, pose) {
      const rigid = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(pose.x * k, pose.y * k)
          .setRotation(pose.angle)
          .setLinvel(pose.velocity.x * k, pose.velocity.y * k)
          .setAngvel(pose.spin)
          .setLinearDamping(drag)
          .setAngularDamping(drag)
          .setCcdEnabled(true),
      );
      world.createCollider(
        R.ColliderDesc.ball(radius * k)
          .setMass(mass)
          .setCollisionGroups(0x00020001)
          .setFriction(friction)
          .setRestitution(restitution),
        rigid,
      );
      return {
        read() {
          const position = rigid.translation(),
            v = rigid.linvel();
          return {
            x: position.x / k,
            y: position.y / k,
            angle: rigid.rotation(),
            spin: rigid.angvel(),
            velocity: { x: v.x / k, y: v.y / k },
          };
        },
        accelerate({ x, y }, angular, seconds) {
          const impulse = seconds * mass * k;
          rigid.applyImpulse({ x: x * impulse, y: y * impulse }, true);
          if (angular)
            rigid.applyTorqueImpulse(
              angular * seconds * rigid.principalInertia(),
              true,
            );
        },
        remove: () => world.removeRigidBody(rigid),
      };
    },
    step(dt) {
      world.timestep = dt;
      world.step();
    },
    dispose() {
      world.free();
    },
  };
}
