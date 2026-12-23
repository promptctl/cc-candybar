// [LAW:one-source-of-truth] The statusline answer last taken at each print
// site, a tmux pane or Claude's own terminal: the Claude Code process whose
// client took it, the conversation it was for, how many rows it printed, and
// the first read of the site made after it. Whose rows a site shows is the
// conversation of its last take. A request is Claude Code asking; a take is
// its client receiving the bytes Claude Code prints, so the newest request
// never says whose rows are there.

import { compareStructural } from "mobx";

import type { PrintSite } from "../render/printed-statusline.js";
import { ObservableLru } from "../utils/observable-lru.js";
import type { SessionId } from "./foundations/session-id.js";
import type { ReadTicket } from "./pane-visibility.js";
import { siteKey, siteLabel, type HeldSite } from "./print-sites.js";

// Who printed a site's rows, and how many.
export interface Printed {
  // The process whose client took the answer, or null for a client that
  // named none: the rows changed hands, to no process the host can name.
  readonly pid: number | null;
  readonly session: SessionId;
  readonly rows: number;
}

// One answer a Claude Code client took, and the site it prints at, as the
// request names it.
export interface PrintedAt extends Printed {
  readonly site: PrintSite;
}

// The same, at the site the host holds.
export interface Took extends Printed {
  readonly site: HeldSite;
}

// [LAW:types-are-the-program] A read of a site made after some moment: one of
// its tmux server's, or a screen read of its terminal that served an ask.
// Each carries what answers it, so no ticket can be checked against another
// site's reads.
export type SiteTicket =
  | {
      readonly kind: "pane";
      readonly socket: string;
      readonly ticket: ReadTicket;
    }
  | { readonly kind: "terminal"; readonly site: string; readonly seq: number };

export interface Take {
  readonly printed: Printed;
  // [LAW:no-ambient-temporal-coupling] The rows a read of the site finds are
  // this take's only once a read made after it has been heard.
  readonly heard: SiteTicket;
}

// [LAW:carrying-cost] The host does not see every site close, so it keeps
// the sites printed at most recently.
const MAX_SITES = 256;

const described = ({ pid, session, rows }: Printed): string =>
  `pid=${pid ?? "-"} sid=${JSON.stringify(session)} rows=${rows}`;

export class StatuslineTakes {
  // [LAW:types-are-the-program] By the site the rows print at, since whose
  // rows a site shows is a fact about the site.
  private readonly takes = new ObservableLru<string, Take>(MAX_SITES);

  constructor(
    // Asks the site's reader for a read soon, and answers the ticket a read
    // made after now reaches.
    private readonly readAfter: (site: HeldSite, why: string) => SiteTicket,
  ) {}

  // The last take printed at `site`: whose rows the site shows.
  taken(site: HeldSite): Take | undefined {
    return this.takes.get(siteKey(site));
  }

  // [LAW:dataflow-not-control-flow] exception: the read is an effect, asked
  // once for each change in what a site's rows are, by process, conversation
  // or height. An unchanged take writes nothing, so a steady tick wakes no
  // reader: its rows are where the take already proved them.
  took({ site, ...printed }: Took): void {
    const key = siteKey(site);
    const was = this.takes.get(key);
    if (compareStructural(was?.printed, printed)) return this.takes.touch(key);
    const heard = this.readAfter(
      site,
      `${siteLabel(site)} ${described(printed)} was=${was ? described(was.printed) : "-"}`,
    );
    this.takes.set(key, { printed, heard });
  }
}
