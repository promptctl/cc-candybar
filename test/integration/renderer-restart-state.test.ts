// [LAW:behavior-not-structure] A session's state is the host's, so a
// renderer that starts in the place of one that ended draws what the person
// had: their open menus, an open edit with its unsaved changes, and the
// visits Back steps through. Driven through a daemon as a Claude Code
// session clicks its bar, with the renderer restarted under it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { textOf } from "../../src/render/frame";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { RendererPort } from "../../src/daemon/renderer-process";
import {
  startBar,
  type Bar,
  type BarSession,
} from "../../scripts/lib/drive-bar";
import { startDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

jest.setTimeout(60_000);

// A segment with a setting and an author's menu, placed by its name.
const CONFIG = `{
  actions: { applyStyle: { set: "style", from: "styles" } },
  segments: {
    clock: {
      description: "a clock",
      template: 'c{{ .settings.n }} {{ menu "applyStyle" "▸" "▾" }}',
      settings: { n: { label: 'n', domain: { min: 1, max: 3 }, default: 1 } },
    },
    plain: { template: 'plain' },
  },
  root: { h: ['plain', 'clock'] },
}
`;

let dir: string;
let bar: Bar | undefined;
// The renderer's restart, as its supervisor makes one: the link builds a
// new renderer, and the host hands it every live session.
let restartRenderer: () => Promise<void>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-restart-state-"));
  restartRenderer = async () => {
    throw new Error("the daemon attached no renderer");
  };
});
afterEach(async () => {
  await bar?.stop();
  bar = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

// The in-process renderer, whose link a test can restart.
const restartable: RendererPort = (prepared) => {
  const port = inProcessRenderer()(prepared);
  return {
    start: (own) => {
      const link = port.start(own);
      restartRenderer = () => link.restart();
      return link;
    },
  };
};

async function barOf(config: string): Promise<Bar> {
  const file = path.join(dir, "config.json5");
  fs.writeFileSync(file, config);
  bar = await startBar(
    {
      width: 200,
      rows: 60,
      config: file,
      cwd: dir,
      ssh: false,
      shell: WORKER_SHELL,
    },
    async ({ env }) => {
      const daemon = startDaemon(
        { ...process.env, ...env },
        { renderer: restartable },
      );
      return { target: daemon, stop: daemon.stop };
    },
  );
  await bar.render();
  return bar;
}

// A click a session makes on its bar: a link's text, and which of those.
type Click = readonly [text: string, nth?: number];

// [LAW:verifiable-goals] The same clicks made twice: by a control session
// with no restart, then by the subject with the renderer restarted after
// `before` of them. Every frame the subject draws from the restart on is the
// one the control drew at the same step.
async function sameAcrossRestart(
  b: Bar,
  before: readonly Click[],
  after: readonly Click[],
): Promise<readonly string[]> {
  const drawn = async (
    session: BarSession,
    clicks: readonly Click[],
  ): Promise<string[]> => {
    const frames: string[] = [];
    for (const [text, nth] of clicks)
      frames.push(textOf((await session.click(text, nth)).rendered));
    return frames;
  };
  const control = b.session("control");
  await control.render();
  const expected = await drawn(control, [...before, ...after]);
  const subject = b.session("subject");
  await subject.render();
  const ahead = await drawn(subject, before);
  await restartRenderer();
  const restarted = [
    textOf(await subject.render()),
    ...(await drawn(subject, after)),
  ];
  expect(restarted).toEqual(expected.slice(before.length - 1));
  return [...ahead, ...restarted];
}

test("picks, an open menu, an armed confirmation, undo and Back draw the same after a renderer restart", async () => {
  const b = await barOf(CONFIG);
  const frames = await sameAcrossRestart(
    b,
    [["▸"], [DOOR_GLYPH], ["⚙ config"], ["▶"], ["⟲"]],
    [["↶"], ["◁"]],
  );
  // What was held through the restart: the armed confirm, the pick, the
  // open menu; then the undone pick, and Back closed the config panel.
  expect(frames[4]).toContain("⟲ reset all?");
  expect(frames[4]).toContain("padding 2");
  expect(frames[4]).toContain("c1 ▾");
  expect(frames[6]).toContain("padding 1");
  expect(frames[7]).not.toContain("menu timeout");
});

test("an open edit with its unsaved change and its own undo draws the same after a renderer restart", async () => {
  const b = await barOf(CONFIG);
  const frames = await sameAcrossRestart(
    b,
    [["▸"], [DOOR_GLYPH], ["✎ arrange"], ["☐ Live View"], ["✖", 2]],
    [["↶"], ["✓ done"]],
  );
  expect(frames[5]).toBe(frames[4]);
  expect(frames[6]).toContain("↷");
  // Undone, the edit holds nothing to save: leaving it writes nothing, and
  // the menu opened before it is open.
  expect(frames[7]).toContain("c1 ▾");
  expect(fs.readFileSync(b.configPath, "utf8")).toBe(CONFIG);
});
