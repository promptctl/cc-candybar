import { gestures, pointVelocity } from "@promptctl/candymotion";
import type { Body, ConnectionId } from "@promptctl/candymotion/rapier";
import { setup } from "./rapier-load.js";
import { mark, sheet } from "./plate.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const box = (x: number, fixed: boolean): Body => ({
  id: Symbol(),
  x,
  y: 0,
  shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  motion: fixed
    ? { kind: "fixed" }
    : { kind: "dynamic", density: 1, vx: 3, spin: 2 },
});
const bodies = [box(0, true), box(2, false), box(4, false)];
const { w, state, read } = setup(bodies);
const member = (index: number) => read().member(bodies[index]!.id)!;
const keys = [Symbol("first grip"), Symbol("peer grip")];
for (let i = 0; i < 2; i++)
  result(
    w.set(state, {
      kind: "pin",
      key: keys[i]!,
      a: { frame: { local: member(0) }, x: 2 * (i + 1), y: 0 },
      b: { frame: { local: member(i + 1) }, x: 0, y: 0 },
      contacts: false,
    }),
  );
const first = read().connection(keys[0]!)!,
  peer = read().connection(keys[1]!)!;
const input = gestures<typeof sheet, ConnectionId>();
const a = input.begin(Symbol("view A"), 1, mark(0.5, 2), first.id);
const b = input.begin(Symbol("view B"), 1, mark(3.5, 2), peer.id);
check(a && b, "two grips");
const ended = input.end(a, "capture lost");
check(
  ended?.grip && !ended.click && !input.anchor(a) && input.anchor(b),
  "capture ended",
);
const veto = result(
  w.connect(
    [
      {
        role: "grip",
        accepts: (f: ReturnType<typeof read>) => !!f.connection(keys[0]!),
      },
    ],
    { grip: state },
  ),
);
const release = () => w.set(state, { kind: "release", id: ended.grip! });
check(
  !release().accepted &&
    read().connection(keys[0]!) === first &&
    !input.anchor(a),
  "veto retains only grip",
);
result(w.withdraw(veto));
result(release());
check(
  !read().connection(keys[0]!) &&
    read().connection(keys[1]!) === peer &&
    !input.anchor(a) &&
    input.anchor(b),
  "repair does not restore capture",
);

// Release uses the velocity at the actual material point, including spin.
const peerPose = read().get(member(2))!;
const releasePoint = {
  frame: "world" as const,
  x: peerPose.x,
  y: peerPose.y + 0.5,
};
const before = pointVelocity(peerPose, releasePoint);
const up = input.end(b, "up");
check(up?.grip && up.click, "peer release");
result(w.set(state, { kind: "release", id: up.grip }));
const after = pointVelocity(read().get(member(2))!, releasePoint);
check(
  before.xPerSecond === 2 &&
    before.yPerSecond === 0 &&
    after.xPerSecond === before.xPerSecond &&
    after.yPerSecond === before.yPerSecond &&
    !input.anchor(b),
  "native point velocity at release",
);
