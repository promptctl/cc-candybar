import { inProcessRenderer } from "../../src/in-process-renderer";
import type { WindowReader } from "../../src/renderer/main";
import { ephemeralSessionConfigs } from "../../src/daemon/session-configs";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { reportingClock } from "../../src/daemon/task-throws";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { linksOf } from "../../src/click/read";
import { writeConfigFile } from "../../src/daemon/file-rewrites";
import { textOf } from "../../src/render/frame";
import {
  click,
  clickAnswer,
  frameRequest,
  linkTo,
  refusedClick,
  renderBody,
} from "../helpers/daemon-e2e";
import { logLines, renderEventsOf } from "../../scripts/lib/daemon/log";
import { saidOf } from "../../scripts/lib/daemon/requests";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import { heldClock } from "../helpers/held-clock";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { answerRepo } from "../helpers/repo-approval";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { testDir } from "../helpers/test-end";

jest.setTimeout(30_000);

const USER = `{
  globals: { padding: 1 },
  actions: {
    pad: { persist: 'padding', min: 0, max: 4, by: 1, layer: 'user' },
    interval: { persist: 'menuTimeout', min: 15, max: 60, by: 1, layer: 'project' },
    combined: { do: ['pad', 'interval'] },
  },
  variables: { undoDepth: { kind: 'input', path: 'history.undo', type: 'number' } },
  segments: {
    saved: { template: 'padding={{ .padding.effective }} undo={{ .undoDepth }}' },
    write: { template: '{{ action "combined" "WRITE BOTH" }}' },
  },
  root: { h: ['saved', 'write'] },
}`;
const PROJECT = `{ globals: { menuTimeout: 30 } }\n`;

