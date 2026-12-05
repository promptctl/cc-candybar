// [LAW:verifiable-goals] A line a renderer of another build writes at a level
// this daemon has none of reaches its reader twice: the daemon's log holds it
// at warn, naming the level, and every bar the daemon draws after it wears ❓,
// whose viewer says the line whole.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { reportingClock } from "../../src/daemon/task-throws";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { Diagnostic } from "../../src/renderer-interface/interface";
import { UNKNOWN, UNKNOWN_TAG } from "../../src/renderer-interface/unknown";
import type { Frame } from "../../src/render/frame";
import { render } from "../helpers/daemon-e2e";
import { indicatorOf } from "../helpers/diagnostics-viewer";
import { heldClock } from "../helpers/held-clock";
import { startDaemon } from "../helpers/in-worker-daemon";
import { loggedWhen } from "../helpers/logged-lines";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually } from "../helpers/test-end";

jest.setTimeout(30_000);

const VERBOSE: Diagnostic = {
  level: UNKNOWN_TAG,
  named: "verbose",
  line: "kept",
  [UNKNOWN]: "level",
};

test("a renderer's line at a level this daemon has none of is logged at warn and worn as ❓ on the bar", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-unclassified");
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-unclassified-")),
  );
  const file = path.join(project, "config.json5");
  fs.writeFileSync(
    file,
    `{ segments: { said: { template: "said" } }, root: { h: ["said"] } }`,
  );
  // The renderer writes the line in its first request's answer, as a
  // renderer of another build would.
  let wrote = false;
  const renderer = inProcessRenderer((real) => ({
    answer: async (input) => {
      const output = await real.answer(input);
      if (wrote || input.event.kind !== "request") return output;
      wrote = true;
      return {
        ...output,
        diagnostics: [...(output.diagnostics ?? []), VERBOSE],
      };
    },
  }));
  const daemon = startDaemon(env, {
    clock: heldClock(new Date(), reportingClock),
    renderer,
  });
  const args = ["cc-candybar", "--config", file];
  try {
    let shown: Frame | undefined;
    await eventually(
      async () =>
        indicatorOf(
          (shown = await render(daemon, "unclassified", project, {}, args)),
        ) === "❓ 1",
      () => `a bar wearing ❓ 1, not ${String(shown && indicatorOf(shown))}`,
    );
    const said = 'this daemon has no level "verbose": kept';
    const lines = await loggedWhen(
      env,
      (all) => all.some((line) => line.includes(said)),
      "the renderer's line",
    );
    expect(lines.filter((line) => line.includes(said))).toEqual([
      expect.stringContaining(`[warn] ${said}`),
    ]);
  } finally {
    await daemon.stop();
    fs.rmSync(project, { recursive: true, force: true });
  }
});
