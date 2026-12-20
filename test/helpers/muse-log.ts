// [LAW:one-source-of-truth] One line of a Muse session log, as Muse writes
// it: an envelope whose `payload_type` names the record and whose `payload`
// carries it. Every tier that writes a Muse log builds its lines here.
export const museRecord = (
  payload_type: string,
  payload: unknown,
  envelope: Readonly<Record<string, unknown>> = {},
): string => JSON.stringify({ ...envelope, payload_type, payload });
