import {
  createTimedWorld,
  accepted,
  type Receiver,
} from "@promptctl/candymotion";
import { step, ms } from "./drive.js";
import { result } from "./result.js";

const w = createTimedWorld(Symbol(), step);
const body = result(w.install({ id: Symbol(), initial: 0 }));
const starts: number[] = [];
const load: Receiver<number, number> = {
  receive: (q) => q.reduce((a, b) => a + b, 0),
};
const [drive] = result(
  w.edit(
    (d) =>
      [
        d.receive([body], load, {
          initial: 0,
          evolve(n, kick, dt) {
            starts.push(dt.start.value);
            const next = n + 1 + (kick ?? 0);
            return {
              next,
              output: [next],
              needs: next < 3 ? [{ kind: "advance", cause: "driven" }] : [],
            };
          },
        }),
      ] as const,
  ),
);
const waits: number[] = [];
result(
  w.watch(
    [accepted(body)],
    (n) => n >= 100,
    (s) => {
      if (!s.result) waits.push(s.revision);
    },
  ),
);
if (w.needsCalculation) throw Error("untimed calculation requested");
function due(tick?: number, delay = 10) {
  const request = w.time.wake;
  if (
    request?.tick.value !== tick ||
    (request && request.delay.value !== delay)
  )
    throw Error("wrong physical request");
}
due(1);
result(w.calculate());
if (starts.length) throw Error("direct round advanced time");
due(1);
result(w.time.pause());
due();
result(w.time.resume(0.5));
due(1, 20);
result(w.time.elapse(ms(10)));
due(1, 10);
result(w.time.resume(1));
due(1, 5);
function deliver() {
  const request = w.time.wake;
  if (!request) throw Error("missing request");
  result(w.time.elapse(request.delay));
}
deliver();
due(2);
deliver();
due(3);
deliver();
due();
const sample = (time: number) => time * 2;
if (
  [4, 2, 4].map(sample).join() !== "8,4,8" ||
  starts.join() !== "0,1,2" ||
  waits.length !== 4 ||
  result(w.read(body)) !== 3
)
  throw Error("sampled past rest");
due();
result(w.time.advance(7));
result(w.edit((d) => d.submit(drive, "kick", 4)));
due(11);
deliver();
if (starts.join() !== "0,1,2,10" || result(w.read(body)) !== 8)
  throw Error("missed wake");
due();
const [stop, keep] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(() => ({ needs: [], occurrences: ["cancelled"] })),
        d.onInterval(() => ({ needs: [], occurrences: ["kept"] })),
      ] as const,
  ),
);
result(w.withdraw(stop));
due(12);
const done = w.time.advance(1);
if (done.occurrences.length !== 1 || done.occurrences[0]?.origin !== keep)
  throw Error("lost independent source");
due();
result(w.edit((d) => d.submit(drive, "last kick", 3)));
result(w.dispose());
due();
