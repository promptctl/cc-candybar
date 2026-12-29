import { listResolvablePaletteNames } from "../../src/themes/policy";
import { originKey } from "../../src/config-hint";
import { SETTINGS_TRANSITION_KEY } from "../../src/config/reserved-names";
import type { SettingsTransition } from "../../src/renderer-interface/settings-transition";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import fs from "node:fs";
import path from "node:path";
import type { Renderer } from "../../src/renderer-interface/interface";
import { confirmedUntil } from "../../src/renderer-interface/poll-validity";
import { takenRequestOf } from "../../src/renderer/world-states";
import {
  drawRender,
  windowFrame,
  renderFrame,
  setUpRender,
  type Delivery,
} from "../../src/renderer/draw-bar";
import { composeBar, parseFrame, plainOf, textOf } from "../../src/render/frame";
import { hitMapOf } from "../../src/render/hit-map";
import {
  LANES,
  MOVING_FPS,
  rendererOf,
  UNFOLLOWED_FEEDS,
  type Lane,
} from "../../src/config/lanes";
import { nodeClientHint } from "../../src/client-hint";
import {
  holdClickError,
  CLICK_ERROR_HOLD_S,
} from "../../src/daemon/foundations/click-error";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { CLICK_MODE_KEY } from "../../src/config/click-mode";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  PROJECT,
  SESSION,
  rigHook,
  type SessionRig,
} from "../helpers/session-rig";
import { answered, handIn, presentOf, READ } from "../helpers/main-renderer";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { feedAnswers } from "../../src/daemon/foundations/render-answers";
import { STARTUP_CHOICES } from "../../src/config/animation-settings";
import { keyedBy } from "../../src/config/keyed-by";
import { TEST_SIGNER } from "../helpers/link-signer";
import { linksOf } from "../../src/click/read";
import { DAEMON_EVENT_HOLD_S, joinedEvent } from "../../src/utils/event-hold";

import {
  LIVE_REQUEST,
  dir,
  renderer,
  checked,
  REQUEST,
  configure,
  request,
  done,
  dueTurn,
  dueFrame,
} from "../helpers/renderer-turns";

