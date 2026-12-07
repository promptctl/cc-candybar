// A renderer holds a session's stored state from the input that hands it in
// until it lets go of the session, and never its boot: what it does not
// serve is the host's files' alone.

import {
  answered,
  bootOf,
  handIn,
  openedSession,
  presentOf,
  READ,
  rendererOf,
} from "../helpers/main-renderer";
import { handedOf } from "../helpers/stored-state";
import { survivorOf } from "../helpers/gc";
import { textOf } from "../../src/render/frame";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { renderCacheBudget } from "../../src/renderer/render-cache";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import type {
  Renderer,
  RequestId,
} from "../../src/renderer-interface/interface";

const SESSION = "s1" as SessionId;

// Built and handed its session in a frame of its own, so nothing on this
// test's stack holds the boot or what was handed: what survives a collection
// is what the renderer holds.
async function built() {
  const history: SessionHistory = {
    past: [[{ kind: "session", key: "theme", before: null, after: "dusk" }]],
    future: [],
  };
  const boot = bootOf();
  const renderer = rendererOf(boot);
  await renderer.answer({
    kind: "event",
    ...READ,
    event: { kind: "due" },
    released: [],
    handed: [
      handedOf(SESSION, {
        picks: { "menus.example": "open" },
        config: "{}",
        history,
      }),
    ],
  });
  return {
    renderer,
    boot: new WeakRef(boot),
    // What the renderer takes as its own: the history its store adopts.
    adopted: new WeakRef(history),
  };
}

// The bar the renderer draws for `SESSION` from `text`.
async function barOf(renderer: Renderer, text: string): Promise<string> {
  const { context } = await openedSession(renderer, text, {
    session: SESSION,
  });
  const request = answered(
    await handIn(renderer, { kind: "request", id: 1 as RequestId, context }),
  );
  return textOf(presentOf(request.effects).frame);
}

test("a renderer keeps none of its boot, and a session's stored state only until it lets go of the session", async () => {
  const { renderer, boot, adopted } = await built();
  expect(await survivorOf(boot)).toBeUndefined();
  // The control: what the renderer adopted outlives the same collection, so
  // the collection let go of the boot alone.
  expect(await survivorOf(adopted)).toBeDefined();
  // Let go of, the session's stored state is the host's files' alone.
  answered(await handIn(renderer, { kind: "retire", session: SESSION }));
  expect(await survivorOf(adopted)).toBeUndefined();
  // And the renderer, with its boot gone, still draws.
  expect(
    await barOf(
      renderer,
      '{ segments: { s: { template: "booted" } }, root: { h: ["s"] } }',
    ),
  ).toContain("booted");
});

test("the render cache's budget is the share of the memory limit the renderer was booted with", async () => {
  const limit = byteCountOf(512 * 1024 * 1024);
  const renderer = rendererOf({ ...bootOf(), memoryLimitBytes: limit });
  const output = answered(await handIn(renderer, { kind: "stats" }));
  expect(output.reply).toMatchObject({
    kind: "stats",
    stats: { renderCache: { budgetBytes: renderCacheBudget(limit) } },
  });
});
