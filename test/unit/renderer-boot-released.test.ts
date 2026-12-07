// A built renderer holds what it built from its boot, never the boot: the
// boot carries every session's stored state as the host held it, and a copy
// kept beside the stores built from it is never read again.

import v8 from "node:v8";
import vm from "node:vm";
import { setImmediate as nextTask } from "node:timers/promises";
import { bootOf, rendererOf } from "../helpers/main-renderer";
import { parseSessionPicks } from "../../src/renderer-interface/stored-state";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { Renderer } from "../../src/renderer-interface/interface";

v8.setFlagsFromString("--expose_gc");
const gc = vm.runInNewContext("gc") as () => void;

// Built in a frame of its own, so nothing on this test's stack holds the boot.
function built(): { renderer: Renderer; boot: WeakRef<object> } {
  const picks = parseSessionPicks({ "menus.example": "open" });
  if (picks.kind === "failed") throw new Error(picks.reason);
  const boot = bootOf({
    sessions: { ["s1" as SessionId]: picks.value },
    configs: {},
    history: {},
  });
  return { renderer: rendererOf(boot), boot: new WeakRef(boot) };
}

test("a built renderer keeps no reference to the boot it was built from", async () => {
  const { renderer, boot } = built();
  // A WeakRef's target is held to the end of the job that made it.
  await nextTask();
  gc();
  expect(boot.deref()).toBeUndefined();
  // The renderer itself is still alive: what was let go is only the boot.
  expect(renderer).toBeDefined();
});
