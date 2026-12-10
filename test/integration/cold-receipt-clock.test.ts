import { Timeline } from "@promptctl/rich-js";
import { linksOf } from "../../scripts/lib/drive-bar";
import { placementSeedOf } from "../../src/config/layout-ops";
import { SETTINGS_TRANSITION_KEY } from "../../src/config/reserved-names";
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
import { heardContextOf } from "../../src/renderer-interface/request-context";
import { readTransition } from "../../src/renderer-interface/settings-transition";
import type { Instant, Tick } from "../../src/utils/instant";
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
} as const;
const context = contextOf("s1");
const session = context.hookData.session_id;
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
) =>
  answered(
    await renderer.answer({
      kind: "event",
      at: (READ.at + tick) as Instant,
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

async function poll(renderer: Renderer, tick: number) {
  const output = await turn(
    renderer,
    { kind: "request", id: 1 as RequestId, context },
    tick,
  );
  const present = presentOf(output.effects);
  await turn(renderer, receipt(present.id), tick);
  return publishingFrames(TEST_SIGNER)(present.frame, source);
}

async function follow(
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
  const picks = ack.stored.find((e) => e.store === "session-state")?.value;
  const record = readTransition(picks?.[SETTINGS_TRANSITION_KEY] ?? null);
  if (!record || !picks) throw new Error("missing settings transition");
  const configText = ack.stored.find(
    (e) => e.store === "session-config",
  )?.value;
  return { record, stored: { picks, config: configText ?? undefined } };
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
