// [LAW:verifiable-goals] What a render's event and the stats record is the
// answer its client is sent: a render too big to send is RENDER_FAILED to the
// client and a failure in the daemon's own record, never an ok render.

import { MAX_FRAME_BYTES } from "../../src/daemon/foundations/protocol";
import { requestEvent } from "../../src/daemon/foundations/request-event";
import { NOTHING_TO_SETTLE } from "../../src/daemon/statusline-answer";
import { renderRecord } from "../../src/daemon/reply";
import type { Drew } from "../../src/daemon/stated-troubles";
import type { SessionId } from "../../src/daemon/foundations/session-id";

const DREW: Drew = {
  session: "s" as SessionId,
  clean: true,
  stated: { faults: "[]", failedSources: [], checkoutError: null },
};

const rendered = (output: string) => ({
  outcome: { kind: "ok" } as const,
  resp: { ok: true, output } as const,
  settled: NOTHING_TO_SETTLE,
  drew: DREW,
});

test("a render that fits is recorded as it rendered, and sent whole", () => {
  const { reply, outcome, drew } = renderRecord(rendered("the bar"));
  expect({ outcome, drew, resp: reply.resp, unsent: reply.unsent }).toEqual({
    outcome: { kind: "ok" },
    drew: DREW,
    resp: { ok: true, output: "the bar" },
    unsent: null,
  });
});

// Its event still states what its frame met.
test("a render too big to send is recorded as the failure its client is sent", () => {
  const { reply, outcome, drew } = renderRecord(
    rendered("x".repeat(MAX_FRAME_BYTES + 1)),
  );
  expect(drew).toBe(DREW);
  expect(reply.resp).toMatchObject({
    ok: false,
    code: "RENDER_FAILED",
    error: expect.stringContaining("byte cap"),
  });
  expect(outcome).toMatchObject({
    kind: "threw",
    message: expect.stringContaining("byte cap"),
  });
  expect(requestEvent("render", [], outcome, 1).level).toBe("error");
});
