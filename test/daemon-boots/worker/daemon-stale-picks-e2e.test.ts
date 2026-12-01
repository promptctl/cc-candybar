// [LAW:verifiable-goals] A session's stale picks, through the daemon's own
// request handling: a session holds picks outside their settings' domains
// (seeded into its session-state file, as a theme since retired or a style
// the config stopped declaring leaves one), and every click is a link the bar
// drew.
//
// - Each stale pick draws what lies beneath it under a ⚠ naming the setting,
//   the spelling held, what it falls back to and what the setting can hold, with
//   its one repair on a line of its own: in the draw that reads the pick.
// - A reset releases the pick and writes no config file; "Pick another" opens
//   the setting's control and releases nothing; viewing releases nothing.
// - A step or pick moves from what the bar shows.
// - After save, save-preset or save-theme-default the bar keeps what was
//   saved when the domain returns; with no save, the pick comes back.
// - A staged value above a stale pick warns of nothing.
//
// A placement's pick is an open edit's own and never reaches the session
// file, so a stale one cannot be seeded here; test/configure-mode.test.ts
// holds those inside an edit.

import fs from "node:fs";
import JSON5 from "json5";
import os from "node:os";
import path from "node:path";

import { DOOR_GLYPH } from "../../../src/config/disclosure";
import { settingMenuPath } from "../../../src/config/menu-places";
import { textOf, type Frame } from "../../../src/render/frame";
import { linksOf } from "../../../src/click/read";
import { effectsOf } from "../../helpers/click";
import { click, linkTo, render } from "../../helpers/daemon-e2e";
import {
  indicatorOf,
  pageOf,
  readDiagnostics,
  viewerLink,
} from "../../helpers/diagnostics-viewer";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { until } from "../../../scripts/lib/until";

jest.setTimeout(90_000);

// The config, with `vapor` declared or not: the domain that leaves and comes
// back. `globals` is what lies beneath the session's picks.
const configWith = (
  vapor: boolean,
  globals: Record<string, unknown> = { padding: 1 },
) => ({
  globals,
  styles: vapor ? { vapor: { hueShift: 90 } } : {},
  presets: { roomy: { globals: { padding: 3 } } },
  actions: {
    padUp: { set: "padding", min: 0, max: 16, by: 1 },
    keep: { save: true },
    asPreset: { preset: "save" },
    asThemeDefault: { themeDefault: "save" },
  },
  segments: {
    shown: {
      template:
        "THEME={{ .theme.effective }} STYLE={{ .style.effective }} PRESET={{ .preset.effective }} PAD={{ .padding.effective }} FX={{ .effect.effective }}",
    },
    ctl: {
      template:
        '{{ action "padUp" "[pad+]" }} {{ action "keep" "[save]" }} {{ action "asPreset" "[as-preset]" }} {{ action "asThemeDefault" "[as-default]" }}',
    },
  },
  root: { h: ["shown", "ctl"] },
});

interface Rig {
  readonly daemon: InWorkerDaemon;
  readonly project: string;
  readonly userFile: string;
}

async function withDaemon(
  seeded: Record<string, Record<string, string>>,
  body: (rig: Rig) => Promise<void>,
  config: object = configWith(false),
): Promise<void> {
  const { env, stateDir } = prepareIsolatedDaemonEnv("ccb-stale");
  const userFile = path.join(
    env.XDG_CONFIG_HOME!,
    "cc-candybar",
    "config.json5",
  );
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, JSON.stringify(config));
  fs.writeFileSync(
    path.join(stateDir, "session-state.json"),
    JSON.stringify(seeded),
  );
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-stale-project-")),
  );
  const daemon = startDaemon(env);
  try {
    await body({ daemon, project, userFile });
  } finally {
    await daemon.stop();
    fs.rmSync(project, { recursive: true, force: true });
  }
}

const draw = (rig: Rig, sid: string): Promise<Frame> =>
  render(rig.daemon, sid, rig.project);

async function messagesOf(rig: Rig, sid: string): Promise<string[]> {
  const bar = await draw(rig, sid);
  return (await readDiagnostics(rig.daemon, sid, rig.project, bar)).map(
    (page) => page.text,
  );
}

const isStaleAbout = (message: string, setting: string) =>
  message.startsWith(`⚠ Setting ${setting} holds`);
