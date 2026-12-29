// A conversation can be open in several Claude processes. Each reports its
// own terminal and receives input there, even while another reports last.
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { evictedPast, putNewest } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";
import { MAX_SITES } from "./print-sites.js";

interface Report {
  readonly order: number;
  readonly request: CheckedRenderRequest;
  // A first placement or move to another socket waits for poll delivery.
  released: CheckedRenderRequest | null;
}

export class ProcessRequests {
  private readonly reports = new Map<number, Report>();

  note(request: CheckedRenderRequest, order: number, pending: boolean): void {
    const { pid } = request.sighting;
    if (pid === undefined) return;
    const was = this.reports.get(pid);
    if (was && was.order > order) return;
    putNewest(this.reports, pid, {
      request,
      order,
      released: pending ? (was?.released ?? null) : request,
    });
    evictedPast(this.reports, MAX_SITES);
  }

  release(session: SessionId): void {
    for (const report of this.reports.values())
      if (report.request.sighting.sessionId === session)
        report.released = report.request;
  }

  latest(session: SessionId, pid: number): CheckedRenderRequest | null {
    const req = this.reports.get(pid)?.request;
    return req?.sighting.sessionId === session ? req : null;
  }

  placements(session: SessionId): CheckedRenderRequest[] {
    const result: CheckedRenderRequest[] = [];
    for (const { released } of this.reports.values())
      if (released?.sighting.sessionId === session) result.push(released);
    return result;
  }

  hasLiveProcess(session: SessionId, alive: (pid: number) => boolean): boolean {
    for (const [pid, { request }] of this.reports)
      if (request.sighting.sessionId === session && alive(pid)) return true;
    return false;
  }

  forget(ended: (req: CheckedRenderRequest, pid: number) => boolean): void {
    for (const [pid, { request }] of this.reports)
      if (ended(request, pid)) this.reports.delete(pid);
  }
}
