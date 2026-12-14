// [LAW:verifiable-goals] candybar-host-renderer-x96a.u2t's done-when: in a
// project whose repository is approved, a setting saved to user, project and
// local in turn lands in each one's file, the bar draws the winning value after
// each, and git sees nothing of the local file. And which layer a click writes
// is the config's to say: a save that writes the user layer beside a stepper
// that writes the project's needs no code. Every click is a link the bar drew,
// found by its text and sent over the wire.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import JSON5 from "json5";
import os from "node:os";
import path from "node:path";

import { linksOf } from "../../src/click/read";
import { DOOR_CLOSE_GLYPH, DOOR_GLYPH } from "../../src/config/disclosure";
import { LAYER_ROLES } from "../../src/config/layer-role";
import {
  openFrameStream,
  type StreamEnd,
} from "../../src/daemon/client-frames";
import { textOf } from "../../src/render/frame";
import { HANDOFF_BUTTON } from "../../src/renderer/lane-handoff";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { click, linkTo, render, renderUntil } from "../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { answerRepo } from "../helpers/repo-approval";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually } from "../helpers/test-end";

jest.setTimeout(60_000);

const [A, B, C] = listResolvablePaletteNames().filter((t) => t !== "dusk");

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });

interface Case {
  readonly daemon: InWorkerDaemon;
  readonly sockPath: string;
  readonly project: string;
  readonly userFile: string;
  readonly projectFile: string;
  readonly localFile: string;
}

// A daemon over an approved repository, the user's config `config`.
async function withProject(
  config: string,
  body: (c: Case) => Promise<void>,
): Promise<void> {
  const { env, sockPath } = prepareIsolatedDaemonEnv("ccb-layers");
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-layers-repo-")),
  );
  git(project, "init", "-q");
  git(project, "commit", "-q", "--allow-empty", "-m", "root");
  answerRepo(project, "approved", env);
  const userFile = path.join(
    env.XDG_CONFIG_HOME!,
    "cc-candybar",
    "config.json5",
  );
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, config);
  const daemon = startDaemon(env);
  try {
    await body({
      daemon,
      sockPath,
      project,
      userFile,
      projectFile: path.join(project, ".cc-candybar.json5"),
      localFile: path.join(project, ".cc-candybar.local.json5"),
    });
  } finally {
    await daemon.stop();
    fs.rmSync(project, { recursive: true, force: true });
  }
}

// The globals a layer's file sets; none for a file that does not exist.
const globalsOf = (file: string): Record<string, unknown> =>
  fs.existsSync(file)
    ? ((
        JSON5.parse(fs.readFileSync(file, "utf8")) as {
          globals?: Record<string, unknown>;
        }
      ).globals ?? {})
    : {};

const SID = "save-layers";

// The levels the open save menu offers, as it draws them, lowest first.
const LEVELS: ReadonlySet<string> = new Set(LAYER_ROLES);
const levelsOffered = (frame: Parameters<typeof linksOf>[0]): string[] =>
  linksOf(frame)
    .map(({ text }) => text)
    .filter((text) => LEVELS.has(text));

async function draftWrap(
  daemon: InWorkerDaemon,
  project: string,
): Promise<void> {
  const draw = () => render(daemon, SID, project);
  await click(daemon, linkTo(await draw(), DOOR_GLYPH));
  await click(daemon, linkTo(await draw(), "⚙ config"));
  await click(daemon, linkTo(await draw(), "☑ wrap"));
}

// The bar draws the theme it renders, a link to pick each theme, and a save
// link per layer the session can write.
const ASKING = `{
  actions: {
    pickA: { set: "theme", to: "${A}" },
    pickB: { set: "theme", to: "${B}" },
    pickC: { set: "theme", to: "${C}" },
    keep: { save: true, layer: "ask" },
  },
  variables: {
    project: { kind: "input", path: "layers.project", type: "boolean", default: false },
    local: { kind: "input", path: "layers.local", type: "boolean", default: false },
  },
  segments: {
    shown: { template: 'THEME={{ .theme.effective }}' },
    picks: { template: '{{ action "pickA" "A" }} {{ action "pickB" "B" }} {{ action "pickC" "C" }}' },
    saves: {
      template: '{{ action "keep" "U" "user" }}{{ if .project }} {{ action "keep" "P" "project" }}{{ end }}{{ if .local }} {{ action "keep" "L" "local" }}{{ end }}',
    },
  },
  root: { h: ["shown", "picks", "saves"] },
}
`;

