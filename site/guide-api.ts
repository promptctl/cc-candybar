// [LAW:one-way-deps] The browser view needs the drawn cells and controls, never
// the host's Node types or the virtual filesystem that supplies them.
import type { PanelView } from "../src/bar-window/page-engine";
import type { PanelRow, PanelRun } from "../src/render/picture";
import type { Hover } from "../src/click/gesture";
import type { LiveSource, Observation, QwenModel } from "./activity";

type Catalog = typeof import("./catalog.json");
export type Plugin = keyof Catalog["plugins"];
export interface Examples {
  recipes: Catalog["recipes"];
  plugins: Record<Plugin, Files>;
}
export type Files = Record<string, string>;
export interface Cell {
  readonly link?: {
    url: string;
    gestures?: Readonly<Record<string, string>>;
    description: string;
    label: string;
    internal: boolean;
  };
  readonly runs: readonly PanelRun[];
}
export interface Reading {
  motion?: import("../src/bar-window/motion").WebMotion;
  key: string;
  name: string;
  id: string;
  preset: string;
  value: string;
  links: string[];
  explain(): {
    origin: string;
    purpose: string;
    inputs: string[];
    code: string;
    details: string;
    config: string;
    isolated: boolean;
    files: Partial<Record<Plugin, { data: string; source: string }>>;
  };
}
export interface Fragment {
  reading?: Reading;
  runs: Cell["runs"];
}
export interface Display {
  readonly pending: readonly string[];
  readonly lifetime: AbortSignal;
  // Only a renderer choice names a destination. A detached viewport,
  // hidden tab or replaced session also ends the current lifetime.
  readonly destination: AbortSignal | undefined;
  // An unfitted diagnostic or a wire-only frame has no local motion.
  readonly transitions: boolean | undefined;
  readonly switchAnimation?: import("../src/config/animation-settings").SwitchAnimation;
  current(): boolean;
  beginWrite?(): void;
  commit(): void;
  readonly rows: readonly PanelRow[];
  readonly window?: {
    readonly session: string;
    view(pointer: Hover): PanelView & InspectionFrame;
    link(target: string): NonNullable<Cell["link"]>;
  };
  readonly fragments: readonly (readonly Fragment[])[];
  ansi(): string;
  readonly lines: readonly (readonly Cell[])[];
  readonly source: string;
}
export type InspectionFrame = Pick<Display, "lines" | "fragments" | "ansi">;
export type Meter = "context" | "fiveHour";
export interface Playback {
  readonly usage: Readonly<Record<Meter, number>>;
  readonly adjusting: boolean;
  readonly playing: boolean;
  readonly seconds: number;
  readonly speed: number;
  readonly prompt: string;
  readonly caption: string;
}
export interface Row {
  readonly palette: string;
  readonly names: readonly string[];
}
export type RowChange =
  | { palette: string }
  | { remove: string }
  | { add: string; after: string }
  | { move: string; anchor: string; relation: "before" | "after" };
export interface Download {
  filename: string;
  type: string;
  bytes: ArrayBuffer;
}
export interface Guide {
  download(support?: readonly Plugin[]): Download;
  describe(source: string): { row: Row | null; plugins: Plugin[] };
  changeRow(source: string, change: RowChange): string;
  readonly landscape: string | null;
  readonly duration: number;
  readonly themes: readonly string[];
  readonly segments: readonly { name: string; description: string }[];
  readonly scenario: {
    subscribe(listener: (state: Playback | null) => void): () => void;
    play(): void;
    pause(): void;
    replay(): void;
    seekSeconds(seconds: number): void;
    adjust(field: Meter, used: number): void;
    setSpeed(speed: number): void;
  };
  installPlugin(name: Plugin, files: Files): void;
  setData(name: Plugin, data: string): void;
  apply(source: string, start?: number | LiveSource): readonly string[];
  setQwenModel(model: QwenModel): void;
  record(events: readonly Observation[]): void;
  render(size: { width: number; rows: number }): Promise<Display>;
  bindActions(actions: ReadonlyMap<string, () => void>): () => void;
  showing(visible: boolean): void;
  hover(pointer: Hover): void | Promise<void>;
  activate(url: string): Promise<string | null>;
}
