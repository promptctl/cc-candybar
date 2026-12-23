import { oneOf, read } from "../utils/wire-shape.js";
import type { Message } from "./presentation.js";
import { KEYBOARD_FOCUS } from "./window-schema.js";

export type KeyboardFocus = (typeof KEYBOARD_FOCUS)[number];
const keyboardFocus = oneOf(KEYBOARD_FOCUS);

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
        readonly keyboard: KeyboardFocus;
      }
    | { readonly state: "visible"; readonly reason: string }
  );

export function readAvailability(event: Message): Availability {
  const { tty, pid, state, reason, columns, rows, keyboard } = event;
  if (
    typeof tty === "string" &&
    tty.startsWith("/dev/") &&
    typeof pid === "number" &&
    Number.isSafeInteger(pid) &&
    pid > 1
  ) {
    const client = { kind: "availability" as const, pid, tty };
    if (state === "locating" || state === "remeasuring")
      return { ...client, state };
    const focus = read(keyboardFocus, keyboard);
    if (
      state === "visible" &&
      typeof columns === "number" &&
      Number.isSafeInteger(columns) &&
      columns > 0 &&
      typeof rows === "number" &&
      Number.isSafeInteger(rows) &&
      rows > 0 &&
      focus.kind === "read"
    )
      return {
        ...client,
        state: "measured",
        columns,
        rows,
        keyboard: focus.value,
      };
    if (typeof reason === "string" && reason.length > 0) {
      if (state === "visible" && columns === undefined && rows === undefined)
        return { ...client, state, reason };
      if (state === "hidden" || state === "unavailable")
        return { ...client, state, reason };
    }
  }
  throw new Error("Invalid native terminal availability");
}