describe("save writes the layer it is asked for", () => {
  // A file that cannot be read is broken: it is never written over, and it
  // withdraws its own level alone. The save menu offers every level whose
  // file can be written, and the resets, which write the user's file, are
  // withdrawn.
  test("an unreadable user's file withdraws its own level from the save and the durable resets, and the other levels stay offered", async () => {
    await withProject(ASKING, async ({ daemon, project, userFile }) => {
      fs.rmSync(userFile);
      fs.mkdirSync(userFile);
      await draftWrap(daemon, project);

      const drafted = await render(daemon, SID, project);
      expect(textOf(drafted)).toContain("☐ wrap");
      const labels = linksOf(drafted).map(({ text }) => text);
      for (const label of ["↺", "⟲"]) {
        expect(labels).not.toContain(label);
      }
      await click(daemon, linkTo(drafted, "💾 save 1"));
      expect(levelsOffered(await render(daemon, SID, project))).toEqual([
        "project",
        "local",
      ]);
      expect(fs.statSync(userFile).isDirectory()).toBe(true);
    });
  });

  test("a reload that breaks the user's file keeps the draft, and the save offers the user's level again once the file reads", async () => {
    await withProject(ASKING, async ({ daemon, project, userFile }) => {
      await draftWrap(daemon, project);
      expect(textOf(await render(daemon, SID, project))).toContain("💾 save 1");
      fs.rmSync(userFile);
      fs.mkdirSync(userFile);
      const retained = await renderUntil(
        daemon,
        SID,
        project,
        (frame) => textOf(frame).includes("⚠"),
        "the broken user's file named over the current draft",
      );
      expect(textOf(retained)).toContain("☐ wrap");
      await click(daemon, linkTo(retained, "💾 save 1"));
      expect(levelsOffered(await render(daemon, SID, project))).toEqual([
        "project",
        "local",
      ]);
      fs.rmSync(userFile, { recursive: true });
      fs.writeFileSync(userFile, ASKING);
      await renderUntil(
        daemon,
        SID,
        project,
        (frame) => levelsOffered(frame).includes("user"),
        "the user's level offered again with the readable file",
      );
    });
  });

  test("edit mode offers one transaction Save in an approved project", async () => {
    await withProject(
      ASKING,
      async ({ daemon, project, userFile, projectFile }) => {
        const draw = () => render(daemon, SID, project);
        await click(daemon, linkTo(await draw(), DOOR_GLYPH));
        await click(daemon, linkTo(await draw(), "⚙ config"));
        await click(daemon, linkTo(await draw(), "☑ wrap"));
        await click(daemon, linkTo(await draw(), "✎ arrange"));

        const frame = await draw();
        expect(
          linksOf(frame).filter(({ text }) => text === "✓ save"),
        ).toHaveLength(1);
        fs.rmSync(userFile);
        fs.mkdirSync(userFile);
        const preserved = await renderUntil(
          daemon,
          SID,
          project,
          (f) => !linksOf(f).some(({ text }) => text === "✓ save"),
          "the edit preview without Save while its destination is unreadable",
        );
        expect(textOf(preserved)).not.toContain("⚙ config");
        expect(textOf(preserved)).toContain("↩ cancel");
        expect(textOf(preserved)).toContain("⚠");
        fs.rmSync(userFile, { recursive: true });
        fs.writeFileSync(userFile, ASKING);
        const ready = await renderUntil(
          daemon,
          SID,
          project,
          (f) => linksOf(f).some(({ text }) => text === "✓ save"),
          "the edit preview with Save after its destination returns",
        );
        await click(daemon, linkTo(ready, "✓ save"));
        expect(globalsOf(userFile)).toMatchObject({ autoWrap: false });
        expect(fs.existsSync(projectFile)).toBe(false);
      },
    );
  });

  test("the pane handoff explains when project config keeps the tmux pane chosen", async () => {
    await withProject(
      ASKING,
      async ({ daemon, project, projectFile, sockPath }) => {
        const checkedIn = '{ globals: { renderer: "tmux" } }';
        fs.writeFileSync(projectFile, checkedIn);
        git(project, "add", ".cc-candybar.json5");
        git(project, "commit", "-q", "-m", "enable the pane");
        await daemon.listen(sockPath);
        await render(daemon, SID, project);

        let sent = false;
        let ended: StreamEnd | null = null;
        const feed = openFrameStream(
          sockPath,
          SID,
          "pane",
          () => {
            sent = true;
          },
          (end) => {
            ended = end;
          },
        );
        try {
          await eventually(() => {
            if (ended !== null)
              throw new Error(
                `the pane stream ended: ${JSON.stringify(ended)}`,
              );
            return sent;
          }, "the project-enabled pane frame");
          const frame = await render(daemon, SID, project);
          expect(textOf(frame)).toContain(
            "tmux pane stays chosen by its config",
          );
          expect(linksOf(frame).map(({ text }) => text)).not.toContain(
            HANDOFF_BUTTON,
          );
          expect(fs.readFileSync(projectFile, "utf8")).toBe(checkedIn);
        } finally {
          feed.close();
        }
      },
    );
  });

  test("user, then project, then local: each lands in its own file, the bar draws the winner, and git sees no local file", async () => {
    await withProject(ASKING, async (c) => {
      const { daemon, project } = c;
      let frame = await render(daemon, SID, project);

      const pickAndSave = async (pick: string, save: string, theme: string) => {
        await click(daemon, linkTo(frame, pick));
        frame = await render(daemon, SID, project);
        await click(daemon, linkTo(frame, save));
        frame = await renderUntil(
          daemon,
          SID,
          project,
          (f) => textOf(f).includes(`THEME=${theme}`),
          `the bar drawing ${theme}`,
        );
      };

      await pickAndSave("A", "U", A!);
      expect(globalsOf(c.userFile)).toEqual({ palette: A });
      expect(fs.existsSync(c.projectFile)).toBe(false);

      await pickAndSave("B", "P", B!);
      expect(globalsOf(c.projectFile)).toEqual({ palette: B });
      expect(globalsOf(c.userFile)).toEqual({ palette: A });
      // The project's setting is shared by committing it.
      git(project, "add", ".cc-candybar.json5");
      git(project, "commit", "-q", "-m", "share the theme");

      await pickAndSave("C", "L", C!);
      expect(globalsOf(c.localFile)).toEqual({ palette: C });
      expect(globalsOf(c.projectFile)).toEqual({ palette: B });
      expect(globalsOf(c.userFile)).toEqual({ palette: A });
      expect(git(project, "status", "--porcelain")).toBe("");

      // The winner is the highest layer: without the local file, the
      // project's value is drawn again.
      fs.rmSync(c.localFile);
      await renderUntil(
        daemon,
        SID,
        project,
        (f) => textOf(f).includes(`THEME=${B}`),
        `the bar drawing the project's ${B}`,
      );
    });
  });

  test("a save that writes the user layer beside a stepper that writes the project's needs no code", async () => {
    const config = `{
  actions: {
    pickA: { set: "theme", to: "${A}" },
    keep: { save: true, layer: "user" },
    wider: { persist: "padding", min: 0, max: 4, by: 1, layer: "project" },
  },
  segments: {
    shown: { template: 'THEME={{ .theme.effective }}' },
    controls: { template: '{{ action "pickA" "A" }} {{ action "keep" "SAVE" }} {{ action "wider" "+" }}' },
  },
  root: { h: ["shown", "controls"] },
}
`;
    await withProject(config, async (c) => {
      const { daemon, project } = c;
      let frame = await render(daemon, SID, project);
      await click(daemon, linkTo(frame, "+"));
      expect(globalsOf(c.projectFile)).toEqual({ padding: expect.any(Number) });
      expect(globalsOf(c.userFile)).toEqual({});

      frame = await render(daemon, SID, project);
      await click(daemon, linkTo(frame, "A"));
      frame = await render(daemon, SID, project);
      await click(daemon, linkTo(frame, "SAVE"));
      await renderUntil(
        daemon,
        SID,
        project,
        (f) => textOf(f).includes(`THEME=${A}`),
        `the bar drawing ${A}`,
      );
      expect(globalsOf(c.userFile)).toEqual({ palette: A });
      expect(globalsOf(c.projectFile)).toEqual({ padding: expect.any(Number) });
    });
  });
});

