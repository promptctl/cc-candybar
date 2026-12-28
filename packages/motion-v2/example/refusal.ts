import { accepted, current, createWorld } from "@promptctl/candymotion";
import { result } from "./result.js";

for (const fault of [
  "prepared",
  "predicate",
  "operation",
  "comparison",
  "selection",
  "reading",
]) {
  const w = createWorld(Symbol());
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const input = scalar(3),
    end = scalar(0);
  const error = Error(fault);
  let reject = false,
    held = 1,
    discarded = 0;
  const mid = result(
    w.admit<number>(() => ({
      read: () => held,
      retire() {},
      prepare(next) {
        return {
          read() {
            if (reject && (fault === "prepared" || fault === "reading"))
              throw error;
            return next;
          },
          publish() {
            held = next;
          },
          discard() {
            discarded++;
          },
        };
      },
    })),
  );
  const limit = result(
    w.connect(
      [
        {
          role: "value",
          accepts: (n: number) => {
            if (reject && fault === "predicate") throw error;
            return n > 0;
          },
        },
      ],
      { value: mid },
    ),
  );
  const [consumer] = result(
    w.edit((d) => {
      d.derive(
        mid,
        (n: number) => n * 2,
        [0],
        [accepted(input)],
        (n) => n,
      );
      const source =
        fault === "reading" || fault === "comparison" || fault === "selection"
          ? accepted(
              mid,
              (value: number) => {
                if (reject && value === 6 && fault === "selection") throw error;
                return value;
              },
              (a, b) => {
                if (reject && fault === "comparison") throw error;
                return a === b;
              },
            )
          : current(mid);
      return [
        d.derive(
          end,
          (n: number) => {
            if (reject && fault === "operation") throw error;
            return n + 1;
          },
          [0],
          [source],
          (n) => n,
        ),
      ] as const;
    }),
  );
  reject = true;
  const before = w.revision;
  const failed = w.calculate();
  const expected =
    fault === "predicate"
      ? limit
      : fault === "prepared" || fault === "reading"
        ? mid
        : consumer;
  if (
    failed.accepted ||
    failed.cause !== "provider refused" ||
    failed.target !== expected ||
    failed.error !== error ||
    w.revision !== before ||
    !w.needsCalculation ||
    held !== 1 ||
    result(w.read(end)) !== 0 ||
    discarded !== 1
  )
    throw Error("lost refusal " + fault);
  reject = false;
  result(w.calculate());
  if (w.needsCalculation) result(w.calculate());
  if (
    result(w.read(end)) !== 7 ||
    result(w.read(mid)) !== 6 ||
    w.needsCalculation
  )
    throw Error("failed retry");
}
