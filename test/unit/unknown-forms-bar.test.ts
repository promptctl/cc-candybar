// [LAW:verifiable-goals] What a peer of another build asked or sent that
// this build has no form for is said on the bar: a kind of source the daemon
// has no read for, on its session's bar for as long as the world state
// carries it, and a field the daemon started the renderer with that its
// build lacks, on every bar it draws. Driven through the main renderer as
// its host drives it, over in-memory storage.

import { placementSeedOf } from "../../src/config/layout-ops";
import { clickOf } from "../../src/click/read";
import { admitClick } from "../../src/click/wire";
import { textOf } from "../../src/render/frame";
import type {
  Renderer,
  RequestId,
} from "../../src/renderer-interface/interface";
import { UNKNOWN_FIELDS } from "../../src/renderer-interface/unknown";
import type { WorldState } from "../../src/facts/world-state";
import { pageOf } from "../helpers/diagnostics-viewer";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  bootOf,
  contextOf,
  handIn,
  indicatorLinkOf,
  presentOf,
  rendererOf,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";

const CONFIG = `{
  segments: { said: { template: "said" } },
  root: { h: ["said"] },
}`;

// A renderer drawing one session from `worldState`, and its requests.
async function drawing(
  r: Renderer,
  worldState: (clean: WorldState) => WorldState = (clean) => clean,
) {
  const context = contextOf("s1");
  const session = context.hookData.session_id;
  answered(
    await handIn(r, { kind: "start", viewers: {}, sessions: [], configs: [] }),
  );
  answered(
    await handIn(r, {
      kind: "context",
      context,
      worldState: worldState(worldStateOf(session)),
    }),
  );
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(CONFIG),
    }),
  );
  let id = 0;
  const request = async () =>
    presentOf(
      answered(
        await handIn(r, { kind: "request", id: ++id as RequestId, context }),
      ).effects,
    ).frame;
  // What the indicator's viewer says, opened from the bar.
  const viewed = async () => {
    const indicator = indicatorLinkOf(await request());
    const { verb, value } = clickOf(indicator!.url);
    answered(
      await handIn(r, {
        kind: "click",
        placementSeed: placementSeedOf("test-click"),
        click: admitClick(verb, value, TEST_SIGNER).click,
        context: {
          session,
          durable: { origin: context.requested },
          live: context,
        },
      }),
    );
    return pageOf(await request());
  };
  return { session, request, viewed };
}

test("a kind of source the daemon has no read for is a ⚠ on its session's bar, until its world state no longer carries it", async () => {
  const r = rendererOf();
  const { session, request, viewed } = await drawing(r, (clean) => ({
    ...clean,
    unknownReads: ["weather"],
  }));
  expect(indicatorLinkOf(await request())?.text).toBe("⚠ 1");
  expect((await viewed()).text).toBe(
    `⚠ the daemon has no read for "weather" sources, so none is read; run a daemon of this renderer's build`,
  );

  answered(
    await handIn(r, {
      kind: "world-state",
      worldState: { ...worldStateOf(session), seq: 2 },
    }),
  );
  const after = await request();
  expect(indicatorLinkOf(after)).toBeUndefined();
  expect(textOf(after)).not.toContain("weather");
});

test("a field the daemon started the renderer with that its build lacks is a ⚠ on the bar it draws, and the renderer draws", async () => {
  const r = rendererOf({ ...bootOf(), [UNKNOWN_FIELDS]: ["digest"] });
  const { request, viewed } = await drawing(r);
  const frame = await request();
  expect(textOf(frame)).toContain("said");
  expect(indicatorLinkOf(frame)?.text).toBe("⚠ 1");
  expect((await viewed()).text).toBe(
    `⚠ the daemon started this renderer with "digest", which its build has no field for; run a renderer of the daemon's build`,
  );
});
