import { Timeline } from "@promptctl/rich-js";
import { linksOf } from "../../scripts/lib/drive-bar";
import { placementSeedOf } from "../../src/config/layout-ops";
import {
  DEAL_TRANSITION_KEY,
  SETTINGS_TRANSITION_KEY,
} from "../../src/config/reserved-names";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { textOf } from "../../src/render/frame";
import type {
  EffectId,
  Event,
  Renderer,
  RequestId,
} from "../../src/renderer-interface/interface";
import { hostLineOf } from "../../src/renderer-interface/wire";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import {
  readDealTransition,
  readTransition,
} from "../../src/renderer-interface/settings-transition";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  listResolvablePaletteNames,
  SHADE_NAMES,
} from "../../src/themes/policy";
import { dealReel } from "../../src/render/setting-reel";
import { placementDraftKey } from "../../src/config/placement-identity";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  bootOf,
  contextOf,
  openedSession,
  presentOf,
  READ,
  rendererOf,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";
import { handedOf, type StatedSession } from "../helpers/stored-state";

const boot = {
  ...bootOf(),
  settingsTransactions: true,
  settingsReels: true,
  hostClock: "host-a",
} as const;
const context = contextOf("s1");
const session = context.sighting.sessionId;
const source = { session, renderer: DEFAULT_RENDERER_NAME };
const config = (nativeSpeed: "1x" | "5x") =>
  JSON.stringify({
    globals: {
      renderer: "tmux",
      tmuxSpeed: "1x",
      nativeSpeed,
      transitions: true,
      shade: "middle",
      palette: "nord",
    },
    actions: {
      shade: { settings: [{ key: "shade", value: "muted" }], animate: "reel" },
      theme: {
        settings: [{ key: "theme", value: "dracula" }],
        animate: "reel",
      },
    },
    segments: {
      row: {
        template:
          'shade={{ .shade.shown }} {{ action "shade" "SHADE" }} {{ action "theme" "THEME" }}',
      },
    },
    root: { h: ["row"] },
  });

const turn = async (
  renderer: Renderer,
  event: Event,
  tick: number,
  handoff?: StatedSession,
  wall = tick,
) =>
  answered(
    await renderer.answer({
      kind: "event",
      at: (READ.at + wall) as Instant,
      tick: tick as Tick,
      event,
      handed: handoff ? [handedOf(session, handoff)] : [],
      released: [],
    }),
  );
const receipt = (of: EffectId): Event => ({
  kind: "effect-done",
  of,
  session,
  outcome: { kind: "ok" },
});

async function poll(renderer: Renderer, tick: number, wall = tick) {
  const output = await turn(
    renderer,
    { kind: "request", id: 1 as RequestId, context },
    tick,
    undefined,
    wall,
  );
  const present = presentOf(output.effects);
  await turn(renderer, receipt(present.id), tick, undefined, wall);
  return publishingFrames(TEST_SIGNER)(present.frame, source);
}

async function commitClick(
  renderer: Renderer,
  url: string,
  received: number,
  cold?: { configText: string; stored: StatedSession },
) {
  const link = parseClick(url, TEST_SIGNER);
  if (link.kind !== "link") throw new Error(link.problem);
  expect(link.click).toMatchObject({ animate: "reel" });
  const click = await turn(
    renderer,
    {
      kind: "click",
      click: link.click,
      placementSeed: placementSeedOf("sample"),
      context: heardContextOf(context),
      ...(cold && { coldConfig: snapshotOf(cold.configText) }),
      received: received as Tick,
    },
    received + 0.375,
    cold?.stored,
  );
  const commits = click.effects.filter((e) => e.kind === "settings-commit");
  expect(commits).toHaveLength(1);
  const ack = await turn(renderer, receipt(commits[0]!.id), received + 0.75);
  const state = ack.stored.find((e) => e.store === "session-state");
  if (!state)
    throw new Error(
      "missing session-state write: " + JSON.stringify(ack.stored),
    );
  const picks: Readonly<Record<string, string>> = state.value ?? {};
  const configText = ack.stored.find(
    (e) => e.store === "session-config",
  )?.value;
  return { picks, config: configText ?? undefined, changes: commits[0]!.picks };
}

