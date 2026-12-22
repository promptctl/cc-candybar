import type { Packet } from "./activity";

export const connectorRoutes = { "1": "/activity", terminal: "/terminal" } as const;
export type ConnectorMode = keyof typeof connectorRoutes;

export type TerminalRequest =
  | { type: "resize"; cols: number; rows: number }
  | { type: "input"; text: string };

export type TerminalPacket =
  | Packet
  | { type: "output"; text: string }
  | { type: "ready" }
  | { type: "exit"; code: number; signal?: number }
  | { type: "terminal-error"; message: string };

function dimension(value: unknown): value is number {
  // The OS terminal size is stored in unsigned shorts.
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;
}

// [LAW:parse-dont-validate] Interpret browser input once at the socket so
// the PTY sees only terminal data or dimensions it can represent.
export function terminalRequest(raw: string): TerminalRequest {
  const value = JSON.parse(raw);
  if (value?.type === "input" && typeof value.text === "string") {
    return { type: "input", text: value.text };
  }
  if (value?.type === "resize" && dimension(value.cols) && dimension(value.rows)) {
    return { type: "resize", cols: value.cols, rows: value.rows };
  }
  throw new Error("Invalid Claude terminal message.");
}
