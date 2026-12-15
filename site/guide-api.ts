// [LAW:one-way-deps] The browser view needs the drawn cells and controls, never
// the host's Node types or the virtual filesystem that supplies them.
import type { PanelFrame } from "../src/bar-window/panel-protocol";

export interface Cell {
  readonly link?: { url: string; description: string };
  readonly runs: PanelFrame["rows"][number]["runs"];
}
export interface Display {
  readonly lines: readonly (readonly Cell[])[];
  readonly refused: string | null;
  readonly source: string;
}
export type Meter = "context" | "fiveHour";
export interface Playback {
  readonly usage: Readonly<Record<Meter, number>>;
  readonly adjusting: boolean;
  readonly playing: boolean;
  readonly seconds: number;
  readonly speed: number;
  readonly prompt: string;
  readonly caption: string;
  readonly turn: number;
}
export interface Row {
  readonly palette: string;
  readonly names: readonly string[];
}
export type RowChange = { palette: string } | { names: string[] };
export interface Guide {
  row(source: string): Row | null;
  changeRow(source: string, change: RowChange): string;
  readonly landscape: string | null;
  readonly duration: number;
  readonly themes: readonly string[];
  readonly segments: readonly { name: string; description: string }[];
  readonly scenario: {
    subscribe(listener: (state: Playback) => void): () => void;
    play(): void;
    pause(): void;
    replay(): void;
    seekSeconds(seconds: number): void;
    adjust(field: Meter, used: number): void;
    setSpeed(speed: number): void;
  };
  installPlugin(definition: string, data: string): void;
  deployment(data: string): void;
  apply(source: string): readonly string[];
  render(size: { width: number; rows: number }): Promise<Display>;
  click(url: string, size: { width: number; rows: number }): Promise<Display>;
}
