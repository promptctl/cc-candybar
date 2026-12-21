import type { TmuxReads } from "../tmux-server-observer.js";
import { paneKey, type TmuxHint } from "../../tmux-hint";
import type { Timekeeper } from "../../time";
import { forKey, type CommandReferences } from "../../utils/references";
import {
  KeyedSource,
  NO_WATCH,
  type KeyedSourceStats,
} from "../../utils/keyed-source";
import {
  type RefreshLedger,
  REFRESH_TRIGGERS,
} from "../../utils/refresh-ledger";
import type { Lane } from "../../utils/reading";
import { valueOf } from "../../utils/logfmt";
import { ABSENT, failed, ok, type Outcome } from "../../utils/outcome";

// The period a referenced pane's session name is asked again on. A pane's session
// can be renamed, or the pane moved to another session; a failure may be a
// timeout on a loaded machine. This bounds how late the bar learns of any of
// them. A pane id reused by a new server on the same socket is not one: the
// lookup is made on the server the hint names, and fails there.
export const NAME_PERIOD_MS = 30_000;
const MAX_ENTRIES = 64;

// The session name of the pane a session's CLIENT reported (src/tmux-hint.ts):
// its server socket, server and pane id. The daemon is detached, so its own
// TMUX/TMUX_PANE answer for whichever shell spawned it and are never read here
// (brandon-tmux-tk7).
//
// [LAW:single-enforcer] One in-flight read per pane, sharing the server
// connection with visibility and other panes for the life of the reference.
export class TmuxService {
  private readonly names: KeyedSource<TmuxHint, string>;

  private readonly tmux: Pick<TmuxReads, "name" | "retain">;

  constructor(opts: {
    readonly tmux: Pick<TmuxReads, "name" | "retain">;
    // [LAW:effects-at-boundaries] Times each refresh and arms each pane's period.
    readonly clock: Pick<Timekeeper, "monotonic" | "after" | "detach">;
    readonly ledger: RefreshLedger;
  }) {
    this.tmux = opts.tmux;
    this.names = new KeyedSource<TmuxHint, string>({
      name: "tmux",
      scope: "pane",
      keyOf: paneKey,
      fields: (hint) =>
        `pane=${valueOf(hint.pane)} server=${hint.server} socket=${valueOf(hint.socket)}`,
      read: (hint) => askSessionName(opts.tmux, hint),
      every: () => ({ okMs: NAME_PERIOD_MS, failedMs: NAME_PERIOD_MS }),
      watch: NO_WATCH,
      maxEntries: MAX_ENTRIES,
      lines: REFRESH_TRIGGERS,
      ledger: opts.ledger,
      clock: opts.clock,
    });
  }

  // ok — the session name; absent — tmux answered with an empty name; failed
  // — the invocation itself failed, carried to the payload boundary as a
  // value ([LAW:no-silent-failure]) and logged once, by the refresh that
  // failed.
  //
  // [LAW:types-are-the-program] Takes the pane to ask about. "Not in tmux" is
  // the caller's fact (the hint is null), so there is no pane-less call to
  // answer.
  declare(references: CommandReferences, hint: TmuxHint): Lane<string> {
    const socket = "tmux-socket:" + hint.socket;
    const owner = forKey(references, socket);
    if (owner !== "cached")
      owner.take(socket, () => this.tmux.retain(hint.socket));
    return this.names.declare(references, hint);
  }

  getStats(): KeyedSourceStats {
    return this.names.stats();
  }

  close(): void {
    this.names.close();
  }
}

async function askSessionName(
  tmux: Pick<TmuxReads, "name">,
  hint: TmuxHint,
): Promise<Outcome<string>> {
  try {
    const name = (await tmux.name(hint)).trim();
    return name ? ok(name) : ABSENT;
  } catch (error) {
    return failed(String(error), "read");
  }
}
