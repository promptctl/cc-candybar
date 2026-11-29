import { WINDOW_PLACEMENTS, type WindowPlacement } from "../config/lanes.js";
import { readMessage } from "./presentation.js";

// [LAW:parse-dont-validate] What the host tells a follower over its stdin:
// one encoder writes it and one parser admits it.
export type HostCommand =
  // The host's observer of the follower's tmux server read it again.
  | { readonly kind: "tmux" }
  | { readonly kind: "placement"; readonly value: WindowPlacement };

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
