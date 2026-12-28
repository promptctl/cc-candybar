import { createTimedWorld } from "@promptctl/candymotion";
import { loadRapier, boxes } from "@promptctl/candymotion/rapier";
import { supported, block, strike, copyStrike } from "./rapier-fixture.js";
import { step, ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
for (const damage of ["trap", "restore", "replay"] as const) {
  const failure =
    damage === "trap"
      ? new WebAssembly.RuntimeError("solver trapped")
      : Error(damage);
  let steps = 0,
    restores = 0,
    releases = 0;
  class Solver extends R.World {
    override step() {
      super.step();
      if (++steps === 2)
        throw damage === "trap" ? failure : Error("ordinary refusal");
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
  const saved = w.checkpoint({ guarantee: "exact", version: "trial" });
  if (
    saved.accepted ||
    saved.cause !== "continuation unavailable" ||
    (saved.target !== state && saved.target !== owner)
  )
    throw Error("unidentified participant");
  const held = result(w.read(state));
  result(w.edit((d) => d.submit(owner, "first", strike(0, 2), copyStrike)));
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
  if (damage !== "trap" && (prefix.cause !== "provider refused" || w.fault))
    throw Error("recoverable refusal");
  const stop = damage === "trap" ? prefix : w.time.elapse(ms(0));
  if (
    stop.accepted ||
    stop.cause !== "numerical fault" ||
    stop.target !== owner ||
    stop.error !== failure ||
    stop.tick.value !== 1 ||
    stop.revision !== start + 1 ||
    stop.completed !== (damage === "trap" ? 1 : 0) ||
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
    restores !== (damage === "trap" ? 0 : 1) ||
    releases !== (damage === "replay" ? 2 : 1) ||
    held.get(block)?.y !== 2
  )
    throw Error("lost ownership");
  result(peer.time.advance(114));
  if (!result(peer.read(other)).get(block)?.sleeping) throw Error("peer");
  result(peer.dispose());
}