// While a lane draws a session's bar, the lane is where it moves: Claude
// Code's statusline shows the request's bar still, puts the handoff row in its
// place, or shows the juiced launcher's pushed frames instead.
describe("a statusline request for a bar a lane draws", () => {
  // Two plain cells under a wheel: anything that changes between two instants
  // is the wheel turning them.
  const wheeling = (
    renderer: string,
    globals: object = {},
  ): CheckedRenderRequest => {
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer, effect: "wheel", ...globals },
        segments: { a: { template: "alpha" }, b: { template: "beta" } },
        root: { h: ["a", "b"] },
      }),
    );
    return context;
  };
  const viewing = (r: Renderer, lanes: readonly Lane[]) =>
    handIn(r, {
      kind: "viewers",
      viewers: {
        [SESSION]: {
          lanes: Object.fromEntries(
            lanes.map((lane) => [lane, { subscribers: 1, drawing: true }]),
          ),
          pointer: null,
          shown: true,
          joined: 1,
        },
      },
    });
  const at = (elapsed: number) => ({
    at: (READ.at + elapsed) as Instant,
    tick: (READ.tick + elapsed) as Tick,
  });
  const feedDraw =
    (t: ReturnType<typeof renderer>) =>
    (
      seconds: number,
      inputs: symbol,
      feeds = UNFOLLOWED_FEEDS,
      wall = seconds,
    ) => {
      const deliveries: Delivery[] = [];
      const result = renderFrame(
        t.parts,
        SESSION,
        MOVING_FPS,
        { ...at(seconds), at: at(wall).at },
        new Set(["pane"]),
        feeds,
        null,
        (candidate) => {
          deliveries.push(candidate);
          return t.parts.mint();
        },
        inputs,
      );
      expect(result?.failure).toBeNull();
      if (result?.frame.kind !== "drawn")
        throw Error("Expected a terminal frame");
      const delivery = deliveries[0]!;
      return {
        frame: result.frame.bar,
        fit: delivery.candidate.frame.layout.record,
        accept: () =>
          t.rig.cache.acceptFrame(delivery.order, delivery.candidate),
      };
    };
  test("a request and a feed sample the same setting at every accepted reel boundary", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          tmuxSpeed: "1x",
          tmuxTransitions: true,
          palette: "dracula",
        },
        themeDefaults: Object.fromEntries(
          listResolvablePaletteNames().map((name) => [
            name,
            {
              shade: ["nord", "dracula"].includes(name) ? "middle" : "deepest",
            },
          ]),
        ),
        segments: {
          label: {
            template: "Theme={{ .theme.shown }} Shade={{ .shade.effective }}",
          },
        },
        root: "label",
      }),
    );
    answered(await request(t, READ, context));
    const record = {
      origin: originKey(context.requested),
      clock: { playing: true, origin: 0, time: 0, rate: 1 },
      tracks: [
        {
          key: "theme",
          from: "nord",
          to: "dracula",
          start: READ.at,
          received: READ.tick,
          minHold: 1 / 14,
        },
      ],
    } satisfies SettingsTransition;
    t.rig.sessionState.set(
      SESSION,
      SETTINGS_TRANSITION_KEY,
      JSON.stringify(record),
    );
    const feed = feedDraw(t);
    const epoch = Symbol();
    let elapsed = 0;
    const names = new Set<string>();
    for (let count = 0; count < 120; ++count) {
      const pushed = feed(elapsed, epoch);
      pushed.accept();
      const readings = at(elapsed);
      using setup = setUpRender(t.parts, takenRequestOf(context), readings, []);
      const polled = drawRender(
        t.parts,
        setup,
        LIVE_REQUEST,
        new Set(["pane"]),
        UNFOLLOWED_FEEDS,
        null,
      );
      const spelling = (frame: { rows: typeof pushed.frame.rows }) =>
        textOf(frame).match(/Theme=(\w+)/)?.[1];
      const name = spelling(pushed.frame)!;
      expect(name).toBeDefined();
      names.add(name);
      expect(textOf(pushed.frame)).toContain("Shade=middle");
      expect(textOf(polled.drawn.body)).toContain("Shade=middle");
      expect(spelling(polled.drawn.body)).toBe(name);
      expect(polled.drawn.body.nextChange).toBe(pushed.frame.nextChange);
      if (!Number.isFinite(pushed.frame.nextChange)) {
        expect(name).toBe("dracula");
        expect(names.size).toBeGreaterThan(2);
        return;
      }
      expect(pushed.frame.nextChange).toBeGreaterThan(readings.at);
      elapsed = pushed.frame.nextChange - READ.at;
    }
    throw new Error("The reel did not reach its terminal hold");
  });

  test("terminal motion samples only a delivered fit and refreshes at a clock or input change", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer: "tmux", effect: "wheel", tmuxTransitions: false },
        actions: { choose: { set: "choice", to: "a" } },
        segments: {
          a: {
            template: '{{ action "choose" "é 界" }} {{ elapsedSeconds 0 }}',
          },
        },
        root: { h: ["a"] },
      }),
    );
    answered(await request(t, READ, context));
    const epoch = Symbol();
    const draw = feedDraw(t);
    const first = draw(0, epoch);
    const pending = draw(0.1, epoch);
    expect(pending.fit).not.toBe(first.fit);
    first.accept();
    const moving = draw(0.25, epoch);
    expect(moving.fit).toBe(first.fit);
    expect(moving.frame).toEqual(draw(0.25, Symbol()).frame);
    expect(linksOf(moving.frame).length).toBeGreaterThan(0);
    moving.accept();
    expect(pending.accept()).toBeNull();
    expect(draw(0.5, epoch).fit).toBe(first.fit);
    expect(draw(0.5, Symbol()).fit).not.toBe(first.fit);
    const expired = draw(1, epoch);
    expect(expired.fit).not.toBe(first.fit);
    expect(textOf(expired.frame)).not.toBe(textOf(first.frame));
  });

  test("a feed sees the effect its pending rule last settled on in a request", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          tmuxTransitions: false,
          effect:
            '{{ if eq .drawing.by "request" }}wheel{{ else }}{{ .waitvar }}{{ end }}',
        },
        variables: {
          waitvar: {
            kind: "shell",
            command: "echo none",
            cache: { never: true },
          },
        },
        segments: { label: { template: "effect={{ .effect.effective }}" } },
        root: { h: ["label"] },
      }),
    );
    await configure(t, context);
    const epoch = Symbol();
    const draw = feedDraw(t);
    const first = draw(0, epoch);
    expect(textOf(first.frame)).toContain("effect=none");
    first.accept();
    const reply = await t.r.answer({
      kind: "event",
      handed: [],
      released: [],
      ...READ,
      event: { kind: "request", id: REQUEST, context },
    });
    expect(textOf(presentOf(answered(reply).effects).frame)).toContain(
      "effect=wheel",
    );
    const next = draw(0.2, epoch);
    expect(textOf(next.frame)).toContain("effect=wheel");
    expect(next.frame).toEqual(draw(0.2, Symbol()).frame);
  });

  test("the fitted window exposes menu navigation independently of status and pointer changes", async () => {
    const t = renderer();
    answered(await request(t, READ, wheeling("web")));
    const pick = (key: string, value: string) =>
      t.rig.sessionState.set(SESSION, key, value);
    const menu = (hover: string | null = null) =>
      windowFrame(t.parts, SESSION, READ, { gestures: [], hover })!.menu;
    expect(menu()).toBeNull();
    pick(SETTINGS_ANCHOR, SETTINGS_OPEN);
    const door = menu();
    expect(door).not.toBeNull();
    pick("candybar.tab", "look");
    const look = menu();
    expect(look).not.toBe(door);
    pick("unrelated", "updated");
    expect(menu("tab")).toBe(look);
    pick("candybar.tab", "config");
    expect(menu()).not.toBe(look);
    pick("candybar.tab", "look");
    expect(menu()).toBe(look);
    pick("candybar.about", "open");
    expect(menu()).not.toBe(look);
    pick("candybar.about", "closed");
    expect(menu()).toBe(look);
    pick("edit.mode", "arrange");
    expect(menu()).not.toBe(look);
  });

  test("an open menu keeps its fit across millisecond wall rounding and refits after a wall step", async () => {
    const t = renderer();
    const context = wheeling("tmux", { tmuxTransitions: false });
    answered(await request(t, READ, context));
    t.rig.sessionState.set(SESSION, SETTINGS_ANCHOR, SETTINGS_OPEN);
    t.rig.sessionState.set(SESSION, "candybar.tab", "look");
    const draw = feedDraw(t),
      epoch = Symbol();
    const first = draw(0, epoch);
    expect(first.frame.rows.some((row) => row.kind === "menu")).toBe(true);
    first.accept();
    const open = draw(0.1, epoch);
    open.accept();
    const jittered = draw(0.1085, epoch, UNFOLLOWED_FEEDS, 0.108);
    expect(jittered.fit).toBe(open.fit);
    expect(jittered.frame.rows).toEqual(
      draw(0.1085, Symbol(), UNFOLLOWED_FEEDS, 0.108).frame.rows,
    );
    jittered.accept();
    expect(draw(0.2, epoch, UNFOLLOWED_FEEDS, 1.2).fit).not.toBe(open.fit);
  });

  test("the first menu receipt starts the idle clock before a poll can reuse its flash deadline", async () => {
    const t = renderer();
    const context = wheeling("tmux", {
      effect: "none", tmuxTransitions: false, menuTimeout: 15,
    });
    const initial = presentOf(answered(await request(t, READ, context)).effects);
    answered(await done(t.r, initial, true));
    t.rig.sessionState.set(SESSION, SETTINGS_ANCHOR, SETTINGS_OPEN);
    t.rig.sessionState.set(SESSION, "candybar.tab", "look");
    async function showMenu() {
      const output = answered(await t.r.answer({
        kind: "event", handed: [], released: [], ...READ,
        event: { kind: "request", id: REQUEST, context },
      }));
      const present = presentOf(output.effects);
      expect(present.frame.rows.some((row) => row.kind === "menu")).toBe(true);
      return {
        until: confirmedUntil(answered(await done(t.r, present, true)).record),
        next: present.frame.nextChange,
      };
    }
    expect((await showMenu()).until).toBeUndefined();
    const current = await showMenu();
    expect(current.until).toBeGreaterThan(READ.at);
    expect(current.next).toBeLessThan(READ.at + 15);
  });

  test("click mode alone gives a static bar no flash deadline when wall readings round", async () => {
    const t = renderer();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          effect: "none",
          tmuxTransitions: false,
          menuTimeout: 15,
        },
        segments: { label: { template: "stable" } },
        root: { h: ["label"] },
      }),
    );
    answered(await request(t, READ, checked("%1")));
    t.rig.sessionState.set(SESSION, CLICK_MODE_KEY, "hover");
    const draw = feedDraw(t),
      epoch = Symbol();
    const first = draw(0, epoch);
    expect(first.frame.rows.every((row) => row.kind === "bar")).toBe(true);
    first.accept();
    const open = draw(0.1, epoch);
    open.accept();
    const jittered = draw(0.1085, epoch, UNFOLLOWED_FEEDS, 0.108);
    const fresh = draw(0.1085, Symbol(), UNFOLLOWED_FEEDS, 0.108);
    expect(jittered.fit).toBe(open.fit);
    expect(jittered.frame).toEqual(fresh.frame);
    expect(jittered.frame.nextChange).toBeGreaterThan(at(15).at);
  });

  test("a draw projection a previous request read does not invalidate a feed that omits it", async () => {
    const t = renderer(),
      context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer: "tmux", tmuxTransitions: false, effect: "wheel" },
        segments: {
          label: {
            template:
              'base{{ if eq .drawing.by "request" }}-subscribers={{ .feeds.statusline.subscribers }}{{ end }}',
          },
        },
        root: { h: ["label"] },
      }),
    );
    expect(
      textOf(
        presentOf(answered(await request(t, READ, context)).effects).frame,
      ),
    ).toContain("base-subscribers=");
    const epoch = Symbol(),
      draw = feedDraw(t);
    const first = draw(0, epoch);
    expect(textOf(first.frame)).toContain("base");
    expect(textOf(first.frame)).not.toContain("base-subscribers");
    first.accept();
    const feeds = {
      ...UNFOLLOWED_FEEDS,
      statusline: { ...UNFOLLOWED_FEEDS.statusline, subscribers: 2 },
    };
    const later = draw(0.1, epoch, feeds);
    expect(later.fit).toBe(first.fit);
    expect(later.frame).toEqual(draw(0.1, Symbol(), feeds).frame);
  });

  test.each(["click", "daemon"] as const)(
    "a retained wheel releases the frame at its %s error deadline",
    async (source) => {
      const event = joinedEvent(null, "fixture error", READ.at);
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held:
          source === "daemon"
            ? [{ kind: "task-threw", about: "fixture", event }]
            : [],
      }));
      const context = wheeling("web", { webTransitions: false });
      answered(await request(t, READ, context));
      if (source === "click")
        holdClickError(t.rig.sessionState, SESSION, event.text, READ.at);
      const pointer = { gestures: [], hover: null };
      const initial = windowFrame(t.parts, SESSION, READ, pointer);
      const expires =
        source === "click" ? CLICK_ERROR_HOLD_S : DAEMON_EVENT_HOLD_S;
      expect(initial?.sample?.(at(expires - 0.1).at)).toBeDefined();
      expect(initial?.sample?.(at(expires).at)).toBeUndefined();
      expect(
        windowFrame(t.parts, SESSION, at(expires), pointer)?.sample?.(
          at(expires + 1).at,
        ),
      ).toBeDefined();
    },
  );

  test("a retained wheel reprojects today at host midnight", async () => {
    const t = renderer();
    const context = wheeling("web", { webTransitions: false });
    answered(await request(t, READ, context));
    const midnight = Date.parse("2023-11-15T00:00:00Z") / 1000;
    const initial = windowFrame(t.parts, SESSION, READ, {
      gestures: [],
      hover: null,
    });
    expect(initial?.sample?.((midnight - 1) as Instant)).toBeDefined();
    expect(initial?.sample?.(midnight as Instant)).toBeUndefined();
  });

  // A request's present and its turn's facts.
  const answeredAt = async (
    t: { r: Renderer; rig: SessionRig },
    elapsed: number,
    context: CheckedRenderRequest,
  ) => {
    const { effects, record } = answered(
      await request(t, at(elapsed), context),
    );
    return { present: presentOf(effects), facts: new Map(record) };
  };

  const directTerminal = (t: ReturnType<typeof renderer>, elapsed: number) => {
    const readings = at(elapsed);
    const { feeds } = t.parts;
    const drawn = renderFrame(
      t.parts,
      SESSION,
      MOVING_FPS,
      readings,
      feeds.following(SESSION),
      feeds.feedsOf(SESSION, readings.tick),
      null,
      () => t.parts.mint(),
    );
    if (drawn?.frame.kind !== "drawn") throw new Error("Terminal did not draw");
    return drawn.frame.bar;
  };

  // [LAW:behavior-not-structure] Follow the same session through each
  // publisher. The pane adds pointer targets beside the common ANSI.
  test.each(keyedBy(STARTUP_CHOICES).names)(
    "%s delivers the same animation to both terminals",
    async (choice) => {
      const publish = publishingFrames(TEST_SIGNER);
      const answers = feedAnswers();
      async function play(lane: "statusline" | "pane") {
        const t = renderer();
        const context = wheeling(rendererOf(lane), {
          effect: "none",
          startupAnimation: choice,
        });
        answered(await configure(t, context, true));
        answered(await viewing(t.r, [lane]));
        const samples = [];
        // Follow the requested cadence. A delayed draw would add a lag
        // warning to the labels we're comparing.
        for (let elapsed = 0; elapsed <= 2;) {
          const offer = await dueFrame(t.r, elapsed);
          const bar = publish(offer.bar, {
            renderer: DEFAULT_RENDERER_NAME,
            session: SESSION,
          });
          const reply = answers[LANES[lane].encoding](bar);
          if (!reply.ok || !("output" in reply)) throw Error("Expected ANSI");
          if (lane === "pane")
            expect(reply).toHaveProperty("hits", hitMapOf(bar));
          samples.push({
            output: reply.output,
            motion: bar.motion,
            deadline: bar.nextChange,
          });
          answered(await done(t.r, { session: SESSION, id: offer.receipt }, true));
          if (bar.motion !== "moves") break;
          const next = t.parts.feeds.next();
          if (next === null || next <= elapsed) throw Error("Stalled startup");
          elapsed = next;
        }
        return samples;
      }
      const status = await play("statusline");
      expect(await play("pane")).toEqual(status);
      const first = status[0]!;
      expect(first.output.includes("alpha")).toBe(choice === "off");
      expect(first.motion === "moves").toBe(choice !== "off");
      expect(status.at(-1)!.output).toContain("alpha");
      expect(status.at(-1)!.motion).not.toBe("moves");
    },
  );

  describe.each([
    ["juiced", "statusline", "juicedTransitions"],
    ["tmux", "pane", "tmuxTransitions"],
  ] as const)("%s startup", (chosen, lane, setting) => {
    test("a rejected offer leaves startup ready for the first accepted frame", async () => {
      const t = renderer();
      const context = wheeling(chosen, { effect: "none" });
      answered(await configure(t, context, true));
      answered(await viewing(t.r, [lane]));
      const events = () =>
        t.logged
          .filter((line) => line.includes("terminal startup"))
          .map((line) => line.split(" ").at(-1));
      const offered = await dueFrame(t.r);
      expect(textOf(offered.bar)).not.toContain("alpha");
      answered(await done(t.r, { session: SESSION, id: offered.receipt }, false));
      expect(events()).toEqual(["admitted"]);

      const firstShown = await dueFrame(t.r, 1.4);
      expect(textOf(firstShown.bar)).toBe(textOf(offered.bar));
      const alsoOffered = await dueFrame(t.r, 1.52);
      answered(await done(t.r, { session: SESSION, id: firstShown.receipt }, true));
      answered(
        await done(t.r, { session: SESSION, id: alsoOffered.receipt }, true),
      );
      expect(events()).toEqual(["admitted", "started", "superseded:started"]);
      expect(t.logged.some((line) => line.endsWith(`lane=${lane} started`))).toBe(true);
    });

    test("assembles once, keeps current readings and returns to its still cadence", async () => {
      const t = renderer();
      const hook = rigHook();
      const original = checked("%1", "startup.json5");
      const updated = checked("%1", "startup.json5", {}, PROJECT, {
        ...hook,
        context_window: {
          ...hook.context_window!,
          current_usage: {
            ...hook.context_window!.current_usage!,
            input_tokens: 41000,
          },
        },
      });
      fs.writeFileSync(
        path.join(dir, "startup.json5"),
        JSON.stringify({
          globals: { renderer: chosen, [setting]: true, effect: "none" },
          variables: {
            tokens: {
              kind: "input",
              path: "context.totalTokens",
              type: "number",
            },
          },
          actions: { choose: { set: "choice", to: "a" } },
          segments: {
            usage: { template: "Readout {{ .tokens }}", bg: "#242348" },
            label: {
              template: '{{ action "choose" "é👩‍💻 Long label" }}',
              bg: "#143a63",
            },
          },
          root: { v: [{ h: ["usage"] }, { h: ["label"] }] },
        }),
      );
      answered(await configure(t, original, true));
      const polled = (await answeredAt(t, 0, original)).present.frame;
      expect(textOf(polled)).toContain("Readout 48487");
      expect(textOf(polled)).toContain("é👩‍💻 Long label");
      const show = (seconds: number, active: boolean) =>
        t.r.answer({
          kind: "event",
          ...at(seconds),
          handed: [],
          released: [],
          event: {
            kind: "viewers",
            viewers: active
              ? {
                  [SESSION]: {
                    lanes: { [lane]: { subscribers: 1, drawing: true } },
                    pointer: null,
                    shown: true,
                    joined: 1,
                  },
                }
              : {},
          },
        });
      answered(await show(0, true));
      const first = await dueFrame(t.r);
      expect(textOf(first.bar)).not.toContain("Readout 48487");
      expect(textOf(first.bar)).not.toContain("é👩‍💻 Long label");
      expect(
        first.bar.rows.filter((row) => plainOf(row.runs).trim()),
      ).toHaveLength(polled.rows.length);
      answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
      // Deliver at the times the real feed requests so the frame-rate warning
      // does not become part of the comparison.
      const through = async (elapsed: number) => {
        let frame: Awaited<ReturnType<typeof dueFrame>> | undefined;
        for (
          let next = t.parts.feeds.next();
          next !== null && next <= elapsed;
          next = t.parts.feeds.next()
        ) {
          frame = await dueFrame(t.r, next);
          answered(await done(t.r, { session: SESSION, id: frame.receipt }, true));
        }
        if (!frame) throw new Error("the feed did not draw by " + elapsed);
        return frame;
      };

      // A new request context and a native poll leave the running cue alone.
      await through(0.1);
      await answeredAt(t, 0.1, original);
      // Under Auto the system controls precede both labels in either
      // terminal. The updated reading lands before the last label.
      const label = "é👩‍💻 Long label";
      const early = await through(0.62);
      expect(textOf(early.bar)).not.toContain(label);
      expect(textOf(early.bar)).not.toContain("Readout 48487");
      const staggered = await through(1.14);
      expect(textOf(staggered.bar)).toContain("Readout 48487");
      expect(textOf(staggered.bar)).not.toContain(label);
      await answeredAt(t, 1.17, updated);
      const current = await through(1.21);
      expect(textOf(current.bar)).toContain("Readout 41000");
      expect(textOf(current.bar)).not.toContain("█");
      expect(textOf(current.bar)).not.toContain(label);

      const settled = await through(1.4);
      expect(textOf(settled.bar)).toContain("Readout 41000");
      expect(textOf(settled.bar)).toContain(label);
      const direct = directTerminal(t, 1.4);
      const publish = publishingFrames(TEST_SIGNER);
      const signing = { renderer: DEFAULT_RENDERER_NAME, session: SESSION };
      const painted = publish(settled.bar, signing);
      const live = publish(direct, signing);
      expect(composeBar(painted)).toBe(composeBar(live));
      expect(hitMapOf(live)[1]).not.toHaveLength(0);
      expect(hitMapOf(painted)).toEqual(hitMapOf(live));
      expect(parseFrame(settled.bar).nextChange).toBe(
        parseFrame(direct).nextChange,
      );
      expect((await dueTurn(t.r, 1.5)).frames).toEqual([]);

      answered(await show(2, false));
      answered(await show(2.1, true));
      const rejoined = await dueFrame(t.r, 2.1);
      expect(textOf(rejoined.bar)).toBe(textOf(direct));
    });

    test("disabled transitions present the direct bar on a fresh session", async () => {
      const t = renderer();
      const context = wheeling(chosen, { [setting]: false, effect: "none" });
      answered(await configure(t, context, true));
      answered(await viewing(t.r, [lane]));
      const first = await dueFrame(t.r);
      const direct = directTerminal(t, 0);
      expect(first.bar.rows).toEqual(direct.rows);
      expect(parseFrame(first.bar).nextChange).toBe(direct.nextChange);
    });
  });

  // The context of a `cc-candybar frames` display.
  const framesDisplay = (
    context: CheckedRenderRequest,
  ): CheckedRenderRequest => ({
    ...context,
    hints: {
      ...context.hints,
      client: nodeClientHint("frames", "/cc-candybar/dist/index.mjs"),
    },
  });

  test.each([
    ["juiced", "statusline"],
    ["tmux", "pane"],
    ["web", "window"],
  ] as const)(
    "under the %s renderer, with its %s lane followed, runs no effect",
    async (chosen, lane) => {
      const t = renderer();
      const context = wheeling(chosen);
      await configure(t, context);
      answered(await viewing(t.r, [lane]));
      const first = await answeredAt(t, 0, context);
      const later = await answeredAt(t, 30, context);
      expect(later.present.frame.rows).toEqual(first.present.frame.rows);
      expect(later.facts.get("runsEffects")).toBe("false");
      expect(later.facts.get("effect")).toBe("none");
      expect(later.facts.get("effectRows")).toBe("0made/0reused");
      // Still now, but the wheel moves the next request once no lane draws
      // the bar.
      expect(later.present.frame.motion).toBe("can-move");
    },
  );

  test("a stalled pane reports its scheduled draw delay through the bar's warnings", async () => {
    const t = renderer();
    await configure(t, wheeling("tmux", { tmuxTransitions: false }));
    answered(await viewing(t.r, ["pane"]));
    const first = await dueFrame(t.r);
    answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
    const late = await dueFrame(t.r, 0.5);
    const confirmed = answered(
      await done(t.r, { session: SESSION, id: late.receipt }, true),
    );
    expect(confirmed.record).toContainEqual([
      "faults",
      expect.stringContaining("A scheduled draw was 467 ms late."),
    ]);
  });

  test.each(["native", "web"] as const)(
    "under the %s renderer with no lane followed, turns the wheel as before",
    async (chosen) => {
      const t = renderer();
      const context = wheeling(chosen);
      const first = await answeredAt(t, 0, context);
      answered(await done(t.r, first.present, true));
      const later = await answeredAt(t, 30, context);
      expect(later.present.frame.rows).not.toEqual(first.present.frame.rows);
      expect(later.facts.get("runsEffects")).toBe("true");
      expect(later.facts.get("effect")).toBe("wheel");
    },
  );

  // A `frames` display draws the bar itself, so it moves it.
  test("from a frames display, with the lane followed, turns the wheel", async () => {
    const t = renderer();
    const context = framesDisplay(wheeling("web"));
    await configure(t, context);
    answered(await viewing(t.r, ["window"]));
    const first = await answeredAt(t, 0, context);
    answered(await done(t.r, first.present, true));
    const later = await answeredAt(t, 30, context);
    expect(later.present.frame.rows).not.toEqual(first.present.frame.rows);
    expect(later.facts.get("runsEffects")).toBe("true");
    expect(later.facts.get("effect")).toBe("wheel");
  });

  // What the lane draws next must not depend on a statusline request drawn
  // between its frames, whichever of the two the host confirms first: a
  // request that handed back the motion it read, or that counted as newer
  // than the lane's frame, would start the lane's wheel over.
  test.each(["after", "before"] as const)(
    "accepted %s the lane frame drawn before it, leaves the lane's next frame as it was",
    async (order) => {
      const lane = async (t: { r: Renderer; rig: SessionRig }) => {
        await configure(t, context);
        answered(await viewing(t.r, ["window"]));
        return dueFrame(t.r, 10);
      };
      const context = wheeling("web");
      const untouched = renderer();
      const quiet = await lane(untouched);
      answered(
        await done(untouched.r, { session: SESSION, id: quiet.receipt }, true),
      );
      const t = renderer();
      const feed = await lane(t);
      const between = await answeredAt(t, 20, context);
      expect(between.facts.get("runsEffects")).toBe("false");
      const acceptances = [
        () => done(t.r, { session: SESSION, id: feed.receipt }, true),
        () => done(t.r, between.present, true),
      ];
      for (const accept of order === "after"
        ? acceptances
        : acceptances.toReversed())
        answered(await accept());
      const next = await dueFrame(t.r, 47.3);
      expect(next.bar).toEqual((await dueFrame(untouched.r, 47.3)).bar);
    },
  );

  // Once no lane draws the bar, the statusline's next request moves it on
  // from the frame it last showed: a placement it drew is no new arrival.
  test("drawn after the lane stops, compares against the request it drew without effects", async () => {
    const t = renderer();
    const context = wheeling("web", { webTransitions: true, nativeTransitions: true });
    await configure(t, context);
    answered(await viewing(t.r, ["window"]));
    const shown = await answeredAt(t, 0, context);
    answered(await done(t.r, shown.present, true));
    answered(await handIn(t.r, { kind: "viewers", viewers: {} }));
    const moving = await answeredAt(t, 30, context);
    expect(moving.facts.get("runsEffects")).toBe("true");
    expect(moving.facts.get("fadeBasis")).toBe("compared");
    expect(moving.facts.get("fades")).toBe("-");
  });
});