async function follow(...args: Parameters<typeof commitClick>) {
  const stored = await commitClick(...args);
  const record = readTransition(stored.picks[SETTINGS_TRANSITION_KEY] ?? null);
  if (!record) throw new Error("missing session reel");
  return { record, stored };
}

test("a cold 5× native poll uses the same receipt clock and readable hold as an accepted native frame", async () => {
  const stored = { config: JSON.stringify({ globals: { nativeSpeed: "5x" } }) };
  const warm = rendererOf(boot, { [session]: stored });
  const cold = rendererOf(boot);
  const configText = config("1x");
  await openedSession(warm, configText);
  const received = 10;
  const frame = await poll(warm, received);
  const shade = linksOf(frame).find((link) => link.text === "SHADE")!.url;
  const started = await follow(warm, shade, received);
  const fresh = await follow(cold, shade, received, { configText, stored });
  expect(fresh.record).toEqual(started.record);
  const wall = READ.at + received;
  const [track] = fresh.record.tracks;
  expect(track).toMatchObject({
    key: "shade",
    received,
    start: wall,
    minHold: 5,
  });
  expect(Timeline.at(fresh.record.clock, wall + 0.75) - track!.start).toBe(
    3.75,
  );
  await turn(
    cold,
    { kind: "context", context, worldState: worldStateOf(session) },
    received + 0.75,
  );
  for (const [elapsed, shown] of [
    [0.75, "middle"],
    [1, "pair-wide"],
    [2, "muted"],
  ] as const) {
    const accepted = await poll(warm, received + elapsed);
    const restarted = await poll(cold, received + elapsed);
    expect(textOf(restarted)).toBe(textOf(accepted));
    expect(textOf(restarted)).toContain("shade=" + shown);
  }
});

test("a cold click resumes the checkpoint even when the configured native rate has changed", async () => {
  const warm = rendererOf(boot);
  await openedSession(warm, config("5x"));
  const links = linksOf(await poll(warm, 0));
  const theme = links.find((link) => link.text === "THEME")!.url;
  const shade = links.find((link) => link.text === "SHADE")!.url;
  const slower = config("1x");
  await turn(
    warm,
    { kind: "config", origin: context.requested, config: snapshotOf(slower) },
    9.875,
  );
  const previous = await follow(warm, theme, 10);
  expect(previous.record.clock.rate).toBe(5);
  expect(Timeline.at(previous.record.clock, READ.at + 10)).toBe(READ.at + 50);
  const live = await follow(warm, shade, 11);
  const resumed = await follow(rendererOf(boot), shade, 11, {
    configText: slower,
    stored: previous.stored,
  });
  for (const next of [live, resumed]) {
    expect(next.record.clock).toEqual(previous.record.clock);
    expect(next.record.tracks).toContainEqual(previous.record.tracks[0]);
    expect(next.record.tracks).toContainEqual({
      key: "shade",
      from: "middle",
      to: "muted",
      received: 11,
      start: Timeline.at(previous.record.clock, READ.at + 11),
      minHold: 5,
    });
  }
});