const staleAbout = (messages: readonly string[], setting: string) =>
  messages.filter((m) => isStaleAbout(m, setting));

// The viewer, left open on the stale ⚠ about `setting`: the frame a person
// clicks its repair in.
async function viewing(rig: Rig, sid: string, setting: string): Promise<Frame> {
  await click(rig.daemon, viewerLink(await draw(rig, sid), "open")!.url);
  for (;;) {
    const shown = await draw(rig, sid);
    const page = pageOf(shown);
    if (isStaleAbout(page.text, setting)) return shown;
    const [at, of] = page.position.split("/").map(Number);
    if (at! >= of!) throw new Error(`no stale ⚠ about ${setting}`);
    await click(rig.daemon, viewerLink(shown, "›")!.url);
  }
}

// Into edit mode, through the settings door.
async function arrange(rig: Rig, sid: string): Promise<void> {
  await click(rig.daemon, linkTo(await draw(rig, sid), DOOR_GLYPH));
  await click(rig.daemon, linkTo(await draw(rig, sid), "✎ arrange"));
}

// Lay `vapor` back into the user's file, whatever the saves wrote there.
function declareVapor(userFile: string): void {
  const file = JSON5.parse(fs.readFileSync(userFile, "utf8")) as {
    styles?: Record<string, unknown>;
  };
  fs.writeFileSync(
    userFile,
    JSON.stringify({
      ...file,
      styles: { ...file.styles, vapor: { hueShift: 90 } },
    }),
  );
}

const ALL = "stale-all";
const RETIRED = "stale-retired";
const STAGED = "stale-staged";

describe("a pick its setting cannot hold", () => {
  test("draws what lies beneath it, under one ⚠ per pick that decided with its one repair, and every reader agrees", async () => {
    await withDaemon(
      {
        [ALL]: {
          theme: "no-such-theme",
          style: "vapor",
          preset: "gone",
          effect: "glitter",
          endcaps: "bogus",
          padding: "99",
        },
        [RETIRED]: { theme: "dark" },
        [STAGED]: { endcaps: "bogus" },
      },
      async (rig) => {
        // The session's first draw: the ⚠ is of the picks that draw reads.
        const bar = await draw(rig, ALL);
        const text = textOf(bar);
        // Each reader shows what the bar wears: the label, the placement.
        expect(text).toContain("STYLE=none");
        expect(text).toContain("PRESET=default");
        expect(text).toContain("PAD=1");
        // One ⚠ per stale pick that decides.
        expect(indicatorOf(bar)).toBe("⚠ 6");
        const messages = await messagesOf(rig, ALL);
        const [theme] = staleAbout(messages, "theme");
        expect(theme).toMatch(
          /holds "no-such-theme", which it cannot hold, so it falls back to "[a-z-]+"\. It can hold one of \d+ values, such as /,
        );
        // The themes are a live domain: its one repair is another pick.
        expect(theme).toMatch(/\. \[Pick another\]$/);
        expect(theme).not.toContain("[Reset");
        // The label names the theme the message says the setting falls back to.
        const wears = /so it falls back to "([^"]+)"/.exec(theme!)![1];
        expect(text).toContain(`THEME=${wears}`);
        // A fixed domain's one repair is a reset naming what lies beneath.
        expect(staleAbout(messages, "style")[0]).toMatch(
          /holds "vapor", which it cannot hold, so it falls back to "none"\. It can hold one of "none".*\. \[Reset to none\]$/,
        );
        expect(staleAbout(messages, "preset")[0]).toMatch(
          /holds "gone", which it cannot hold, so it falls back to "default"\. It can hold one of "default", "compact".*\. \[Reset to default\]$/,
        );
        expect(staleAbout(messages, "effect")[0]).toMatch(
          /holds "glitter".*\. \[Reset to none\]$/,
        );
        expect(staleAbout(messages, "endcaps")[0]).toMatch(
          /holds "bogus".*\. \[Reset to [a-z]+\]$/,
        );
        expect(staleAbout(messages, "padding")[0]).toMatch(
          /holds "99", which it cannot hold, so it falls back to "1"\. It can hold an integer from 0 to 16\. \[Reset to 1\]$/,
        );
        // One repair each, and none of them a save.
        for (const message of messages) {
          expect(message.match(/\[(Reset to|Pick another)/g)).toHaveLength(1);
          expect(message).not.toMatch(/\bsave\b/i);
        }
        // Reading every ⚠ released nothing: the same six, repairs and all.
        expect(indicatorOf(await draw(rig, ALL))).toBe("⚠ 6");
        expect(await messagesOf(rig, ALL)).toEqual(messages);

        // A retired theme names its successor.
        const [retired] = staleAbout(await messagesOf(rig, RETIRED), "theme");
        expect(retired).toContain('holds "dark"');
        expect(retired).toContain('"dark" was retired; write "textual-dark"');

        // Edit mode stages endcaps over the session's pick: it decided
        // nothing, so it warns of nothing.
        await arrange(rig, STAGED);
        expect(staleAbout(await messagesOf(rig, STAGED), "endcaps")).toEqual(
          [],
        );

        // A step moves from what the bar shows: padding 1 → 2. The pick it
        // lands is one the setting holds, so its ⚠ is gone from the next draw.
        await click(rig.daemon, linkTo(await draw(rig, ALL), "[pad+]"));
        const stepped = await draw(rig, ALL);
        expect(textOf(stepped)).toContain("PAD=2");
        expect(indicatorOf(stepped)).toBe("⚠ 5");
      },
    );
  });
});

