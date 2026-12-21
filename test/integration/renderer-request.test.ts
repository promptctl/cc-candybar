import { fakeMetrics } from "../../scripts/lib/draw-fixtures/payload-owners";
import { MetricsProvider } from "../../src/daemon/cache/metrics-provider";
import { requestEvent } from "../../src/daemon/foundations/request-event";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { requestedDocument } from "../helpers/collected";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import fs from "node:fs";
import path from "node:path";
import type {
  Notification,
  Subscriptions,
} from "../../src/renderer-interface/interface";
import { takenRequestOf } from "../../src/renderer/world-states";
import { parseFrame, textOf } from "../../src/render/frame";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import type { Instant } from "../../src/utils/instant";
import { PROJECT, SESSION, rigHook } from "../helpers/session-rig";
import { answered, handIn, presentOf, READ } from "../helpers/main-renderer";
import { advisory } from "../../src/config/loader/diagnostics";
import { rendererHost } from "../../src/daemon/renderer-host";
import { DAEMON_EVENT_HOLD_S, joinedEvent } from "../../src/utils/event-hold";
import {
  repoConfigs,
  repoConfigsPath,
} from "../../src/daemon/config-discovery/repo-configs";
import { stateDir } from "../../src/daemon/paths";
import { STORAGE_FOLDER } from "../../src/config/loader/plugins";
import { writeStatePlan } from "../helpers/state-file";
import { hostHeld, NO_ACTS, NO_STORES } from "../helpers/renderers";
import { mainChain } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";

import { claudeTranscript } from "../helpers/transcript-windows";
import { brokenOf } from "../helpers/discovered-load";

import {
  dir,
  cleanups,
  renderer,
  unreadableHome,
  checked,
  REQUEST,
  contextTurn,
  configure,
  request,
  viewOf,
  presentation,
  done,
  threw,
  followFeed,
  dueTurn,
  dueFrame,
} from "../helpers/renderer-turns";