// [LAW:effects-at-boundaries] Refuse precisely one atomic file publication
// at the adapter, while leaving the real target readable after it fails.
// [LAW:behavior-not-structure] The signed compound click drives production
// planning, publishing, and shared config delivery. The held clock rules out
// a later poll updating either renderer during these assertions.
test.each(["restored", "unrestored"] as const)(
  "both renderers follow disk after a failed compound write is %s",
  async (restore) => {
    const { env } = prepareIsolatedDaemonEnv("ccb-rollback");
    const project = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "ccb-rollback-repo-")),
    );
    const userFile = path.join(
      env.XDG_CONFIG_HOME!,
      "cc-candybar",
      "config.json5",
    );
    const projectFile = path.join(project, ".cc-candybar.json5");
    const bundle = path.join(project, "worktree.mjs");
    let daemon: InWorkerDaemon | undefined;
    try {
      fs.mkdirSync(path.dirname(userFile), { recursive: true });
      fs.writeFileSync(userFile, USER);
      fs.writeFileSync(projectFile, PROJECT);
      fs.writeFileSync(bundle, "// in-process renderer entry");
      answerRepo(project, "approved", env);
      const writes: string[] = [];
      const clock = heldClock(new Date(), reportingClock);
      let failing = true;
      const running = startDaemon(env, {
        clock,
        writeConfigFile(file, text) {
          writes.push(file);
          if (
            failing &&
            (file === projectFile ||
              (file === userFile && text === USER && restore === "unrestored"))
          ) {
            throw new Error(
              `${file}: config publication forbidden by the fixture`,
            );
          }
          writeConfigFile(file, text);
        },
      });
      daemon = running;
      const draw = (alternate = false) =>
        frameRequest(running, {
          ...renderBody(alternate ? "observer" : "writer", project, {
            termCols: 300,
          }),
          env: alternate ? { CC_CANDYBAR_NAME: "worktree" } : {},
          ...(alternate && { client: { kind: "node", bundle, source: null } }),
        });
      const before = await draw();
      if (!textOf(before).includes("padding=1 undo=0")) {
        const warnings = await readDiagnostics(
          running,
          "writer",
          project,
          before,
        );
        throw new Error(
          `initial frame ${textOf(before)}: ${JSON.stringify(warnings.map(({ text }) => text))}`,
        );
      }
      expect(textOf(await draw(true))).toContain("padding=1 undo=0");
      const commit = linksOf(before).find(({ text }) => text === "WRITE BOTH");
      if (commit === undefined)
        throw new Error(`missing compound link in ${textOf(before)}`);
      await refusedClick(running, commit.url, "threw");
      expect(writes).toEqual([userFile, projectFile, userFile]);
      expect(fs.readFileSync(projectFile, "utf8")).toBe(PROJECT);
      const disk = fs.readFileSync(userFile, "utf8");
      if (restore === "restored") expect(disk).toBe(USER);
      else expect(disk).toContain("padding: 2");

      const padding = restore === "restored" ? 1 : 2;
      const [writer, observer] = await Promise.all([draw(), draw(true)]);
      expect(textOf(writer)).toContain(`padding=${padding} undo=0`);
      expect(textOf(observer)).toContain(`padding=${padding} undo=0`);
      const messages = (
        await readDiagnostics(running, "writer", project, writer)
      )
        .map(({ text }) => text)
        .join("\n");
      expect(messages).toContain(projectFile);
      if (restore === "unrestored") expect(messages).toContain(userFile);

      failing = false;
      // An unrelated hand edit made while compensation was failing survives retry.
      fs.writeFileSync(
        userFile,
        disk.replace("actions: {", "// unrelated\n  actions: {"),
      );
      await click(running, commit.url);
      expect(textOf(await draw())).toContain("padding=2 undo=1");
      expect(fs.readFileSync(userFile, "utf8")).toContain("// unrelated");
      expect(fs.readFileSync(projectFile, "utf8")).toContain("31");

      // The shared origin is observed just once for both renderers. Read the
      // drained log so the complete-rollback case also checks for extra work.
      await running.stop();
      daemon = undefined;
      const landings = logLines(env).filter((line) =>
        line.includes("config discovery why=landed"),
      );
      expect(landings).toEqual(
        Array.from({ length: restore === "unrestored" ? 3 : 1 }, () =>
          expect.stringContaining("followed=1 discovered=1 moved=1"),
        ),
      );
    } finally {
      await daemon?.stop();
      fs.rmSync(project, { recursive: true, force: true });
    }
  },
);

// [LAW:no-silent-failure] A config file a failed settings write left changed
// is never silent. This rig's compound write is left half made: the project
// file refuses its publication and the user file its restoration, as files
// made read-only would. As a real refusal does, each attempt's message names
// a staged file of its own. `unrestored` is each refusal of the user file's
// restoration, the failed write's own first.
const READ_ONLY = "EACCES: permission denied";
const bare = (text: string) => text.replace(/\s/g, "");
function halfMadeWrite() {
  const { env } = prepareIsolatedDaemonEnv("ccb-unrestored");
  const project = fs.realpathSync.native(testDir("ccb-unrestored-repo-"));
  const userFile = path.join(
    env.XDG_CONFIG_HOME!,
    "cc-candybar",
    "config.json5",
  );
  const projectFile = path.join(project, ".cc-candybar.json5");
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, USER);
  fs.writeFileSync(projectFile, PROJECT);
  answerRepo(project, "approved", env);
  const disk = { readOnly: true };
  const unrestored: string[] = [];
  let attempts = 0;
  const refusal = (file: string): Error =>
    Object.assign(
      new Error(`${READ_ONLY}, open '${file}.${++attempts}.tmp'`),
      { code: "EACCES" },
    );
  const start = () =>
    startDaemon(env, {
      clock: heldClock(new Date(), reportingClock),
      writeConfigFile(file, text) {
        if (disk.readOnly && file === projectFile) throw refusal(file);
        if (disk.readOnly && file === userFile && text === USER) {
          const refused = refusal(file);
          unrestored.push(refused.message);
          throw refused;
        }
        writeConfigFile(file, text);
      },
    });
  let daemon = start();
  const wide = { termCols: 300 };
  const draw = (session: string) =>
    frameRequest(daemon, renderBody(session, project, wide));
  // A viewer's messages that name the user's file and why it took no write,
  // without their wrapping, as a path wraps mid-word. Reading the viewer
  // clicks it open and closed: clicks that write no file, which retry the
  // restoration and go on whatever it came to.
  const refusedOn = async (session: string): Promise<string[]> => {
    const bar = await draw(session);
    const pages = await readDiagnostics(daemon, session, project, bar, wide);
    return pages
      .map(({ text }) => bare(text))
      .filter(
        (text) =>
          text.includes(bare(userFile)) && text.includes(bare(READ_ONLY)),
      );
  };
  return {
    env,
    disk,
    userFile,
    projectFile,
    unrestored,
    draw,
    refusedOn,
    get daemon() {
      return daemon;
    },
    // The host ends, and a new one starts over the same state directory.
    async restart() {
      await daemon.stop();
      daemon = start();
    },
  };
}

