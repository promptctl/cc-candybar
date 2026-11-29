// [LAW:behavior-not-structure] The session book, saved through its own file
// and read back by a fresh book, evicts the session written longest ago.
// Ids that look numeric keep their place among UUIDs; an array index, which a
// record would list first, never enters (test/session-id.test.ts), and a file
// holding one drops that entry by name.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  sessionIdOf,
  type SessionId,
} from "../src/daemon/foundations/session-id";
import { PROTOCOL_VERSION } from "../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../src/daemon/render-checkpoint";
import { SESSION_BOOK_FILE, SessionBook } from "../src/daemon/session-book";
import { SessionFile } from "../src/daemon/session-state-file";
import {
  reportText,
  type StoreReport,
} from "../src/daemon/foundations/stored-file";
import type { CheckedRenderRequest } from "../src/renderer-interface/request-context";
import { systemTimekeeper } from "../scripts/lib/system-clock";
import { TEST_ENV, TEST_ENVIRONMENT } from "./helpers/session-environment";

// The sessions in the order they are written, oldest first: number-like ids
// that are no array index among UUIDs, then as many more as a bound needs.
const WRITTEN = [
  "07",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e01",
  "1e3",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e02",
  "4294967295",
  "6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1e03",
];
const idsOf = (count: number): SessionId[] =>
  [
    ...WRITTEN,
    ...Array.from({ length: count - WRITTEN.length }, (_, i) => `session-${i}`),
  ].map(sessionIdOf);
// The session written after the file is read back.
const NEWEST = sessionIdOf("6a1f9a52-3c1e-4d7b-9e0a-2f4b8c6d1eff");

let dir: string;
let file: string;
const log = (): void => {};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-session-files-order-"));
  file = path.join(dir, "store.json");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// [LAW:behavior-not-structure] A key no save can write, so this file alone is
// written by hand.
const writtenByHand = (record: Readonly<Record<string, unknown>>): void =>
  fs.writeFileSync(file, JSON.stringify(record));

// What the bar says of the file's load.
const saidOf = (loads: readonly StoreReport[]): string[] =>
  loads.flatMap((report) =>
    report.file === file ? [reportText(report) ?? ""] : [],
  );

const droppedKey = (
  loads: readonly StoreReport[],
  store: string,
  key: string,
) =>
  expect(saidOf(loads)).toEqual([
    `${store} (${file}): the load dropped what this build does not read: a session (session id is ${JSON.stringify(key)}, an array index, which is never a session id) in ${JSON.stringify(key)}`,
  ]);

describe("the session book's file", () => {
  // A statusline request of `session`, across the host's checkpoint.
  const request = (session: SessionId): CheckedRenderRequest => {
    const checked = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: {
          hook_event_name: "Status",
          session_id: session,
          transcript_path: "/p/transcript.jsonl",
          cwd: "/p",
          model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
          workspace: { current_dir: "/p", project_dir: "/p", added_dirs: [] },
        },
        args: ["cc-candybar"],
        cwd: "/p",
        env: TEST_ENV,
      },
      { firstSightOfUnknownHookField: () => false },
      () => {},
      "/nowhere/home",
    );
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    return checked.req;
  };
  const bookOver = () => {
    const book = new SessionBook(
      new SessionFile(SESSION_BOOK_FILE, file, systemTimekeeper, 0, log),
      systemTimekeeper,
      () => {},
    );
    return { book, loads: [book.load()] };
  };
  const known = (book: SessionBook, id: SessionId): boolean =>
    book.contextOf(id, null) !== null;

  test("read back full, the book drops the session heard longest ago", async () => {
    // The book holds 256 sessions.
    const ids = idsOf(256);
    const { book: first } = bookOver();
    for (const id of ids) first.heard(request(id), TEST_ENVIRONMENT);
    await first.close();

    const { book: second } = bookOver();
    second.heard(request(NEWEST), TEST_ENVIRONMENT);
    expect(known(second, ids[0]!)).toBe(false);
    for (const id of ids.slice(1)) expect(known(second, id)).toBe(true);
    await second.close();
  });

  test("a key that is an array index is dropped by name", async () => {
    writtenByHand({
      a: SESSION_BOOK_FILE.record({
        origin: { projectDir: "/a", cwd: "/a", target: { source: "search" } },
      }),
      "7": SESSION_BOOK_FILE.record({
        origin: { projectDir: "/7", cwd: "/7", target: { source: "search" } },
      }),
    });
    const { book, loads } = bookOver();
    expect(known(book, sessionIdOf("a"))).toBe(true);
    droppedKey(loads, "Session book", "7");
    await book.close();
  });
});