async function restartableRendererHost(context: CheckedRenderRequest) {
  const prior = renderer();
  let current = prior;
  const origin = context.requested;
  const worldState = requestedDocument(
    prior.rig.served.collector,
    context,
    TEST_ENVIRONMENT,
  );
  const { discovery } = prior.rig.cache.configs;
  const published: Subscriptions[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    systemTimekeeper,
    hostHeld(
      { answer: (input) => current.r.answer(input) },
      systemTimekeeper.monotonic,
    ),
    () => {},
    {
      subscribed: (subscriptions) => void published.push(subscriptions),
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    { ...NO_ACTS, configs: discovery },
  );
  cleanups.push(() => host.closeWake());
  const submit = (event: Notification) =>
    host.answer(event.kind, () => ({ kind: "event", event }));
  const draw = async () => {
    const { effects } = await submit({ kind: "request", id: REQUEST, context });
    return textOf(parseFrame(presentOf(effects).frame));
  };
  expect(await submit({ kind: "context", context, worldState })).toMatchObject({
    kind: "answered",
  });
  const reload = async (file: string) => {
    expect(discovery.landed([file])).toEqual([origin]);
    const config = discovery.snapshotOf(origin);
    if (config === null) throw new Error("missing changed config");
    expect(await submit({ kind: "config", origin, config })).toMatchObject({
      kind: "answered",
    });
  };
  const replace = async () => {
    current = renderer();
    expect(
      await host.start(
        () => ({
          kind: "event",
          event: {
            kind: "start",
            viewers: {},
            sessions: [{ context, worldState }],
          },
        }),
        [],
      ),
    ).toMatchObject({ kind: "answered" });
  };
  return {
    discovery,
    published,
    draw,
    reload,
    replace,
    entry: () => current.rig.cache.getOrCreate(origin),
    reference: () => current.rig.cache.reference(origin),
  };
}

describe("a statusline request", () => {
  // A broken file is left out of the bar and named on it, in the running
  // renderer and in its replacement alike, until an edit repairs it.
  test("a replacement draws the chain as it stands, naming the broken file, until a valid edit", async () => {
    const context = checked();
    const origin = context.requested;
    const file = path.join(dir, "config.json5");
    const plugin = path.join(dir, "p");
    fs.mkdirSync(plugin);
    fs.writeFileSync(
      path.join(plugin, "plugin.json5"),
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } },
      segments: { marker: { template: 'VALID-PLUGIN' } }
    }`,
    );
    fs.writeFileSync(
      file,
      '{ plugins: ["./p/plugin.json5"], root: { h: ["plugins.p.marker"] } }',
    );
    const { discovery, published, draw, reload, replace, entry } =
      await restartableRendererHost(context);
    expect(await draw()).toContain("VALID-PLUGIN");
    const good = discovery.snapshotOf(origin);
    if (good === null) throw new Error("missing accepted config");
    expect(discovery.retainedOf(origin)).toBe("current");
    const originalSources = published.at(-1)?.sources[SESSION];
    expect(originalSources).toEqual([
      expect.objectContaining({ kind: "plugin", source: "plugins.p.marker" }),
    ]);

    const edit = async (text: string) => {
      fs.writeFileSync(file, text);
      await reload(file);
    };
    await edit("{ invalid syntax");
    expect(await draw()).not.toContain("VALID-PLUGIN");
    expect(entry().lastError).toBeNull();
    const broken = brokenOf(entry().state);
    expect(broken).toContain(file);

    await replace();
    expect(await draw()).not.toContain("VALID-PLUGIN");
    expect(brokenOf(entry().state)).toBe(broken);

    await edit(
      "{ segments: { s: { template: 'AFTER-REMOVAL' } }, root: { h: ['s'] } }",
    );
    expect(published.at(-1)?.sources[SESSION]).toEqual([]);
    expect(await draw()).toContain("AFTER-REMOVAL");
    expect(entry().lastError).toBeNull();
    expect(discovery.retainedOf(origin)).toBe("current");
  });

  test("withdrawing project approval drops the repo's plugin while the user's file is broken", async () => {
    const context = checked(undefined, "config.json5", {}, dir);
    const origin = context.requested;
    const file = path.join(dir, "config.json5");
    const plugin = path.join(dir, ".cc-candybar", "plugins", "p");
    const folder = path.join(plugin, STORAGE_FOLDER);
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(
      path.join(plugin, "plugin.json5"),
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } },
      segments: { marker: { template: 'APPROVED-PLUGIN' } }
    }`,
    );
    fs.writeFileSync(file, '{ root: { h: ["repo.p.marker"] } }');
    const state = stateDir({ env: {}, home: dir, tmp: dir });
    const book = repoConfigs(state);
    writeStatePlan(book.plan(() => ({ [dir]: "approved" })));
    const { discovery, published, draw, reload, replace, entry, reference } =
      await restartableRendererHost(context);
    expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    expect(await draw()).toContain("APPROVED-PLUGIN");
    expect(published.at(-1)?.managedFolders).toContain(folder);
    fs.writeFileSync(file, "{ invalid syntax");
    await reload(file);
    expect(entry().lastError).toBeNull();
    const broken = brokenOf(entry().state);
    expect(broken).toContain(file);

    writeStatePlan(book.plan(() => ({})));
    await reload(repoConfigsPath(state));
    expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
      dir,
      standing: "awaiting",
    });
    await replace();
    expect(await draw()).not.toContain("APPROVED-PLUGIN");
    expect(published.at(-1)?.managedFolders).not.toContain(folder);
    expect(brokenOf(entry().state)).toBe(broken);

    fs.writeFileSync(
      file,
      "{ segments: { s: { template: 'RECOVERED' } }, root: { h: ['s'] } }",
    );
    await reload(file);
    expect(await draw()).toContain("RECOVERED");
    expect(entry().lastError).toBeNull();
  });

  test("the bundled fallback follows project discovery while the authored config is invalid", async () => {
    const context = checked(undefined, "config.json5", {}, dir);
    const file = path.join(dir, "config.json5");
    fs.writeFileSync(file, "{ invalid syntax");
    const plugin = path.join(dir, ".cc-candybar", "plugins", "p");
    const definition = path.join(plugin, "plugin.json5");
    const folder = path.join(plugin, STORAGE_FOLDER);
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(
      definition,
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } }
    }`,
    );
    const { discovery, published, draw, reload, replace, entry } =
      await restartableRendererHost(context);
    const folders = () => published.at(-1)?.managedFolders;
    const error = brokenOf(entry().state);
    expect(error).toContain(file);
    expect(folders()).not.toContain(folder);

    fs.writeFileSync(file, "\n\n{ another invalid edit");
    await reload(file);
    expect(brokenOf(entry().state)).not.toBe(error);

    const state = stateDir({ env: {}, home: dir, tmp: dir });
    const book = repoConfigs(state);
    writeStatePlan(book.plan(() => ({ [dir]: "approved" })));
    const recorded = book.read();
    await reload(repoConfigsPath(state));
    expect(discovery.snapshotOf(context.requested)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    const liveFolders = folders();
    const latestError = brokenOf(entry().state);
    await draw();
    await replace();
    expect(folders()).toContain(folder);
    expect(brokenOf(entry().state)).toBe(latestError);
    expect(liveFolders).toEqual(folders());

    fs.rmSync(plugin, { recursive: true });
    await reload(definition);
    expect(folders()).not.toContain(folder);
    expect(brokenOf(entry().state)).toBe(latestError);
    expect(book.read()).toEqual(recorded);
    const remaining = folders();
    await replace();
    expect(folders()).toEqual(remaining);
  });

  test("the first warm start declaration keeps a pinned view and an origin retained without a session", async () => {
    const t = renderer();
    const context = checked();
    const inactive = checked(undefined, "inactive-config.json5").requested;
    const offerings = [context.requested, inactive].map((origin) => {
      t.rig.cache.configs.follow(origin);
      const config = t.rig.cache.configs.discovery.snapshotOf(origin);
      if (config === null) throw new Error("the host did not hold the config");
      return { origin, config, retained: "current" as const };
    });
    const first = answered(
      await handIn(t.r, {
        kind: "start",
        viewers: {
          [SESSION]: {
            lanes: { pane: { drawing: true, subscribers: 1 } },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
        sessions: [
          {
            context,
            worldState: requestedDocument(
              t.rig.served.collector,
              context,
              TEST_ENVIRONMENT,
            ),
          },
        ],
        configs: offerings,
      }),
    );

    expect(Object.keys(first.subscriptions.sources)).toEqual([SESSION]);
    expect(first.subscriptions.configs).toEqual(
      expect.arrayContaining([context.requested, inactive]),
    );
    expect((await dueFrame(t.r)).bar.rows.length).toBeGreaterThan(0);
  });

  test("a start whose retained build throws still records the latest offer and opens its session", async () => {
    const home = unreadableHome();
    const t = renderer(undefined, undefined, home.locations);
    const context = checked();
    const origin = context.requested;
    t.rig.cache.configs.follow(origin);
    const config = t.rig.cache.configs.discovery.snapshotOf(origin);
    if (config === null) throw new Error("the host did not hold the config");
    const latest = {
      ...config,
      notices: [
        advisory(["plugin-folder", "retained"], "found after the retained one"),
      ],
    };
    home.unreadable = true;
    threw(
      await handIn(t.r, {
        kind: "start",
        viewers: {},
        sessions: [
          {
            context,
            worldState: requestedDocument(
              t.rig.served.collector,
              context,
              TEST_ENVIRONMENT,
            ),
          },
        ],
        configs: [{ origin, config: latest, retained: config }],
      }),
    );
    expect(t.rig.cache.snapshotFor(origin)).toBe(latest);
    expect(t.rig.served.worldStates.contextOf(SESSION)).not.toBeNull();

    home.unreadable = false;
    answered(await request(t));
    expect(t.rig.cache.getOrCreate(origin).revision.snapshot).toBe(latest);
  });

  test("successive ordinary draws retain the active subscription declaration", async () => {
    const t = renderer();
    const first = answered(await request(t));
    const shown = presentOf(first.effects);
    expect(first.subscriptions.configs).toHaveLength(1);
    expect(Object.keys(first.subscriptions.sources)).toEqual([SESSION]);
    answered(await done(t.r, shown, true));

    const next = answered(await request(t));
    expect(presentOf(next.effects).frame.rows).toEqual(shown.frame.rows);
    expect(next.subscriptions).toBe(first.subscriptions);
  });

  test("still feed draws do not read all active subscriptions again", async () => {
    const t = renderer();
    const mine = checked();
    const second = sessionIdOf("another-session");
    const theirs: CheckedRenderRequest = {
      ...mine,
      sighting: { ...mine.sighting, sessionId: second },
    };
    await configure(t, mine);
    answered(
      await handIn(t.r, { kind: "request", id: REQUEST, context: mine }),
    );
    await configure(t, theirs);
    answered(
      await handIn(t.r, { kind: "request", id: REQUEST, context: theirs }),
    );
    const subscribed = await followFeed(t.r);
    expect(Object.keys(subscribed.subscriptions.sources)).toEqual([
      SESSION,
      second,
    ]);
    const declarations = jest.spyOn(t.parts.renderCache, "subscriptions");
    const origins = jest.spyOn(t.parts.renderCache, "origins");
    const sessions = jest.spyOn(t.parts.worldStates, "sessions");
    const references = jest.spyOn(t.parts.renderCache, "referenceView");
    await dueFrame(t.r);
    await dueFrame(t.r, 1_000);
    const still = await dueTurn(t.r, 2_000);
    // The host gets back the very declaration it already follows.
    expect(still.subscriptions).toBe(subscribed.subscriptions);
    expect(declarations).toHaveBeenCalledTimes(0);
    expect(origins).toHaveBeenCalledTimes(0);
    expect(sessions).toHaveBeenCalledTimes(0);
    // The drawn session's view is held, and the other session's never is.
    expect(references).toHaveBeenCalledWith(SESSION);
    expect(references).not.toHaveBeenCalledWith(second);
    const retired = answered(
      await handIn(t.r, { kind: "retire", session: second }),
    );
    expect(retired.subscriptions).not.toBe(subscribed.subscriptions);
    expect(Object.keys(retired.subscriptions.sources)).toEqual([SESSION]);
  });

  test("is answered by one present for the statusline, carrying its request and the drawn bar", async () => {
    const { effects, record } = answered(await request(renderer()));
    const present = presentOf(effects);
    expect(present).toMatchObject({
      kind: "present",
      surface: "statusline",
      session: SESSION,
      request: REQUEST,
    });
    expect(present.frame.rows.length).toBeGreaterThan(0);
    // The turn's record is the draw's half of the render event.
    expect(new Map(record).has("at")).toBe(true);
  });

  test.each([true, false])(
    "a render event reports the transcript counts when the hook carries cost: %s",
    async (withCost) => {
      const t = renderer();
      const { cost: _cost, ...costless } = rigHook();
      const context = checked(
        undefined,
        "config.json5",
        {},
        PROJECT,
        withCost ? rigHook() : costless,
      );
      const transcript = path.join(dir, "counts.jsonl");
      const at = new Date("2025-01-01T00:00:00Z");
      fs.writeFileSync(
        transcript,
        [
          mainChain.user({ at, content: "go", origin: { kind: "human" } }),
          mainChain.user({ at, content: "go", isMeta: true }),
          mainChain.user({
            at,
            content: "go",
            origin: { kind: "task-notification" },
          }),
        ].join(""),
      );
      const provider = new MetricsProvider({
        windows: transcriptWindows(),
        ledger: t.rig.providers.ledger,
        clock: systemTimekeeper,
      });
      const fold = await provider.refresh(
        SESSION,
        claudeTranscript(transcript),
        "change",
      );
      t.rig.providers.metricsProvider = fakeMetrics(() => fold);
      await t.rig.providers.metricsProvider.refresh(
        SESSION,
        claudeTranscript(transcript),
      );
      await configure(t, context);

      const turn = await handIn(t.r, { kind: "request", id: REQUEST, context });
      const { record } = answered(turn);
      const event = requestEvent("render", [...record], { kind: "ok" }, 0);
      expect(event.line).toContain(
        withCost ? " prompts=1 nonPrompts=2 " : " prompts=- nonPrompts=- ",
      );
    },
  );

  // A restarted renderer: the host releases whatever its first output does
  // not name, a tmux status row included.
  test("starts two live sessions from the same offered config in one turn", async () => {
    const t = renderer();
    const { r, rig } = t;
    const mine = checked();
    const other = sessionIdOf("other-session");
    const theirs: CheckedRenderRequest = {
      ...mine,
      sighting: { ...mine.sighting, sessionId: other },
    };
    rig.cache.configs.follow(mine.requested);
    const config = rig.cache.configs.discovery.snapshotOf(mine.requested);
    if (config === null) throw new Error("missing shared start config");
    const output = await r.answer({
      kind: "event",
      released: [],
      handed: [],
      ...READ,
      event: {
        kind: "start",
        viewers: {},
        configs: [{ origin: mine.requested, config }],
        sessions: [mine, theirs].map((context) => ({
          context,
          worldState: requestedDocument(
            rig.served.collector,
            context,
            TEST_ENVIRONMENT,
          ),
        })),
      },
    });
    expect(output.kind).toBe("answered");
    expect(output.subscriptions.configs).toEqual([mine.requested]);
    expect(Object.keys(output.subscriptions.sources).sort()).toEqual(
      [SESSION, other].sort(),
    );
  });

  test("has its context's facts on its context turn's record, which opens with the session", async () => {
    const { record } = await contextTurn(renderer(), checked());
    expect(record[0]).toEqual(["sid", SESSION]);
    expect(new Map(record).get("badArgs")).toMatch(/--bogus/);
    expect(new Map(record).get("encoding")).toBe("frame");
  });

  test("whose view closed after its config turn opens it again at its own context and is answered", async () => {
    const t = renderer();
    const context = checked();
    await configure(t, context);
    // An eviction between the two turns.
    t.rig.cache.retireSession(SESSION);
    expect(viewOf(t.rig)).toBeNull();
    const { effects } = answered(
      await t.r.answer({
        kind: "event",
        released: [],
        handed: [],
        ...READ,
        event: {
          kind: "request",
          id: REQUEST,
          context,
        },
      }),
    );
    expect(presentOf(effects)).toMatchObject({ request: REQUEST });
    expect(viewOf(t.rig)?.facts()).toEqual(takenRequestOf(context));
  });

  test("owes a request each pipe event past its hold until an answer has carried it, as its own warning", async () => {
    const event = (text: string, answered: boolean) => ({
      text,
      ...READ,
      answered,
    });
    const cut = event(
      "a launched program's pipe outlived its launch: cut",
      false,
    );
    const unread = event(
      "a launched program's pipe outlived its launch: read",
      true,
    );
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [
        { kind: "launch-pipes", about: cut.text, event: cut },
        { kind: "launch-pipes", about: unread.text, event: unread },
      ],
    }));
    const { effects, record } = answered(
      await request(t, {
        at: (READ.at + DAEMON_EVENT_HOLD_S + 600) as Instant,
        tick: READ.tick,
      }),
    );
    // The answered one is over; the one no answer carried is still owed.
    expect(new Map(record).get("pipeEvent")).toBe("owed");
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "launch-pipes", about: cut.text, event: cut },
    ]);
  });

  test("reports which launcher events the statusline drew alongside the frame, one warning each", async () => {
    const event = (text: string) => ({ text, ...READ, answered: false });
    const cut = event("a launched program's pipe outlived its launch: cut");
    const unread = event("a launched program's pipe outlived its launch: read");
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      launcher: {
        kind: "lifeline",
        message: "programs launched now would outlive their launcher",
      },
      held: [
        { kind: "launch-pipes", about: cut.text, event: cut },
        { kind: "launch-pipes", about: unread.text, event: unread },
      ],
    }));
    const { effects, record } = answered(await request(t));
    const facts = new Map(record);
    expect(facts.get("warn")).toBe("lifeline,launch-pipes,launch-pipes");
    expect(facts.get("pipeEvent")).toBe("held,held");
    // Each pipe event is its own fault: one never stands for the other. The
    // frame is presented with them, and the request's event spells them.
    const { faults } = presentOf(effects).trouble;
    expect(faults).toEqual(expect.stringContaining(cut.text));
    expect(faults).toEqual(expect.stringContaining(unread.text));
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "launch-pipes", about: cut.text, event: cut },
      { kind: "launch-pipes", about: unread.text, event: unread },
    ]);
  });

  test("reports which daemon act failure the statusline drew alongside the frame", async () => {
    const event = joinedEvent(null, "copy: pbcopy failed: exit 1", READ.at);
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [{ kind: "act-failed", about: "act-failed", event }],
    }));
    const { effects, record } = answered(await request(t));
    expect(new Map(record).get("warn")).toBe("act-failed");
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "act-failed", about: "act-failed", event },
    ]);
  });

  test("draws a daemon task that threw as an error, and reports the event alongside the frame", async () => {
    const task = "session sweep";
    const event = joinedEvent(null, `${task} threw: it broke`, READ.at);
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [{ kind: "task-threw", about: task, event }],
    }));
    const { effects, record } = answered(await request(t));
    const facts = new Map(record);
    expect(facts.get("err")).toBe("Y");
    expect(presentOf(effects).trouble.faults).toEqual(
      expect.stringContaining(event.text),
    );
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "task-threw", about: task, event },
    ]);
  });

  test("records what its frame showed only once the present's effect-done says it arrived", async () => {
    const { r, recorded, rig } = renderer();
    const { effects } = answered(await request({ r, rig }));
    expect(recorded).toEqual([]);
    await done(r, presentOf(effects), true);
    expect(recorded).toEqual([[expect.stringMatching(/--bogus/)]]);
  });

  test("a dropped statusline reply preserves the last delivered layout and segment cells", async () => {
    const t = renderer();
    const first = presentOf(answered(await request(t)).effects);
    expect(presentation(t.rig, "request")).toBeUndefined();
    await done(t.r, first, true);
    const record = presentation(t.rig, "request");
    const segments = presentation(t.rig, "request")?.segments;
    expect(record).toBeDefined();
    const next = presentOf(answered(await request(t)).effects);
    expect(presentation(t.rig, "request")).toBe(record);
    await done(t.r, next, false);
    expect(presentation(t.rig, "request")).toBe(record);
    expect(presentation(t.rig, "request")?.segments).toBe(segments);
  });

  test("a late statusline receipt cannot replace a newer delivered frame", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, true));
    const accepted = presentation(t.rig, "request");
    expect(accepted).toBeDefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "request")).toBe(accepted);
    expect(t.recorded).toHaveLength(1);
  });

  test("a late confirmed statusline frame can establish the record after a newer write failed", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, false));
    expect(presentation(t.rig, "request")).toBeUndefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "request")).toBeDefined();
    expect(t.recorded).toHaveLength(1);
  });

  test("records nothing for a present its client never took, and hears of each present once", async () => {
    const { r, recorded, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, false);
    expect(recorded).toEqual([]);
    expect(threw(await done(r, present, true)).failure.message).toMatch(
      /no present, change or act on its way/,
    );
  });
});
