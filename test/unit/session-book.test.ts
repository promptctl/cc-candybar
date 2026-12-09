// The host's book of each session's durable context: what its file keeps and
// reads back, which request it keeps, and what a click finds in it.

import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import type { RenderRequest } from "../../src/daemon/foundations/protocol";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import {
  environmentKey,
  NOT_HEARD,
  type RegisteredEnvironment,
} from "../../src/daemon/foundations/session-env";
import { tmuxEnvOf } from "../../src/tmux-hint";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { TEST_ENV } from "../helpers/session-environment";
import { SESSION_BOOK_FILE, SessionBook } from "../../src/daemon/session-book";
import type { ListedSessionFileStorage } from "../../src/daemon/session-state-file";
import { heldStorage } from "../helpers/held-storage";
import type {
  CheckedRenderRequest,
  DurableContext,
} from "../../src/renderer-interface/request-context";
import { nothingHeard } from "../helpers/session-environment";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");

// A statusline request of `session` from `dir`, across the host's checkpoint:
// the request, and the environment the host keeps with it.
function checked(
  session: string,
  dir = "/p",
  { env = {}, ...observed }: Partial<RenderRequest> = {},
): { req: CheckedRenderRequest; registration: RegisteredEnvironment } {
  const checked = checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      hookData: {
        hook_event_name: "Status",
        session_id: session,
        transcript_path: `${dir}/transcript.jsonl`,
        cwd: dir,
        model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
        workspace: { current_dir: dir, project_dir: dir, added_dirs: [] },
      },
      args: ["cc-candybar"],
      cwd: dir,
      env,
      envKey: environmentKey(env),
      ...observed,
    },
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard("/nowhere/home"),
  );
  if (!checked.ok) throw new Error(checked.problems.join("; "));
  return checked;
}

const request = (...args: Parameters<typeof checked>): CheckedRenderRequest =>
  checked(...args).req;

// `book` hears a request, with the environment the checkpoint registered.
function hear(
  book: SessionBook,
  ...args: Parameters<typeof checked>
): CheckedRenderRequest {
  const { req, registration } = checked(...args);
  book.heard(req, registration);
  return req;
}

const durable = (dir: string): DurableContext => ({
  origin: { projectDir: dir, cwd: dir, target: { source: "search" } },
});

// A book's file in memory: what it holds when the book loads, and every save.
const storage = (held: ReadonlyMap<SessionId, DurableContext> = new Map()) =>
  heldStorage<DurableContext>({ kind: "ok", sessions: held });

const bookOver = (kept: ListedSessionFileStorage<DurableContext>): SessionBook =>
  new SessionBook(kept, () => {});

// A book over `kept`, loaded as the daemon serves.
function loaded(kept: ListedSessionFileStorage<DurableContext>): SessionBook {
  const book = bookOver(kept);
  book.load();
  return book;
}

// What a load of the file's text gives back.
const roundTrip = (value: DurableContext) =>
  SESSION_BOOK_FILE.parse(
    JSON.parse(JSON.stringify(SESSION_BOOK_FILE.record(value))),
  );

