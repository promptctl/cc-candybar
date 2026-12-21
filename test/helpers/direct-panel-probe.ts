// [LAW:types-are-the-program] A script always runs in the opener. A native
// transition names a session, and the list of children spans the owner.
export type ProbeRequest = { id: string } & (
  | { operation: "opener"; marker: string; script: string }
  | {
      operation: "show" | "hide" | "acceptsInput" | "blockPaint" | "failChild";
      marker: string;
    }
  | { operation: "children" }
);

export type ProbeReply =
  | { id: string; kind: "value"; value: unknown }
  | { id: string; kind: "missing" }
  | { id: string; kind: "error"; error: string };

export function parseProbeReply(json: string): ProbeReply {
  // [LAW:parse-dont-validate] Decode the complete reply at the file boundary.
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("The WebKit probe returned a non-object response");
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id)
    throw new Error("The WebKit probe response has no request ID");
  const id = record.id;
  if (typeof record.error === "string")
    return { id, kind: "error", error: record.error };
  if (record.missing === true) return { id, kind: "missing" };
  if (Object.hasOwn(record, "value"))
    return { id, kind: "value", value: record.value };
  throw new Error("The WebKit probe response has no result");
}

export function panelProbes(
  exchange: (request: ProbeRequest) => Promise<ProbeReply>,
) {
  let sequence = 0;
  const id = () => String(++sequence);
  // [LAW:no-ambient-temporal-coupling] A missing target ends the command.
  // Retrying a failure could destroy a replacement attached in the meantime.
  async function send(request: ProbeRequest): Promise<unknown> {
    const reply = await exchange(request);
    if (reply.id !== request.id)
      throw new Error("Mismatched WebKit probe reply");
    if (reply.kind === "error") throw new Error(reply.error);
    if (reply.kind === "missing")
      throw new Error(
        `No WebKit target for ${request.operation} ${"marker" in request ? request.marker : ""}`,
      );
    return reply.value;
  }
  return {
    owner: (marker: string, script: string) =>
      send({ id: id(), operation: "opener", marker, script }),
    show: (marker: string) => send({ id: id(), operation: "show", marker }),
    hide: (marker: string) => send({ id: id(), operation: "hide", marker }),
    acceptsInput: (marker: string) =>
      send({ id: id(), operation: "acceptsInput", marker }),
    failChild: (marker: string) =>
      send({ id: id(), operation: "failChild", marker }),
    blockPaint: (marker: string) =>
      send({ id: id(), operation: "blockPaint", marker }),
    children: () => send({ id: id(), operation: "children" }),
  };
}
