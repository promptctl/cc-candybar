// A built renderer holds what it built from its boot, never the boot: the
// boot carries every session's stored state as the host held it, and a copy
// kept beside the stores built from it is never read again.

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
import { storedOf } from "../helpers/stored-state";
import { survivorOf } from "../helpers/gc";
import { textOf } from "../../src/render/frame";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { SessionHistory } from "../../src/renderer-interface/history-storage";
import type {
  Renderer,
  RequestId,
} from "../../src/renderer-interface/interface";

const SESSION = "s1" as SessionId;

// Built in a frame of its own, so nothing on this test's stack holds the
// boot: what survives a collection is what the renderer holds.
function built(): {
  readonly renderer: Renderer;
  readonly boot: WeakRef<object>;
  readonly stored: WeakRef<object>;
  readonly history: WeakRef<SessionHistory>;
} {
  const history: SessionHistory = {
    past: [[{ kind: "session", key: "theme", before: null, after: "dusk" }]],
    future: [],
  };
  const boot = bootOf(
    storedOf({
      sessions: { [SESSION]: { "menus.example": "open" } },
      history: { [SESSION]: history },
    }),
  );
  return {
    renderer: rendererOf(boot),
    boot: new WeakRef(boot),
    stored: new WeakRef(boot.stored),
    history: new WeakRef(history),
  };
}

// The bar the renderer draws for `SESSION` from `text`.
async function barOf(renderer: Renderer, text: string): Promise<string> {
  const context = contextOf(SESSION);
  answered(
    await handIn(renderer, {
      kind: "start",
      viewers: {},
      sessions: [],
      configs: [],
    }),
  );
  answered(
    await handIn(renderer, {
      kind: "context",
      context,
      worldState: worldStateOf(SESSION),
    }),
  );
  answered(
    await handIn(renderer, {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(text),
    }),
  );
  const request = answered(
    await handIn(renderer, { kind: "request", id: 1 as RequestId, context }),
  );
  return textOf(presentOf(request.effects).frame);
}

test("a built renderer keeps none of its boot but the stores built from it", async () => {
  const { renderer, boot, stored, history } = built();
  expect(await survivorOf(boot)).toBeUndefined();
  expect(await survivorOf(stored)).toBeUndefined();
  // The control: the history the boot carried is the renderer's own now, so
  // the collection let go of the boot alone.
  expect(await survivorOf(history)).toBeDefined();
  // And the renderer, with its boot gone, still draws.
  expect(
    await barOf(
      renderer,
      '{ segments: { s: { template: "booted" } }, root: { h: ["s"] } }',
    ),
  ).toContain("booted");
});
