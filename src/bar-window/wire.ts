import {
  windowMessageOf,
  type NativeCommand,
  type PanelGeometry,
} from "./panel-protocol.js";
import { readMessage } from "./presentation.js";
import { splitRowsOf, type SplitRows } from "../utils/statusline-extent.js";
export type GeometryCommand = Exclude<NativeCommand, { kind: "frame" }>;

// [LAW:parse-dont-validate] The pipe between the host and a window follower:
// in each direction one encoder writes a line and one parser admits it.

// What the host tells a follower over its stdin.
export type HostCommand =
  // What the follower lays out from may have moved on its tmux server.
  { readonly kind: "tmux" } | { readonly kind: "reset" } | PanelGeometry;

// What a follower tells the host over its stdout: that it found Claude's
// pane, the window's issue ("" for none), or the rows Claude's pane and the
// window's strip divide between them (null while the window holds no strip).
export type FollowerStatus =
  | GeometryCommand
  | { readonly kind: "following" }
  | { readonly kind: "issue"; readonly reason: string }
  | { readonly kind: "split"; readonly rows: SplitRows | null };

export function encodeHostCommand(command: HostCommand): string {
  return JSON.stringify(command) + "\n";
}

export function readHostCommand(line: string): HostCommand {
  const message = readMessage(line);
  switch (message.kind) {
    case "tmux":
      return { kind: "tmux" };
    case "reset":
      return { kind: "reset" };
    case "contentHeight":
    case "panelState":
    case "panelAvailability":
      return windowMessageOf(
        message,
        ["contentHeight", "panelState", "panelAvailability"],
        "panel geometry",
      );
    default:
      throw new Error("Unknown host window command");
  }
}

export function encodeFollowerStatus(status: FollowerStatus): string {
  return JSON.stringify(status) + "\n";
}

export function readFollowerStatus(line: string): FollowerStatus {
  const message = readMessage(line);
  if (message.kind === "clients" || message.kind === "layout")
    return windowMessageOf(message, ["clients", "layout"], "window geometry");
  if (message.kind === "following") return { kind: "following" };
  if (message.kind === "split") {
    const { rows } = message;
    if (rows === null) return { kind: "split", rows };
    if (typeof rows === "number")
      return { kind: "split", rows: splitRowsOf(rows) };
    throw new Error("Invalid window follower split");
  }
  if (message.kind !== "issue" || typeof message.reason !== "string")
    throw new Error("Invalid window follower status");
  return { kind: "issue", reason: message.reason };
}
