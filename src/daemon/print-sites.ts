// [LAW:types-are-the-program] A print site the host can key and observe: a
// tmux pane, or the terminal device Claude Code's own process writes to. The
// request names a terminal site by Claude's pid; only the host can read which
// device that process writes to, so it holds the site with its device here.

import type { PrintSite } from "../render/printed-statusline.js";
import { paneKey, type TmuxHint } from "../tmux-hint.js";

export type HeldSite =
  | { readonly kind: "pane"; readonly pane: TmuxHint }
  | {
      readonly kind: "terminal";
      readonly pid: number;
      readonly tty: string;
    };

export type SiteHold =
  | HeldSite
  | { readonly kind: "refused"; readonly reason: string };

// The controlling terminal of a process, or null for one with none. Throws for
// a process that is gone. Absent where the host cannot read process terminals.
export type TerminalOf = (pid: number) => string | null;

// [LAW:one-source-of-truth] Whose rows a site shows is a fact about the site,
// so takes and window demand key by this. A terminal is keyed by its device,
// not by the process: a second Claude started where a first is suspended
// prints on the same rows.
export const siteKey = (site: HeldSite): string =>
  site.kind === "pane"
    ? paneKey(site.pane)
    : JSON.stringify(["terminal", site.tty]);

// How a log line names a site: the pane, or the device.
export const siteLabel = (site: HeldSite): string =>
  site.kind === "pane" ? `pane=${site.pane.pane}` : `tty=${site.tty}`;

// [LAW:parse-dont-validate] A request's site, with the device a terminal site
// prints on read from the kernel at the moment of asking. One read is the
// authority, so a reused pid can never carry another process's device.
export function holdSite(
  site: PrintSite,
  terminalOf: TerminalOf | undefined,
): SiteHold {
  if (site.kind !== "terminal") return site;
  if (terminalOf === undefined)
    return {
      kind: "refused",
      reason:
        "this host cannot read which terminal Claude Code writes to, so its statusline rows have no place without tmux",
    };
  let tty: string | null;
  try {
    tty = terminalOf(site.pid);
  } catch (e) {
    return {
      kind: "refused",
      reason: `Claude Code's process ${site.pid} could not be read: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  return tty === null
    ? {
        kind: "refused",
        reason: `Claude Code's process ${site.pid} has no terminal, so its statusline rows have no place on a screen`,
      }
    : { kind: "terminal", pid: site.pid, tty };
}