describe("the book's file", () => {
  test.each<DurableContext>([
    durable("/p"),
    {
      origin: {
        projectDir: "/p",
        cwd: "/p/sub",
        target: { source: "argument", path: "/x.json5" },
      },
    },
    {
      origin: {
        projectDir: "/p",
        cwd: "/p",
        target: { source: "argument-only", path: "/x.json5" },
      },
    },
    {
      origin: {
        projectDir: "/p",
        cwd: "/p",
        target: { source: "environment", path: "/x.json5" },
      },
      claudeConfigDir: "/u/.claude-x",
    },
  ])("%j reads back as it was kept", (value) => {
    expect(roundTrip(value)).toEqual({
      kind: "ok",
      value: { value, dropped: [] },
    });
  });

  test("a newer build's source beside a file leaves the file, its source unknown", () => {
    expect(
      SESSION_BOOK_FILE.parse({
        projectDir: "/p",
        cwd: "/p",
        configFile: "/x.json5",
        source: "workspace",
      }),
    ).toEqual({
      kind: "ok",
      value: {
        value: {
          origin: {
            projectDir: "/p",
            cwd: "/p",
            target: { source: "unknown", path: "/x.json5" },
          },
        },
        dropped: [],
      },
    });
  });

  test.each([
    ["no record", null, "is not the origin of a render"],
    [
      "no configFile",
      { projectDir: "/p", cwd: "/p", source: "search" },
      "is not the origin of a render",
    ],
    [
      "a relative project",
      { projectDir: "p", cwd: "/p", configFile: null },
      "holds a path that is not absolute",
    ],
    [
      "a relative config file",
      {
        projectDir: "/p",
        cwd: "/p",
        configFile: "x.json5",
        source: "argument",
      },
      "holds a path that is not absolute",
    ],
    [
      "a relative Claude Code directory",
      { projectDir: "/p", cwd: "/p", configFile: null, claudeConfigDir: "c" },
      "holds a path that is not absolute",
    ],
  ])("%s is refused", (_name, value, reason) => {
    expect(SESSION_BOOK_FILE.parse(value)).toEqual({ kind: "failed", reason });
  });

  test("what a client reports now is never kept", () => {
    const env = {
      ...TEST_ENV,
      CLAUDE_CONFIG_DIR: "/u/.claude-x",
      ...tmuxEnvOf({
        socket: "/tmp/tmux-1/default",
        pane: "%3",
        server: 1,
        truecolor: null,
      }),
    };
    const { saves, storage: kept } = storage();
    hear(loaded(kept), "s1", "/p", { env, termCols: 120 });
    expect(
      JSON.parse(
        JSON.stringify(SESSION_BOOK_FILE.record(saves.at(-1)!.get(S1)!)),
      ),
    ).toEqual({
      projectDir: "/p",
      cwd: "/p",
      configFile: null,
      source: "search",
      claudeConfigDir: "/u/.claude-x",
    });
  });
});

