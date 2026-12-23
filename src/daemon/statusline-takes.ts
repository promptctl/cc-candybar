// [LAW:one-source-of-truth] The statusline answer last taken in each tmux pane:
// the Claude Code process whose client took it, the conversation it was for,
// how many rows it printed, and the first read of the pane's server made
// after it. Whose rows a pane shows is the conversation of its last take. A
// request is Claude Code asking; a take is its client receiving the bytes
// Claude Code prints, so the newest request never says whose rows are there.

import { compareStructural, observable, runInAction } from "mobx";

import { paneKey, type TmuxHint } from "../tmux-hint.js";
import { evictedPast } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";
import type { ReadTicket } from "./pane-visibility.js";

// Who printed a pane's rows, and how many.
export interface Printed {
  // The process whose client took the answer, or null for a client that
  // named none: the rows changed hands, to no process the host can name.
  readonly pid: number | null;
  readonly session: SessionId;
  readonly rows: number;
}

// One answer a Claude Code client took, and the pane it prints in.
export interface Took extends Printed {
  readonly pane: TmuxHint;
}

export interface Take {
  readonly printed: Printed;
  // [LAW:no-ambient-temporal-coupling] The rows a read of the pane finds are
  // this take's only once a read made after it has been heard.
  readonly heard: ReadTicket;
}

// [LAW:carrying-cost] The host does not see every pane close, so it keeps
// the panes printed in most recently.
const MAX_PANES = 256;

const described = ({ pid, session, rows }: Printed): string =>
  `pid=${pid ?? "-"} sid=${JSON.stringify(session)} rows=${rows}`;

export class StatuslineTakes {
  // [LAW:types-are-the-program] By the pane the rows print in, since whose
  // rows a pane shows is a fact about the pane.
  private readonly takes = observable.map<string, Take>({}, { deep: false });
  // The panes, printed in longest ago first. Plain, since printing the same
  // rows again changes no fact anyone reads.
  private readonly recency = new Set<string>();

  constructor(
    // Asks the pane's server for a read soon, and answers the ticket a read
    // made after now reaches.
    private readonly readAfter: (socket: string, why: string) => ReadTicket,
  ) {}

  // The last take printed in `pane`: whose rows the pane shows.
  taken(pane: TmuxHint): Take | undefined {
    return this.takes.get(paneKey(pane));
  }

  // [LAW:dataflow-not-control-flow] exception: the read is an effect, asked
  // once for each change in what a pane's rows are, by process, conversation
  // or height. An unchanged take writes nothing, so a steady tick wakes no
  // reader: its rows are where the take already proved them.
  took({ pane, ...printed }: Took): void {
    const key = paneKey(pane);
    this.recency.delete(key);
    this.recency.add(key);
    const was = this.takes.get(key);
    if (compareStructural(was?.printed, printed)) return;
    const heard = this.readAfter(
      pane.socket,
      `pane=${pane.pane} ${described(printed)} was=${was ? described(was.printed) : "-"}`,
    );
    runInAction(() => {
      this.takes.set(key, { printed, heard });
      for (const gone of evictedPast(this.recency, MAX_PANES))
        this.takes.delete(gone);
    });
  }
}
