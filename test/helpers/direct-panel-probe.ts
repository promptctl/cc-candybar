// A rectangle in AppKit screen coordinates, origin at the bottom left.
export interface ProbeFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

// [LAW:types-are-the-program] A script always runs in the opener. A native
// transition names a session, a session is shown at a frame, and the list of
// children, the display and a screen point span the owner.
export type ProbeRequest = { id: string } & (
  | { operation: "opener"; marker: string; script: string }
  | { operation: "show"; marker: string; frame: ProbeFrame }
  | {
      operation: "hide" | "acceptsInput" | "blockPaint" | "failChild";
      marker: string;
    }
  | { operation: "children" | "window" }
  | { operation: "hit"; x: number; y: number }
);

// The one display as the person meets it: which window, which session holds
// it, where it is, the size of the document filling it, if one does, and
// whether it takes a click. A test window is never on screen.
export interface ProbeWindow {
  identity: string;
  holder: string | null;
  frame: ProbeFrame;
  document: { width: number; height: number } | null;
  visible: boolean;
  acceptsInput: boolean;
}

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
    show: (marker: string, frame: ProbeFrame) =>
      send({ id: id(), operation: "show", marker, frame }),
    hide: (marker: string) => send({ id: id(), operation: "hide", marker }),
    acceptsInput: (marker: string) =>
      send({ id: id(), operation: "acceptsInput", marker }),
    failChild: (marker: string) =>
      send({ id: id(), operation: "failChild", marker }),
    blockPaint: (marker: string) =>
      send({ id: id(), operation: "blockPaint", marker }),
    children: () => send({ id: id(), operation: "children" }),
    window: async () =>
      (await send({ id: id(), operation: "window" })) as ProbeWindow,
    // The session whose document a press at this screen point lands in, and
    // where in its viewport.
    hit: async (x: number, y: number) =>
      (await send({ id: id(), operation: "hit", x, y })) as {
        session: string;
        x: number;
        y: number;
      },
  };
}
