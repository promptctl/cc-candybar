// [LAW:locality-or-seam] What install does for Muse. Muse draws no
// statusline, so there is no command to set: install gives Muse a plugin
// whose session-start hook starts the feeder candybar ships for Muse
// (src/feeder/start.ts), so every Muse session is fed however it was started.
//
// Muse's side, as muse 1.5.1 behaves: a user-scope plugin's `SessionStart`
// hook runs once approved, at a session's start (the TUI's first prompt),
// after `/new` and on `muse resume`, in the session's directory, with Muse
// as its parent, and Muse kills the hook's process group when it returns
// (the feeder it starts leaves that group). A hook's argv word holding a `/`
// names a file inside the plugin, so the hook runs a script of the plugin's,
// and the script's bytes are part of what was approved: a script that
// changes is inactive until approved again, which this install does each
// time it runs. Both muse commands are idempotent. A hook runs in an
// environment of Muse's own: the home, the path, the locale, the user, the
// shell, the terminal, the temporary directory, the proxies and Muse's own
// plugin variables, and neither the XDG locations nor any of candybar's, so
// the feeder the hook starts reads every location at its default.

import fs from "node:fs";
import path from "node:path";

import { MUSE_AGENT_ID } from "../agents/muse.js";
import { museDataDir } from "../muse-feed/index.js";
import { OWNER_CONTEXT, span, whyFailed } from "../proc/launcher.js";
import { shellWord } from "../shell-word.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import { PACKAGE_VERSION } from "../version.js";
import type { Finish, InstallChanges } from "./changes.js";
import type { InstallWorld } from "./world.js";

export const MUSE_PLUGIN_ID = "cc-candybar";
const HOOK_SCRIPT = "hooks/feed.sh";
const MUSE_COMMAND_MS = span(60_000);

// [LAW:types-are-the-program] What giving an agent its hook came to.
export type HookInstall =
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly reason: string };

const manifest = (): string =>
  `${JSON.stringify(
    {
      schemaVersion: 1,
      name: MUSE_PLUGIN_ID,
      displayName: "cc-candybar",
      version: PACKAGE_VERSION,
      description:
        "Starts cc-candybar's feeder for each Muse session, so the session draws its bar.",
      compat: { source: "native", manifestDir: ".muse-plugin" },
      capabilities: {
        skills: [],
        commands: [],
        hooks: [
          {
            id: "feed",
            event: "SessionStart",
            command: ["sh", HOOK_SCRIPT],
            timeoutMs: 10_000,
          },
        ],
        mcpServers: [],
        reminders: [],
      },
    },
    null,
    2,
  )}\n`;

// The staged entry is one path across upgrades, so the script stays the
// bytes that were approved. `$PPID` is Muse, which runs the script.
const hookScript = (binPath: string): string =>
  `# cc-candybar: starts the feeder that draws this Muse session's bar.\n` +
  `exec ${shellWord(binPath)} feed ${MUSE_AGENT_ID} --for "$PPID"\n`;

// Writes the plugin into the install's own directory, among the install's
// file changes, and returns the step that hands it to Muse once the files
// stand; null on a machine without Muse. The step's failure is its value,
// never a throw: the statusline install stands either way.
export function musePluginStep(
  world: InstallWorld,
  supportDir: string,
  binPath: string,
  changes: InstallChanges,
): Finish<HookInstall> | null {
  if (!fs.existsSync(museDataDir(world.host))) return null;
  const dir = path.join(supportDir, "muse-plugin");
  for (const [file, text] of [
    [path.join(dir, ".muse-plugin", "plugin.json"), manifest()],
    [path.join(dir, HOOK_SCRIPT), hookScript(binPath)],
  ] as const)
    changes.writeText(file, readTextIfPresent(file), text);
  return async () => {
    for (const args of [
      ["plugins", "install", dir, "--scope", "user", "--json"],
      ["plugins", "approve", MUSE_PLUGIN_ID, "--json"],
    ]) {
      const run = await world.launcher.launch({
        ...OWNER_CONTEXT,
        bin: "muse",
        args,
        timeoutMs: MUSE_COMMAND_MS,
        category: "install.muse-plugin",
      });
      if (!run.ok)
        return {
          kind: "failed",
          reason: `muse ${args[0]} ${args[1]} failed (${whyFailed(run)}): ${(run.stderr.trim() || run.stdout.trim()).slice(0, 400)}`,
        };
    }
    changes.report(
      "Gave Muse the cc-candybar plugin and approved its hook, which starts each Muse session's feeder.\n",
    );
    return { kind: "installed" };
  };
}
