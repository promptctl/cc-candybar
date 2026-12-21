// [LAW:locality-or-seam] The extensible turn record carries the renderer's
// confirmation without changing the closed shape of old frames or receipts.
// A renderer that makes no promise always gets the next request.
import type { TurnRecord } from "./interface.js";
import type { Field } from "../utils/logfmt.js";

const UNTIL = "pollUntil";
export const pollUntil = (until: number): Field => [UNTIL, String(until)];
export const confirmedUntil = (record: TurnRecord): number | undefined => {
  const field = record.find(([key]) => key === UNTIL);
  return field && Number(field[1]);
};

export const POLLS_RETIRED: Field = ["polls", "retired"];
export const pollsRetired = (record: TurnRecord): boolean =>
  record.some(
    ([key, value]) => key === POLLS_RETIRED[0] && value === POLLS_RETIRED[1],
  );

// These fields are consumed at the host. Their presence alone doesn't
// warrant a diagnostic line for an otherwise quiet turn.
export const isPollFact = ([key]: Field): boolean =>
  key === UNTIL || key === POLLS_RETIRED[0];
