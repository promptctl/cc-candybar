import { paintWarnings } from "../../src/render/paint-failure";
import { windowEngineOf } from "../../src/renderer/window-engine";
import {
  rendererLineOf,
  rendererOverLines,
} from "../../src/renderer-interface/wire";
import { remoteViews, serveViews } from "../../src/window-app/renderer-link";
import { heardRequest } from "../helpers/click";
import {
  answered,
  bootOf,
  handIn,
  openedSession,
  PROJECT,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";

// [LAW:behavior-not-structure] Exercise both page messages and the renderer's
// normal answer. Only diagnostics on the host side reach the daemon log.
test("startup receipts and paint failures reach the daemon once alongside turn diagnostics", async () => {
  const fail = (message: string) => {
    throw Error(message);
  };
  const host = rendererOverLines({
    send: (line) => engine.receive(JSON.stringify(line)),
    fault: fail,
  });
  const engine = windowEngineOf({
    send(text) {
      const line = rendererLineOf(text);
      if (line.kind !== "started") host.heard(line);
    },
    monotonic: () => 0,
    changed() {},
    warn: fail,
    ended: fail,
  });
  engine.receive(
    JSON.stringify({
      kind: "boot",
      boot: { ...bootOf(), nativeWindowSupported: true },
    }),
  );
  const { renderer } = host;
  try {
    const { context } = await openedSession(
      renderer,
      '{ globals: { renderer: "web", webTransitions: true }, segments: { label: { template: "hello" } }, root: "label" }',
      {
        request: (id) =>
          heardRequest(id, PROJECT, {
            tmux: {
              socket: "/fixture/tmux.sock",
              server: 1,
              pane: "%0",
              truecolor: null,
            },
          }),
      },
    );
    const session = context.sighting.sessionId;
    answered(
      await handIn(renderer, {
        kind: "context",
        context,
        worldState: worldStateOf(session),
        startup: true,
      }),
    );
    const pointer = { gestures: [], hover: null };
    const startup = engine.view(session, pointer);
    expect(startup.startupSeed).toEqual(expect.any(Number));
    startup.commit();
    expect(engine.view(session, pointer).startupSeed).toBeUndefined();
    const serve = serveViews(engine, () => {});
    const panel = remoteViews(
      async (text) => serve(text),
      () => 0,
      fail,
    );
    const deliveries: Promise<unknown>[] = [];
    const attached = (session: string) =>
      paintWarnings((warning) => {
        deliveries.push(panel.paintFailed(session, warning));
      });
    attached("s1")({ why: "row-text", row: 1 });
    attached("s2")({ why: "row-text", row: 3 });
    // The first session reattaches before either warning has been delivered.
    attached("s1")({ why: "row-text", row: 5 });
    await Promise.all(deliveries);

    const output = answered(
      await handIn(renderer, {
        kind: "config",
        origin: context.requested,
        config: snapshotOf(
          '{ segments: { label: { template: "ok" } }, root: "label" }',
        ),
      }),
    );
    const paint = ({ line }: { line: string }) =>
      line.startsWith("Canvas paint failed.");
    const started = ({ line }: { line: string }) =>
      line.includes("lane=window started");
    expect(output.diagnostics?.filter(started)).toHaveLength(1);
    expect(output.diagnostics?.filter(paint)).toEqual([
      {
        level: "warn",
        line: 'Canvas paint failed. Row 2: text mismatch (session="s1")',
      },
      {
        level: "warn",
        line: 'Canvas paint failed. Row 4: text mismatch (session="s2")',
      },
    ]);
    expect(output.diagnostics).toContainEqual({
      level: "info",
      line: expect.stringContaining("config loaded"),
    });
    const later = answered(await handIn(renderer, { kind: "due" }));
    expect((later.diagnostics ?? []).filter(started)).toEqual([]);
    expect((later.diagnostics ?? []).filter(paint)).toEqual([]);
  } finally {
    await handIn(renderer, { kind: "close-journal" });
    await handIn(renderer, { kind: "close-views" });
  }
});
