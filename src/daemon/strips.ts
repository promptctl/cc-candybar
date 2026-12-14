import { observable, runInAction } from "mobx";
import { splitBetween, tiledBelow } from "../tmux-layout.js";
import type { PaneSplit } from "../render/statusline-geometry.js";
import { paneIn, paneKey, type TmuxHint } from "../tmux-hint.js";
import type { SessionId } from "./foundations/session-id.js";
import type { ServerGeometry } from "./pane-visibility.js";

// A tmux bar pane, split off Claude's pane to draw the bar in.
export interface Strip {
  // Claude's pane, which the strip was split off.
  readonly source: Pick<TmuxHint, "socket" | "server" | "pane">;
  readonly pane: string;
}

const stripKey = ({ source, pane }: Strip): string =>
  paneKey({ ...source, pane });

// [LAW:single-enforcer] The strip each session stands in, written only where
// a bar pane is assigned its session, and the one reading of the split that
// bounds the session's bar. A session that moves stands in its new pane's
// strip before its old pane's falls, so the strip it was assigned last is
// the one it stands in.
export class Strips {
  private readonly held = observable.map<SessionId, Strip>({}, { deep: false });

  constructor(
    // Where a tmux server's last read tiled its panes, standing through a
    // loss.
    private readonly geometry: (socket: string) => ServerGeometry | null,
  ) {}

  stand(session: SessionId, strip: Strip): void {
    runInAction(() => this.held.set(session, strip));
  }

  // A strip falls from its session only while it is still the one the
  // session stands in.
  fall(session: SessionId, strip: Strip): void {
    const held = this.held.get(session);
    if (held && stripKey(held) === stripKey(strip))
      runInAction(() => this.held.delete(session));
  }

  // [LAW:dataflow-not-control-flow] The rows Claude's pane divides with the
  // session's strip while it stands right below it in the server's last
  // read; none while it stands elsewhere or no strip stands.
  split(session: SessionId): PaneSplit | undefined {
    const strip = this.held.get(session);
    const read = strip && this.geometry(strip.source.socket);
    if (!strip || !read) return undefined;
    const claude = paneIn(read, strip.source);
    const own = paneIn(read, { server: strip.source.server, pane: strip.pane });
    return claude && own && tiledBelow(claude, own)
      ? splitBetween(claude, own)
      : undefined;
  }
}
