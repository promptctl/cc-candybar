// [LAW:verifiable-goals] candybar-normal-app-lx3m.4w1's done-when, through the
// daemon's own request handling: with one file of the chain broken, the bar
// draws the current contents of every other file under a red ⚠ naming the
// broken file, the same in a running session and after a daemon restart, and
// a click that writes a file that loads lands. Every click is a link the bar
// drew, found by its text and sent over the wire.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import JSON5 from "json5";
import os from "node:os";
import path from "node:path";

import { DIAGNOSTIC_ERROR_COLORS } from "../../src/render/diagnostic-style";
import { textOf, type Frame } from "../../src/render/frame";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { click, linkTo, render, renderUntil } from "../helpers/daemon-e2e";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import { startDaemon } from "../helpers/in-worker-daemon";
import { answerRepo } from "../helpers/repo-approval";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";

jest.setTimeout(90_000);

const [A] = listResolvablePaletteNames().filter((t) => t !== "dusk");

// The user's file: a segment naming which version of the file the bar draws,
// and a theme pick with a save to the user's file.
const USER = (version: string) => `{
  actions: {
    pickA: { set: "theme", to: "${A}" },
    keep: { save: true, layer: "ask" },
  },
  segments: {
    mine: { template: 'USER=${version} THEME={{ .theme.effective }}' },
    ctl: { template: '{{ action "pickA" "A" }} {{ action "keep" "U" "user" }}' },
  },
  root: { h: ["mine", "ctl"] },
}
`;

// A teammate's project file whose segment reads a variable nothing declares.
const BROKEN_PROJECT = `{ segments: { theirs: { template: "{{ .nope }}" } }, root: { h: ["theirs"] } }`;

const SID = "broken-file";

// The indicator's run in a drawn bar: its text and colours.
function indicatorRun(frame: Frame) {
  return frame.rows
    .flatMap((row) => row.runs)
    .find((run) => run.text === indicatorOf(frame));
}

// The bar once it draws `version` of the user's file under one error, and the
// viewer's messages behind its indicator.
async function drawnBeside(
  daemon: Parameters<typeof render>[0],
  project: string,
  version: string,
) {
  const bar = await renderUntil(
    daemon,
    SID,
    project,
    (f) =>
      textOf(f).includes(`USER=${version}`) && indicatorOf(f) === "⚠ 1",
    `the user's file at ${version} drawn under one ⚠`,
  );
  const pages = await readDiagnostics(daemon, SID, project, bar);
  return { bar, messages: pages.map((p) => p.text) };
}

test("a broken project file leaves the user's file drawing as it stands, under a red ⚠ naming the project file, before and after a restart; a save to the user's file lands", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-broken");
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-broken-repo-")),
  );
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: project,
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "root");
  answerRepo(project, "approved", env);
  const userFile = path.join(env.XDG_CONFIG_HOME!, "cc-candybar", "config.json5");
  const projectFile = path.join(project, ".cc-candybar.json5");
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, USER("one"));
  fs.writeFileSync(projectFile, BROKEN_PROJECT);
  const namesProject = expect.arrayContaining([
    expect.stringMatching(
      new RegExp(`${projectFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*nope`),
    ),
  ]);
  try {
    const daemon = startDaemon(env);
    try {
      const first = await drawnBeside(daemon, project, "one");
      expect(first.messages).toEqual(namesProject);
      expect(indicatorRun(first.bar)).toMatchObject(DIAGNOSTIC_ERROR_COLORS);

      // The user's edit is drawn while the project file stays broken.
      fs.writeFileSync(userFile, USER("two"));
      const edited = await drawnBeside(daemon, project, "two");
      expect(edited.messages).toEqual(namesProject);

      // A click that writes the user's file lands beside the broken one.
      await click(daemon, linkTo(edited.bar, "A"));
      await click(daemon, linkTo(await render(daemon, SID, project), "U"));
      await renderUntil(
        daemon,
        SID,
        project,
        (f) => textOf(f).includes(`THEME=${A}`),
        `the bar drawing ${A} once saved`,
      );
      const saved = JSON5.parse(fs.readFileSync(userFile, "utf8")) as {
        globals?: Record<string, unknown>;
      };
      expect(saved.globals).toEqual({ palette: A });
      expect(fs.readFileSync(projectFile, "utf8")).toBe(BROKEN_PROJECT);
    } finally {
      await daemon.stop();
    }

    // A daemon started after the break draws the same bar.
    const restarted = startDaemon(env);
    try {
      const after = await drawnBeside(restarted, project, "two");
      expect(after.messages).toEqual(namesProject);
      expect(textOf(after.bar)).toContain(`THEME=${A}`);
    } finally {
      await restarted.stop();
    }
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});
