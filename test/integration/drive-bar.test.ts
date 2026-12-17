// [LAW:verifiable-goals] scripts/drive-bar.ts is the tool a design doc's
// drawings are reproduced with, so it is held to what it promises: a click on
// what the bar drew lands in a daemon's session and the next render shows it, a
// durable one included; a durable click writes the harness's copy of the
// config, never the file it was started from; a click that would act on the
// developer's machine is not sent; a click on text the bar did not draw fails, naming what
// it did draw; a render fits the size it was asked for. These cases are about the bar, and draw on a daemon in this worker;
// what `pnpm bar` itself runs is in test/integration/process/dev-tools.test.ts.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { cellLen } from "@promptctl/rich-js";

import {
  describeLink,
  linksOf,
  startBar,
  type Bar,
} from "../../scripts/lib/drive-bar";
import { scriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { reportingClock } from "../../src/daemon/task-throws";
import { exits } from "../../src/proc/spawner-fake";
import { textOf } from "../../src/render/frame";
import { checkoutAt } from "../helpers/checkout";
import { heldClock } from "../helpers/held-clock";
import {
  startBarDaemon,
  startHeldBarDaemon,
} from "../helpers/in-worker-daemon";
import {
  answersWithNoRemote,
  scriptedCheckout,
} from "../helpers/scripted-checkout";
import { WORKER_SHELL } from "../helpers/session-environment";

jest.setTimeout(30_000);

let scratch: string;
let checkout: string;
beforeAll(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-drive-test-"));
  checkout = checkoutAt(fs.mkdtempSync(path.join(scratch, "checkout-")));
});
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const userConfig = (
  config = "{ root: { h: ['directory', 'model'] } }\n",
): string => {
  const configDir = fs.mkdtempSync(path.join(scratch, "config-"));
  const file = path.join(configDir, "config.json5");
  fs.writeFileSync(file, config);
  return file;
};

// Five cells a row can break between, wider together than 80 columns.
const WIDE_BAR = `{ segments: { ${["a", "b", "c", "d", "e"]
  .map((name) => `${name}: { template: '${name.repeat(24)}' }`)
  .join(", ")} }, root: { h: ['a', 'b', 'c', 'd', 'e'] } }`;