describe("the book", () => {
  test("a click finds a session heard since the start live, and one read back with no live part", () => {
    const book = bookOver(storage(new Map([[S2, durable("/q")]])).storage);
    book.load();
    const req = hear(book, "s1");
    expect(book.contextOf(S1, req)).toEqual({
      session: S1,
      durable: durable("/p"),
      live: req,
    });
    expect(book.contextOf(S2, null)).toEqual({
      session: S2,
      durable: durable("/q"),
      live: null,
    });
    expect(book.contextOf(sessionIdOf("never"), null)).toBeNull();
  });

  test("a session's environment is the one it last reported, held in memory and never saved", () => {
    const { storage: kept, saves } = storage(new Map([[S2, durable("/q")]]));
    const book = loaded(kept);
    hear(book, "s1", "/p", { env: { TOKEN: "old" } });
    hear(book, "s1", "/p", { env: { TOKEN: "secret" } });
    expect(book.environmentOf(S1)).toMatchObject({
      kind: "ok",
      value: { TOKEN: "secret" },
    });
    expect(JSON.stringify(saves.map((saved) => [...saved]))).not.toContain(
      "secret",
    );
    // Read back from the file alone, a session has no environment to run in.
    expect(book.environmentOf(S2)).toEqual(NOT_HEARD);
  });

  test("registration belongs to the reporting session and its lifetime in the book", () => {
    const { storage: kept, saves, evict } = storage();
    const book = loaded(kept);
    const reported = { TOKEN: "synthetic-private-value" };
    const registration = {
      key: "a".repeat(64),
      reported,
      projectDir: "/p",
      claudeConfigDir: undefined,
      execution: reported,
    };
    book.heard(request("s1"), registration);
    expect(book.reportedFor(S1, registration.key)).toBe(registration);
    expect(book.reportedFor(S2, registration.key)).toBeNull();
    expect(book.reportedFor(S1, "b".repeat(64))).toBeNull();
    const saved = JSON.stringify(saves.map((entry) => [...entry]));
    expect(saved).not.toContain(reported.TOKEN);
    expect(saved).not.toContain(registration.key);
    const restarted = loaded(storage(new Map([[S1, durable("/p")]])).storage);
    expect(restarted.reportedFor(S1, registration.key)).toBeNull();
    hear(book, "s1");
    expect(book.reportedFor(S1, registration.key)).toBeNull();
    book.heard(request("s1"), registration);
    evict(S1);
    expect(book.reportedFor(S1, registration.key)).toBeNull();
  });

  test("a session heard before the load keeps what it said over what the file holds", () => {
    const book = bookOver(
      storage(
        new Map([
          [S1, durable("/old")],
          [S2, durable("/q")],
        ]),
      ).storage,
    );
    hear(book, "s1", "/new");
    book.load();
    expect(book.contextOf(S1, null)?.durable).toEqual(durable("/new"));
    expect(book.contextOf(S2, null)?.durable).toEqual(durable("/q"));
  });

  test("a request that says what the book holds is not saved again", () => {
    const { storage: kept, saves } = storage();
    const book = loaded(kept);
    hear(book, "s1", "/p", { termCols: 80 });
    hear(book, "s1", "/p", { termCols: 120 });
    expect(saves).toHaveLength(1);
    hear(book, "s1", "/q");
    expect([...saves.at(-1)!]).toEqual([[S1, durable("/q")]]);
  });

  test("the load saves the merged book, so a save made before it never lands alone", () => {
    const { storage: kept, saves } = storage(new Map([[S2, durable("/q")]]));
    const book = bookOver(kept);
    hear(book, "s1", "/p");
    book.load();
    expect([...saves.at(-1)!]).toEqual([
      [S2, durable("/q")],
      [S1, durable("/p")],
    ]);
  });

  test("a request that moves only the Claude Code directory is saved again", () => {
    const { storage: kept, saves } = storage();
    const book = loaded(kept);
    hear(book, "s1", "/p");
    hear(book, "s1", "/p", {
      env: { ...TEST_ENV, CLAUDE_CONFIG_DIR: "/u/.claude-x" },
    });
    expect(saves).toHaveLength(2);
    expect([...saves.at(-1)!]).toEqual([
      [S1, { ...durable("/p"), claudeConfigDir: "/u/.claude-x" }],
    ]);
  });

  // The book reads back only absolute paths, so the checkpoint refuses a
  // project it could not: nothing is kept that a restart would drop.
  test("a request whose project directory is not absolute never reaches the book", () => {
    const refused = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData: {
          hook_event_name: "Status",
          session_id: "s1",
          transcript_path: "/p/transcript.jsonl",
          cwd: "/p",
          model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
          workspace: { current_dir: "/p", project_dir: "p", added_dirs: [] },
        },
        args: ["cc-candybar"],
        env: TEST_ENV,
        envKey: environmentKey(TEST_ENV),
        cwd: "/p",
      },
      { firstSightOfUnknownHookField: () => false },
      () => {},
      nothingHeard("/nowhere/home"),
    );
    expect(refused).toEqual({
      ok: false,
      problems: [`field 'workspace.project_dir' is not an absolute path: "p"`],
      deadline: { kind: "unstated" },
    });
  });

  test("a close flushes the file, and nothing heard after it is saved", async () => {
    const { storage: kept, saves, flushes } = storage();
    const book = loaded(kept);
    hear(book, "s1");
    await book.close();
    expect(flushes()).toBe(1);
    hear(book, "s2");
    expect(saves).toHaveLength(1);
  });

  test("nothing heard before the load is saved until the load has read the file", () => {
    const { storage: kept, saves } = storage();
    const book = bookOver(kept);
    hear(book, "s1");
    expect(saves).toHaveLength(0);
  });

  // [LAW:one-source-of-truth] The storage decides which sessions there are:
  // the book drops none for being many, and forgets one the storage removed.
  test("a session its storage removed is forgotten, and none is dropped for being many", () => {
    const kept = storage();
    const book = loaded(kept.storage);
    for (let i = 0; i < 300; i += 1)
      hear(book, `s${i}`, `/p${i}`);
    expect(book.contextOf(sessionIdOf("s0"), null)?.durable).toEqual(
      durable("/p0"),
    );
    kept.evict(sessionIdOf("s0"));
    expect(book.contextOf(sessionIdOf("s0"), null)).toBeNull();
    expect(book.holds(sessionIdOf("s0"))).toBe(false);
    expect(book.environmentOf(sessionIdOf("s0"))).toEqual(NOT_HEARD);
  });

  test("a request that says what the book holds of its session writes nothing", () => {
    const kept = storage();
    const book = loaded(kept.storage);
    hear(book, "s1", "/p1");
    const writes = kept.saves.length;
    hear(book, "s1", "/p1");
    expect(kept.saves).toHaveLength(writes);
  });
});