// [LAW:verifiable-goals] candybar-settings-levels-3ljw.77h's done-when, on the
// real path: a config asks for its session's bar at each saved level by a
// level group, and each view draws that level's value with the session's
// unsaved pick on top, writes no file, keeps every save link, and closing the
// group draws every level again.
describe("a level group draws the bar at its level", () => {
  const [, , , D] = listResolvablePaletteNames().filter((t) => t !== "dusk");
  const VIEWING = `{
  globals: { palette: "${A}" },
  actions: {
    pickD: { set: "theme", to: "${D}" },
    keep: { save: true, layer: "ask" },
  },
  variables: {
    project: { kind: "input", path: "layers.project", type: "boolean", default: false },
    local: { kind: "input", path: "layers.local", type: "boolean", default: false },
  },
  segments: {
    shown: { template: 'THEME={{ .theme.effective }}' },
    picks: { template: '{{ action "pickD" "D" }}' },
    saves: {
      template: '{{ action "keep" "U" "user" }}{{ if .project }} {{ action "keep" "P" "project" }}{{ end }}{{ if .local }} {{ action "keep" "L" "local" }}{{ end }}',
    },
    note: { template: 'VIEWING' },
  },
  root: {
    kind: "container", direction: "vertical", children: [
      { h: ["shown", "picks", "saves"] },
      { kind: "group", name: "atUser", label: "AT-USER", level: "user", children: [{ kind: "segment", name: "note", id: "noteUser" }] },
      { kind: "group", name: "atProject", label: "AT-PROJECT", level: "project", children: [{ kind: "segment", name: "note", id: "noteProject" }] },
      { kind: "group", name: "atLocal", label: "AT-LOCAL", level: "local", children: [{ kind: "segment", name: "note", id: "noteLocal" }] },
    ],
  },
}
`;

  test("each level draws its own file's value under the session's pick, and writes nothing", async () => {
    await withProject(VIEWING, async (c) => {
      const { daemon, project } = c;
      fs.writeFileSync(c.projectFile, `{ globals: { palette: "${B}" } }`);
      fs.writeFileSync(c.localFile, `{ globals: { palette: "${C}" } }`);
      const files = [c.userFile, c.projectFile, c.localFile];
      const before = files.map((file) => fs.readFileSync(file, "utf8"));
      const draw = () => render(daemon, SID, project);
      const shows = async (theme: string) => {
        const frame = await renderUntil(
          daemon,
          SID,
          project,
          (f) => textOf(f).includes(`THEME=${theme}`),
          `the bar drawing ${theme}`,
        );
        // Every level the session can write is offered at every level.
        const text = textOf(frame);
        for (const save of [" U", " P", " L"]) expect(text).toContain(save);
        return frame;
      };

      await shows(C!);
      await click(daemon, linkTo(await draw(), "AT-USER ▸"));
      await shows(A!);
      await click(daemon, linkTo(await draw(), "AT-PROJECT ▸"));
      await shows(B!);
      await click(daemon, linkTo(await draw(), "AT-LOCAL ▸"));
      await shows(C!);
      // Closing the group lets the view go.
      await click(daemon, linkTo(await draw(), "AT-USER ▸"));
      await shows(A!);
      await click(daemon, linkTo(await draw(), "AT-USER ▾"));
      await shows(C!);

      // The unsaved pick is drawn over every level.
      await click(daemon, linkTo(await draw(), "D"));
      await shows(D!);
      for (const level of ["AT-USER", "AT-PROJECT"]) {
        await click(daemon, linkTo(await draw(), `${level} ▸`));
        await shows(D!);
      }

      expect(files.map((file) => fs.readFileSync(file, "utf8"))).toEqual(
        before,
      );
    });
  });
});

