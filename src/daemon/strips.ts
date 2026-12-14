import { observable, runInAction } from "mobx";
import { splitBetween, tiledBelow } from "../bar-window/layout-facts.js";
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

// [LAW:single-enforcer] Each session's record of the bar panes it stands in,
// and the one reading of the split that bounds the session's bar. Two can
// stand while the session moves from one pane to another.
export class Strips {
  private readonly held = observable.map<SessionId, ReadonlyMap<string, Strip>>(
    {},
    { deep: false },
  );

  constructor(
    // Where a tmux server's last read tiled its panes, standing through a
    // loss.
    private readonly geometry: (socket: string) => ServerGeometry | null,
  ) {}

  stand(session: SessionId, strip: Strip): void {
    const strips = this.held.get(session);
    if (strips?.has(stripKey(strip))) return;
    runInAction(() =>
      this.held.set(
        session,
        new Map([...(strips ?? []), [stripKey(strip), strip]]),
      ),
    );
  }

  fall(session: SessionId, strip: Strip): void {
    const strips = this.held.get(session);
    if (!strips?.has(stripKey(strip))) return;
    const rest = new Map(strips);
    rest.delete(stripKey(strip));
    runInAction(() =>
      rest.size ? this.held.set(session, rest) : this.held.delete(session),
    );
  }

  // [LAW:dataflow-not-control-flow] The rows Claude's pane divides with the
  // session's strip that stands right below it in the server's last read,
  // or none while none does. Only one pane can stand right below a pane, so
  // two strips never both answer.
  split(session: SessionId): PaneSplit | undefined {
    for (const { source, pane } of this.held.get(session)?.values() ?? []) {
      const read = this.geometry(source.socket);
      const claude = read && paneIn(read, source);
      const strip = read && paneIn(read, { server: source.server, pane });
      if (claude && strip && tiledBelow(claude, strip))
        return splitBetween(claude, strip);
    }
    return undefined;
  }
}
