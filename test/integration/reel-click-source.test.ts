import { linksOf } from "../../scripts/lib/drive-bar";
import { MOVING_FPS } from "../../src/config/lanes";
import { placementSeedOf } from "../../src/config/layout-ops";
import {
  DEAL_TRANSITION_KEY,
  SETTINGS_TRANSITION_KEY,
} from "../../src/config/reserved-names";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { textOf, type WireFrame } from "../../src/render/frame";
import type {
  EffectId,
  Event,
  Renderer,
  RendererOutput,
  RequestId,
} from "../../src/renderer-interface/interface";
import {
  readDealTransition,
  readTransition,
} from "../helpers/transition-records";
import { rendererPeer } from "../../src/renderer-interface/line-peer";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import { hostLineOf, rendererLineOf } from "../../src/renderer-interface/wire";
import type { Instant, Tick } from "../../src/utils/instant";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  bootOf,
  handIn,
  openedSession,
  presentOf,
  READ,
  rendererOf,
  snapshotOf,
} from "../helpers/main-renderer";
import { handedOf } from "../helpers/stored-state";

const declarations = {
  variables: { by: { kind: "input", path: "drawing.by" } },
  globals: {
    renderer: "tmux",
    nativeTransitions: true,
    tmuxSpeed: "1x",
    palette: '{{ if eq .by "request" }}nord{{ else }}dracula{{ end }}',
    style: '{{ "none" }}',
    effect: '{{ "none" }}',
  },
  actions: {
    dealTheme: { deal: { globals: ["theme"] }, animate: "reel" },
    setTheme: {
      settings: [{ key: "theme", value: "dracula" }],
      animate: "reel",
    },
    plain: { set: "shade", to: "middle" },
    cycle: { set: "theme", cycle: ["nord", "dracula"], animate: "reel" },
    switchBar: { set: "renderer", to: "native" },
    together: { do: ["setTheme", "plain", "switchBar"], animate: "reel" },
  },
  segments: {
    mark: {
      template:
        'theme={{ .theme.effective }} {{ action "dealTheme" "DEAL" }} {{ action "setTheme" "SET" }} {{ action "cycle" "RING" }} {{ action "together" "COMPOUND" }} {{ action "plain" "PLAIN" }}',
    },
  },
  root: { h: ["mark"] },
};

function wireAnswer(output: RendererOutput) {
  const line = rendererLineOf(
    JSON.stringify({ kind: "output", n: 1, output: { ...output, turnMs: 0 } }),
  );
  if (line.kind !== "output" || line.output.kind !== "answered")
    throw Error("missing renderer answer");
  return line.output;
}

