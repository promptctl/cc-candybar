// [LAW:one-source-of-truth] The statusline answer each Claude Code process
// last took: the conversation it was for, the tmux pane it prints in, how many
// rows it printed, and the first read of that pane's server made after it.
// Whose rows a pane shows is the conversation of its process's last take. A
// request is Claude Code asking; a take is its client receiving the bytes
// Claude Code prints, so the newest request never says whose rows are there.

import { observable, runInAction } from "mobx";

import { paneKey, type TmuxHint } from "../tmux-hint.js";
import { evictedPast, putNewest } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";
import type { ReadTicket } from "./pane-visibility.js";

// One answer a Claude Code process's statusline client took.
export interface Took {
  readonly pid: number;
  readonly session: SessionId;
  readonly pane: TmuxHint;
  readonly rows: number;
}

export interface Take {
  readonly session: SessionId;
  readonly pane: TmuxHint;
  readonly rows: number;
  // [LAW:no-ambient-temporal-coupling] The rows a read of the pane finds are
  // this take's only once a read made after it has been heard.
  readonly heard: ReadTicket;
}

export interface Owner {
  readonly pid: number;
  readonly take: Take;
}

// [LAW:carrying-cost] The host does not see every process exit, so it keeps
// the processes whose take changed most recently, as the instance registry
// keeps the instances heard most recently.
const MAX_PROCESSES = 256;

export class StatuslineTakes {
  private readonly takes = observable.map<number, Take>({}, { deep: false });

  constructor(
    // Asks the pane's server for a read soon, and answers the ticket a read
    // made after now reaches.
    private readonly readAfter: (socket: string, why: string) => ReadTicket,
  ) {}

  // The process whose take is the newest to print in `pane`, and that take:
  // whose rows the pane shows. A process that exited leaves its take behind,
  // and the next process in the pane takes it over by taking an answer there.
  owner(pane: TmuxHint): Owner | undefined {
    const key = paneKey(pane);
    let found: Owner | undefined;
    // Insertion order is the order takes changed, so the last match is newest.
    for (const [pid, take] of this.takes)
      if (paneKey(take.pane) === key) found = { pid, take };
    return found;
  }

  // [LAW:dataflow-not-control-flow] exception: the read is an effect, asked
  // once for each change in what a pane's rows are, by conversation, pane or
  // height. An unchanged take writes nothing, so a steady tick wakes no reader:
  // its rows are where the take already proved them.
  took({ pid, session, pane, rows }: Took): void {
    const was = this.takes.get(pid);
    if (
      was?.session === session &&
      was.rows === rows &&
      paneKey(was.pane) === paneKey(pane)
    )
      return;
    const heard = this.readAfter(
      pane.socket,
      `pid=${pid} sid=${JSON.stringify(session)} pane=${pane.pane} rows=${rows} was=${was?.rows ?? "-"}`,
    );
    runInAction(() => {
      putNewest(this.takes, pid, { session, pane, rows, heard });
      evictedPast(this.takes, MAX_PROCESSES);
    });
  }
}