const RESET = "stale-reset";
// Holds the style RESET releases, and keeps it: what a held pick does when its
// domain returns.
const KEPT = "stale-kept";
const PICKED = "stale-pick-another";
const EDITING = "stale-pick-in-edit";
const RULED = "stale-ruled";

describe("the repair a stale ⚠ offers", () => {
  test("a reset releases the pick: every reader shows what lies beneath, the next draw has no ⚠ for it, and no config file is written", async () => {
    await withDaemon(
      {
        [RESET]: { padding: "99", style: "vapor" },
        [KEPT]: { style: "vapor" },
      },
      async (rig) => {
        const before = fs.readFileSync(rig.userFile, "utf8");
        expect(indicatorOf(await draw(rig, RESET))).toBe("⚠ 2");

        const shown = await viewing(rig, RESET, "padding");
        await click(rig.daemon, linkTo(shown, "[Reset to 1]"));
        // The very next draw: the bar again, without the padding ⚠.
        const after = await draw(rig, RESET);
        expect(textOf(after)).toContain("PAD=1");
        expect(indicatorOf(after)).toBe("⚠ 1");
        expect(staleAbout(await messagesOf(rig, RESET), "padding")).toEqual([]);
        // The setting's own control shows what the bar draws. Its tab wears
        // a mark while the config file sets a setting on it, as this one does.
        await click(rig.daemon, linkTo(await draw(rig, RESET), DOOR_GLYPH));
        const tab = linksOf(await draw(rig, RESET)).find(({ text }) =>
          text.startsWith(settingMenuPath("padding")),
        )!;
        await click(rig.daemon, tab.url);
        expect(textOf(await draw(rig, RESET))).toContain("◀ padding 1 ▶");
        await click(rig.daemon, linkTo(await draw(rig, RESET), "✖"));

        await click(
          rig.daemon,
          linkTo(await viewing(rig, RESET, "style"), "[Reset to none]"),
        );
        const clean = await draw(rig, RESET);
        expect(textOf(clean)).toContain("STYLE=none");
        expect(indicatorOf(clean)).toBeNull();
        expect(fs.readFileSync(rig.userFile, "utf8")).toBe(before);

        // Released, not hidden: the domain returns and the pick does not.
        declareVapor(rig.userFile);
        await until(
          async () => textOf(await draw(rig, KEPT)).includes("STYLE=vapor"),
          "the config that declares vapor to load",
        );
        expect(textOf(await draw(rig, RESET))).toContain("STYLE=none");
      },
    );
  });

  test("a stale theme's Pick another opens the theme's control and releases nothing; a pick there clears the ⚠", async () => {
    const stale = { theme: "no-such-theme" };
    await withDaemon({ [PICKED]: stale, [EDITING]: stale }, async (rig) => {
      const before = fs.readFileSync(rig.userFile, "utf8");
      // The themes a frame offers, each a link that picks it.
      const themesOf = (frame: Frame) =>
        linksOf(frame).flatMap(({ url }) =>
          effectsOf(url).flatMap((e) =>
            e.verb === "set-state" && e.args[1] === "theme"
              ? [{ url, theme: e.args[2]! }]
              : [],
          ),
        );
      const shown = await viewing(rig, PICKED, "theme");
      await click(rig.daemon, linkTo(shown, "[Pick another]"));
      // The bar again, with the theme's options in front of the user.
      const opened = await draw(rig, PICKED);
      const wears = /THEME=(\S+)/.exec(textOf(opened))![1];
      const themes = themesOf(opened);
      expect(themes.length).toBeGreaterThan(1);
      // The pick is still stored: its ⚠ stands, repair and all.
      expect(indicatorOf(opened)).toBe("⚠ 1");
      const [still] = staleAbout(await messagesOf(rig, PICKED), "theme");
      expect(still).toMatch(/holds "no-such-theme".*\[Pick another\]$/);

      const another = themes.find(({ theme }) => theme !== wears)!;
      await click(rig.daemon, another.url);
      const picked = await draw(rig, PICKED);
      expect(textOf(picked)).toContain(`THEME=${another.theme}`);
      expect(indicatorOf(picked)).toBeNull();

      // From inside an edit the click lands on the same options.
      await arrange(rig, EDITING);
      await click(
        rig.daemon,
        linkTo(await viewing(rig, EDITING, "theme"), "[Pick another]"),
      );
      expect(themesOf(await draw(rig, EDITING)).length).toBeGreaterThan(1);
      expect(fs.readFileSync(rig.userFile, "utf8")).toBe(before);
    });
  });

  test("a pick over a rule in the config resets to the rule", async () => {
    await withDaemon(
      { [RULED]: { style: "vapor" } },
      async (rig) => {
        const bar = await draw(rig, RULED);
        expect(textOf(bar)).toContain("STYLE=muted");
        expect(indicatorOf(bar)).toBe("⚠ 1");
        const shown = await viewing(rig, RULED, "style");
        expect(pageOf(shown).text).toMatch(
          /holds "vapor", which it cannot hold, so it falls back to the config's rule\. It can hold one of "none".*\. \[Reset to the config's rule\]$/,
        );
        await click(rig.daemon, linkTo(shown, "[Reset to the config's rule]"));
        const after = await draw(rig, RULED);
        expect(textOf(after)).toContain("STYLE=muted");
        expect(indicatorOf(after)).toBeNull();
      },
      configWith(false, {
        padding: 1,
        style: `{{ if eq .session.id "${RULED}" }}muted{{ else }}none{{ end }}`,
      }),
    );
  });
});

