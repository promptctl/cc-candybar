import { partKey, partOf } from "../../src/render/part";
import { previewMotion } from "../../src/render/animations";
import type { PanelPaint, PanelView } from "../../src/bar-window/page-engine";
import {
  changesTo,
  listeners,
  receiveChanges,
  remoteViews,
  serveViews,
} from "../../src/window-app/renderer-link";

function frame(text: string, nextChangeMs = Infinity): PanelPaint {
  return {
    nextChangeMs,
    rows: [
      {
        role: "bar",
        runs: [
          {
            text,
            [partKey]: { kind: "body", key: "counter" },
            clickable: true,
            attrs: [],
          },
        ],
      },
    ],
  };
}

function fixture(name: string, commits: string[]): PanelView {
  return {
    ...frame(name),
    sampledAt: 0,
    menu: null,
    transitions: true,
    preview: {
      kind: "impact",
      sequence: 1,
      id: "flash",
      seed: 1,
      rate: 0.5,
      barRows: [0],
    },
    canvas: { kind: "still" },
    commit: (why) => commits.push([name, why].join(" ")),
    target: (press) => name + (press.alt ? " modified" : ""),
  };
}

function servePanel(
  view: () => PanelView,
  watch: (sessions: readonly string[]) => void = () => {},
) {
  return serveViews(
    {
      receive() {},
      paintFailed() {},
      height: () => 1,
      view,
    },
    watch,
  );
}

const servePanelWith = (watch: (sessions: readonly string[]) => void) =>
  servePanel(() => fixture("watched", []), watch);

test("an invalid initial deadline cannot cross the panel link as a permanent frame", async () => {
  const serve = servePanel(() => ({
    ...fixture("invalid", []),
    nextChangeMs: NaN,
  }));
  const engine = remoteViews(
    async (text) => serve(text),
    () => 0,
    (reason) => {
      throw Error(reason);
    },
  );
  await expect(engine.view("a", { hover: null })).rejects.toThrow(
    "Invalid frame deadline: NaN",
  );
});

test("the panel reports a bad sample and never displays it", async () => {
  const serve = servePanel(() => ({
    ...fixture("initial", []),
    nextChangeMs: 40,
    canvas: { kind: "sampled", sample: () => frame("invalid", NaN) },
  }));
  const warning = Promise.withResolvers<string>();
  let now = 0;
  const engine = remoteViews(
    async (text) => serve(text),
    () => now,
    warning.resolve,
  );
  const view = await engine.view("a", { hover: null });
  if (view.canvas.kind !== "sampled") throw Error("Missing sampler");
  view.commit();
  await expect(warning.promise).resolves.toContain(
    "Invalid frame deadline: NaN",
  );
  now = 40;
  expect(view.canvas.sample()).toBeUndefined();
  view.release();
});

test("measurement never commits and a press uses the displayed view while its replacement is in flight", async () => {
  const commits: string[] = [];
  const warnings: string[] = [];
  let label = "first";
  const serve = servePanel(() => ({ ...fixture(label, commits), menu: label }));
  const blocked = Promise.withResolvers<void>();
  const engine = remoteViews(
    async (text) => {
      const answer = serve(text);
      if (label === "second" && JSON.parse(text).kind === "view")
        await blocked.promise;
      return answer;
    },
    () => 0,
    (reason) => warnings.push(reason),
  );
  expect(await engine.height("a")).toBe(1);
  const displayed = await engine.view("a", { hover: null });
  expect(displayed.nextChangeMs).toBe(Infinity);
  expect(partOf(displayed.rows[0]!.runs[0]!)).toEqual({
    kind: "body",
    key: "counter",
  });
  if (displayed.preview?.kind !== "impact") throw Error("Missing preview");
  expect(displayed.preview.sequence).toBe(1);
  expect(previewMotion(displayed.preview.id)).toBe(previewMotion("flash"));
  expect(commits).toEqual([]);
  displayed.commit("presentation");
  label = "second";
  const next = engine.view("a", { hover: "counter" });
  expect(
    await displayed.activate({
      kind: "press",
      revision: 1,
      at: { row: 0, run: 0 },
      button: 0,
      ctrl: false,
      alt: true,
      shift: false,
    }),
  ).toBe("first modified");
  blocked.resolve();
  const current = await next;
  expect([displayed.menu, current.menu]).toEqual(["first", "second"]);
  displayed.release();
  current.commit("presentation");
  current.release();
  expect(commits).toEqual([
    "first presentation",
    "first press",
    "second presentation",
  ]);
  expect(warnings).toEqual([]);
});