// [LAW:verifiable-goals] candybar-settings-levels-3ljw.t5c's done-when, on the
// real path through the bundled save menu: choosing a level draws the bar at
// it and writes nothing; its confirm writes every unsaved change to that
// level's file alone, without changing the bar, and leaves nothing unsaved;
// a project that sets its own value takes the bar back once the menu closes.
describe("the save menu saves to the level it shows", () => {
  const [, , , D] = listResolvablePaletteNames().filter((t) => t !== "dusk");
  const PICKING = `{
  globals: { palette: "${A}" },
  actions: { pickD: { set: "theme", to: "${D}" } },
  segments: {
    shown: { template: 'THEME={{ .theme.effective }}' },
    picks: { template: '{{ action "pickD" "D" }}' },
  },
  root: { h: ["shown", "picks"] },
}
`;

  const opened = async (c: Case) => {
    const { daemon, project } = c;
    fs.writeFileSync(c.projectFile, `{ globals: { palette: "${B}" } }`);
    const draw = () => render(daemon, SID, project);
    const shows = (theme: string) =>
      renderUntil(
        daemon,
        SID,
        project,
        (f) => textOf(f).includes(`THEME=${theme}`),
        `the bar drawing ${theme}`,
      );
    await shows(B!);
    await click(daemon, linkTo(await draw(), "D"));
    await shows(D!);
    await click(daemon, linkTo(await draw(), DOOR_GLYPH));
    await click(daemon, linkTo(await draw(), "💾 save 1"));
    return { draw, shows };
  };

  test("a level's confirm writes its file alone, the bar holds, and closing the menu draws the project's value", async () => {
    await withProject(PICKING, async (c) => {
      const { daemon } = c;
      const { draw, shows } = await opened(c);
      const projectBefore = fs.readFileSync(c.projectFile, "utf8");
      const userBefore = fs.readFileSync(c.userFile, "utf8");

      // Only the levels the session can write are offered.
      const menu = await draw();
      const labels = linksOf(menu).map(({ text }) => text);
      expect(labels).toEqual(
        expect.arrayContaining(["user", "project", "local"]),
      );

      // Choosing a level draws the bar at it, the pick on top, and writes
      // nothing.
      await click(daemon, linkTo(menu, "user"));
      const atUser = await shows(D!);
      expect(fs.readFileSync(c.userFile, "utf8")).toBe(userBefore);
      expect(fs.existsSync(c.localFile)).toBe(false);

      await click(daemon, linkTo(atUser, "✓ save to user"));
      expect(globalsOf(c.userFile)).toEqual({ palette: D });
      expect(fs.readFileSync(c.projectFile, "utf8")).toBe(projectBefore);
      expect(fs.existsSync(c.localFile)).toBe(false);
      // The bar does not change at the confirm, and nothing is unsaved.
      const confirmed = await draw();
      expect(textOf(confirmed)).toContain(`THEME=${D}`);
      expect(textOf(confirmed)).toContain("💾 save 0");

      // Closing the menu draws every level: the project's value is back.
      await click(daemon, linkTo(confirmed, DOOR_CLOSE_GLYPH));
      await shows(B!);
      await click(daemon, linkTo(await draw(), DOOR_GLYPH));
      expect(textOf(await draw())).not.toContain("💾 save");
    });
  });

  test("closing the menu without the confirm writes nothing and keeps the pick", async () => {
    await withProject(PICKING, async (c) => {
      const { daemon } = c;
      const { draw, shows } = await opened(c);
      const files = [c.userFile, c.projectFile];
      const before = files.map((file) => fs.readFileSync(file, "utf8"));

      await click(daemon, linkTo(await draw(), "user"));
      await shows(D!);
      await click(daemon, linkTo(await draw(), DOOR_CLOSE_GLYPH));
      // The whole bar, the pick still on top of the project's value.
      await shows(D!);
      expect(files.map((file) => fs.readFileSync(file, "utf8"))).toEqual(
        before,
      );
      expect(fs.existsSync(c.localFile)).toBe(false);
      await click(daemon, linkTo(await draw(), DOOR_GLYPH));
      expect(textOf(await draw())).toContain("💾 save 1");
    });
  });
});