// [LAW:behavior-not-structure] Read from a session that never clicked, with
// no click after the failed write, since any click retries the restoration:
// its bar's indicator, and what its render's event says the frame met.
test("a write left unrestored stands on a bar that never clicked, before any further click", async () => {
  const rig = halfMadeWrite();
  expect(indicatorOf(await rig.draw("observer"))).toBeNull();
  const commit = linkTo(await rig.draw("writer"), "WRITE BOTH");
  await refusedClick(rig.daemon, commit, "threw");
  expect(fs.readFileSync(rig.userFile, "utf8")).toContain("padding: 2");

  expect(indicatorOf(await rig.draw("observer"))).toBe("⚠ 1");

  // The row is the file's, with the error that left it unrestored.
  await rig.daemon.stop();
  const shown = renderEventsOf(logLines(rig.env), "observer").at(-1);
  expect(shown).toContain("warn=store-unsaved");
  expect(shown).toContain(rig.userFile);
  expect(rig.unrestored).toHaveLength(1);
  expect(shown).toContain(rig.unrestored[0]);
});

// [LAW:behavior-not-structure] The host that left the write half made is gone.
// A new one over the same state directory draws a session that never clicks,
// and nobody clicks at all: its first frame, and what that render's event
// says the frame met.
test("a file left unrestored stands on a new host's first frame, for a session that never clicks", async () => {
  const rig = halfMadeWrite();
  const commit = linkTo(await rig.draw("writer"), "WRITE BOTH");
  await refusedClick(rig.daemon, commit, "threw");
  await rig.restart();

  expect(indicatorOf(await rig.draw("observer"))).toBe("⚠ 1");

  // The row is the file's, with the failure it was told by before the
  // restart.
  await rig.daemon.stop();
  const shown = renderEventsOf(logLines(rig.env), "observer").at(-1);
  expect(shown).toContain("warn=store-unsaved");
  expect(shown).toContain(rig.userFile);
  expect(rig.unrestored).toHaveLength(1);
  expect(shown).toContain(rig.unrestored[0]);
});

