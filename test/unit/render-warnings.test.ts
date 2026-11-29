import {
  combinedWarnings,
  describeWarning,
  frameWarnings,
  warningsMoved,
} from "../../src/renderer/render-warnings";
import {
  faultsNote,
  KEPT_FAULTS,
  readFaults,
  type Fault,
} from "../../src/renderer-interface/noted-faults";

const warning = (message: string) =>
  describeWarning({
    kind: "refresh",
    variable: message,
    error: message,
    message,
  });

const of = (...messages: string[]) => frameWarnings(messages.map(warning), []);

test("first clean and already clean report different fault baselines", () => {
  const first = of();
  expect(warningsMoved(first, undefined)).toBe(false);
  expect(faultsNote(first.faults, undefined)).toBe("[]");
  expect(warningsMoved(of(), first)).toBe(false);
  expect(faultsNote(of().faults, first.faults)).toBe(KEPT_FAULTS);
  expect(warningsMoved(of("added"), first)).toBe(true);
  expect(warningsMoved(of(), of("cleared"))).toBe(true);
});

test("equal warnings compare by their facts and preserve occurrences", () => {
  const same = describeWarning({
    message: "both",
    error: "both",
    variable: "both",
    kind: "refresh",
  });
  const prior = of("both", "local", "both");
  expect(
    warningsMoved(frameWarnings([same, warning("local"), same], []), prior),
  ).toBe(false);
  expect(warningsMoved(of("both", "local"), prior)).toBe(true);
  expect(
    combinedWarnings([
      prior,
      frameWarnings([same, warning("elsewhere"), same], []),
    ]),
  ).toEqual([
    warning("both"),
    warning("local"),
    warning("both"),
    warning("elsewhere"),
  ]);
});

test("the fault comparison reports complete faults when their contents change", () => {
  const fault: Fault = {
    level: "warning",
    kind: "segment",
    subject: "said",
    message: "explanation",
  };
  const prepared = frameWarnings([], [fault]);
  expect(readFaults(faultsNote(prepared.faults, of().faults))).toEqual([fault]);
  expect(
    faultsNote(frameWarnings([], [{ ...fault }]).faults, prepared.faults),
  ).toBe(KEPT_FAULTS);
  expect(readFaults(faultsNote(of().faults, prepared.faults))).toEqual([]);
});
