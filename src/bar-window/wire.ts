import { WINDOW_PLACEMENTS, type WindowPlacement } from "../config/lanes.js";
import { readMessage } from "./presentation.js";

// [LAW:parse-dont-validate] The pipe between the host and a window follower:
// in each direction one encoder writes a line and one parser admits it.

// What the host tells a follower over its stdin.
export type HostCommand =
  // What the follower lays out from may have moved on its tmux server.
  | { readonly kind: "tmux" }
  | { readonly kind: "placement"; readonly value: WindowPlacement };

// What a follower tells the host over its stdout: that it found Claude's
// pane, or the window's issue, "" for none.
export type FollowerStatus =
  | { readonly kind: "following" }
  | { readonly kind: "issue"; readonly reason: string };

export function encodeHostCommand(command: HostCommand): string {
  return JSON.stringify(command) + "\n";
}

export function readPlacement(value: unknown): WindowPlacement {
  const placement = WINDOW_PLACEMENTS.find((known) => known === value);
  if (placement === undefined)
    throw new Error(`Invalid window placement: ${String(value)}`);
  return placement;
}

export function readHostCommand(line: string): HostCommand {
  const message = readMessage(line);
  switch (message.kind) {
    case "tmux":
      return { kind: "tmux" };
    case "placement":
      return { kind: "placement", value: readPlacement(message.value) };
    default:
      throw new Error("Unknown host window command");
  }
}

export function encodeFollowerStatus(status: FollowerStatus): string {
  return JSON.stringify(status) + "\n";
}

export function readFollowerStatus(line: string): FollowerStatus {
  const message = readMessage(line);
  if (message.kind === "following") return { kind: "following" };
  if (message.kind !== "issue" || typeof message.reason !== "string")
    throw new Error("Invalid window follower status");
  return { kind: "issue", reason: message.reason };
}
