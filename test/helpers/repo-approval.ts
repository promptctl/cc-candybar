// [LAW:single-enforcer] A test's answer for a repository's cc-candybar config,
// recorded in the state directory the caller names, the one the daemon or
// discovery under test reads, through the daemon's own recording, so no test
// spells the book's path or shape.

import { writeStatePlan } from "./state-file";
import fs from "node:fs";
import {
  answering,
  type Recorded,
  repoConfigs,
} from "../../src/daemon/config-discovery/repo-configs";
import type { StateFile } from "../../src/daemon/state-file";
import { ok, type Asked } from "../../src/utils/outcome";
import type { RepoAnswer, RepoConfigBook } from "../../src/config/loader/repo-gate";

export function answerRepo(
  state: string,
  dir: string,
  answer: RepoAnswer = "approved",
): void {
  const filed = recordAnswer(
    repoConfigs(state),
    fs.realpathSync.native(dir),
    answer,
  );
  if (filed.kind === "failed") throw new Error(filed.reason);
}

export function recordAnswer(
  store: StateFile<RepoConfigBook>,
  dir: string,
  answer: RepoAnswer,
): Asked<Recorded> {
  let recorded: Recorded = { superseded: [], absent: [], unchecked: [] };
  const filed = writeStatePlan(store.plan((book) => {
    const answered = answering(book, dir, answer);
    recorded = answered.recorded;
    return answered.book;
  }));
  return filed.kind === "failed" ? filed : ok(recorded);
}
