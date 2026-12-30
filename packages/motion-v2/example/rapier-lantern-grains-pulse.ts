import {
  accepted,
  captureGrainImpulse,
  flight,
  skipContribution,
  type Flight,
  type GrainId,
  type GrainImpulse,
} from "@promptctl/candymotion";
import { constant, launch } from "./grain-seeds.js";
import { grainHandoff } from "./rapier-lantern-grains.js";
import { R, expect } from "./rapier-load.js";
import { result } from "./result.js";

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}

function slots<P extends symbol>(frame: Flight<P>) {
  const ids: Array<GrainId<P>> = [];
  frame.visit((id) => {
    ids.push(id);
  });
  return ids;
}

function pulse(from: GrainId, to: GrainId): GrainImpulse {
  return { from, to, frame: "world", unit: "N s", x: 1, y: 0 };
}

const run = grainHandoff(R);
const { world: w, grains, pair, peer, peerPair, rigid, donor, sibling } = run;
const handoff = w.time.advance(1);
result(handoff);
const native = result(w.read(rigid));
check(
  handoff.tick.value === 1 &&
    !native.canReceive(donor) &&
    native.participated(donor) &&
    native.get(sibling),
  "the actual donor did not retire in its birth interval",
);

const read = () => result(w.read(grains));
const reference = read();
const original = reference.member(90)!;
const left = reference.member(101)!;
const right = reference.member(102)!;
const born = reference.get(right)!;
const speed = reference.velocity(right)!;
const peerId = result(w.read(peer)).member(0)!;
const peerPosition = result(w.read(peer)).get(peerId)!;
expect(speed.xPerSecond, 3);

// Replay the same birth sample in a conventional flight owner at twice the mass.
// Both receivers take their first flight together, from the same accepted time.
const [heavy, heavyPair, heavyPeer, heavyPeerPair] = result(
  w.edit((draft) => {
    const [control, , to] = flight(
      draft,
      Symbol("2 kg control"),
      constant(0),
      undefined,
      { unit: "kg", value: 2 },
    );
    const [partner, , from] = flight(
      draft,
      Symbol("control partner"),
      constant(0),
      undefined,
      { unit: "kg", value: 1 },
    );
    return [control, to, partner, from] as const;
  }),
);
result(
  w.edit((draft) => {
    draft.set(heavy, {
      kind: "emit",
      grains: [
        { ...launch(102, speed.xPerSecond, speed.yPerSecond), at: born },
      ],
    });
    draft.set(heavyPeer, {
      kind: "emit",
      grains: [{ ...launch(0, 0), at: peerPosition }],
    });
  }),
);

const readHeavy = () => result(w.read(heavy));
const heavyId = readHeavy().member(102)!;
const heavyPeerId = result(w.read(heavyPeer)).member(0)!;
const elapsed = 0.1;
const flightOnly = w.time.advance(1);
result(flightOnly);
const free = read();
const lightlyDrifted = free.get(right)!;
const heavilyDrifted = readHeavy().get(heavyId)!;
check(
  flightOnly.tick.value === 2 &&
    lightlyDrifted.x === heavilyDrifted.x &&
    lightlyDrifted.y === heavilyDrifted.y &&
    free.member(90) === original,
  "the same initial position and velocity did not give the same free flight",
);
expect(lightlyDrifted.x, born.x + elapsed * speed.xPerSecond);
expect(lightlyDrifted.y, born.y + elapsed * speed.yPerSecond);

const fromSlot = slots(free).indexOf(right);
const opening = slots(free).indexOf(original);
check(
  fromSlot === 2 && opening === 0,
  "the selected row was not at the packed tail",
);
result(w.set(grains, { kind: "retire", id: original }));
result(
  w.set(grains, {
    kind: "emit",
    grains: [{ ...launch(90, 0), at: { frame: "world", x: -20, y: -20 } }],
  }),
);

const compacted = read();
const moved = slots(compacted);
const toSlot = moved.indexOf(right);
const filler = compacted.member(90)!;
check(
  toSlot === opening &&
    moved[fromSlot] === filler &&
    filler !== original &&
    compacted.member(102) === right &&
    compacted.get(original) === undefined &&
    compacted.get(right)?.x === lightlyDrifted.x,
  "packed compaction did not relocate the selected life and reuse its old slot",
);

const lightHit = pulse(peerId, right);
const heavyHit = pulse(heavyPeerId, heavyId);
const due = result(
  w.install({ id: Symbol("paired strike"), initial: w.time.tick.value + 1 }),
);
result(
  w.edit((draft) => {
    draft.transferEach(
      { from: peerPair, to: pair },
      { source: "handoff pulse", decide: () => "once" },
      (value: GrainImpulse) => [value],
      ["when"],
      { when: accepted(due) },
      (when, interval) =>
        when === interval.end.value ? lightHit : skipContribution,
      captureGrainImpulse,
    );
    draft.transferEach(
      { from: heavyPeerPair, to: heavyPair },
      { source: "2 kg pulse control", decide: () => "once" },
      (value: GrainImpulse) => [value],
      ["when"],
      { when: accepted(due) },
      (when, interval) =>
        when === interval.end.value ? heavyHit : skipContribution,
      captureGrainImpulse,
    );
  }),
);

const both = w.time.advance(1);
result(both);
check(
  both.tick.value === 3 && both.transfers.length === 2,
  "expected two actual paired receipts",
);
for (const [source, hit] of [
  ["handoff pulse", lightHit],
  ["2 kg pulse control", heavyHit],
] as const) {
  const receipt = both.transfers.find((entry) => entry.source === source);
  const received = receipt?.amount as GrainImpulse | undefined;
  check(
    receipt?.kind === "contribution" &&
      receipt.interval.start.value === 2 &&
      receipt.interval.end.value === 3 &&
      received?.from === hit.from &&
      received.to === hit.to &&
      received.unit === "N s" &&
      received.x === 1 &&
      received.y === 0,
    "a paired receipt did not belong to the selected live grains",
  );
}

const movedLight = read();
const movedHeavy = readHeavy();
const lightVelocity = movedLight.velocity(right)!.xPerSecond;
const heavyVelocity = movedHeavy.velocity(heavyId)!.xPerSecond;
expect(lightVelocity, 4);
expect(heavyVelocity, 3.5);
expect(result(w.read(peer)).velocity(peerId)!.xPerSecond, -1);
expect(result(w.read(heavyPeer)).velocity(heavyPeerId)!.xPerSecond, -1);
expect(movedLight.get(right)!.x, lightlyDrifted.x + lightVelocity * elapsed);
expect(movedHeavy.get(heavyId)!.x, heavilyDrifted.x + heavyVelocity * elapsed);
expect(movedLight.velocity(left)!.xPerSecond, free.velocity(left)!.xPerSecond);
expect(movedLight.get(filler)!.x, -20);

const later = w.time.advance(1);
result(later);
check(later.transfers.length === 0, "the selected exchange fired twice");
expect(read().velocity(right)!.xPerSecond, lightVelocity);
expect(readHeavy().velocity(heavyId)!.xPerSecond, heavyVelocity);
console.log(
  JSON.stringify({
    rightSlots: [fromSlot, toSlot],
    reusedSlot: moved.indexOf(filler),
    lightVelocity,
    heavyVelocity,
  }),
);
result(w.dispose());
