// A built renderer holds what it built from its boot, never the boot: the
// boot carries every session's stored state as the host held it, and a copy
// kept beside the stores built from it is never read again.

import {
  answered,
  bootOf,
  handIn,
  openedSession,
  presentOf,
  rendererOf,
} from "../helpers/main-renderer";
import { storedOf } from "../helpers/stored-state";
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

// Built in a frame of its own, so nothing on this test's stack holds the
// boot: what survives a collection is what the renderer holds.
function built() {
  const history: SessionHistory = {
    past: [[{ kind: "session", key: "theme", before: null, after: "dusk" }]],
    future: [],
  };
  const boot = bootOf(
    storedOf({
      sessions: { [SESSION]: { "menus.example": "open" } },
      configs: { [SESSION]: "{}" },
      history: { [SESSION]: history },
    }),
  );
  return {
    renderer: rendererOf(boot),
    // Everything of the boot the renderer copies from, each a container its
    // stores read once and keep nothing of.
    copied: [boot, boot.stored, boot.stored.sessions, boot.stored.configs].map(
      (held) => new WeakRef(held),
    ),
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

test("a built renderer keeps none of its boot but the stores built from it", async () => {
  const { renderer, copied, adopted } = built();
  for (const ref of copied) expect(await survivorOf(ref)).toBeUndefined();
  // The control: what the renderer adopted outlives the same collection, so
  // the collection let go of the boot alone.
  expect(await survivorOf(adopted)).toBeDefined();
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