test("a mixed click starts at receipt on a cold renderer; a handoff keeps deal deadlines through speed changes", async () => {
  const words = ["blue", "green", "gold", "red", "pink", "grey"];
  const config = (nativeSpeed: string) =>
    JSON.stringify({
      globals: {
        nativeSpeed,
        transitions: true,
        shade: "middle",
        effect: "none",
      },
      actions: {
        dealWords: { deal: { placements: ["word"] } },
        ordinary: { settings: [{ key: "shade", value: "muted" }] },
        spin: { do: ["dealWords", "ordinary"], animate: "reel" },
      },
      segments: {
        cell: {
          settings: { word: { label: "word", domain: words, default: "red" } },
          template: "C[{{ .settings.word }}/{{ .shownSettings.word }}]",
        },
        button: {
          template: 'S[{{ .shade.shown }}] {{ action "spin" "SPIN" }}',
        },
      },
      root: {
        v: [
          { seg: "cell", id: "first", settings: { word: "green" } },
          { seg: "cell", id: "second", settings: { word: "blue" } },
          "button",
        ],
      },
    });
  const sourceText = config("1x");
  const issuer = rendererOf(boot);
  await openedSession(issuer, sourceText);
  const url = linksOf(await poll(issuer, 1)).find(
    (link) => link.text === "SPIN",
  )!.url;

  // [LAW:no-ambient-temporal-coupling] The issuing renderer is gone. Click on
  // a renderer that has never drawn this session; acknowledge after the start.
  const received = 10;
  const live = rendererOf(boot);
  const stored = await commitClick(live, url, received, {
    configText: sourceText,
    stored: {},
  });
  const deal = readDealTransition(stored.picks[DEAL_TRANSITION_KEY] ?? null);
  if (!deal) throw new Error("missing committed deal");
  const generic = readTransition(stored.picks[SETTINGS_TRANSITION_KEY] ?? null);
  expect(generic?.tracks.map((track) => track.key)).toEqual(["shade"]);
  const wheels = ["first", "second"].map((id) => {
    const key = placementDraftKey(
      { preset: "default", id, segment: "cell" },
      "word",
    );
    const track = deal.tracks.find((track) => track.key === key);
    if (!track) throw new Error("missing dealt placement " + id);
    expect(track.from).toBe(id === "first" ? "green" : "blue");
    return { to: track.to, reel: dealReel(track, words) };
  });
  const view = {
    kind: "context",
    context,
    worldState: worldStateOf(session),
  } as const;
  await turn(live, view, received + 0.75);
  const faster = config("5x");
  const fresh = rendererOf(boot, { [session]: stored });
  await openedSession(fresh, faster);
  const noAnimation = rendererOf(
    { ...bootOf(), hostClock: boot.hostClock, settingsTransactions: true },
    { [session]: stored },
  );
  await openedSession(noAnimation, faster);
  const landing = textOf(await poll(noAnimation, received + 1));
  expect(landing).toContain("S[muted]");
  for (const { to } of wheels) expect(landing).toContain(`C[${to}/${to}]`);

  const cells = (text: string) =>
    Array.from(text.matchAll(/C\[([\w-]+)\/([\w-]+)\]/g), (m) => [m[1], m[2]]);
  const observed = new Set<string>();
  for (const elapsed of [0.75, 1, 1.125, 1.75, 2.25, 3.5, 5, 6.25, 8]) {
    const tick = received + elapsed;
    if (elapsed === 1)
      await turn(
        live,
        {
          kind: "config",
          origin: context.requested,
          config: snapshotOf(faster),
        },
        tick,
      );
    const frame = await poll(live, tick);
    const expected = wheels.map(({ to, reel }) => [to, reel.at(elapsed)]);
    expect(cells(textOf(frame))).toEqual(expected);
    observed.add(expected.map(([, shown]) => shown).join("/"));
    if (elapsed >= 1) {
      const resumed = await poll(fresh, tick);
      expect(cells(textOf(resumed))).toEqual(expected);
      if (elapsed >= 3.5 && elapsed < 5) {
        // Both generic reels have expired at 5x. All remaining deadlines
        // come from the deal and must match, even across a sparse handoff.
        expect(resumed.nextChange).toBe(frame.nextChange);
        expect(frame.nextChange - (READ.at + received)).toBeCloseTo(
          Math.min(...wheels.map(({ reel }) => reel.validUntil(elapsed))),
          5,
        );
      }
    }
  }
  expect(observed.size).toBeGreaterThan(3);
  // [LAW:no-ambient-temporal-coupling] The replacement renderer sees the wall
  // go backward and stop while the host ticks advance. Even an expired deal
  // with a wall instant inside the old spin must stay landed.
  const corrected = rendererOf(boot, { [session]: stored });
  await openedSession(corrected, faster);
  for (const elapsed of [1, 2, 3, 4, 9, 10]) {
    const wall = elapsed === 1 ? received + 1 : received - 30;
    const frame = await poll(corrected, received + elapsed, wall);
    expect(cells(textOf(frame))).toEqual(
      wheels.map(({ to, reel }) => [to, reel.at(elapsed)]),
    );
  }
  const restarted = rendererOf(
    { ...boot, hostClock: "host-b" },
    { [session]: stored },
  );
  await openedSession(restarted, faster);
  expect(cells(textOf(await poll(restarted, received + 1)))).toEqual(
    wheels.map(({ to }) => [to, to]),
  );
});

