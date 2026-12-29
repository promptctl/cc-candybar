import type { loadRapier } from "@promptctl/candymotion/rapier";
type Fork = Awaited<ReturnType<typeof loadRapier>>;
export function nativeCost() {
  return {
    worlds: 0,
    queues: 0,
    bodies: 0,
    colliders: 0,
    joints: 0,
    releases: 0,
    steps: 0,
    activeVisits: 0,
    contactPairs: 0,
    snapshots: 0,
    savedBytes: 0,
    restores: 0,
    restoredBytes: 0,
  };
}

// A snapshot restore returns an ordinary fork world without invoking the
// subclass constructor. Include those steps, copies and releases too.
export function counted(
  R: Fork,
  current: () => ReturnType<typeof nativeCost>,
): Pick<Fork, "World" | "EventQueue"> {
  class CountedQueue extends R.EventQueue {
    constructor(autoDrain: boolean) {
      super(autoDrain);
      current().queues++;
    }
    override free() {
      current().releases++;
      super.free();
    }
  }
  class CountedWorld extends R.World {
    constructor(gravity: ConstructorParameters<typeof R.World>[0]) {
      super(gravity);
      current().worlds++;
    }
    static override restoreSnapshot(data: Uint8Array): CountedWorld {
      const world = super.restoreSnapshot(data);
      current().worlds++;
      current().restores++;
      current().restoredBytes += data.byteLength;
      Object.setPrototypeOf(world, CountedWorld.prototype);
      return world;
    }
    override createRigidBody(...args: Parameters<RWorld["createRigidBody"]>) {
      current().bodies++;
      return super.createRigidBody(...args);
    }
    override createImpulseJoint(
      ...args: Parameters<RWorld["createImpulseJoint"]>
    ) {
      current().joints++;
      return super.createImpulseJoint(...args);
    }
    override createCollider(...args: Parameters<RWorld["createCollider"]>) {
      current().colliders++;
      return super.createCollider(...args);
    }
    override step(...args: Parameters<RWorld["step"]>) {
      current().steps++;
      return super.step(...args);
    }
    override forEachActiveRigidBody(
      visit: Parameters<RWorld["forEachActiveRigidBody"]>[0],
    ) {
      super.forEachActiveRigidBody((member) => {
        current().activeVisits++;
        visit(member);
      });
    }
    override contactPair(...args: Parameters<RWorld["contactPair"]>) {
      current().contactPairs++;
      super.contactPair(...args);
    }
    override takeSnapshot() {
      const bytes = super.takeSnapshot();
      current().snapshots++;
      current().savedBytes += bytes.byteLength;
      return bytes;
    }
    override free() {
      current().releases++;
      super.free();
    }
  }
  type RWorld = InstanceType<typeof R.World>;

  return { World: CountedWorld, EventQueue: CountedQueue };
}
