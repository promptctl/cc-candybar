// [LAW:one-source-of-truth] [LAW:one-type-per-behavior] The backup
// statusline's behaviour, from the one table both runtimes assert
// (test/fixtures/backup-statusline-cases.json): the native client's
// `format_backup_statusline` (rust-client/src/backup_statusline.rs) reads the
// same file, so a reading changed in one runtime fails the other's test.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatBackupStatusline } from "../../../src/render/backup-statusline";

interface Cases {
  readonly cases: readonly {
    readonly name: string;
    readonly hook: unknown;
    readonly row: string;
  }[];
}

const { cases } = JSON.parse(
  readFileSync(
    join(__dirname, "../..", "fixtures", "backup-statusline-cases.json"),
    "utf8",
  ),
) as Cases;

test.each(cases.map((c) => [c.name, c] as const))("%s", (_, { hook, row }) => {
  expect(formatBackupStatusline(hook)).toBe(row);
});
