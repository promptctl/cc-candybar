import { ALL_GESTURES, HOVER, type Pointer } from "../click/gesture.js";
import type { PanelEvent, PanelFrame } from "./panel-protocol.js";
import type { WithParts } from "../render/part.js";

// [LAW:one-source-of-truth] The window can deliver every button chord and hover.
export const WINDOW_GESTURES: Pointer["gestures"] = [...ALL_GESTURES, HOVER];

// This is the browser-visible API of the closed renderer asset. The page
// supplies clock and IO, and borrows rows derived from its owner's live heap.
export interface WindowEnginePorts {
  monotonic(): number;
  warn(message: string): void;
  send(line: string): void;
  ended(reason: string): void;
  changed(session: string): void;
}
// [LAW:locality-or-seam] An in-process run carries the placement through
// paint without extending the native panel protocol.
type PanelRow = WithParts<PanelFrame["rows"][number]>;
export type PanelRun = PanelRow["runs"][number];
export interface PanelPaint {
  // A sampled paint can acknowledge acceptance just as a fitted view can.
  // A sample rejected by the painter never commits.
  commit?(): void;
  readonly rows: readonly PanelRow[];
  readonly nextChangeMs: number;
}
// [LAW:types-are-the-program] Whether a view paints on the canvas, decided
// where it is drawn: a still one is drawn through React alone.
export type PanelCanvas =
  | { readonly kind: "sampled"; sample(): PanelPaint | undefined }
  | { readonly kind: "still" };
export interface PanelView extends PanelPaint {
  readonly canvas: PanelCanvas;
  commit(reason?: "presentation" | "press"): void;
  target(press: Extract<PanelEvent, { kind: "press" }>): string | undefined;
}
export interface WindowEngine {
  receive(line: string): void;
  view(session: string, pointer: Pointer): PanelView;
}
export type WindowEngineFactory = (ports: WindowEnginePorts) => WindowEngine;
