// [LAW:one-source-of-truth] Where each WebKit session's statusline prints, as
// its latest request names it: the one record both the selection (which
// session the keyboard is in) and the window followers (whose rows to watch)
// read, so neither holds a copy the other could disagree with.

import { compareStructural, observable, runInAction } from "mobx";

import type { SessionId } from "./foundations/session-id.js";
import { siteKey, type HeldSite, type SiteHold } from "./print-sites.js";

export interface WindowDemand {
  readonly target: SiteHold;
}

// [LAW:single-enforcer] The host uses the same resolution for the servers
// to observe and the panels to place.
export type Resolved =
  | { readonly kind: "follow"; readonly site: HeldSite }
  | { readonly kind: "refuse"; readonly reason: string };

// A session whose demand changed: what it resolves to now, or null for one
// no longer demanded.
export type DemandChange = readonly [SessionId, Resolved | null];

export class WindowDemands {
  private readonly desired = observable.map<SessionId, Resolved>(
    {},
    { deep: false },
  );

  constructor(private readonly supported: boolean) {}

  private resolve(want: WindowDemand): Resolved {
    if (want.target.kind === "refused")
      return { kind: "refuse", reason: want.target.reason };
    if (!this.supported)
      return { kind: "refuse", reason: "The window surface requires macOS." };
    return { kind: "follow", site: want.target };
  }

  // A poll can restate every demand; only the sessions whose resolution moved
  // come back, the ones no longer demanded first.
  declare(desired: ReadonlyMap<SessionId, WindowDemand>): DemandChange[] {
    const changes: DemandChange[] = [];
    runInAction(() => {
      for (const session of [...this.desired.keys()])
        if (!desired.has(session)) {
          this.desired.delete(session);
          changes.push([session, null]);
        }
      for (const [session, want] of desired) {
        const next = this.resolve(want);
        if (compareStructural(this.desired.get(session), next)) continue;
        this.desired.set(session, next);
        changes.push([session, next]);
      }
    });
    return changes;
  }

  get(session: SessionId): Resolved | undefined {
    return this.desired.get(session);
  }

  sessions(): SessionId[] {
    return [...this.desired.keys()];
  }

  // [LAW:one-source-of-truth] The places the WebKit sessions print at, each
  // once: a pane, or a Claude process on its terminal. Two conversations in
  // one place (after /clear or resume) are one place the keyboard can be in,
  // and the answer last taken there says whose rows it shows.
  sites(): HeldSite[] {
    const sites = new Map<string, HeldSite>();
    for (const want of this.desired.values())
      if (want.kind === "follow")
        sites.set(
          want.site.kind === "pane"
            ? siteKey(want.site)
            : `${siteKey(want.site)}:${want.site.pid}`,
          want.site,
        );
    return [...sites.values()];
  }
}
