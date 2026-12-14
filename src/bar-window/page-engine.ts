import { ALL_GESTURES, HOVER, type Pointer } from "../click/gesture.js";
import type { PanelEvent, PanelFrame } from "./panel-protocol.js";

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
export interface PanelPaint {
  // A sampled paint can acknowledge acceptance just as a fitted view can.
  // A sample rejected by the painter never commits.
  commit?(): void;
  readonly rows: PanelFrame["rows"];
  readonly nextChangeMs: number;
}
// [LAW:types-are-the-program] Whether a view's frames can be painted on the
// canvas, decided where the view is drawn: a sampled view gives each next
// frame, and a still one is drawn through React alone.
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
