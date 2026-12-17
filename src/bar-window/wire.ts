import {
  windowMessageOf,
  type NativeCommand,
  type PanelGeometry,
} from "./panel-protocol.js";
import { readMessage } from "./presentation.js";
export type GeometryCommand = Exclude<NativeCommand, { kind: "frame" }>;

// [LAW:parse-dont-validate] The pipe between the host and a window follower:
// in each direction one encoder writes a line and one parser admits it.

// What the host tells a follower over its stdin.
export type HostCommand =
  // What the follower lays out from may have moved on its tmux server.
  | { readonly kind: "tmux"; readonly footer?: string }
  | { readonly kind: "reset" }
  | PanelGeometry;

// What a follower tells the host over its stdout: that it found Claude's
// pane, or the window's issue, "" for none.
export type FollowerStatus =
  | GeometryCommand
  | { readonly kind: "following" }
  | { readonly kind: "issue"; readonly reason: string };

export function encodeHostCommand(command: HostCommand): string {
  return JSON.stringify(command) + "\n";
}

export function readHostCommand(line: string): HostCommand {
  const message = readMessage(line);
  switch (message.kind) {
    case "tmux":
      return {
        kind: "tmux",
        footer: typeof message.footer === "string" ? message.footer : undefined,
      };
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
  if (message.kind !== "issue" || typeof message.reason !== "string")
    throw new Error("Invalid window follower status");
  return { kind: "issue", reason: message.reason };
}
