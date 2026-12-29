import { host } from "./host.js";
import { ms } from "./drive.js";
import { accepted } from "@promptctl/candymotion";
import type { AssemblyFrame, BodyEdit } from "@promptctl/candymotion/rapier";
import { bench, supported } from "./rapier-bench.js";
import { copy, impulse, expect } from "./rapier-load.js";
import { result } from "./result.js";

const [box, floor] = supported(0),
  [neighbor, base] = supported(20);
function rest() {
  const pair = bench([box, floor, neighbor, base]);
  const { time, pose, read, counts } = pair;
  result(time.advance(114));
  const sleeping = pose(box),
    remote = pose(neighbor);
  if (!sleeping.sleeping || !remote.sleeping || time.wake) throw Error("setup");
  const last = read();
  result(time.advance(360000));
  if (time.tick.value !== 360114 || counts.steps !== 114 || last !== read())
    throw Error("quiet span");
  return { ...pair, sleeping, remote, last, original: last.member(floor.id)! };
}
type Pair = ReturnType<typeof rest>;

function change(
  { world, state, original, counts }: Pair,
  kind: "lower" | "remove",
) {
  const edit: BodyEdit =
    kind === "remove"
      ? { kind: "remove", id: original }
      : { kind: "replace", id: original, body: { ...floor, y: -4 } };
  const before = { ...counts };
  const outcome = world.set(state, edit);
  if (
    counts.restores !== before.restores + 1 ||
    counts.snapshots !== before.snapshots + 1 ||
    counts.releases !== before.releases + 1
  )
    throw Error("expected one provisional world");
  return outcome;
}
function follow(
  { time, counts, pose, read }: Pair,
  check: (i: number) => void,
) {
  const start = time.tick.value;
  let elapsed = 0;
  let timer: { delay: number; fire: () => boolean } | undefined;
  const update = host(time, (delay, fire) => {
    timer = { delay, fire };
    return () => {
      timer = undefined;
    };
  });
  update(elapsed);
  if (time.wake?.tick.value !== start + 1 || counts.steps !== 114)
    throw Error("missing wake");
  return Array.from({ length: 12 }, (_, i) => {
    if (!timer || timer.delay !== 10 || !timer.fire())
      throw Error("no physical timer");
    elapsed += timer.delay;
    const span = time.elapse(ms(timer.delay));
    update(elapsed);
    result(span);
    if (Number(counts.steps) !== 115 + i || time.tick.value !== start + i + 1)
      throw Error("missing step");
    check(i);
    return {
      box: pose(box),
      neighbor: pose(neighbor),
      contacts: read().contacts,
      transfers: span.transfers.map((t) => t.kind),
    };
  });
}

function stay(kind: "untouched" | "detach" | "remove" | "lower") {
  const pair = rest();
  const {
    world,
    state,
    original,
    solver,
    time,
    read,
    pose,
    counts,
    sleeping,
    remote,
    last,
  } = pair;
  if (kind === "detach") {
    const view = result(
      world.watch(
        [accepted(state, (f) => f.get(original)?.y)],
        (y) => y,
        () => {},
      ),
    );
    view.unsubscribe();
    if (view.failure) throw Error("view failed");
  }
  if (kind === "remove" || kind === "lower") {
    const pin = result(
      world.connect(
        [{ role: "floor", accepts: (f: AssemblyFrame) => !!f.get(original) }],
        { floor: state },
      ),
    );
    const rev = world.revision;
    if (
      change(pair, kind).accepted ||
      world.revision !== rev ||
      !read().get(original) ||
      time.wake
    )
      throw Error("leaked edit");
    result(world.withdraw(pin));
  }
  if (read() !== last || time.wake) throw Error("phantom wake");
  result(time.advance(12));
  if (read() !== last || counts.steps !== 114) throw Error("idle work");
  // Advancing the native solve again exposes any damage to the original floor.
  const peer = last.member(neighbor.id)!;
  result(
    world.edit((d) =>
      d.submit(
        solver,
        "distant",
        impulse(peer, { frame: "world", x: remote.x, y: remote.y }, 2),
        copy,
      ),
    ),
  );
  const history = follow(pair, () => {
    if (pose(box) !== sleeping || pose(neighbor).sleeping)
      throw Error("disturbed sleeper");
  });
  result(world.dispose());
  return JSON.stringify(history);
}
const control = stay("untouched");
if (stay("detach") !== control) throw Error("detach changed future");
for (const kind of ["lower", "remove"] as const) {
  if (stay(kind) !== control) throw Error("refused edit changed future");
  const pair = rest();
  const { world, read, original, pose, sleeping, remote } = pair;
  result(change(pair, kind));
  const replacement = read().member(floor.id);
  if (
    read().get(original) ||
    (kind === "lower" ? !replacement || pose(floor).y !== -4 : !!replacement)
  )
    throw Error("wrong floor");
  const history = follow(pair, (i) => {
    const a = pose(box);
    if (a.sleeping || pose(neighbor) !== remote || a.y >= sleeping.y)
      throw Error("unsupported");
    if (i === 0) expect(a.vy, -0.1);
  });
  if (history.some((row) => row.transfers.length))
    throw Error("unexpected impulse");
  expect(pose(box).y, sleeping.y - 0.0735);
  result(world.dispose());
}
