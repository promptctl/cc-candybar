import { placementSeedOf } from "../../src/config/layout-ops";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  SessionConfigs,
  ephemeralSessionConfigs,
} from "../../src/daemon/session-configs";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import type { RequestId } from "../../src/renderer-interface/interface";
import { hostLineOf } from "../../src/renderer-interface/wire";
import { linksOf } from "../../scripts/lib/drive-bar";
import { NOT_HEARD } from "../helpers/held-storage";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  bootOf,
  handIn,
  openedSession,
  presentOf,
  rendererOf,
} from "../helpers/main-renderer";

const source = JSON.stringify({
  globals: { harmonyCount: 3, variation: "fan" },
  themeDefaults: { nord: { shade: "muted", variation: "harmony-split" } },
  presets: {
    concert: {
      globals: { padding: 2, harmonyRun: 5, variation: "fan" },
      fixedPlacements: { "candybar.menu": { shade: "muted" } },
    },
  },
  actions: {
    mixed: {
      settings: [
        { key: "padding", value: "4" },
        { key: "harmonyCount", value: "6" },
      ],
    },
    ordinary: { settings: [{ key: "padding", value: "3" }] },
  },
  segments: {
    cell: {
      template: '{{ action "mixed" "MIX" }} {{ action "ordinary" "PAD" }}',
    },
  },
  root: "cell",
});

// [LAW:behavior-not-structure] Drive signed clicks, the debug reply and the
// host's durable commit over the same explicit fixture instant at every turn.
test.each([undefined, 2, 3])(
  "settings transactions and debug match the advertised schema (%s)",
  async (schema) => {
    const harmony = schema !== undefined;
    const boot = hostLineOf(
      JSON.stringify({
        kind: "boot",
        boot: {
          ...bootOf(),
          settingsReels: true,
          settingsTransactions: true,
          ...(harmony && { settingsSchema: schema }),
        },
      }),
    );
    if (boot.kind !== "boot") throw Error("missing boot");
    const renderer = rendererOf(boot.boot);
    const { context } = await openedSession(renderer, source);
    const session = context.sighting.sessionId;
    const frame = presentOf(
      answered(
        await handIn(renderer, {
          kind: "request",
          id: 1 as RequestId,
          context,
        }),
      ).effects,
    );
    const links = linksOf(
      publishingFrames(TEST_SIGNER)(frame.frame, {
        session,
        renderer: DEFAULT_RENDERER_NAME,
      }),
    );
    const click = (label: string) => {
      const url = links.find((link) => link.text === label)?.url;
      if (!url) throw Error("missing link " + label);
      const parsed = parseClick(url, TEST_SIGNER);
      if (parsed.kind !== "link") throw Error(parsed.problem);
      return handIn(renderer, {
        kind: "click",
        click: parsed.click,
        placementSeed: placementSeedOf("compatibility"),
        context: heardContextOf(context),
      });
    };
    const { reply } = answered(
      await handIn(renderer, { kind: "debug", what: "config" }),
    );
    if (
      reply?.kind !== "debug" ||
      reply.snapshot.what !== "config" ||
      !reply.snapshot.config
    )
      throw Error("missing debug config");
    const config = reply.snapshot.config;
    expect(config.globals.harmonyCount).toBe(harmony ? 3 : undefined);
    expect(config.globals.variation).toBe(harmony ? "fan" : undefined);
    // A host before schema 3 decodes a config whose edit-mode fragment is
    // required; from 3 the config carries none.
    expect(Object.hasOwn(config, "editGlobals")).toBe((schema ?? 1) < 3);
    if (Object.hasOwn(config, "editGlobals"))
      expect((config as { editGlobals?: unknown }).editGlobals).toEqual({});
    expect(config.presets.concert?.fixedPlacements).toEqual(
      harmony ? { "candybar.menu": { shade: "muted" } } : undefined,
    );
    expect(config.presets.concert?.globals).toEqual(
      harmony
        ? { padding: 2, harmonyRun: 5, variation: "fan" }
        : { padding: 2 },
    );
    expect(config.themeDefaults.nord?.shade).toBe("muted");
    expect(config.themeDefaults.nord?.variation).toBe(
      harmony ? "harmony-split" : undefined,
    );
    const mixed = await click("MIX");
    if (!harmony) {
      expect(mixed).toMatchObject({
        kind: "threw",
        failure: {
          message: expect.stringMatching(/update the host.*harmonyCount/),
        },
      });
      expect(mixed.effects.some((e) => e.kind === "settings-commit")).toBe(
        false,
      );
    }
    const turn = answered(harmony ? mixed : await click("PAD"));
    const commit = turn.effects.find((e) => e.kind === "settings-commit");
    if (!commit) throw Error("missing settings commit");
    const storage = ephemeralSessionConfigs();
    const host = new SessionConfigs(
      storage,
      NOT_HEARD.watchers,
      () => {},
      NOT_HEARD.log,
      NOT_HEARD.told,
    );
    host.prepare(session, commit.picks)();
    expect(storage.read(session)).toContain(
      harmony ? "padding: 4" : "padding: 3",
    );
    if (harmony) expect(storage.read(session)).toContain("harmonyCount: 6");
  },
);
