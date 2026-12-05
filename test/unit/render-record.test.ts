// [LAW:verifiable-goals] What a render's event and the stats record is the
// answer its client is sent: a render too big to send is RENDER_FAILED to the
// client and a failure in the daemon's own record, never an ok render.

import { MAX_FRAME_BYTES } from "../../src/daemon/foundations/protocol";
import { requestEvent } from "../../src/daemon/foundations/request-event";
import { NOTHING_TO_SETTLE } from "../../src/daemon/statusline-answer";
import { renderRecord } from "../../src/daemon/reply";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import { NO_TROUBLE } from "../helpers/renderers";
import { responseOf } from "../helpers/reply-json";

const STATED = {
  session: "s" as SessionId,
  checkoutError: null,
  trouble: NO_TROUBLE,
};

const rendered = (output: string) => ({
  outcome: { kind: "ok" } as const,
  clean: true,
  stated: STATED,
  answer: JSON.stringify({ ok: true, output }),
  settled: NOTHING_TO_SETTLE,
});

test("a render that fits is recorded as it rendered, and sent whole", () => {
  const sent = rendered("the bar");
  const { reply, outcome, clean, stated } = renderRecord(sent);
  expect({ outcome, clean, stated, json: reply.json, unsent: reply.unsent }).toEqual({
    outcome: { kind: "ok" },
    clean: true,
    stated: STATED,
    json: sent.answer,
    unsent: null,
  });
});

// Its event still states what its frame met, and is never clean.
test("a render too big to send is recorded as the failure its client is sent", () => {
  const { reply, outcome, clean, stated } = renderRecord(
    rendered("x".repeat(MAX_FRAME_BYTES + 1)),
  );
  expect({ clean, stated }).toEqual({ clean: false, stated: STATED });
  expect(responseOf(reply)).toMatchObject({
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
