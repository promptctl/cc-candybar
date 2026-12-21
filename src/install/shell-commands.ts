import fs from "node:fs";
import path from "node:path";
import type { Host } from "../host-facts.js";
import { candybarCommandIn } from "../package-layout.js";
import { canonical, executableOn, regularFileWith } from "../path-search.js";
import type { InstallChanges } from "./changes.js";

// [LAW:one-source-of-truth] Both names point straight to the statusline
// client. Package runners prepend temporary node_modules/.bin entries, so
// PATH can inform the user but cannot decide whether to create a command.
export function stageShellCommands(
  host: Host,
  dir: string,
  changes: InstallChanges,
): void {
  const bin = path.join(host.home, ".local", "bin");
  const target = candybarCommandIn(dir);
  const search = host.env.PATH?.split(path.delimiter)
    .filter((part) => !path.normalize(part).endsWith("/node_modules/.bin"))
    .join(path.delimiter);
  let refresh = false;
  let missing = false;
  for (const name of ["cc-candybar", "cndy"]) {
    const link = path.join(bin, name);
    const first = executableOn(name, search, (file) =>
      regularFileWith(file, fs.constants.X_OK),
    );
    if (fs.lstatSync(link, { throwIfNoEntry: false })) {
      if (canonical(link) !== canonical(target))
        changes.report(
          `Kept ${link}. To run the installed CLI directly, use ${target}.\n`,
          "stderr",
        );
    } else {
      changes.mkdir(bin);
      changes.addCommand(link, target);
      changes.report(`Linked ${link} → ${target}\n`);
      if (first) refresh = true;
    }
    const selected = executableOn(
      name,
      search,
      (file) => file === link || file === first,
    );
    if (selected === null) missing = true;
    else if (selected !== link && canonical(selected) !== canonical(target))
      changes.report(
        `${selected} takes precedence. Put ${bin} first on PATH.\n`,
        "stderr",
      );
  }
  if (missing && search !== undefined)
    changes.report(
      `Add ${bin} to PATH to use cc-candybar and cndy.\n`,
      "stderr",
    );
  if (refresh)
    changes.report(
      "If your shell cached the old command, run hash -r or open a new shell.\n",
    );
}
