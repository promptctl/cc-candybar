import assert from "node:assert/strict";

const horizontal = (x) => ({ x, y: 0 });

function velocities([, , left, right], a, b) {
  // [LAW:behavior-not-structure] Bound native f32 solver error against the analytical velocities in m/s.
  for (const [actual, expected] of [
    [left, a],
    [right, b],
  ]) {
    assert.ok(
      Math.abs(actual - expected) < 2e-5,
      `Expected ${expected} m/s, got ${actual}`,
    );
  }
}

export function record(R, dt) {
  let world = new R.World(horizontal(0));
  try {
    world.timestep = dt;
    world.numSolverIterations = 16;

    function square(x) {
      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic().setTranslation(x, 0),
      );
      world.createCollider(R.ColliderDesc.cuboid(0.5, 0.5).setDensity(1), body);
      assert.equal(body.mass(), 1);
      return body.handle;
    }

    // [LAW:no-ambient-temporal-coupling] Each restore replaces the native world. Only handles survive.
    const left = square(-0.5);
    const right = square(0.5);
    const cyan = () => world.getRigidBody(left);
    const amber = () => world.getRigidBody(right);
    const seam = world.createImpulseJoint(
      R.JointData.fixed(horizontal(0.5), 0, horizontal(-0.5), 0),
      cyan(),
      amber(),
      true,
    ).handle;
    world.getImpulseJoint(seam).setContactsEnabled(false);

    function linked() {
      const joint = world.getImpulseJoint(seam);
      assert.equal(joint.body1().handle, left);
      assert.equal(joint.body2().handle, right);
      assert.equal(joint.contactsEnabled(), false);
      return joint;
    }

    function read() {
      const a = cyan(),
        b = amber();
      for (const body of [a, b]) {
        assert.equal(body.translation().y, 0);
        assert.equal(body.linvel().y, 0);
        assert.equal(body.rotation(), 0);
        assert.equal(body.angvel(), 0);
      }
      return [a.translation().x, b.translation().x, a.linvel().x, b.linvel().x];
    }

    world.step();
    const start = read();
    linked();
    const snapshot = world.takeSnapshot();

    function restore() {
      const restored = R.World.restoreSnapshot(snapshot);
      world.free();
      world = restored;
      linked();
      assert.deepEqual(read(), start);
      assert.equal(world.timestep, Math.fround(dt));
      assert.equal(world.numSolverIterations, 16);
      assert.equal(cyan().userForce().x, 0);
      assert.equal(amber().userForce().x, 0);
    }

    function open() {
      const before = read();
      world.removeImpulseJoint(linked(), true);
      assert.deepEqual(read(), before);
      assert.equal(world.impulseJoints.len(), 0);
    }

    function jets(pull = 12, balance = -8) {
      amber().addForce(horizontal(pull), true);
      cyan().addForce(horizontal(balance), true);
      world.step();
      amber().resetForces(false);
      cyan().resetForces(false);
    }

    function onCue(pull, balance) {
      jets(pull, balance);
      if (pull > 10) open();
    }

    function kicks() {
      const rows = [start, read()];
      cyan().applyImpulse(horizontal(-2), true);
      amber().applyImpulse(horizontal(2), true);
      for (let i = 0; i < 128; i++) {
        world.step();
        rows.push(read());
      }
      return rows;
    }

    const speed = ((12 - 8) * dt) / 2;
    onCue(12, -8);
    const clean = kicks();
    velocities(clean[1], speed, speed);
    velocities(clean[2], speed - 2, speed + 2);

    // [LAW:verifiable-goals] Withhold the evolved, released result. Retrying must preserve every subsequent reading.
    restore();
    onCue(12, -8);
    assert.deepEqual(read(), clean[1]);
    restore();
    onCue(12, -8);
    assert.deepEqual(kicks(), clean);

    restore();
    open();
    jets();
    const early = kicks();
    velocities(early[1], -8 * dt, 12 * dt);

    restore();
    jets();
    restore();
    open();
    const stale = kicks();
    assert.deepEqual(stale[1], start);
    velocities(stale[2], -2, 2);

    restore();
    jets();
    const locked = kicks();
    linked();
    velocities(locked[2], speed, speed);

    // The signed amber force determines release, even when the net force is zero.
    for (const [pull, balance, remaining] of [
      [9, -8, 1],
      [10, -8, 1],
      [-12, 12, 1],
      [12, -12, 0],
    ]) {
      restore();
      onCue(pull, balance);
      const drift = ((pull + balance) * dt) / 2;
      velocities(read(), drift, drift);
      assert.equal(world.impulseJoints.len(), remaining);
    }

    return [clean, early, stale, locked];
  } finally {
    world.free();
  }
}
