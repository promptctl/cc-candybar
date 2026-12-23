import type { Message } from "./presentation.js";

export interface Client {
  readonly tty: string;
  readonly pid: number;
}
export const clientKey = ({ pid, tty }: Client): string => `${pid}:${tty}`;

export type Availability = Client & {
  readonly kind: "availability";
} & (
    | { readonly state: "locating" }
    | { readonly state: "remeasuring" }
    | { readonly state: "hidden"; readonly reason: string }
    | { readonly state: "unavailable"; readonly reason: string }
    // [LAW:types-are-the-program] A visible terminal whose cell grid was
    // measured, which the wire also calls visible, beside one whose grid
    // could not be.
    | {
        readonly state: "measured";
        readonly columns: number;
        readonly rows: number;
      }
    | { readonly state: "visible"; readonly reason: string }
  );

// [LAW:parse-dont-validate] A client the window helper names: a process
// that owns a terminal device.
function readClient(value: unknown): Client | null {
  if (typeof value !== "object" || value === null) return null;
  const { tty, pid } = value as Message;
  return typeof tty === "string" &&
    tty.startsWith("/dev/") &&
    typeof pid === "number" &&
    Number.isSafeInteger(pid) &&
    pid > 1
    ? { pid, tty }
    : null;
}

// [LAW:types-are-the-program] Where the keyboard is, among the clients the
// host asked about: in the tab of the named clients, or in none of them, for
// the reason the helper gives. Not reading it yet is a reason like any other.
export type KeyboardAt =
  | { readonly kind: "at"; readonly clients: readonly Client[] }
  | { readonly kind: "none"; readonly why: string };

// [LAW:parse-dont-validate] The wire spells the union flat, as its other
// records do: clients and no reason, or a reason and no clients. Any other
// pairing is a broken report, never a guessed answer.
export function readKeyboardAt(event: Message): KeyboardAt {
  const { clients, why } = event;
  if (Array.isArray(clients) && typeof why === "string") {
    const read = clients.map(readClient);
    if (read.every((client): client is Client => client !== null)) {
      if (read.length > 0 && why === "") return { kind: "at", clients: read };
      if (read.length === 0 && why !== "") return { kind: "none", why };
    }
  }
  throw new Error(`Invalid keyboard report: ${JSON.stringify(event)}`);
}

export function readAvailability(event: Message): Availability {
  const { state, reason, columns, rows } = event;
  const named = readClient(event);
  if (named) {
    const client = { kind: "availability" as const, ...named };
    if (state === "locating" || state === "remeasuring")
      return { ...client, state };
    if (
      state === "visible" &&
      typeof columns === "number" &&
      Number.isSafeInteger(columns) &&
      columns > 0 &&
      typeof rows === "number" &&
      Number.isSafeInteger(rows) &&
      rows > 0
    )
      return { ...client, state: "measured", columns, rows };
    if (typeof reason === "string" && reason.length > 0) {
      if (state === "visible" && columns === undefined && rows === undefined)
        return { ...client, state, reason };
      if (state === "hidden" || state === "unavailable")
        return { ...client, state, reason };
    }
  }
  throw new Error("Invalid native terminal availability");
}
