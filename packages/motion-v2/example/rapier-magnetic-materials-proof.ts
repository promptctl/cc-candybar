import { loadRapier, type AssemblyInput } from "@promptctl/candymotion/rapier";
import {
  fixedMaterialStudy,
  fixedSource,
  impulseSource,
} from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const fork = await loadRapier();
function check(pass: unknown, explanation: string): asserts pass {
  if (!pass) throw Error(explanation);
}
function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-6,
    `expected ${expected}, got ${actual}`,
  );
}

for (const sign of [1, -1]) {
  const trial = fixedMaterialStudy(fork);
  result(trial.setGradient(sign * 0.4));
  const start = trial.read();
  check(
    start.x === 0.5 &&
      start.vx === 0 &&
      start.force === sign * 2 &&
      start.steps === 0,
    "editing the derivative moved the body",
  );
  const pushed = trial.advance();
  result(pushed);
  const after = trial.read();
  const receipt = pushed.transfers[0];
  check(
    pushed.transfers.length === 1 && receipt?.source === fixedSource,
    "missing fixed force",
  );
  const applied = receipt.amount as AssemblyInput;
  check(
    "target" in applied &&
      applied.target.accepts === "N" &&
      applied.target.id === trial.body &&
      applied.at.frame !== "world" &&
      applied.at.frame.local === trial.body &&
      applied.at.x === 0 &&
      applied.at.y === 0 &&
      applied.x.value === sign * 2,
    "the fixed input missed the live centre",
  );
  near(after.vx, sign * 0.1);
  near(after.x, 0.5 + sign * 0.00625);
  near(after.spin, 0);
  check(
    after.steps === 1 && after.receipts[0]?.value === sign * 2,
    "invalid force accounting",
  );

  const other = fixedMaterialStudy(fork);
  result(other.setGradient(sign * 0.4));
  result(other.impulseOnce());
  const kicked = other.read();
  near(kicked.vx, after.vx);
  near(kicked.x, 0.5 + sign * 0.01);
  check(
    kicked.receipts.length === 1 &&
      kicked.receipts[0]?.unit === "N s" &&
      kicked.receipts[0].source === impulseSource &&
      kicked.force === sign * 2,
    "the impulse comparison retained an actual force",
  );
  result(other.advance());
  check(
    other.read().receipts.length === 0,
    "the withdrawn impulse control still drives",
  );

  result(trial.setGradient(0));
  result(trial.advance());
  const coast = trial.read();
  near(coast.vx, after.vx);
  near(coast.x - after.x, sign * 0.01);
  check(
    coast.force === 0 && coast.receipts.length === 0,
    "zero derivative still delivered",
  );
  result(trial.dispose());
  result(other.dispose());
}

{
  const waiting = fixedMaterialStudy(fork);
  result(waiting.setGradient(0));
  result(waiting.advance(100));
  const settled = waiting.read();
  check(!waiting.wake, "fixed trial did not settle");
  result(waiting.setBias(0.2));
  const afterBias = waiting.read();
  check(
    !waiting.wake &&
      afterBias.selections === settled.selections &&
      afterBias.evaluations === settled.evaluations &&
      afterBias.steps === settled.steps &&
      afterBias.receipts.length === 0 &&
      afterBias.force === 0,
    "bias affected the unrelated fixed contribution",
  );
  result(waiting.setGradient(0));
  check(!waiting.wake, "an equal copy requested work");
  const validRevision = waiting.read().revision;
  for (const unavailable of [Infinity, Number.MAX_VALUE])
    check(
      !waiting.setGradient(unavailable).accepted &&
        waiting.read().revision === validRevision,
      "derivative with an unrepresentable force published",
    );
  result(waiting.setGradient(0.4));
  check(!!waiting.wake, "nonzero derivative did not request work");
  const repeated = waiting.advance(2);
  result(repeated);
  check(
    repeated.transfers.length === 2 &&
      repeated.transfers.every(({ source }) => source === fixedSource),
    "a sustained derivative lost a needed force",
  );
  near(waiting.read().vx, 0.2);
  result(waiting.dispose());
}
