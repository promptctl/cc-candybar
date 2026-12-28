import { createTimedWorld, type Step } from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";
const w = createTimedWorld(Symbol(), step);
const at = (value: number, payload: string) => ({
  offset: { unit: "simulation ms", value } as Step,
  payload,
});
const point = at(8, "A8");
let end = 11;
const [a, b, c] = result(
  w.edit(
    (d) =>
      [
        d.onInterval(() => ({
          needs: [],
          occurrences: [at(1, "A1"), point, "A10"],
        })),
        d.onInterval(() => ({
          needs: [],
          occurrences: [
            Object.assign(() => undefined, at(2, "B2")),
            at(2, "B2b"),
          ],
        })),
        d.onInterval(() => ({
          needs: [],
          occurrences: [at(2, "C2"), at(end, "C10")],
        })),
      ] as const,
  ),
);
const abc = result(w.subscribe(a, b, c)),
  cba = result(w.subscribe(c, b, a));
const refused = w.time.advance(1);
if (
  refused.accepted ||
  refused.tick.value !== 0 ||
  abc.read().length ||
  cba.read().length
)
  throw Error("unrepresentable event accepted");
end = 10;
const done = w.time.advance(1);
result(done);
point.offset = { unit: "simulation ms", value: 0 };
const expected = "A1,B2,B2b,C2,A8,A10,C10";
if (
  done.tick.value !== 1 ||
  done.occurrences.map((e) => e.payload).join() !== expected ||
  done.occurrences.map((e) => e.offset.value).join() !== "1,2,2,2,8,10,10" ||
  abc
    .read()
    .map((e) => e.payload)
    .join() !== expected ||
  cba
    .read()
    .map((e) => e.payload)
    .join() !== "A1,C2,B2,B2b,A8,C10,A10"
)
  throw Error("physical instant lost");
