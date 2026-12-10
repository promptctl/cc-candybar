import type { TmuxHint } from "../tmux-hint.js";

export interface BarPaneHost {
  readonly bundle: string;
  readonly node: readonly string[];
  readonly socket: string;
}

export interface ManagedPane {
  readonly drawing: string;
  readonly instance: string;
}
// Every operation addresses one incarnation. Discovery returns only the
// exact invocation emitted for this daemon and source.
export interface BarPaneEdge {
  find(source: TmuxHint, host: BarPaneHost): Promise<ManagedPane | null>;
  open(
    source: TmuxHint,
    host: BarPaneHost,
    instance: string,
  ): Promise<ManagedPane>;
  retire(source: TmuxHint, host: BarPaneHost, pane: ManagedPane): Promise<void>;
}
