import { createTimedWorld } from "@promptctl/candymotion";
import { loadRapier, boxes } from "@promptctl/candymotion/rapier";
import { supported, block, strike, copyStrike } from "./rapier-fixture.js";
import { step, ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
for (const damage of ["trap", "measurement", "restore", "replay"] as const) {
  const trapped = damage === "trap" || damage === "measurement";
  const failure = trapped
    ? new WebAssembly.RuntimeError("solver trapped")
    : Error(damage);
  let steps = 0,
    restores = 0,
    releases = 0;
  class Solver extends R.World {
    override step() {
      super.step();
      if (++steps === 2 && damage !== "measurement")
        throw trapped ? failure : Error("ordinary refusal");
    }
    override getRigidBody(handle: number) {
      if (steps === 2 && damage === "measurement") throw failure;
      return super.getRigidBody(handle);
    }
    static override restoreSnapshot(buffer: Uint8Array) {
      restores++;
      if (damage === "restore") throw failure;
      const rebuilt = super.restoreSnapshot(buffer);
      const release = rebuilt.free.bind(rebuilt);
      rebuilt.free = () => {
        releases++;
        release();
      };
      rebuilt.step = () => {
        throw failure;
      };
      return rebuilt;
    }
    override free() {
      releases++;
      super.free();
    }
  }
  const w = createTimedWorld(Symbol(), step);
  const peer = createTimedWorld(Symbol(), step);
  const [state, owner] = result(
    w.edit((d) => boxes(d, { ...R, World: Solver }, supported)),
  );
  const [other] = result(peer.edit((d) => boxes(d, R, supported)));
  const peerId = result(peer.read(other)).member(block)!;
  const saved = w.checkpoint({ guarantee: "exact", version: "trial" });
  if (
    saved.accepted ||
    saved.cause !== "continuation unavailable" ||
    saved.target !== owner
  )
    throw Error("unidentified participant");
  const held = result(w.read(state));
  result(
    w.edit((d) =>
      d.submit(owner, "first", strike(held.member(block)!, 0, 2), copyStrike),
    ),
  );
  const start = w.revision;
  const prefix = w.time.elapse(ms(25));
  if (
    prefix.accepted ||
    prefix.completed !== 1 ||
    prefix.tick.value !== 1 ||
    prefix.revision !== start + 1 ||
    prefix.transfers.length !== 1 ||
    prefix.occurrences.length
  )
    throw Error("prefix");
  if (!trapped && (prefix.cause !== "provider refused" || w.fault))
    throw Error("recoverable refusal");
  const stop = trapped ? prefix : w.time.elapse(ms(0));
  if (
    stop.accepted ||
    stop.cause !== "numerical fault" ||
    stop.target !== owner ||
    stop.error !== failure ||
    stop.tick.value !== 1 ||
    stop.revision !== start + 1 ||
    stop.completed !== (trapped ? 1 : 0) ||
    stop.transfers.length !== stop.completed ||
    w.time.wake ||
    w.time.backlog !== 1 ||
    w.time.remainder.decimal !== "5"
  )
    throw Error("fault boundary " + damage);
  for (const retry of [
    w.time.elapse(ms(0)),
    w.time.advance(1),
    w.read(state),
    w.withdraw(owner),
  ]) {
    if (
      retry.accepted ||
      retry.cause !== "numerical fault" ||
      retry.error !== failure ||
      retry.target !== owner
    )
      throw Error("damaged integration reused");
  }
  result(w.dispose());
  if (
    steps !== 2 ||
    restores !== (trapped ? 0 : 1) ||
    releases !== (damage === "replay" ? 2 : 1) ||
    held.get(held.member(block)!)?.y !== 2
  )
    throw Error("lost ownership");
  result(peer.time.advance(114));
  if (!result(peer.read(other)).get(peerId)?.sleeping) throw Error("peer");
  result(peer.dispose());
}

for (const trap of [false, true]) {
  let calls = 0;
  const failed = trap
    ? new WebAssembly.RuntimeError("snapshot trap")
    : Error("snapshot refused");
  class BrokenSnapshot extends R.World {
    override takeSnapshot() {
      const data = super.takeSnapshot();
      if (++calls === 1) throw failed;
      return data;
    }
  }
  const w = createTimedWorld(Symbol(), step);
  const [state, owner] = result(
    w.edit((d) => boxes(d, { ...R, World: BrokenSnapshot }, supported)),
  );
  const id = result(w.read(state)).member(block)!;
  const prefix = w.time.elapse(ms(10));
  const retry = w.time.elapse(ms(0));
  if (
    prefix.accepted ||
    prefix.completed ||
    (trap
      ? prefix.cause !== "numerical fault" ||
        prefix.target !== owner ||
        retry.accepted ||
        calls !== 1 ||
        w.time.wake
      : prefix.cause !== "provider refused" ||
        !retry.accepted ||
        calls !== 2 ||
        result(w.read(state)).get(id)!.vy >= 0)
  )
    throw Error("first snapshot policy");
  result(w.dispose());
}

// Finite components and point, but the resulting native spin overflows.
// Stepping again would hide the numerical failure behind a zero velocity.
{
  const w = createTimedWorld(Symbol(), step);
  const [state, owner] = result(w.edit((d) => boxes(d, R, supported)));
  result(w.time.advance(114));
  const prior = result(w.read(state));
  const id = prior.member(block)!;
  // A 100 m arm overflows the native moment before admission.
  if (
    w.edit((d) =>
      d.submit(owner, "arm", strike(id, 99.5, 0.5, 1e37), copyStrike),
    ).accepted ||
    w.time.wake
  )
    throw Error("unrepresentable moment accepted");
  // 30 m gives a finite 3e38 N m s, but inverse inertia 1.2 overflows the spin.
  result(
    w.edit((d) =>
      d.submit(owner, "overflow", strike(id, 29.5, 0.5, 1e37), copyStrike),
    ),
  );
  const fault = w.time.advance(1);
  if (
    fault.accepted ||
    fault.cause !== "numerical fault" ||
    fault.target !== owner ||
    fault.completed ||
    fault.tick.value !== 114 ||
    fault.transfers.length ||
    !prior.get(id)?.sleeping ||
    w.time.wake
  )
    throw Error("hidden invalid velocity");
  result(w.dispose());
}
