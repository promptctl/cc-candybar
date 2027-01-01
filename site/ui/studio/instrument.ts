import type { Frame, Recipe, Tracks } from "./tracks";
export type { Control, Frame, Panel, Ramp, Range, Recipe } from "./tracks";
export type Meter = { label: string; unit: string; digits: number };
export type Phase = "down" | "move" | "up" | "cancel";
export interface Scene {
  draw(ctx: CanvasRenderingContext2D, frame: Frame): readonly number[];
  pointer?(phase: Phase, x: number, y: number, frame: Frame): Record<string, number> | void;
}
export interface Instrument extends Tracks {
  file: string;
  category: string;
  accent: string;
  intro: string;
  tip: string;
  action: string;
  recipes: readonly Recipe[];
  meters: readonly Meter[];
  create(): Scene; // 1000 x 640, transparent, y down
}
