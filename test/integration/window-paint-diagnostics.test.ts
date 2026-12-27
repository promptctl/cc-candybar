import { motionFailure } from "../../src/render/paint-failure";
import { windowEngineOf } from "../../src/renderer/window-engine";
import {
  rendererLineOf,
  rendererOverLines,
} from "../../src/renderer-interface/wire";
import { remoteViews, serveViews } from "../../src/window-app/renderer-link";
import {
  answered,
  bootOf,
  handIn,
  openedSession,
  snapshotOf,
} from "../helpers/main-renderer";

// [LAW:behavior-not-structure] Exercise both page messages and the renderer's
// normal answer. Only diagnostics on the host side reach the daemon log.
test("paint failures reach the daemon once per session alongside turn diagnostics", async () => {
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
  engine.receive(JSON.stringify({ kind: "boot", boot: bootOf() }));
  const { renderer } = host;
  try {
    const { context } = await openedSession(renderer, "{}");
    const serve = serveViews(engine, () => {});
    const panel = remoteViews(
      async (text) => serve(text),
      () => 0,
      fail,
    );
    await Promise.all([
      panel.paintFailed("s1", motionFailure("context lost")),
      panel.paintFailed("s2", motionFailure("device unavailable")),
      panel.paintFailed("s1", motionFailure("second failure")),
    ]);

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
      line.startsWith("Motion could not present the panel.");
    expect(output.diagnostics?.filter(paint)).toEqual([
      {
        level: "warn",
        line: 'Motion could not present the panel. context lost (session="s1")',
      },
      {
        level: "warn",
        line: 'Motion could not present the panel. device unavailable (session="s2")',
      },
    ]);
    expect(output.diagnostics).toContainEqual({
      level: "info",
      line: expect.stringContaining("config loaded"),
    });
    const later = answered(await handIn(renderer, { kind: "due" }));
    expect((later.diagnostics ?? []).filter(paint)).toEqual([]);
  } finally {
    await handIn(renderer, { kind: "close-journal" });
    await handIn(renderer, { kind: "close-views" });
  }
});
