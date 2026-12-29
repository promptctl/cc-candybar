import { FONT_ASSETS } from "../bar-window/fonts.js";
import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import fs from "node:fs";
import path from "node:path";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { InstallChanges } from "./changes.js";
import { macBinary, PROCESS_READER } from "./platforms.js";

const HELPER = "cc-candybar-window";
const REPORTER = "terminal-adapters/kitty_geometry.py";
export const WINDOW_ASSETS = [
  "index.html",
  "panel.js",
  "renderer.js",
  "terminal-engine.js",
  "panel.css",
  "pointer.css",
  ...FONT_ASSETS,
] as const;

export function installedWindowHelper(bundle: string): string | undefined {
  return macBinary(bundle, HELPER);
}

export function windowHelper(bundle: string): string {
  const helper = installedWindowHelper(bundle);
  if (helper) return helper;
  throw new Error(
    "Missing cc-candybar-window. Run just install-bar-window in a checkout or reinstall the macOS package.",
  );
}

export async function stageWindow(
  bundle: string,
  dir: string,
  changes: InstallChanges,
  launcher: Pick<Launcher, "launch">,
): Promise<void> {
  const source = windowHelper(bundle);
  const target = path.join(dir, "bin", HELPER);
  const digest = fs.readFileSync(source + ".source", "utf8");
  if (!/^[a-f0-9]{64}\n$/.test(digest))
    throw new Error(
      "Invalid native window source digest at " + source + ".source",
    );
  const verifies = async (file: string) =>
    (
      await launcher.launch({
        ...OWNER_CONTEXT,
        bin: "/usr/bin/codesign",
        args: [
          "--verify",
          "--strict",
          '-R=identifier "com.cccandybar.window"',
          file,
        ],
        category: "install.codesign",
      })
    ).ok;
  // [LAW:dataflow-not-control-flow] exception: replacing the executable revokes
  // its Accessibility approval, so one whose source and signed identity still
  // match is kept.
  if (
    !(
      fs.existsSync(target) &&
      readTextIfPresent(target + ".source") === digest &&
      (await verifies(target))
    )
  ) {
    if (!(await verifies(source)))
      throw new Error(
        "codesign failed verifying the window helper at " + source,
      );
    changes.replaceFile(target, fs.readFileSync(source), 0o755);
    changes.replaceFile(target + ".source", digest);
  }
  changes.replaceFile(
    path.join(dir, "bin", PROCESS_READER),
    fs.readFileSync(path.join(path.dirname(source), PROCESS_READER)),
    0o755,
  );
  const reporter = path.join(dir, "bin", REPORTER);
  changes.mkdir(path.dirname(reporter));
  changes.replaceFile(
    reporter,
    fs.readFileSync(path.join(path.dirname(source), REPORTER)),
    0o644,
  );
  const assets = path.join(path.dirname(bundle), "bar-window");
  await changes.replaceDir(
    path.join(dir, "dist", "bar-window"),
    async (stage) => {
      fs.mkdirSync(stage);
      for (const asset of WINDOW_ASSETS)
        fs.copyFileSync(path.join(assets, asset), path.join(stage, asset));
    },
  );
}
