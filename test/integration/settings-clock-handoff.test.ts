import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Timeline } from "@promptctl/rich-js";
import { MOVING_FPS, UNFOLLOWED_FEEDS } from "../../src/config/lanes";
import { SETTINGS_TRANSITION_KEY } from "../../src/config/reserved-names";
import { originKey } from "../../src/config-hint";
import { textOf } from "../../src/render/frame";
import {
  deliver,
  renderFrame,
  windowFrame,
  type Delivery,
} from "../../src/renderer/draw-bar";
import {
  readTransition,
  type SettingsTransition,
} from "../../src/renderer-interface/settings-transition";
import type { SessionPicks } from "../../src/renderer-interface/stored-state";
import type { Instant, Tick } from "../../src/utils/instant";
import { originOf } from "../helpers/config-host";
import { rendererParts } from "../helpers/renderer-parts";
import {
  AT,
  SESSION,
  sessionRig,
  settledRequest,
} from "../helpers/session-rig";

let dir: string;
let configFile: string;
const cleanups: Array<() => void> = [];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-clock-"));
  configFile = path.join(dir, "config.json5");
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      globals: {
        shade: "muted",
        palette: '{{ "nord" }}',
        transitions: true,
        nativeSpeed: "1x",
        effect: "none",
      },
      segments: { label: { template: "shade={{ .shade.effective }}" } },
      root: { h: ["label"] },
    }),
  );
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  fs.rmSync(dir, { recursive: true, force: true });
});

function spinning(): SettingsTransition {
  return {
    origin: originKey(originOf(dir, dir, configFile)),
    clock: { playing: true, origin: 0, time: 0, rate: 1 },
    tracks: [
      {
        key: "shade",
        from: "middle",
        to: "muted",
        start: AT,
        received: 1 as Tick,
        minHold: 1 / 12,
      },
    ],
  };
}

async function renderer(handoff?: {
  picks: SessionPicks | null;
  config: string | null;
}) {
  const rig = sessionRig(dir, cleanups);
  const { cache, sessionState, served } = rig;
  if (handoff) sessionState.take(SESSION, handoff.picks, handoff.config);
  else
    sessionState.set(
      SESSION,
      SETTINGS_TRANSITION_KEY,
      JSON.stringify(spinning()),
    );
  const view = await settledRequest(rig, dir, configFile, cleanups);
  const parts = rendererParts({
    cache,
    sessionState,
    worldStates: served.worldStates,
  });
  sessionState.drain();
  const draw = (elapsed: number, fps = 12) => {
    const deliveries: Delivery[] = [];
    const readings = {
      at: (AT + elapsed) as Instant,
      tick: (1 + elapsed) as Tick,
    };
    const result = renderFrame(
      parts,
      SESSION,
      fps,
      readings,
      new Set(),
      UNFOLLOWED_FEEDS,
      null,
      (delivery) => {
        deliveries.push(delivery);
        return parts.mint();
      },
    );
    if (result?.frame.kind !== "drawn")
      throw Error(result?.failure?.line ?? "missing drawn frame");
    expect(deliveries).toHaveLength(1);
    const delivery = deliveries[0]!;
    return {
      bar: result.frame.bar,
      delivery,
      accept: () => deliver(parts, delivery),
    };
  };
  return { draw, cache, sessionState, view, parts };
}

test("an accepted speed change checkpoints the running phase once and a fresh renderer draws the same reel", async () => {
  const live = await renderer();
  const initial = live.draw(0);
  expect(textOf(initial.bar)).toContain("shade=middle");
  initial.accept();
  expect(live.sessionState.drain()).toEqual([]);

  live.sessionState.set(SESSION, "nativeSpeed", "5x");
  const [config] = live.sessionState.drainConfigs();
  if (config?.store !== "session-config") throw Error("missing speed edit");
  live.sessionState.drain();
  const faster = live.draw(0.5);
  expect(Number.isFinite(faster.bar.nextChange)).toBe(true);
  expect(faster.bar.nextChange).toBeGreaterThan(AT + 0.5);
  expect(live.sessionState.drain()).toEqual([]);
  faster.accept();
  const writes = live.sessionState.drain();
  expect(writes).toHaveLength(1);
  const picks = writes[0]!;
  if (picks.store !== "session-state") throw Error("missing clock handoff");
  const checkpoint = readTransition(
    picks.value?.[SETTINGS_TRANSITION_KEY] ?? null,
  );
  expect(checkpoint?.tracks).toEqual(spinning().tracks);
  expect(checkpoint?.clock.rate).toBe(5);
  expect(Timeline.at(checkpoint!.clock, AT + 0.75)).toBe(AT + 1.75);
  expect(live.sessionState.drainConfigs()).toEqual([]);

  const resumed = await renderer({ picks: picks.value, config: config.value });
  const seen = new Set<string>();
  for (const elapsed of [0.55, 0.7, 0.85, 1, 1.2, 1.4, 1.6, 2.2]) {
    const running = live.draw(elapsed);
    const fresh = resumed.draw(elapsed);
    seen.add(textOf(fresh.bar));
    expect(textOf(fresh.bar)).toBe(textOf(running.bar));
    expect(fresh.bar.nextChange).toBe(running.bar.nextChange);
    running.accept();
    fresh.accept();
    expect(live.sessionState.drain()).toEqual([]);
    expect(resumed.sessionState.drain()).toEqual([]);
  }
  expect(seen.size).toBeGreaterThan(2);
  expect(textOf(resumed.draw(2.2).bar)).toContain("shade=muted");
});

