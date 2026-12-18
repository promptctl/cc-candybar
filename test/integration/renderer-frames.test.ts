import { originKey } from "../../src/config-hint";
import { sameLayoutSource } from "../../src/render/frame-memory";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { DISCLOSURE_OPEN, DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { DEBUG_KEY, EDIT_MODE_KEY, PREVIEW_SEGMENTS, SETTINGS_TRANSITION_KEY, debugSampleName } from "../../src/config/reserved-names";
import type { SettingsTransition } from "../../src/renderer-interface/settings-transition";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import fs from "node:fs";
import path from "node:path";
import { takenRequestOf } from "../../src/renderer/world-states";
import {
  drawRender,
  renderFrame,
  setUpRender,
  type Delivery,
  type RendererParts,
} from "../../src/renderer/draw-bar";
import { parseFrame, textOf } from "../../src/render/frame";
import {
  MOVING_FPS,
  UNFOLLOWED_FEEDS,
  type Lane,
} from "../../src/config/lanes";
import { CLICK_MODE_KEY } from "../../src/config/click-mode";
import type { Instant, Tick } from "../../src/utils/instant";
import { AT, SESSION } from "../helpers/session-rig";
import { answered, handIn, presentOf, READ } from "../helpers/main-renderer";
import { TEST_SIGNER } from "../helpers/link-signer";
import { linksOf } from "../../src/click/read";
import { isBarLink } from "../../src/click/wire";
import type { RequestFacts } from "../../src/daemon/foundations/request-event";
import { DAEMON_EVENT_HOLD_S, joinedEvent } from "../../src/utils/event-hold";

import {
  LIVE_REQUEST,
  dir,
  renderer,
  checked,
  configure,
  request,
  viewOf,
  presentation,
  done,
  followFeed,
  dueFrame,
} from "../helpers/renderer-turns";

describe("a draw", () => {
  test("a lone Arrange help row keeps its fit and motion identity through a preview", async () => {
    const t = renderer();
    const context = checked(undefined, "config.json5", { termCols: 180 });
    fs.writeFileSync(path.join(dir, "config.json5"), JSON.stringify({
      root: { v: [{ h: ["directory", "model"] }, { h: ["context"], when: "{{ false }}" }] },
    }));
    const frame = async () => {
      const present = presentOf(answered(await request(t, READ, context)).effects);
      answered(await done(t.r, present, true));
      const layout = presentation(t.rig, "request");
      if (!layout) throw new Error("No presented layout");
      return layout.record;
    };
    await frame();
    const { sessionState, cache } = t.rig;
    sessionState.set(SESSION, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
    sessionState.set(SESSION, DEBUG_KEY, DISCLOSURE_OPEN);
    const before = await frame();
    const row = (record: typeof before) => [...record.fitted].find(([, fit]) =>
      fit.cells.some((cell) => cell.placement.id === "edit.help"),
    )?.[0];
    expect(row(before)).toBeDefined();
    let previous = before;
    for (const pick of [DISCLOSURE_OPEN, DISCLOSURE_CLOSED]) {
      sessionState.set(SESSION, PREVIEW_SEGMENTS, pick);
      cache.settleViews();
      expect(presentation(t.rig, "request")?.record === previous).toBe(true);
      const after = await frame();
      expect(after.placements.has(debugSampleName(0))).toBe(pick === DISCLOSURE_OPEN);
      expect(sameLayoutSource(before.source, after.source)).toBe(true);
      expect(row(after)).toBe(row(before));
      previous = after;
    }
  });

  // [LAW:effects-at-boundaries] What a draw made comes back as values, and
  // only the turn that drew it keeps them.
  test("drawn twice from the same state and instant is the same frame and memory, and leaves the renderer as it found it", async () => {
    const { r, parts, recorded, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    const deliveries = recorded.length;
    const record = presentation(rig, "request");
    const cells = presentation(rig, "request")?.segments;
    const motion = parts.renderCache.presentations.effects(SESSION).lastFrame();
    const warned = parts.renderCache.presentations.diagnostics(
      SESSION,
      "request",
    );
    const draw = () => {
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, []);
      const { drawn, candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      return { drawn, candidate };
    };
    const first = draw();
    const second = draw();
    expect(second.drawn).toEqual(first.drawn);
    expect(second.candidate).toEqual(first.candidate);
    expect(presentation(rig, "request")).toBe(record);
    expect(presentation(rig, "request")?.segments).toBe(cells);
    expect(parts.renderCache.presentations.effects(SESSION).lastFrame()).toBe(
      motion,
    );
    expect(
      parts.renderCache.presentations.diagnostics(SESSION, "request"),
    ).toBe(warned);
    expect(recorded).toHaveLength(deliveries);
  });

  // [LAW:no-ambient-temporal-coupling] A click mode left on is open state as a
  // menu is, so the draw reports it to the idle clock, which ends it.
  test.each([
    ["click", false],
    ["hover", true],
    ["alt", true],
  ])(
    "a session in click mode %s draws a menu shown: %s",
    async (mode, shown) => {
      const { r, parts, rig } = renderer();
      await request({ r, rig });
      rig.sessionState.set(SESSION, CLICK_MODE_KEY, mode);
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, []);
      const { candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      expect(candidate.frame.menu.shown).toBe(shown);
    },
  );

  // [LAW:behavior-not-structure] Following changes inside a single view,
  // without a new config, click or hook input to invalidate a cached value.
  test.each([
    ["juiced", "statusline", "node"],
    ["tmux", "pane", "node"],
    ["web", "window", "webkit"],
  ] as const)("the %s feed takes over the template, clock and render facts together", async (rendererName, lane, engine) => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(path.join(dir, "config.json5"), JSON.stringify({
      globals: { renderer: rendererName },
      segments: { label: { template:
        "{{ .transitions.effective }}/{{ .animationSpeed.effective }}/{{ .engine.effective }} member={{ .tmuxTransitions.effective }}" } },
      root: { h: ["label"] },
    }));
    await configure(t, context);
    const draw = (following: readonly Lane[]) => {
      const facts: RequestFacts = [];
      using setup = setUpRender(t.parts, takenRequestOf(context), READ, facts);
      const { drawn } = drawRender(t.parts, setup, LIVE_REQUEST, new Set(following), UNFOLLOWED_FEEDS, null);
      return { text: textOf(drawn.body), facts: Object.fromEntries(facts) };
    };
    const native = {
      text: expect.stringContaining("false/1x/node member=true"),
      facts: expect.objectContaining({ drawnBy: "native", animationSpeed: "1x", engine: "node", transitions: "false" }),
    };
    expect(draw([])).toEqual(native);
    expect(draw([lane])).toEqual({
      text: expect.stringContaining(`true/5x/${engine} member=true`),
      facts: expect.objectContaining({ drawnBy: rendererName, animationSpeed: "5x", engine, transitions: "true" }),
    });
    expect(draw([])).toEqual(native);
  });

  test("a speed reel reports the passing option while the template and clock use the committed speed", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(path.join(dir, "config.json5"), JSON.stringify({
      globals: { nativeTransitions: true, nativeSpeed: "5x" },
      segments: { label: { template:
        "shown={{ .nativeSpeed.shown }} committed={{ .animationSpeed.effective }}" } },
      root: "label",
    }));
    answered(await request(t, READ, context));
    t.rig.sessionState.set(SESSION, SETTINGS_TRANSITION_KEY, JSON.stringify({
      origin: originKey(context.requested),
      clock: { playing: true, origin: 0, time: 0, rate: 5 },
      tracks: [{
        key: "nativeSpeed", from: "1x", to: "5x",
        start: READ.at * 5, received: READ.tick, minHold: 5,
      }],
    } satisfies SettingsTransition));
    const facts: RequestFacts = [];
    using setup = setUpRender(t.parts, takenRequestOf(context), READ, facts);
    const frame = drawRender(t.parts, setup, LIVE_REQUEST, new Set(), UNFOLLOWED_FEEDS, null);
    expect(textOf(frame.drawn.body)).toContain("shown=1x committed=5x");
    expect(Object.fromEntries(facts)).toMatchObject({
      drawnBy: "native", animationSpeed: "1x", speed: "5x",
    });
  });

  // The renderer a session chooses draws it only once its lane follows; until
  // then the native statusline draws the bar, at the native speed.
  test.each([
    [[], "native", "1x"],
    [["pane"], "tmux", "20x"],
    [["statusline"], "native", "1x"],
  ] as const)(
    "with tmux chosen and %j following, the bar is drawn by %s at %s",
    async (following, drawnBy, speed) => {
      const { r, parts, rig } = renderer();
      await request({ r, rig });
      rig.sessionState.set(SESSION, "renderer", "tmux");
      rig.sessionState.set(SESSION, "tmuxSpeed", "20x");
      const facts: RequestFacts = [];
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, facts);
      drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(following),
        UNFOLLOWED_FEEDS,
        null,
      );
      const noted = new Map(facts);
      expect([noted.get("drawnBy"), noted.get("speed")]).toEqual([
        drawnBy,
        speed,
      ]);
    },
  );
});

