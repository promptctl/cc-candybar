// [LAW:single-enforcer] The one drift check: a committed generated file must
// equal what its generator writes now. CI and `prepublishOnly` run it for
// each such file, so a change to what a file is generated from, without
// regenerating it, fails the PR rather than shipping a stale file. The fix
// is always the generator's command, never an edit to the file
// [LAW:one-source-of-truth].

import { readFileSync } from "node:fs";

export interface Generated {
  // What the check prints its verdict under.
  readonly label: string;
  // What the file holds, in words.
  readonly what: string;
  readonly file: string;
  // The command that writes the file.
  readonly command: string;
  // What the command writes now.
  readonly now: string;
}

// Whether the committed file is what its command writes now, said either way.
export function driftCheck({
  label,
  what,
  file,
  command,
  now,
}: Generated): boolean {
  // [LAW:no-silent-failure] An unreadable file throws its own error (ENOENT,
  // EACCES), never one this check relabels as stale.
  if (readFileSync(file, "utf8") === now) {
    console.log(`${label}: committed ${what} matches \`${command}\` output.`);
    return true;
  }
  console.error(
    `${label}: ${file} is stale (it differs from what \`${command}\` writes now).`,
  );
  console.error(`Run \`${command}\` and commit the result.`);
  return false;
}