test("a fitted animation keeps painting during a stopped renderer and expires with its text", async () => {
  let now = 0;
  const commits: string[] = [];
  const view: PanelView = {
    ...fixture("initial", commits),
    nextChangeMs: 40,
    canvas: {
      kind: "sampled",
      sample: (at = now) => (at < 280 ? frame(String(at), 40) : undefined),
    },
  };
  const serve = servePanel(() => view);
  const paused = Promise.withResolvers<void>();
  let batches = 0;
  const engine = remoteViews(
    async (text) => {
      if (JSON.parse(text).kind === "sample" && ++batches > 1)
        await paused.promise;
      return serve(text);
    },
    () => now,
    (reason) => {
      throw new Error(reason);
    },
  );
  const displayed = await engine.view("a", { hover: null });
  const { canvas } = displayed;
  if (canvas.kind !== "sampled") throw new Error("Lost the fitted scene");
  displayed.commit("presentation");
  // An independent measurement completes after the initial refill.
  await engine.height("b");
  for (now = 40; now < 280; now += 40) {
    const paint = canvas.sample();
    expect(paint?.rows[0]!.runs[0]!.text).toBe(String(now));
    expect(paint?.nextChangeMs).toBe(40);
  }
  expect(batches).toBe(2);
  expect(canvas.sample()).toBeUndefined();
  expect(commits).toEqual(["initial presentation"]);
  paused.resolve();
  await engine.height("b");
  displayed.release();
});

test("a blocked opener coalesces changes independently and drops superseded departures", async () => {
  const gate = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  const heard: string[] = [];
  const receive = receiveChanges((session, leaving) =>
    heard.push(session + (leaving ?? "")),
  );
  const { changed, watch } = changesTo(
    async (text) => {
      if (!heard.length) await gate.promise;
      const reply = receive(text);
      if (heard.length > 1) delivered.resolve();
      return reply;
    },
    (reason) => {
      throw new Error(reason);
    },
  );
  watch(["one", "two", "three"]);
  changed("one");
  changed("two", "shatter");
  changed("two", "letters");
  changed("two");
  changed("three");
  expect(heard).toEqual([]);
  gate.resolve();
  await delivered.promise;
  expect(heard).toEqual(["one", "two", "three"]);
});

test("a queued refill samples the promised instant and cannot extend the scene's last 5 ms", async () => {
  let now = 0;
  const sent = Promise.withResolvers<string>();
  const release = Promise.withResolvers<string>();
  const view: PanelView = {
    ...fixture("initial", []),
    nextChangeMs: 200,
    canvas: {
      kind: "sampled",
      sample: (at = now) =>
        at < 205 ? frame(String(at), 205 - at) : undefined,
    },
  };
  const serve = servePanel(() => view);
  const engine = remoteViews(
    (text) => {
      if (JSON.parse(text).kind === "sample") {
        sent.resolve(text);
        return release.promise;
      }
      return Promise.resolve(serve(text));
    },
    () => now,
    (reason) => {
      throw new Error(reason);
    },
  );
  const displayed = await engine.view("a", { hover: null });
  if (displayed.canvas.kind !== "sampled") throw new Error("Missing sampler");
  displayed.commit();
  const query = await sent.promise;
  now = 150;
  release.resolve(serve(query));
  // The next reply from the owner follows the released sample.
  await engine.height("a");
  now = 200;
  const next = displayed.canvas.sample();
  expect(next?.rows[0]!.runs[0]!.text).toBe("200");
  expect(next?.nextChangeMs).toBe(5);
  now = 205;
  expect(displayed.canvas.sample()).toBeUndefined();
  displayed.release();
});

