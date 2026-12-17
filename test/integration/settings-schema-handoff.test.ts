import { placementSeedOf } from "../../src/config/layout-ops";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  SessionConfigs,
  ephemeralSessionConfigs,
} from "../../src/daemon/session-configs";
import { CURRENT_SETTINGS_SCHEMA } from "../../src/renderer-interface/settings-schema";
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
  globals: { harmonyCount: 3, variation: "harmony-split", startupAnimation: "typeIn" },
  variables: { author: {kind:"state",key:"switchAnimation",default:"Deploy"} },
  themeDefaults: { nord: { shade: "muted", variation: "harmony-split" } },
  presets: {
    concert: {
      globals: { padding: 2, harmonyRun: 5, variation: "harmony-split", switchAnimation:"shatter" },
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
    motion: { settings: [
      {key: "padding", value: "4"},
      {key: "candybar.switchAnimation", value: "off"}
    ]},
    ordinary: { settings: [{ key: "padding", value: "3" }] },
  },
  segments: {
    cell: {
      template: '{{ action "mixed" "MIX" }} {{ action "ordinary" "PAD" }} {{ action "motion" .author }}',
    },
  },
  root: "cell",
});

// [LAW:behavior-not-structure] Drive signed clicks, the debug reply and the
// host's durable commit over the same explicit fixture instant at every turn.
test.each([undefined, 3, CURRENT_SETTINGS_SCHEMA])(
  "settings transactions and debug match the advertised schema %s",
  async (schema) => {
    const current = schema !== undefined;
    const motion = schema === CURRENT_SETTINGS_SCHEMA;
    const boot = hostLineOf(
      JSON.stringify({
        kind: "boot",
        boot: {
          ...bootOf(),
          settingsReels: true,
          settingsTransactions: true,
          ...(current && { settingsSchema: schema }),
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
    expect(config.globals.startupAnimation).toBe(motion ? "typeIn" : undefined);
    expect(config.globals.harmonyCount).toBe(current ? 3 : undefined);
    expect(config.globals.variation).toBe(
      current ? "harmony-split" : undefined,
    );
    expect(config.presets.concert?.fixedPlacements).toEqual(
      current ? { "candybar.menu": { shade: "muted" } } : undefined,
    );
    expect(config.presets.concert?.globals).toEqual(
      current
        ? { padding: 2, harmonyRun: 5, variation: "harmony-split", ...(motion && {switchAnimation:"shatter"}) }
        : { padding: 2 },
    );
    expect(config.themeDefaults.nord?.shade).toBe("muted");
    expect(config.themeDefaults.nord?.variation).toBe(
      current ? "harmony-split" : undefined,
    );
    const picked = await click("Deploy");
    if (!motion) {
      expect(picked).toMatchObject({kind:"threw",failure:{message: expect.stringMatching(/update the host.*switchAnimation/)}});
      expect(picked.effects.some(e=>e.kind==="settings-commit")).toBe(false);
    }
    const mixed = motion ? picked : await click("MIX");
    if (!current) {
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
    const turn = answered(current ? mixed : await click("PAD"));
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
      current ? "padding: 4" : "padding: 3",
    );
    if (current && !motion) expect(storage.read(session)).toContain("harmonyCount: 6");
    if (motion) expect(storage.read(session)).toContain('switchAnimation: "off"');
  },
);