test.each([
  ["DEAL", true, false],
  ["SET", true, false],
  ["RING", true, false],
  ["COMPOUND", true, false],
  ["COMPOUND", false, false],
  ["SET", false, false],
  ["SET", false, true],
] as const)(
  "the signed request %s starts at nord when its accepted renderer allows reels (pane enabled: %s, released: %s)",
  async (label, tmuxTransitions, released) => {
    const config = JSON.stringify({
      ...declarations,
      globals: { ...declarations.globals, tmuxTransitions },
    });
    const boot = {
      ...bootOf(),
      settingsTransactions: true,
      settingsReels: true,
      hostClock: "host-a",
    } as const;
    const warm = rendererOf(boot);
    const { context } = await openedSession(warm, config);
    const session = context.sighting.sessionId;
    const source = { renderer: DEFAULT_RENDERER_NAME, session };
    const publish = (frame: WireFrame) =>
      publishingFrames(TEST_SIGNER)(frame, source);
    const receipt = (of: EffectId): Event => ({
      kind: "effect-done",
      of,
      session,
      outcome: { kind: "ok" },
    });
    const request = presentOf(
      wireAnswer(
        await handIn(warm, { kind: "request", id: 1 as RequestId, context }),
      ).effects,
    );
    const first = publish(request.frame);
    expect(textOf(first)).toContain("theme=nord");
    const url = linksOf(first).find((l) => l.text === label)!.url;
    expect(url.match(/from\.theme=/g)).toHaveLength(1);
    const plain = linksOf(first).find((l) => l.text === "PLAIN")!;
    expect(plain.url).not.toContain("from.");
    answered(await handIn(warm, receipt(request.id)));
    const watching = answered(
      await handIn(warm, {
        kind: "viewers",
        viewers: {
          [session]: {
            lanes: { pane: { subscribers: 1, drawing: true } },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
      }),
    );
    const due = wireAnswer(
      await warm.answer({
        kind: "event",
        at: READ.at,
        tick: watching.wake!,
        event: { kind: "due" },
        handed: [],
        released: [],
      }),
    );
    const feed = due.frames[0]?.frame;
    if (feed?.kind !== "drawn") throw Error("missing newer feed");
    const second = publish(feed.bar);
    expect(textOf(second)).toContain("theme=dracula");
    expect(linksOf(second).find((l) => l.text === label)?.url).not.toBe(url);
    answered(await handIn(warm, receipt(feed.receipt)));

    // [LAW:no-ambient-temporal-coupling] A later statusline receipt is
    // passive under the pane. After it leaves, a new poll owns motion.
    if (released)
      answered(await handIn(warm, { kind: "viewers", viewers: {} }));
    const poll = presentOf(
      answered(
        await handIn(warm, { kind: "request", id: 2 as RequestId, context }),
      ).effects,
    );
    answered(await handIn(warm, receipt(poll.id)));

    const parsed = parseClick(url, TEST_SIGNER);
    if (parsed.kind !== "link") throw Error(parsed.problem);
    expect(parsed.source).toEqual(source);
    expect(parsed.click).toMatchObject({ animate: "reel" });
    expect(parsed.click).toMatchObject({
      ruleSeeds: { theme: "nord", style: "none", effect: "none" },
    });
    expect(
      parseClick(
        url.replace("from.theme=nord", "from.theme=dracula"),
        TEST_SIGNER,
      ).kind,
    ).toBe("refused");

    // This receipt selects dracula from nord in the current theme domain.
    // Both renderer turns happen later, with no time in the signed link.
    const received = 12.002 as Tick;
    const turn = async (r: Renderer, event: Event, cold = false) => {
      const input = {
        kind: "event",
        at: (READ.at + 13) as Instant,
        tick: 13 as Tick,
        event,
        handed: cold ? [handedOf(session)] : [],
        released: [],
      };
      const line = hostLineOf(JSON.stringify({ kind: "input", n: 1, input }));
      if (line.kind !== "input") throw Error("expected click input");
      return answered(await r.answer(line.input));
    };
    for (const renderer of [warm, rendererOf(boot)]) {
      const clicked = await turn(
        renderer,
        {
          kind: "click",
          click: parsed.click,
          placementSeed: placementSeedOf("source"),
          context: heardContextOf(context),
          received,
          coldConfig: snapshotOf(config),
        },
        renderer !== warm,
      );
      const pane = renderer === warm && !released;
      expect(Object.fromEntries(clicked.record)).toMatchObject({
        reel: "requested",
        reelRenderer: pane ? "tmux" : "native",
        reelCadence: renderer === warm ? "accepted" : "cold",
        reelFps: String(pane ? MOVING_FPS : 1),
        reelMinHold: String(1 / (pane ? MOVING_FPS : 1)),
        reelTransitionsAtReceipt: String(!pane || tmuxTransitions),
      });
      const commits = clicked.effects.filter(
        (e) => e.kind === "settings-commit",
      );
      expect(commits).toHaveLength(1);
      const [commit] = commits;
      if (!commit)
        throw Error("missing settings transaction: " + JSON.stringify(clicked));
      expect(commit.picks).toContainEqual({
        key: "theme",
        before: null,
        after: "dracula",
      });
      if (label === "COMPOUND")
        expect(commit.picks).toContainEqual({
          key: "renderer",
          before: null,
          after: "native",
        });
      const ack = await turn(renderer, receipt(commit.id));
      const picks = ack.stored.find((w) => w.store === "session-state");
      const record =
        label === "DEAL"
          ? readDealTransition(picks?.value?.[DEAL_TRANSITION_KEY] ?? null)
          : readTransition(picks?.value?.[SETTINGS_TRANSITION_KEY] ?? null);
      // Even a click switching to native starts on the accepted clock.
      if (pane && !tmuxTransitions) {
        expect(record).toBeNull();
        continue;
      }
      const track = record?.tracks.find((t) => t.key === "theme");
      expect(track).toMatchObject({
        from: "nord",
        to: "dracula",
        received,
        start: READ.at + received,
      });
    }
  },
);

test.each([
  ["released", {}, false],
  ["previous draft", { settingsAnimation: true }, false],
  ["current", { settingsReels: true }, true],
] as const)(
  "a %s host receives the matching started line, action links and debug config",
  async (_version, offer, supported) => {
    const send = jest.fn();
    let renderer: Renderer | undefined;
    const receive = rendererPeer({
      build: (boot) => {
        renderer = rendererOf(boot);
        return { kind: "built", renderer };
      },
      monotonic: () => 0,
      send,
      warn: jest.fn(),
      memory: () => null,
      heapSnapshot: async () => {},
      ended: (why) => {
        throw Error(why);
      },
    });
    receive(
      JSON.stringify({
        kind: "boot",
        boot: {
          ...bootOf(),
          settingsTransactions: true,
          ...offer,
        },
      }),
    );
    expect(send.mock.calls).toEqual([
      [
        {
          kind: "started",
          settingsTransactions: true,
          ...(supported && { settingsReels: true }),
        },
      ],
    ]);
    if (!renderer) throw Error("missing booted renderer");
    const { context } = await openedSession(
      renderer,
      JSON.stringify({
        ...declarations,
        globals: { ...declarations.globals, style: "none", effect: "none" },
      }),
    );
    const request = presentOf(
      wireAnswer(
        await handIn(renderer, {
          kind: "request",
          id: 1 as RequestId,
          context,
        }),
      ).effects,
    );
    const bar = publishingFrames(TEST_SIGNER)(request.frame, {
      renderer: DEFAULT_RENDERER_NAME,
      session: context.sighting.sessionId,
    });
    const deal = linksOf(bar).find((link) => link.text === "DEAL")!;
    expect(deal.url.includes("animate=reel")).toBe(supported);
    expect(deal.url.includes("from.theme=nord")).toBe(supported);
    expect(deal.url).not.toMatch(/from\.(style|effect)=/);
    const { reply } = wireAnswer(
      await handIn(renderer, { kind: "debug", what: "config" }),
    );
    if (reply?.kind !== "debug" || reply.snapshot.what !== "config")
      throw Error("missing debug config");
    const actions = reply.snapshot.config!.actions;
    expect(actions.plain).toEqual({ set: "shade", to: "middle" });
    expect(actions.setTheme).toEqual({
      settings: [{ key: "theme", value: "dracula" }],
      ...(supported && { animate: "reel" }),
    });
    if (supported)
      expect(actions.dealTheme).toMatchObject({
        deal: { globals: ["theme"] },
        animate: "reel",
      });
    else
      expect(
        Object.values(actions).every(
          (a) => !("deal" in a) && !("animate" in a),
        ),
      ).toBe(true);
  },
);