test("a WebKit presentation uses its accepted feed cadence and queues just one speed checkpoint", async () => {
  const { parts, sessionState, cache } = await renderer();
  sessionState.set(SESSION, "renderer", "web");
  sessionState.set(SESSION, "webSpeed", "5x");
  sessionState.drain();
  const frame = windowFrame(
    parts,
    SESSION,
    { at: (AT + 0.25) as Instant, tick: 2 as Tick },
    { gestures: [], hover: null },
  );
  if (!frame) throw Error("missing window frame");
  expect(sessionState.drain()).toEqual([]);
  expect(cache.presentations.drawingFps(SESSION)).toBe(1);
  frame.commit();
  expect(cache.presentations.drawingFps(SESSION)).toBe(MOVING_FPS);
  const [write] = sessionState.drain();
  if (write?.store !== "session-state")
    throw Error("missing window checkpoint");
  const saved = readTransition(write.value?.[SETTINGS_TRANSITION_KEY] ?? null);
  expect(saved?.clock.rate).toBe(5);
  expect(Timeline.at(saved!.clock, AT + 0.5)).toBe(AT + 1.5);
  frame.commit();
  expect(sessionState.drain()).toEqual([]);
});

test.each(["replacement", "cancellation"])(
  "a late speed-change receipt preserves a subsequent %s",
  async (change) => {
    const { draw, cache, sessionState } = await renderer();
    sessionState.set(SESSION, "nativeSpeed", "5x");
    const late = draw(0.25);
    const original = spinning();
    const replacement: SettingsTransition = {
      ...original,
      tracks: original.tracks.map((t) => ({
        ...t,
        received: 2 as Tick,
        start: AT + 0.3,
      })),
    };
    if (change === "replacement")
      sessionState.set(
        SESSION,
        SETTINGS_TRANSITION_KEY,
        JSON.stringify(replacement),
      );
    else sessionState.clear(SESSION, SETTINGS_TRANSITION_KEY);
    sessionState.drain();
    expect(late.accept()).not.toBeNull();
    expect(sessionState.get(SESSION, SETTINGS_TRANSITION_KEY)).toBe(
      change === "replacement" ? JSON.stringify(replacement) : null,
    );
    expect(sessionState.drain()).toEqual([]);
    if (change === "replacement") {
      expect(
        cache.presentations.effects(SESSION, replacement.clock).timeline,
      ).toEqual(replacement.clock);
      draw(0.5).accept();
      expect(
        readTransition(sessionState.get(SESSION, SETTINGS_TRANSITION_KEY))
          ?.clock.rate,
      ).toBe(5);
    }
  },
);

test("overlapping speed changes hand off the clock of the newest accepted draw", async () => {
  const { draw, sessionState } = await renderer();
  draw(0).accept();
  sessionState.set(SESSION, "nativeSpeed", "5x");
  const fast = draw(0.25);
  sessionState.set(SESSION, "nativeSpeed", "1x");
  const slow = draw(0.375);
  fast.accept();
  expect(
    readTransition(sessionState.get(SESSION, SETTINGS_TRANSITION_KEY))?.clock
      .rate,
  ).toBe(5);
  slow.accept();
  const stored = readTransition(
    sessionState.get(SESSION, SETTINGS_TRANSITION_KEY),
  );
  expect(stored?.clock).toEqual(spinning().clock);
  expect(fast.accept()).toBeNull();
});

test("after the reel lands, later speed changes advance the session clock without checkpoint writes", async () => {
  const { draw, cache, sessionState } = await renderer();
  draw(0).accept();
  sessionState.set(SESSION, "nativeSpeed", "5x");
  sessionState.drain();
  draw(9).accept();
  draw(10).accept();
  const clock = cache.presentations.effects(SESSION).timeline;
  expect(Timeline.at(clock, AT + 10)).toBe(AT + 14);
  expect(sessionState.drain()).toEqual([]);
});

test("slot names and drawing cadence follow accepted frames on their respective surfaces", async () => {
  const { draw, cache, view } = await renderer();
  const frames = cache.presentations;
  const config = view.state.config;
  const pending = draw(0, 24);
  expect(frames.drawingFps(SESSION)).toBe(1);
  expect(frames.slotNames(SESSION, config)).toBeUndefined();
  pending.accept();
  expect(frames.drawingFps(SESSION)).toBe(24);
  expect(frames.slotNames(SESSION, config)?.get("theme")).toBe("nord");
  expect(frames.slotNames(SESSION, {})).toBeUndefined();

  const otherConfig = {};
  const { candidate } = pending.delivery;
  const request = {
    ...candidate,
    by: "request" as const,
    drawing: { by: "request" as const, client: "statusline" as const },
    target: view.presentationTargets.request,
    frame: { ...candidate.frame, config: frames.configOf(otherConfig) },
  };
  const olderFeed = draw(0.25, 30);
  cache.acceptFrame(frames.nextOrder(), request);
  olderFeed.accept();
  expect(frames.drawingFps(SESSION)).toBe(1);
  expect(frames.slotNames(SESSION, config)).toBeUndefined();
  expect(frames.slotNames(SESSION, otherConfig)?.get("theme")).toBe("nord");
  frames.stopDrawing(SESSION, "request");
  expect(frames.slotNames(SESSION, otherConfig)).toBeUndefined();
});