test.each(["palette", "spin", "withPadding"] as const)(
  "a theme dealt at 5x keeps its inherited shade on the receipt clock (%s)",
  async (action) => {
    const sourceText = JSON.stringify({
      globals: {
        palette: "nord",
        endcaps: "powerline",
        padding: 1,
        nativeSpeed: "5x",
        transitions: true,
      },
      themeDefaults: Object.fromEntries(
        listResolvablePaletteNames().map((name) => [
          name,
          { shade: name === "nord" ? "middle" : "deepest" },
        ]),
      ),
      actions: {
        palette: { deal: { globals: ["theme"] }, animate: "reel" },
        cap: { settings: [{ key: "endcaps", value: "plain" }] },
        spin: { do: ["palette", "cap"], animate: "reel" },
        paddingNow: { settings: [{ key: "padding", value: "1" }] },
        withPadding: { do: ["palette", "paddingNow"], animate: "reel" },
      },
      segments: {
        label: {
          template: `Shade={{ .shade.shown }} {{ action "${action}" "SPIN" }}`,
        },
      },
      root: "label",
    });
    const renderer = rendererOf(boot);
    await openedSession(renderer, sourceText);
    const frame = await poll(renderer, 1);
    const url = linksOf(frame).find((link) => link.text === "SPIN")!.url;
    const stored = await commitClick(renderer, url, 10);
    const ordinary = readTransition(
      stored.picks[SETTINGS_TRANSITION_KEY] ?? null,
    );
    expect(ordinary?.tracks.map((t) => t.key) ?? []).toEqual(
      action === "spin" ? ["endcaps"] : [],
    );
    const record = readDealTransition(
      stored.picks[DEAL_TRANSITION_KEY] ?? null,
    );
    const track = record?.tracks.find((t) => t.key === "shade");
    if (!track) throw new Error("the inherited shade did not join the deal");
    expect(track.to).toBe("deepest");
    const shade = dealReel(track, SHADE_NAMES);
    const seen = new Set<string>();
    for (const elapsed of [1, 1.25, 2, 2.25, 3, 4, 6, 8]) {
      const frame = await poll(renderer, 10 + elapsed);
      expect(textOf(frame)).toContain("Shade=" + shade.at(elapsed));
      seen.add(shade.at(elapsed));
    }
    expect(seen.size).toBeGreaterThan(2);
  },
);

