// [LAW:verifiable-goals] A renderer the daemon started without its link key
// has no tail to end a bar link with: a frame that draws one is presented
// saying why, so its request fails stating what the frame met. Driven through
// the main renderer as its host drives it.

import type {
  RendererBoot,
  RequestId,
} from "../../src/renderer-interface/interface";
import {
  answered,
  bootOf,
  contextOf,
  handIn,
  presentOf,
  rendererOf,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";

const NO_KEY = "link key /state/link.key holds 5 bytes, not 32";

const LINKED = `{
  segments: { go: { template: '{{ link "cc-candybar://copy/x" "go" }}' } },
  root: { h: ["go"] },
}`;

// The present a renderer started with `boot` answers its first request with.
async function presented(boot: RendererBoot) {
  const r = rendererOf(boot);
  const context = contextOf("s1");
  answered(
    await handIn(r, { kind: "start", viewers: {}, sessions: [], configs: [] }),
  );
  answered(
    await handIn(r, {
      kind: "context",
      context,
      worldState: worldStateOf(context.hookData.session_id),
    }),
  );
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(LINKED),
    }),
  );
  return presentOf(
    answered(
      await handIn(r, { kind: "request", id: 1 as RequestId, context }),
    ).effects,
  );
}

test("a renderer started without the link key presents a frame with a bar link saying why it cannot draw it", async () => {
  const present = await presented({
    ...bootOf(),
    links: { kind: "failed", reason: NO_KEY },
  });
  expect(present.answer).toEqual({
    kind: "failed",
    reason: expect.stringContaining(`no bar link can be drawn: ${NO_KEY}`),
  });
});

test("the same frame from a renderer started with the key is encoded", async () => {
  const present = await presented(bootOf());
  expect(present.answer).toMatchObject({ kind: "ok" });
});