describe("a feed's frame", () => {
  // A feed is owed nothing past the hold, where a request is owed what no
  // answer has carried.
  test.each([
    [DAEMON_EVENT_HOLD_S - 1, true],
    [DAEMON_EVENT_HOLD_S + 1, false],
  ])(
    "a pane frame %s seconds after a pipe event shows it: %s",
    async (elapsed, shown) => {
      const event = {
        text: "a launched program's pipe outlived its launch: cut",
        ...READ,
        answered: false,
      };
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held: [{ kind: "launch-pipes", about: event.text, event }],
      }));
      await configure(t, checked("%1"));
      answered(
        await handIn(t.r, {
          kind: "viewers",
          viewers: {
            [SESSION]: {
              lanes: { pane: { drawing: true, subscribers: 1 } },
              pointer: null,
              shown: true,
              joined: 1,
            },
          },
        }),
      );
      const frame = await dueFrame(t.r, elapsed);
      expect(frame.displayedEvents).toEqual(
        shown
          ? [{ kind: "launch-pipes", about: event.text, event }]
          : undefined,
      );
    },
  );

  test.each([false, true])(
    "a pane frame displays the daemon warning while its answered state is %s",
    async (shown) => {
      const event = {
        ...joinedEvent(null, "a daemon act failed", READ.at),
        answered: shown,
      };
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held: [{ kind: "act-failed", about: "act-failed", event }],
      }));
      await configure(t, checked("%1"));
      answered(
        await handIn(t.r, {
          kind: "viewers",
          viewers: {
            [SESSION]: {
              lanes: { pane: { drawing: true, subscribers: 1 } },
              pointer: null,
              shown: true,
              joined: 1,
            },
          },
        }),
      );
      const frame = await dueFrame(t.r);
      expect(frame.displayedEvents).toEqual(
        shown
          ? undefined
          : [{ kind: "act-failed", about: "act-failed", event }],
      );
      const confirmed = answered(
        await done(t.r, { session: SESSION, id: frame.receipt }, true),
      );
      expect(confirmed.record).toContainEqual([
        "faults",
        expect.stringContaining(event.text),
      ]);
    },
  );

  test("whose render threw names the failure for the host to publish", () => {
    const parts = {
      renderCache: {
        referenceView: () => null,
        openFailure: () => ({ error: new Error("the view would not open") }),
      },
    } as unknown as RendererParts;
    const frame = renderFrame(
      parts,
      SESSION,
      30,
      READ,
      new Set(["pane"]),
      UNFOLLOWED_FEEDS,
      null,
      () => {
        throw new Error("a failed draw requested a receipt");
      },
    )!;
    expect(frame.frame).toEqual({
      kind: "failed",
      message: "the view would not open",
    });
    expect(frame.failure).not.toBeNull();
  });

  test("a due frame records its shown copies only after its receipt is accepted", async () => {
    const t = renderer();
    const { r, recorded, rig } = t;
    await configure(t, checked());
    const by: string[] = [];
    const accept = rig.cache.acceptFrame.bind(rig.cache);
    rig.cache.acceptFrame = (id, candidate) => {
      const result = accept(id, candidate);
      if (result !== null) by.push(candidate.by);
      return result;
    };
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    expect(recorded).toEqual([]);
    expect(presentation(rig, "feed")).toBeUndefined();
    const delivered = answered(
      await done(r, { session: SESSION, id: frame.receipt }, true),
    );
    expect(delivered.record).toContainEqual([
      "faults",
      expect.stringContaining("--bogus"),
    ]);
    expect(recorded).toEqual([[expect.stringMatching(/--bogus/)]]);
    expect(by).toEqual(["feed"]);
    const same = await dueFrame(r, 1);
    const confirmed = answered(
      await done(r, { session: SESSION, id: same.receipt }, true),
    );
    expect(confirmed.record).toEqual([]);
  });

  // [LAW:effects-at-boundaries] The record and transitions are a surface's
  // own; the animation clock is the session's, one for both.
  test("leaves the request's record of the view as it was, beside its own, under the session's one clock", async () => {
    const { r, parts, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    const answeredRecord = presentation(rig, "request");
    expect(answeredRecord).toBeDefined();
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    expect(presentation(rig, "feed")).toBeUndefined();
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    expect(presentation(rig, "request")).toBe(answeredRecord);
    const feedRecord = presentation(rig, "feed");
    expect(feedRecord).toBeDefined();
    expect(feedRecord).not.toBe(answeredRecord);
    const nextRequest = presentOf(answered(await request({ r, rig })).effects);
    answered(await done(r, nextRequest, true));
    expect(presentation(rig, "feed")).toBe(feedRecord);
    expect(parts.renderCache.presentations.stats().effects.sessions).toBe(1);
  });

  test("an older feed receipt keeps its layout without rewinding the newer request's motion", async () => {
    const t = renderer();
    const context = checked();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      '{ globals: { effect: "wheel" } }',
    );
    const initial = presentOf(
      answered(await request(t, READ, context)).effects,
    );
    answered(await done(t.r, initial, true));
    answered(await followFeed(t.r));
    const feed = await dueFrame(t.r, 1);
    const requestFrame = presentOf(
      answered(
        await request(
          t,
          {
            at: (READ.at + 3) as Instant,
            tick: (READ.tick + 3) as Tick,
          },
          context,
        ),
      ).effects,
    );
    answered(await done(t.r, requestFrame, true));
    const motion = t.rig.cache.presentations.effects(SESSION).lastFrame();
    expect(motion.loopTimes).toEqual([3]);
    const requestLayout = presentation(t.rig, "request");

    answered(await done(t.r, { session: SESSION, id: feed.receipt }, true));
    expect(presentation(t.rig, "feed")).toBeDefined();
    expect(presentation(t.rig, "request")).toBe(requestLayout);
    expect(t.rig.cache.presentations.effects(SESSION).lastFrame()).toBe(motion);
  });

  test("a dropped frame preserves the last accepted layout, cells and copies", async () => {
    const t = renderer();
    const context = checked();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        variables: {
          modelName: {
            kind: "input",
            path: "model.display_name",
            type: "string",
          },
        },
        segments: {
          base: { template: "BASE" },
          added: { template: "ADDED", when: '{{ eq .modelName "expanded" }}' },
        },
        root: { h: ["base", "added"] },
      }),
    );
    await configure(t, context);
    answered(await followFeed(t.r));
    const first = await dueFrame(t.r);
    expect(textOf(parseFrame(first.bar))).not.toContain("ADDED");
    answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
    const view = viewOf(t.rig)!;
    const prior = presentation(t.rig, "feed");
    expect(prior).toBeDefined();
    const deliveries = t.recorded.length;

    await configure(t, {
      ...context,
      sighting: {
        ...context.sighting,
        model: { id: "fixture", displayName: "expanded" },
      },
    });
    const next = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(next.bar))).toContain("ADDED");
    expect(viewOf(t.rig)).toBe(view);
    expect(presentation(t.rig, "feed")).toBe(prior);
    answered(await done(t.r, { session: SESSION, id: next.receipt }, false));
    expect(presentation(t.rig, "feed")).toBe(prior);
    expect(presentation(t.rig, "feed")?.segments).toBe(prior?.segments);
    expect(t.recorded).toHaveLength(deliveries);
  });

  test("draws unsigned clickable addresses for the host to publish", async () => {
    const t = renderer();
    await configure(t, checked());
    answered(await followFeed(t.r));
    const frame = await dueFrame(t.r);
    const links = linksOf(parseFrame(frame.bar)).filter(({ url }) =>
      isBarLink(url),
    );
    expect(links.length).toBeGreaterThan(0);
    for (const { url } of links)
      expect(TEST_SIGNER.openLink(url)).toMatchObject({
        kind: "failed",
        reason: expect.stringContaining("no signature"),
      });
    answered(await done(t.r, { session: SESSION, id: frame.receipt }, false));
  });

  // A feed that opens again draws its first frame, fading nothing in from
  // what the closed one last showed.
  test("whose feed closed leaves no record of it, and the request's stands", async () => {
    const { r, parts, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    expect(presentation(rig, "feed")).toBeDefined();
    const pending = await dueFrame(r, 1);
    parts.renderCache.stopDrawing(SESSION, "feed");
    answered(await done(r, { session: SESSION, id: pending.receipt }, true));
    expect(presentation(rig, "feed")).toBeUndefined();
    expect(presentation(rig, "request")).toBeDefined();
  });

  // A wake while a frame is out is owed a frame after it, so a draw that woke
  // its own feed would keep a still bar drawing at the moving rate.
  test("moves nothing its feed wakes for: neither the view's data nor the session's state", async () => {
    const { r, parts, changed, rig } = renderer();
    answered(await request({ r, rig }));
    const candidates: Delivery[] = [];
    const draw = (at: Instant) =>
      renderFrame(
        parts,
        SESSION,
        MOVING_FPS,
        { at, tick: 0 as Tick },
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
        (candidate) => {
          candidates.push(candidate);
          return parts.mint();
        },
      );
    const changedBefore = changed.length;
    const revision = rig.sessionState.latestRevision();
    expect(draw(AT)?.failure).toBeNull();
    expect(draw((AT + 1) as Instant)?.failure).toBeNull();
    expect(candidates).toHaveLength(2);
    expect(presentation(rig, "feed")).toBeUndefined();
    expect(changed.slice(changedBefore)).toEqual([]);
    expect(rig.sessionState.latestRevision()).toBe(revision);
  });
});