test("a native-only renderer deal keeps its signed strip on handoff and an unrelated click retires the landed record", async () => {
  const sourceText = JSON.stringify({
    globals: { renderer: "native", transitions: true, shade: "middle" },
    variables: { panel: { kind: "state", key: "panel", default: "closed" } },
    actions: {
      spin: { deal: { globals: ["renderer", "shade"] }, animate: "reel" },
      open: { set: "panel", to: "open" },
    },
    segments: {
      row: {
        template:
          'R={{ .renderer.shown }} S={{ .shade.shown }} {{ action "spin" "SPIN" }} {{ action "open" "OPEN" }}',
      },
    },
    root: "row",
  });
  const renderer = rendererOf(boot);
  await openedSession(renderer, sourceText);
  const frame = await poll(renderer, 1);
  const link = (label: string) =>
    linksOf(frame).find((l) => l.text === label)!.url;
  const stored = await commitClick(renderer, link("SPIN"), 5);
  const record = readDealTransition(stored.picks[DEAL_TRANSITION_KEY] ?? null);
  const offered = record?.tracks.find((t) => t.key === "renderer");
  expect(offered?.options).toEqual(["native"]);
  const wire = hostLineOf(JSON.stringify({ kind: "boot", boot }));
  if (wire.kind !== "boot") throw new Error("expected renderer boot");
  const resumed = rendererOf(wire.boot, { [session]: stored });
  await openedSession(resumed, sourceText);
  const schedules = record!.tracks.map((track) =>
    dealReel(track, track.options!),
  );
  const shades = new Set<string>();
  for (const elapsed of [1, 1.125, 1.5, 1.75, 2, 2.75, 3, 4, 5, 9]) {
    const tick = 5 + elapsed;
    const wall = elapsed < 2 ? tick : tick - 120;
    const output = await turn(
      resumed,
      { kind: "request", id: 1 as RequestId, context },
      tick,
      undefined,
      wall,
    );
    const present = presentOf(output.effects);
    const next = Math.min(
      ...schedules.map((schedule) => schedule.validUntil(elapsed)),
    );
    if (Number.isFinite(next)) {
      const deadline = present.frame.nextChange;
      if (deadline === null)
        throw new Error(`live deal at ${elapsed}s has no frame deadline`);
      expect(deadline - (READ.at + wall)).toBeCloseTo(next - elapsed, 5);
    }
    const delivered = await turn(
      resumed,
      receipt(present.id),
      tick,
      undefined,
      wall,
    );
    expect(
      [...output.stored, ...delivered.stored].filter(
        (w) => w.store === "session-state",
      ),
    ).toEqual([]);
    const frame = textOf(present.frame);
    expect(frame).toContain("R=native ");
    shades.add(/ S=([^ ]+)/.exec(frame)![1]!);
  }
  expect(shades.size).toBeGreaterThan(2);
  const open = parseClick(link("OPEN"), TEST_SIGNER);
  if (open.kind !== "link") throw new Error(open.problem);
  const out = await turn(
    resumed,
    {
      kind: "click",
      click: open.click,
      context: heardContextOf(context),
      placementSeed: placementSeedOf("panel"),
      received: 15 as Tick,
    },
    15,
  );
  const retained = out.stored.find((w) => w.store === "session-state");
  expect(retained?.value).toMatchObject({ panel: "open" });
  expect(retained!.value).not.toHaveProperty([DEAL_TRANSITION_KEY]);
});

test("re-dealing with transitions disabled commits the new destination and retires the previous spin", async () => {
  const sourceText = (transitions: boolean) =>
    JSON.stringify({
      globals: { transitions, shade: "middle" },
      actions: { spin: { deal: { globals: ["shade"] }, animate: "reel" } },
      segments: {
        row: { template: 'S={{ .shade.shown }} {{ action "spin" "SPIN" }}' },
      },
      root: "row",
    });
  const renderer = rendererOf(boot);
  await openedSession(renderer, sourceText(true));
  const url = linksOf(await poll(renderer, 1)).find(
    (l) => l.text === "SPIN",
  )!.url;
  const running = await commitClick(renderer, url, 2);
  expect(
    readDealTransition(running.picks[DEAL_TRANSITION_KEY] ?? null),
  ).toBeTruthy();
  await turn(
    renderer,
    {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(sourceText(false)),
    },
    3,
  );
  const next = await commitClick(renderer, url, 4);
  expect(next.picks).not.toHaveProperty([DEAL_TRANSITION_KEY]);
  const nextShade = next.changes.find((pick) => pick.key === "shade");
  expect(nextShade?.after).toBeTruthy();
  expect(nextShade!.after).not.toBe(nextShade!.before);
  const landed = textOf(await poll(renderer, 5));
  expect(landed).toContain("S=" + nextShade!.after);
  await turn(
    renderer,
    {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(sourceText(true)),
    },
    5,
  );
  expect(textOf(await poll(renderer, 5.25))).toEqual(landed);
  expect(textOf(await poll(renderer, 6.5))).toEqual(landed);
});
