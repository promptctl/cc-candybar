import type { PanelFrame } from "./panel-protocol.js";

// This is the browser-visible API of the closed renderer asset. The page
// supplies clock and IO, and borrows rows derived from its owner's live heap.
export interface WindowEnginePorts {
  monotonic(): number;
  warn(message: string): void;
  send(line: string): void;
  ended(reason: string): void;
  changed(session: string): void;
}
export interface WindowEngine {
  receive(line: string): void;
  rows(session: string): PanelFrame["rows"];
}
export type WindowEngineFactory = (ports: WindowEnginePorts) => WindowEngine;
