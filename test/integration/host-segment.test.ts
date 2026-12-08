// The host/SSH segment (candybar-segments-e7u).
//
// The contract under test is a provenance split, and every assertion here
// defends one half of it [LAW:one-source-of-truth]:
//
//   • hostname/username are MACHINE facts. Client and daemon are the same
//     machine by construction (UID-derived socket), so the daemon reads them
//     directly and they are always present.
//   • SSH-ness is a SESSION fact. One detached daemon serves a local session
//     and an SSH session simultaneously, so it can ONLY arrive as a client
//     hint — and a hint that never arrived must stay distinguishable from a
//     hint that said "local" [LAW:no-silent-failure].
//
// [LAW:behavior-not-structure] Everything below asserts observable behavior:
// what lands in the payload, and whether the bundled segment renders.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { textOf } from "../../src/render/frame";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import type { Frame } from "../../src/render/frame";

import {
  HostService,
  shortHostname,
  HOST_PERIOD_MS,
} from "../../src/daemon/cache/host-identity";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { References } from "../../src/utils/references";
import { type EffectiveGlobals } from "../../src/config/effective-globals";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import type { ClientHints } from "../../src/daemon/foundations/protocol";
import { ABSENT } from "../../src/utils/outcome";
import {
  RAW_DEFAULT_DSL_CONFIG,
  DEFAULT_DSL_CONFIG,
} from "../../src/config/default-dsl-config";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { registerDslConfig } from "../../src/dsl/render";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { SessionState } from "../../src/renderer/session-state";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import { instantOf } from "../../src/utils/instant";
import {
  absentOwners,
  fakeActivity,
  fakeContext,
  fakeGit,
  fakeMetrics,
  fakeTmux,
  fakeUsage,
  FIXTURE_HOST_READS,
  requestPayload,
  type FixtureOwners,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";

const EFFECTIVE_GLOBALS: EffectiveGlobals = globalsFor(DEFAULT_DSL_CONFIG);

const DEPS = {
  ...absentOwners(TEST_ENVIRONMENT),
  gitProvider: fakeGit(async () => ABSENT),
  usageStore: fakeUsage({
    usage: async () => ABSENT,
    today: () => ABSENT,
  }),
  contextProvider: fakeContext(async () => ABSENT),
  metricsProvider: fakeMetrics(async () => ABSENT),
  activityProvider: fakeActivity(async () => ABSENT),
  tmuxService: fakeTmux(async () => ABSENT),
  log: () => {},
} satisfies FixtureOwners;

const HOOK = {
  hook_event_name: "Status",
  session_id: "host-seg-test",
  transcript_path: "/tmp/host-seg-test.jsonl",
  cwd: "/tmp",
  model: { id: "m", display_name: "M" },
  workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
} as never;

const payloadWith = (hints: ClientHints) =>
  requestPayload(
    HOOK,
    instantOf(new Date()),
    DEPS,
    "/tmp",
    EFFECTIVE_GLOBALS,
    hints,
    NO_CONFIG_FILE,
  );

describe("shortHostname", () => {
  test("takes everything before the first dot — zsh's %m, not %M", () => {
    expect(shortHostname("web1.prod.example.com")).toBe("web1");
    expect(shortHostname("mymachine.local")).toBe("mymachine");
  });

  test("passes a already-short hostname through untouched", () => {
    expect(shortHostname("myserver")).toBe("myserver");
  });

  test("is total on degenerate input rather than throwing or yielding null", () => {
    expect(shortHostname("")).toBe("");
    expect(shortHostname(".leading")).toBe("");
  });
});

describe("the host's sources", () => {
  // [LAW:effects-at-boundaries] A process that only imports the daemon (a CLI
  // subcommand) builds the providers and renders nothing: it reads neither.
  test("nothing is read until a session declares it", async () => {
    const ledger = new RefreshLedger();
    const host = new HostService({
      clock: systemTimekeeper,
      ledger,
      reads: FIXTURE_HOST_READS,
    });
    const counts = () =>
      ledger.snapshot().map((r) => [r.name, r.refreshes.first]);
    expect(counts()).toEqual([
      ["host.name", 0],
      ["host.user", 0],
    ]);
    const references = new References();
    host.declareName(references);
    host.declareUser(references);
    await new Promise((r) => setImmediate(r));
    expect(counts()).toEqual([
      ["host.name", 1],
      ["host.user", 1],
    ]);
    expect(host.referencedCount()).toBe(2);
    references.close();
    host.close();
  });

  // The name follows the network, so a daemon that lives for days shows the
  // name it has now; a user lookup that failed is tried again.
  test("a held name and user are asked again on their period", async () => {
    jest.useFakeTimers();
    let hostname = "before.lan";
    const ledger = new RefreshLedger();
    const host = new HostService({
      clock: systemTimekeeper,
      ledger,
      reads: { hostname: () => hostname, username: () => "u" },
    });
    const references = new References();
    try {
      const name = host.declareName(references);
      host.declareUser(references);
      await jest.advanceTimersByTimeAsync(0);
      expect(name.current()).toEqual({ kind: "ok", value: "before" });

      hostname = "after.vpn";
      await jest.advanceTimersByTimeAsync(HOST_PERIOD_MS);
      expect(name.current()).toEqual({ kind: "ok", value: "after" });
      expect(ledger.snapshot().map((r) => [r.name, r.refreshes])).toEqual([
        ["host.name", { first: 1, period: 1, change: 0, supersede: 0 }],
        ["host.user", { first: 1, period: 1, change: 0, supersede: 0 }],
      ]);
    } finally {
      references.close();
      host.close();
      jest.useRealTimers();
    }
  });
});

describe("host identity in the render payload", () => {
  test("machine facts come from the daemon itself, no hint required", async () => {
    const payload = await payloadWith({});
    expect(payload.host.name).toBe("fixture-box");
    expect(payload.host.user).toBe("fixture-user");
  });

  test("a reported SSH session lands as ssh:true", async () => {
    expect((await payloadWith({ ssh: true })).host.ssh).toBe(true);
  });

  test("a reported local session lands as ssh:false — present, not absent", async () => {
    const { host } = await payloadWith({ ssh: false });
    expect(host.ssh).toBe(false);
    expect("ssh" in host).toBe(true);
  });

  // The heart of it: an unreported session must NOT be laundered into a
  // confident "local". It stays absent, which routes it through the DSL input
  // fallback chain — declared default AND a recorded last_error.
  test("an unreported session leaves ssh ABSENT, never false", async () => {
    const { host } = await payloadWith({});
    expect("ssh" in host).toBe(false);
    expect(host.ssh).toBeUndefined();
  });

  // The daemon's own SSH_* env belongs to whichever shell spawned it, which is
  // very often NOT the session being rendered. Consulting it as a "helpful"
  // fallback would mislabel every session that daemon serves.
  // The payload's deps carry the daemon's home and nothing of its environment
  // (RenderPayloadDeps), so a daemon spawned from an SSH shell has no SSH_* to
  // consult: the hint is the only source.
  test("only the hint decides whether the session is over SSH", async () => {
    expect((await payloadWith({})).host.ssh).toBeUndefined();
    expect((await payloadWith({ ssh: false })).host.ssh).toBe(false);
    expect((await payloadWith({ ssh: true })).host.ssh).toBe(true);
  });
});

describe("the bundled host segment", () => {
  // Through the real load pipeline, so the segment under test is the one a
  // user actually gets — parse + merge + validate, not a hand-built object.
  const CONFIG = parseAndValidate(
    "<default>",
    JSON.stringify(RAW_DEFAULT_DSL_CONFIG, null, 2),
  );

  function render(host: Record<string, unknown>): Frame {
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry(store, SAMPLE_REGION, "", new SessionState());
    try {
      const compiled = registerDslConfig(CONFIG, registry, withoutCheckout("/tmp"));
      return drawPayload(
        CONFIG,
        compiled,
        store,
        registry,
        { ...(HOOK as object), host } as never,
        instantOf(new Date()),
        {
          endcaps: "powerline" as const,
          colorCompatibility: "none" as const,
          wrap: true,
          padding: 1,
          width: Number.POSITIVE_INFINITY,
        },
      ).frame;
    } finally {
      registry.dispose();
    }
  }

  test("renders user@host when the session came in over SSH", () => {
    expect(
      textOf(render({ name: "bigbox", user: "brandon", ssh: true })),
    ).toContain("⇄ brandon@bigbox");
  });

  // [LAW:dataflow-not-control-flow] Presence IS the signal — no mode, no flag.
  test("is entirely absent on a local session", () => {
    expect(
      textOf(render({ name: "bigbox", user: "brandon", ssh: false })),
    ).not.toContain("bigbox");
  });

  test("is absent when the client never reported, matching pre-feature output", () => {
    expect(textOf(render({ name: "bigbox", user: "brandon" }))).not.toContain(
      "bigbox",
    );
  });

  // A failed hostname/username read must still say "you are remote" rather than
  // rendering a blank that reads as a rendering bug [LAW:no-silent-failure].
  test("still marks the session remote when the identity could not be read", () => {
    expect(textOf(render({ ssh: true }))).toContain("⇄ ?@?");
  });
});