test("continuous motion schedules a paint without waiting for a positive template hold", async () => {
  const view: PanelView = {
    ...fixture("wheel", []),
    nextChangeMs: 0,
    canvas: { kind: "sampled", sample: () => frame("moving", 0) },
  };
  let now = 0;
  const serve = servePanel(() => view);
  const engine = remoteViews(
    async (text) => serve(text),
    () => now,
    (reason) => {
      throw new Error(reason);
    },
  );
  const displayed = await engine.view("a", { hover: null });
  if (displayed.canvas.kind !== "sampled") throw new Error("Missing sampler");
  expect(displayed.nextChangeMs).toBeCloseTo(1000 / 60);
  displayed.commit();
  await engine.height("a");
  now = displayed.nextChangeMs;
  expect(displayed.canvas.sample()?.rows[0]!.runs[0]!.text).toBe("moving");
  displayed.release();
});

test("waiting to enter the renderer costs none of a fresh picture's first hold", async () => {
  let now = 0;
  const serve = servePanel(() => ({
    ...fixture("fresh", []),
    sampledAt: now,
    nextChangeMs: 40,
    canvas: { kind: "sampled", sample: (at = now) => frame(String(at), 40) },
  }));
  const engine = remoteViews(
    async (text) => {
      if (JSON.parse(text).kind === "view") now += 50;
      return serve(text);
    },
    () => now,
    (reason) => {
      throw new Error(reason);
    },
  );
  const displayed = await engine.view("a", { hover: null });
  if (displayed.canvas.kind !== "sampled") throw new Error("Missing sampler");
  expect(displayed.sampledAt + displayed.nextChangeMs).toBe(90);
  displayed.commit();
  await engine.height("a");
  now = 90;
  expect(displayed.canvas.sample()?.rows[0]!.runs[0]!.text).toBe("90");
  displayed.release();
});

// [LAW:behavior-not-structure] What crosses the link, counted: a renderer turn
// names every session it touched, and only the ones the opener listens to
// reach it.
test("a change crosses to the opener only for a session the opener listens to", async () => {
  const fail = (reason: string) => {
    throw new Error(reason);
  };
  const heard: string[] = [];
  const receive = receiveChanges((session) => heard.push(session));
  const gate = Promise.withResolvers<void>();
  let held = false;
  let flight: Promise<string> = Promise.resolve("");
  const changes = changesTo((text) => {
    flight = (async () => {
      if (held) await gate.promise;
      return receive(text);
    })();
    return flight;
  }, fail);
  const serve = servePanelWith(changes.watch);
  const opener = remoteViews(
    async (text) => serve(text),
    () => 0,
    fail,
  );

  changes.changed("a");
  expect(heard).toEqual([]);

  await opener.watch(["a"]);
  changes.changed("a");
  changes.changed("b");
  expect(heard).toEqual(["a"]);

  // A session the opener stops listening to drops what was waiting for it.
  await opener.watch(["a", "b"]);
  held = true;
  changes.changed("a");
  changes.changed("b");
  await opener.watch(["a"]);
  held = false;
  gate.resolve();
  await flight;
  expect(heard).toEqual(["a", "a"]);

  await opener.watch([]);
  changes.changed("a");
  expect(heard).toEqual(["a", "a"]);
});

test("a listener stopped twice cannot end a later listener's watch", () => {
  const declared: string[][] = [];
  const heard: string[] = [];
  const { listen, changed } = listeners((sessions) => declared.push(sessions));
  const first = listen("s", () => heard.push("first"));
  expect(declared).toEqual([["s"]]);
  first();
  expect(declared).toEqual([["s"], []]);

  // A measure that finished stops again when its panel opens, after a new
  // measure for the same session has started listening.
  listen("s", () => heard.push("second"));
  first();
  changed("s");
  expect(heard).toEqual(["second"]);
  expect(declared).toEqual([["s"], [], ["s"]]);
});