// [LAW:behavior-not-structure] Read from another session's viewer, the next
// click's own answer and the drained log, which are where a person finds it.
test("a restoration that keeps failing stays one row on every bar until it lands", async () => {
  const rig = halfMadeWrite();
  const commit = linkTo(await rig.draw("writer"), "WRITE BOTH");
  await refusedClick(rig.daemon, commit, "threw");
  expect(fs.readFileSync(rig.userFile, "utf8")).toContain("padding: 2");

  // The next click retries the restoration, which fails again, and is
  // itself told why it writes nothing.
  const retried = await clickAnswer(rig.daemon, commit);
  expect(saidOf(retried)).toContain(
    `a previous settings write still needs to restore ${rig.userFile}`,
  );
  expect(fs.readFileSync(rig.userFile, "utf8")).toContain("padding: 2");

  // A bar that never clicked shows one row, in the words of the failure that
  // left the file unrestored: the retries since failed the same way, so they
  // said nothing new. The clicking session's own click errors name the file
  // and the reason too, so its bar proves nothing here.
  const rows = await rig.refusedOn("observer");
  expect(rows).toEqual([expect.stringContaining(bare(rig.unrestored[0]!))]);
  await clickAnswer(rig.daemon, commit);
  expect(await rig.refusedOn("observer")).toEqual(rows);

  // The file takes writes again: the next click restores it, its row is
  // gone, and the click's own write lands on the restored file.
  rig.disk.readOnly = false;
  await click(rig.daemon, commit);
  expect(await rig.refusedOn("observer")).toEqual([]);
  expect(textOf(await rig.draw("writer"))).toContain("padding=2 undo=1");
  expect(fs.readFileSync(rig.projectFile, "utf8")).toContain("31");

  // Warned of in the log once, however many clicks retried it, and said
  // there again when it ended.
  await rig.daemon.stop();
  const lines = logLines(rig.env);
  expect(
    lines.filter(
      (line) =>
        line.includes(`[warn] ${rig.userFile} `) && line.includes(READ_ONLY),
    ),
  ).toHaveLength(1);
  expect(
    lines.filter((line) => line.includes(`[info] ${rig.userFile} is restored`)),
  ).toHaveLength(1);
});

test("a refused session-layer write restores the shared layer before retry", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-mixed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-mixed-"));
  const file = path.join(dir, "config.json5");
  const config = USER.replace(
    "combined: { do: ['pad', 'interval'] }",
    "pick: { settings: [{key:'shade', value:'muted'}] }, combined: { do: ['pad', 'pick'] }",
  ).replace(
    "padding={{ .padding.effective }}",
    "shade={{ .shade.effective }} padding={{ .padding.effective }}",
  );
  fs.writeFileSync(file, config);
  const storage = ephemeralSessionConfigs();
  let refuse = true;
  let view: WindowReader;
  let observe = false;
  const between: string[] = [];
  const daemon = startDaemon(env, {
    renderer: inProcessRenderer(renderer => ({
      async answer(input) {
        const output = await renderer.answer(input);
        if (observe && (input.event.kind === "config" || input.event.kind === "effect-done")) {
          const draw = view(sessionIdOf("mixed"), input, { gestures: ["left"], hover: null });
          if (draw) between.push(textOf(draw.frame));
        }
        return output;
      },
    }), undefined, { attach: read => { view = read; } }),
    sessionStorage: () => ({
      config: {
        ...storage,
        write(sid, text) {
          if (refuse) throw new Error("session publication failed");
          storage.write(sid, text);
        },
      },
    }),
  });
  try {
    const draw = () =>
      frameRequest(
        daemon,
        renderBody("mixed", dir, { termCols: 300 }, [
          "cc-candybar",
          "--config-only",
          file,
        ]),
      );
    const before = await draw();
    const link = linksOf(before).find((l) => l.text === "WRITE BOTH");
    if (!link) throw new Error(textOf(before));
    await refusedClick(daemon, link.url, "threw");
    expect(fs.readFileSync(file, "utf8")).toBe(config);
    expect(textOf(await draw())).toContain("padding=1 undo=0");
    expect(storage.read(sessionIdOf("mixed"))).toBeNull();
    refuse = false;
    observe = true;
    await click(daemon, link.url);
    expect(textOf(await draw())).toContain("shade=muted padding=2 undo=1");
    expect(storage.read(sessionIdOf("mixed"))).toContain("muted");
    expect(between.length).toBeGreaterThanOrEqual(2);
    expect(between[0]).toContain("padding=1 undo=0");
    expect(between.at(-1)).toContain("shade=muted padding=2 undo=1");
    for (const frame of between)
      expect(frame).toMatch(/shade=(?:muted padding=2 undo=1|(?!muted)\w+ padding=1 undo=0)/);
  } finally {
    await daemon.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
