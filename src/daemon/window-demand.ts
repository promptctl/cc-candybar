// [LAW:one-source-of-truth] A shared conversation can have a print site
// for each Claude process. Only the focused one needs a follower.
import { compareStructural, observable, runInAction } from "mobx";
import type { SessionId } from "./foundations/session-id.js";
import {
  keyboardSiteKey,
  type HeldSite,
  type SiteHold,
} from "./print-sites.js";

export type WindowDemand = ReadonlyArray<{
  readonly pid: number | null;
  readonly target: SiteHold;
}>;

export class WindowDemands {
  private readonly desired = observable.map<SessionId, WindowDemand>(
    {},
    { deep: false },
  );

  constructor(private readonly supported: boolean) {}

  // Restating the same sites in another poll order changes nothing.
  declare(desired: ReadonlyMap<SessionId, WindowDemand>): SessionId[] {
    const removed: SessionId[] = [];
    runInAction(() => {
      for (const session of [...this.desired.keys()])
        if (!desired.has(session)) {
          this.desired.delete(session);
          removed.push(session);
        }
      for (const [session, sites] of desired) {
        const next = [...sites].sort((a, b) => (a.pid ?? 0) - (b.pid ?? 0));
        if (!compareStructural(this.desired.get(session), next))
          this.desired.set(session, next);
      }
    });
    return removed;
  }

  siteFor(session: SessionId, pid: number): HeldSite | undefined {
    if (!this.supported) return;
    const site = this.desired.get(session)?.find((w) => w.pid === pid)?.target;
    return site?.kind === "refused" ? undefined : site;
  }

  issue(session: SessionId): string {
    const sites = this.desired.get(session);
    if (!sites) return "";
    for (const { target } of sites)
      if (target.kind === "refused") return target.reason;
    return this.supported ? "" : "The window surface requires macOS.";
  }

  sessions(): SessionId[] {
    return [...this.desired.keys()];
  }

  // Two conversations in one pane are one keyboard site. Two processes
  // writing to one terminal are separate clients macOS can identify.
  sites(): HeldSite[] {
    if (!this.supported) return [];
    const sites = new Map<string, HeldSite>();
    for (const wants of this.desired.values())
      for (const { target } of wants)
        if (target.kind !== "refused")
          sites.set(keyboardSiteKey(target), target);
    return [...sites.values()];
  }
}
