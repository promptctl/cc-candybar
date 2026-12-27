// [LAW:one-source-of-truth] The statusline answer last taken at each print
// site, a tmux pane or Claude's own terminal: the Claude Code process whose
// client took it, the conversation it was for, how many rows it printed, and
// the first read of the site made after it. Whose rows a site shows is the
// conversation of its last take. A request is Claude Code asking; a take is
// its client receiving the bytes Claude Code prints, so the newest request
// never says whose rows are there.

import { compareStructural } from "mobx";

import { ObservableLru } from "../utils/observable-lru.js";
import type { SessionId } from "./foundations/session-id.js";
import { MAX_SITES, siteKey, siteLabel, type HeldSite } from "./print-sites.js";

// Who printed a site's rows, and how many.
export interface Printed {
  // The process whose client took the answer, or null for a client that
  // named none: the rows changed hands, to no process the host can name.
  readonly pid: number | null;
  readonly session: SessionId;
  readonly rows: number;
}

// One answer a Claude Code client took, and the site the host holds it
// prints at.
export interface Took extends Printed {
  readonly site: HeldSite;
}

// [LAW:types-are-the-program] Whether a read of a site made after some moment
// has been heard. Each site's reader closes its ticket over its own reads, so
// no ticket can be checked against another site's. It reads observable state,
// so a view that asks wakes when the read lands.
export type Heard = () => boolean;

export interface Take {
  readonly printed: Printed;
  // [LAW:no-ambient-temporal-coupling] The rows a read of the site finds are
  // this take's only once a read made after it has been heard.
  readonly heard: Heard;
  // A height refresh can keep displaying this owner's last measured rows.
  readonly previousRows?: number;
}

const described = ({ pid, session, rows }: Printed): string =>
  `pid=${pid ?? "-"} sid=${JSON.stringify(session)} rows=${rows}`;

export class StatuslineTakes {
  // [LAW:types-are-the-program] By the site the rows print at, since whose
  // rows a site shows is a fact about the site.
  private readonly takes = new ObservableLru<string, Take>(MAX_SITES);

  constructor(
    // Asks the site's reader for a read soon, and answers whether a read
    // made after now has been heard.
    private readonly readAfter: (site: HeldSite, why: string) => Heard,
  ) {}

  // The last take printed at `site`: whose rows the site shows.
  taken(site: HeldSite): Take | undefined {
    return this.takes.get(siteKey(site));
  }

  // [LAW:dataflow-not-control-flow] exception: the read is an effect, asked
  // once for each change in what a site's rows are, by process, conversation
  // or height. An unchanged take writes nothing, so a steady tick wakes no
  // reader: its rows are where the take already proved them. Answers whether
  // the take changed whose rows the site shows: the conversation they are.
  took({ site, ...printed }: Took): boolean {
    const key = siteKey(site);
    const was = this.takes.get(key);
    if (compareStructural(was?.printed, printed)) {
      this.takes.touch(key);
      return false;
    }
    // Snapshot just the height. Several prints can arrive during one read.
    const previousRows =
      was &&
      was.printed.session === printed.session &&
      was.printed.pid === printed.pid &&
      printed.rows > 0
        ? was.heard()
          ? was.printed.rows
          : was.previousRows
        : undefined;
    const heard = this.readAfter(
      site,
      `${siteLabel(site)} ${described(printed)} was=${was ? described(was.printed) : "-"}`,
    );
    this.takes.set(key, { printed, heard, previousRows });
    return was?.printed.session !== printed.session;
  }
}