const SAVED = "stale-save";
const PRESET_SAVED = "stale-save-preset";
const DEFAULT_SAVED = "stale-save-theme-default";
const UNSAVED = "stale-unsaved";

describe("a stale pick and the domain that returns", () => {
  test("after any save the bar keeps what was saved; with no save the pick comes back", async () => {
    await withDaemon(
      Object.fromEntries(
        [SAVED, PRESET_SAVED, DEFAULT_SAVED, UNSAVED].map((sid) => [
          sid,
          { style: "vapor" },
        ]),
      ),
      async (rig) => {
        for (const sid of [SAVED, PRESET_SAVED, DEFAULT_SAVED, UNSAVED]) {
          const bar = await draw(rig, sid);
          expect(textOf(bar)).toContain("STYLE=none");
          expect(staleAbout(await messagesOf(rig, sid), "style")).toHaveLength(
            1,
          );
        }
        await click(rig.daemon, linkTo(await draw(rig, SAVED), "[save]"));
        await click(
          rig.daemon,
          linkTo(await draw(rig, PRESET_SAVED), "[as-preset]"),
        );
        await click(
          rig.daemon,
          linkTo(await draw(rig, DEFAULT_SAVED), "[as-default]"),
        );

        declareVapor(rig.userFile);
        await until(
          async () =>
            textOf(await render(rig.daemon, UNSAVED, rig.project)).includes(
              "STYLE=vapor",
            ),
          "the unsaved pick to come back with its domain",
        );
        for (const sid of [SAVED, PRESET_SAVED, DEFAULT_SAVED]) {
          const bar = await draw(rig, sid);
          expect(textOf(bar)).toContain("STYLE=none");
          expect(staleAbout(await messagesOf(rig, sid), "style")).toEqual([]);
        }
        expect(staleAbout(await messagesOf(rig, UNSAVED), "style")).toEqual([]);
      },
    );
  });
});
