import {
  REPLY_BUDGET_MS,
  sendDaemonRequest as send,
  type DaemonTarget,
} from "../../scripts/lib/daemon/wire";
import { untilTestEnds } from "./test-end";

// A protocol deadline travels with the exchange. Its test or hook can end first.
export function sendDaemonRequest(
  target: DaemonTarget,
  request: Record<string, unknown>,
  replyBudgetMs = REPLY_BUDGET_MS,
) {
  return untilTestEnds(
    (end) => send(target, request, replyBudgetMs, end),
    () =>
      `the daemon's ${String(request.kind)} reply${request.sessionId ? ` for ${request.sessionId}` : ""}`,
  );
}
