// [LAW:effects-at-boundaries] The user's answers to "run this repository's
// cc-candybar config?" on disk. The gate itself is pure (repo-gate.ts), and so
// is the question the bar asks (repo-question.ts); this is where the answers
// are kept, and it is the host's, because it opens the book.

import type { SessionId } from "../foundations/session-id.js";
import path from "node:path";
import {
  REPO_ANSWERS,
  withAnswer,
  type RepoAnswer,
  type RepoConfigBook,
} from "../../config/loader/repo-gate.js";
import { ok, type Asked } from "../../utils/outcome.js";
import { stateFile, type Planned, type StateFile } from "../state-file.js";

const REPO_CONFIGS_FILE = "repo-configs.json";
// The book's own folder. The daemon polls the book's path, so a hand edit
// (removing an entry to be asked again) reaches every bar.
const REPO_CONFIGS_DIR = "repo-configs";

// [LAW:one-source-of-truth] One book per user, under the state directory:
// an answer given in one session holds in every other, and after a restart.
export function repoConfigsDir(dir: string): string {
  return path.join(dir, REPO_CONFIGS_DIR);
}

export function repoConfigsPath(dir: string): string {
  return path.join(repoConfigsDir(dir), REPO_CONFIGS_FILE);
}

// [LAW:effects-at-boundaries] Stored answers name already resolved host
// directories. Separators and "." need no disk reads. A ".." would need to
// follow the preceding directory, which may be a symlink.
function storedDirectory(written: string): string | null {
  const dir = path.sep === "\\" ? written.replaceAll("/", path.sep) : written;
  if (
    !path.isAbsolute(dir) ||
    dir.includes("\0") ||
    dir.split(path.sep).includes("..")
  ) {
    return null;
  }
  // Formatting a parsed path removes the trailing separator except at a root.
  return path.format(path.parse(path.normalize(dir)));
}

// [LAW:parse-dont-validate] A project has one stored decision. An exact
// key keeps the answer earlier versions actually used. With only aliases,
// the entries must agree before the book can be used or edited.
function parseRepoConfigBook(doc: unknown): Asked<RepoConfigBook> {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return { kind: "failed", reason: "is not an object" };
  }
  const book = new Map<string, RepoAnswer>();
  for (const [written, value] of Object.entries(doc)) {
    const dir = storedDirectory(written);
    if (dir === null) {
      return {
        kind: "failed",
        reason: `has invalid project directory ${JSON.stringify(written)}: expected an absolute directory without ".." or NUL`,
      };
    }
    const answer = REPO_ANSWERS.find((known) => known === value);
    if (answer === undefined) {
      return {
        kind: "failed",
        reason: `answers ${JSON.stringify(written)} ${JSON.stringify(value)}, not ${REPO_ANSWERS.join(" or ")}`,
      };
    }
    if (written !== dir && Object.hasOwn(doc, dir)) continue;
    const prior = book.get(dir);
    if (prior !== undefined && prior !== answer) {
      return {
        kind: "failed",
        reason: `has conflicting answers for project directory ${JSON.stringify(dir)}`,
      };
    }
    book.set(dir, answer);
  }
  return ok(Object.fromEntries(book));
}

// [LAW:one-source-of-truth] The book in its folder is the answers.
export const repoConfigs = (
  dir: string,
  readText?: (file: string) => string | null,
): StateFile<RepoConfigBook> =>
  stateFile(repoConfigsPath(dir), {}, parseRepoConfigBook, readText);

// [LAW:single-enforcer] The repository at `dir` takes the answer. Every
// other entry stays as it is, including one kept under a worktree's own
// directory, which no ruling reads.
export function answering(
  book: RepoConfigBook,
  dir: string,
  answer: RepoAnswer,
): RepoConfigBook {
  return withAnswer(book, dir, answer);
}

// One repository's answer as a click gives it.
export interface Answer {
  readonly session: SessionId;
  readonly dir: string;
  readonly answer: RepoAnswer;
}

// [LAW:effects-at-boundaries] What answering `answers` in order makes of the
// book under `stateDir`: the disk changes and the messages emitted after
// those changes commit with the turn's config files.
export function answeredBook(
  stateDir: string,
  answers: readonly Answer[],
  readText: (file: string) => string | null,
): Planned<RepoConfigBook> & { readonly said: readonly string[] } {
  const said: string[] = [];
  const planned = repoConfigs(stateDir, readText).plan((current) =>
    answers.reduce((book, { session, dir, answer }) => {
      said.push(`repo-config: ${dir} ${answer} (session=${session})`);
      return answering(book, dir, answer);
    }, current),
  );
  return { ...planned, said };
}