describe("drive-bar", () => {
  let bar: Bar | undefined;
  afterEach(async () => bar?.stop());

  test("a durable click writes the copy, never the file it started from", async () => {
    const original = userConfig();
    const before = fs.readFileSync(original, "utf8");
    bar = await startBar(
      {
        width: 120,
        rows: 40,
        config: original,
        cwd: checkout,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    await bar.render();
    await bar.click(DOOR_GLYPH);
    await bar.click("⚙ config");
    // The first ▶ on screen is the padding stepper in the config tab.
    const { rendered: out } = await bar.click("▶");
    // The stepper's step is a session draft; save writes it to the config.
    const save = linksOf(out).find((l) => describeLink(l).startsWith("save "));
    expect(save).toBeDefined();
    await bar.click(save!.text);
    expect(fs.readFileSync(bar.configPath, "utf8")).toMatch(/padding/);
    expect(fs.readFileSync(original, "utf8")).toBe(before);
  });

  test("a click that rewrites the config file shows in the very next render", async () => {
    bar = await startBar(
      {
        width: 200,
        rows: 40,
        config: null,
        cwd: checkout,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    await bar.render();
    await bar.click(DOOR_GLYPH);
    await bar.click("✎ arrange");
    // Arrange only offers removal crosses: host first, directory second.
    expect(textOf((await bar.click("✖", 2)).rendered)).not.toContain(
      "✖ directory",
    );
    // Undo writes the file back; the render after it must already draw it.
    const { refused, rendered } = await bar.click("↶");
    expect(refused).toBeNull();
    expect(textOf(rendered)).toContain("✖ directory");
  });

  test("a render fits the size it was asked for", async () => {
    bar = await startBar(
      {
        width: 200,
        rows: 40,
        config: userConfig(WIDE_BAR),
        cwd: checkout,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    const wide = textOf(await bar.render()).split("\n");
    expect(wide.filter((line) => cellLen(line) > 80)).not.toEqual([]);
    bar.resize({ width: 80, rows: 40 });
    const narrow = textOf(await bar.render()).split("\n");
    expect(narrow.filter((line) => cellLen(line) > 80)).toEqual([]);
  });

  // Claude Code draws each line truncated, so a line past the width loses its
  // right end, and the default git cell ends in the control that expands it.
  //
  // [LAW:no-ambient-temporal-coupling] The one case here that asserts a
  // repository value, so its programs are scripted and its daemon's clock is
  // held: the branch is in the frame its first `render` returns, whatever the
  // machine is doing. A real git's first read can run past its bound on a busy
  // machine, and the daemon then draws no git cell until the repository's
  // period reads it again.
  test("a cell wider than the render wraps, and the control at its end still works", async () => {
    const BRANCH = "candybar-isolated-daemon-bfab.a-long-branch-name";
    const clock = heldClock(new Date(), reportingClock);
    const programs = scriptedPrograms(clock);
    const cwd = scriptedCheckout(
      programs.spawner,
      fs.mkdtempSync(path.join(scratch, "wrap-")),
      answersWithNoRemote(BRANCH),
    );
    const width = 30;
    bar = await startBar(
      { width, rows: 40, config: null, cwd, ssh: false, shell: WORKER_SHELL },
      startHeldBarDaemon(() => clock, { launcher: programs.launcher }),
    );
    // The bar's session reports a pane on a socket beside its config, where no
    // tmux server listens (scripts/lib/drive-bar.ts), and the daemon asks that
    // server for the pane's session name. This is the answer the harness's own
    // launcher gives a daemon that was handed none: no server on that socket.
    const socket = path.join(path.dirname(bar.configPath), "tmux.sock");
    programs.spawner.program(
      (bin, args) => bin === "tmux" && args[0] === "-S" && args[1] === socket,
      exits(1, "", `no server running on ${socket}`),
    );
    const over = (text: string): string[] =>
      text.split("\n").filter((line) => cellLen(line) > width);
    // [LAW:no-silent-failure] A program nobody scripted fails to start, and
    // its source draws as any failed source does. So each is named, ahead of
    // what the first frame drew without it and again once the click is done.
    const unscripted = (): string[] =>
      programs
        .started()
        .filter(({ pid }) => pid === undefined)
        .map(({ bin, args }) => [bin, ...args].join(" "));

    const closed = textOf(await bar.render());
    expect(unscripted()).toEqual([]);
    expect(over(closed)).toEqual([]);
    expect(closed.replace(/[\s\uE000-\uF8FF]/gu, "")).toContain(BRANCH);

    const { rendered, refused } = await bar.click("▸");
    expect(refused).toBeNull();
    const expanded = textOf(rendered);
    expect(expanded).toContain("◂");
    expect(over(expanded)).toEqual([]);
    expect(unscripted()).toEqual([]);
  });

  test("the theme row keeps every control at a narrow width", async () => {
    bar = await startBar(
      {
        width: 20,
        rows: 40,
        config: null,
        cwd: checkout,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    await bar.render();
    await bar.click(DOOR_GLYPH);
    await bar.click("🎨 look");
    const { rendered } = await bar.click("🎨 theme");
    const lines = textOf(rendered).split("\n");
    expect(lines.filter((line) => cellLen(line) > 20)).toEqual([]);
    // It opens on the page of the theme in force, the last, so `←` and no `→`.
    for (const control of ["◀", "▶", "←"]) {
      expect(lines.join("\n")).toContain(control);
    }
  });

  test("a click on text the bar did not draw names what it drew", async () => {
    bar = await startBar(
      {
        width: 120,
        rows: 40,
        config: null,
        cwd: checkout,
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    await bar.render();
    await expect(bar.click("no such button")).rejects.toThrow(
      new RegExp(
        `drew no link "no such button" #1; it drew: .*"${DOOR_GLYPH}"`,
      ),
    );
  });
});
