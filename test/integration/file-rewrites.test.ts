import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RewriteRecovery,
  setAside,
  writeConfigFile,
  writeRevisions,
  type RestorationStanding,
  type WriteConfigFile,
} from "../../src/daemon/file-rewrites";
import { FILES_ONLY, recoveryOver } from "../helpers/file-rewrites";

let dir: string;
let umask: number;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-file-rewrites-"));
  umask = process.umask(0o022);
});
afterEach(() => {
  process.umask(umask);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a failed batch restores the contents and permissions of a removed file", () => {
  const privateFile = path.join(dir, "private.json5");
  const blocked = path.join(dir, "blocked.json5");
  const original = "{ privateSetting: true }\n";
  fs.writeFileSync(privateFile, original, { mode: 0o600 });
  const refused = new Error("the second file could not be published");
  let removed = false;
  const result = writeRevisions(
    {
      rewrites: [
        { file: privateFile, was: original, will: null },
        { file: blocked, was: null, will: "{}\n" },
      ],
      state: null,
      ...FILES_ONLY,
    },
    (file, text, mode) => {
      if (file === blocked) {
        removed = !fs.existsSync(privateFile);
        throw refused;
      }
      writeConfigFile(file, text, mode);
    },
  );
  expect(removed).toBe(true);
  expect(result).toEqual({ kind: "failed", error: refused });
  expect(fs.readFileSync(privateFile, "utf8")).toBe(original);
  expect(fs.statSync(privateFile).mode & 0o777).toBe(0o600);
});

test("replacements keep permissions and new files take the umask", () => {
  const existing = path.join(dir, "existing.json5");
  const fresh = path.join(dir, "fresh.json5");
  fs.writeFileSync(existing, "before", { mode: 0o600 });
  const result = writeRevisions(
    {
      rewrites: [
        { file: existing, was: "before", will: "after" },
        { file: fresh, was: null, will: "new" },
      ],
      state: null,
      ...FILES_ONLY,
    },
    writeConfigFile,
  );
  expect(result).toEqual({
    kind: "ok",
    files: [existing, fresh],
    setAside: null,
  });
  expect(fs.readFileSync(existing, "utf8")).toBe("after");
  expect(fs.statSync(existing).mode & 0o777).toBe(0o600);
  expect(fs.readFileSync(fresh, "utf8")).toBe("new");
  expect(fs.statSync(fresh).mode & 0o777).toBe(0o644);
});

// A state file that did not read is set aside before its new bytes are
// written at its name, so no write ever replaces what could not be read.
test("a set-aside lands before the rewrite, and a failed batch puts it back", () => {
  const book = path.join(dir, "book.json");
  const unread = () =>
    fs.readdirSync(dir).filter((name) => name.startsWith("book.json.unread-"));
  fs.writeFileSync(book, "{ not json");
  const unreadBook = {
    kind: "failed",
    reason: `${book} is not JSON`,
    file: book,
  } as const;
  const seen: string[][] = [];
  const refused = new Error("the disk refused");
  const result = writeRevisions(
    {
      rewrites: [],
      state: { setAside: unreadBook, rewrite: { file: book, was: null, will: "{}\n" } },
      ...FILES_ONLY,
    },
    (file, text, mode) => {
      seen.push(unread());
      if (text !== null) throw refused;
      writeConfigFile(file, text, mode);
    },
  );
  expect(seen[0]).toHaveLength(1);
  expect(result).toEqual({ kind: "failed", error: refused });
  expect(fs.readFileSync(book, "utf8")).toBe("{ not json");
  expect(unread()).toEqual([]);

  const landed = writeRevisions(
    {
      rewrites: [],
      state: { setAside: unreadBook, rewrite: { file: book, was: null, will: "{}\n" } },
      ...FILES_ONLY,
    },
    writeConfigFile,
  );
  const aside = path.join(dir, unread()[0]!);
  expect(landed).toEqual({
    kind: "ok",
    files: [aside, book],
    setAside: {
      file: book,
      reason: `${book} is not JSON`,
      from: book,
      to: aside,
    },
  });
  expect(fs.readFileSync(aside, "utf8")).toBe("{ not json");
  expect(fs.readFileSync(book, "utf8")).toBe("{}\n");
});

// [LAW:no-silent-failure] The one rollback that leaves the bytes aside says
// where they are.
test("a set-aside that cannot be put back names the copy its bytes are in", () => {
  const book = path.join(dir, "book.json");
  fs.writeFileSync(book, "{ not json");
  const refused = new Error("the disk refused");
  const result = writeRevisions(
    {
      rewrites: [],
      state: { setAside: { kind: "failed", reason: `${book} is not JSON`, file: book }, rewrite: { file: book, was: null, will: "{}\n" } },
      ...FILES_ONLY,
    },
    () => {
      // A directory with an entry now stands at the book's name, so the
      // rename back fails.
      fs.mkdirSync(path.join(book, "entry"), { recursive: true });
      throw refused;
    },
  );
  const [aside] = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith("book.json.unread-"));
  const kept = path.join(dir, aside!);
  expect(fs.readFileSync(kept, "utf8")).toBe("{ not json");
  expect(result).toMatchObject({
    kind: "incomplete",
    error: refused,
    unrestored: [{ file: book }],
  });
  if (result.kind !== "incomplete") throw new Error("the rollback put it back");
  expect(result.unrestored[0].error.message).toContain(
    `its bytes are kept at ${kept}`,
  );
});

// [LAW:single-enforcer] A link is written where it points, so the bytes a
// set-aside keeps are its target's, and the link stays a link.
test("a set-aside of a link moves its target and leaves the link", () => {
  const target = path.join(dir, "real.json");
  const link = path.join(dir, "book.json");
  fs.writeFileSync(target, "{ not json");
  fs.symlinkSync(target, link);
  const { from, to } = setAside(link);
  expect(from).toBe(target);
  expect(to.startsWith(`${target}.unread-`)).toBe(true);
  expect(fs.readFileSync(to, "utf8")).toBe("{ not json");
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  expect(fs.existsSync(target)).toBe(false);
});

test("a recovery hold follows directory aliases after restart and restores only its own edit", () => {
  const real = path.join(dir, "real"), alias = path.join(dir, "alias");
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias, "dir");
  const file = path.join(real, "config.json5");
  const recovery = recoveryOver(dir);
  recovery.remember(
    {
      file: path.join(alias, "config.json5"),
      entry: path.join(fs.realpathSync(real), "config.json5"),
      was: "{a:1}",
      will: "{a:2}",
    },
    new Error("its restoration was refused"),
  );
  fs.writeFileSync(file, "{a:2, b:3}");
  const restarted = recoveryOver(dir);
  expect(restarted.holds(file)).toBe(true);
  expect(restarted.recover()).toHaveLength(1);
  expect(fs.readFileSync(file, "utf8")).toBe("{a:1, b:3}");
  expect(recoveryOver(dir).recover()).toEqual([]);
});

// A recovery over `dir` as a host starts one: its journal read, what the
// read reported, and each standing it tells, for the case to read.
const started = (write: WriteConfigFile = writeConfigFile) => {
  const told: RestorationStanding[] = [];
  const recovery = new RewriteRecovery(
    dir,
    write,
    (standing) => void told.push(standing),
  );
  return { recovery, told, reports: recovery.load() };
};
const journalIn = (stateDir: string) =>
  path.join(stateDir, "settings-recovery.json");

// A writer that stands in for a read-only file: each refusal names a staged
// file of its own, as a real one does.
const readOnly = () => {
  const disk = { refuses: true, attempts: 0 };
  const refusal = (at: string): Error =>
    Object.assign(
      new Error(
        `EACCES: permission denied, open '${at}.${++disk.attempts}.tmp'`,
      ),
      { code: "EACCES" },
    );
  const write: WriteConfigFile = (at, text, mode) => {
    if (disk.refuses) throw refusal(at);
    writeConfigFile(at, text, mode);
  };
  return { disk, refusal, write };
};

// A file reached through a directory alias, so its directory entry and the
// path its write was planned at are spelled apart on every platform.
const aliased = () => {
  const real = path.join(dir, "real");
  const alias = path.join(dir, "alias");
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias, "dir");
  const file = path.join(alias, "config.json5");
  fs.writeFileSync(file, "{a:2}");
  return {
    file,
    entry: path.join(fs.realpathSync(real), "config.json5"),
    was: "{a:1}",
    will: "{a:2}",
  };
};

// [LAW:no-silent-failure] A restoration stands from the failure that left it
// pending: told then, by its directory entry and spelled as its write spelled
// the file, told again only when its cause changes, and told restored when a
// retry lands.
test("a restoration is told from the failure that left it pending, once while its cause stands, and restored when a retry lands", () => {
  const restoration = aliased();
  const { file, entry } = restoration;
  const { disk, refusal, write } = readOnly();
  const { recovery, told } = started(write);
  const left = refusal(file);
  recovery.remember(restoration, left);
  expect(told).toEqual([{ entry, file, unrestored: left }]);

  // Two retries refused the same way tell nothing new.
  expect(recovery.recover()).toEqual([]);
  expect(recovery.recover()).toEqual([]);
  expect(disk.attempts).toBe(3);
  expect(told).toHaveLength(1);
  expect(recovery.holds(file)).toBe(true);
  expect(fs.readFileSync(file, "utf8")).toBe("{a:2}");

  disk.refuses = false;
  expect(recovery.recover()).toEqual([file]);
  expect(told.slice(1)).toEqual([{ entry, file, unrestored: null }]);
  expect(recovery.holds(file)).toBe(false);
  expect(fs.readFileSync(file, "utf8")).toBe("{a:1}");
});

// [LAW:no-silent-failure] The failure a journal record keeps is the one that
// left its file owed, so a host that starts later tells that one before any
// click. A retry's failure reaches the bars and not the journal, and a retry
// that fails as the kept failure did is still the same standing.
test("a host that starts later is told each restoration its journal holds, by the failure that left it owed", () => {
  const restoration = aliased();
  const { file, entry } = restoration;
  const { refusal, write } = readOnly();
  const left = refusal(file);
  const full = Object.assign(
    new Error("ENOSPC: no space left on device, write"),
    { code: "ENOSPC" },
  );
  const first = started(() => {
    throw full;
  });
  first.recovery.remember(restoration, left);
  // A retry refused another way is a new cause on this host's bars.
  expect(first.recovery.recover()).toEqual([]);
  expect(first.told).toEqual([
    { entry, file, unrestored: left },
    { entry, file, unrestored: full },
  ]);

  const later = started(write);
  expect(later.reports).toEqual([]);
  expect(later.told).toEqual([
    {
      entry,
      file,
      unrestored: expect.objectContaining({
        message: left.message,
        code: "EACCES",
      }),
    },
  ]);
  expect(later.recovery.holds(file)).toBe(true);
  expect(later.recovery.recover()).toEqual([]);
  expect(later.told).toHaveLength(1);
});

test("a journal record of a build that kept no failure is read back and told so", () => {
  const restoration = aliased();
  const { file, entry } = restoration;
  fs.writeFileSync(journalIn(dir), JSON.stringify([restoration]));
  const { recovery, told, reports } = started();
  expect(reports).toEqual([]);
  expect(told).toEqual([
    {
      entry,
      file,
      unrestored: expect.objectContaining({
        message: "the build that recorded it kept no reason",
      }),
    },
  ]);
  expect(recovery.holds(file)).toBe(true);
});

// [LAW:no-silent-failure] A journal that does not read never stops its host's
// start: it is reported as a store that did not load is, and every use of the
// recovery then throws why.
test("a journal that does not read is reported, not thrown, when its host starts, and every use says why", () => {
  const journal = journalIn(dir);
  fs.writeFileSync(journal, "{ not json");
  const { recovery, told, reports } = started();
  expect(reports).toEqual([
    {
      store: "Settings recovery",
      file: journal,
      found: {
        kind: "refused",
        reason: expect.stringContaining(`${journal} is not JSON`),
      },
    },
  ]);
  expect(told).toEqual([]);
  expect(() => recovery.recover()).toThrow(`${journal} is not JSON`);
});

// [LAW:no-ambient-temporal-coupling] The journal is written before any bar is
// told, so no bar shows a restoration that a host starting later would not
// read back.
test("a restoration its journal cannot keep is refused whole: thrown, told to no bar and not held", () => {
  const restoration = aliased();
  const { recovery, told } = started();
  // A directory with an entry stands at the journal's name, so no write of
  // it lands.
  fs.mkdirSync(path.join(journalIn(dir), "entry"), { recursive: true });
  expect(() =>
    recovery.remember(restoration, new Error("its restoration was refused")),
  ).toThrow();
  expect(told).toEqual([]);
  expect(recovery.holds(restoration.file)).toBe(false);
});

// [LAW:one-source-of-truth] What is owed is the recovery's, and what a bar was
// last told is the teller's. A telling that throws leaves the restoration
// owed, and the retry that lands ends it whatever the bar heard.
test("a restoration whose telling threw is ended by the retry that lands: not held, its journal gone, and the landing told", () => {
  const restoration = aliased();
  const { file, entry } = restoration;
  const told: RestorationStanding[] = [];
  const recovery = new RewriteRecovery(dir, writeConfigFile, (standing) => {
    told.push(standing);
    if (standing.unrestored !== null)
      throw new Error("the bar could not be told");
  });
  expect(recovery.load()).toEqual([]);
  expect(() =>
    recovery.remember(restoration, new Error("its restoration was refused")),
  ).toThrow("the bar could not be told");
  expect(recovery.holds(file)).toBe(true);
  expect(fs.existsSync(journalIn(dir))).toBe(true);

  expect(recovery.recover()).toEqual([file]);
  expect(fs.readFileSync(file, "utf8")).toBe("{a:1}");
  expect(recovery.holds(file)).toBe(false);
  expect(fs.existsSync(journalIn(dir))).toBe(false);
  expect(told.at(-1)).toEqual({ entry, file, unrestored: null });
});

test("a restoration whose file can no longer be reached is told the new cause, and its retry does not throw", () => {
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const file = path.join(home, "config.json5");
  const entry = path.join(fs.realpathSync(home), "config.json5");
  fs.writeFileSync(file, "{a:2}");
  const { recovery, told } = started();
  recovery.remember(
    { file, entry, was: "{a:1}", will: "{a:2}" },
    new Error("its restoration was refused"),
  );
  // The directory becomes a link to itself: no path through it resolves.
  fs.rmSync(home, { recursive: true });
  fs.symlinkSync(home, home);

  expect(recovery.recover()).toEqual([]);
  expect(told.slice(1)).toEqual([
    { entry, file, unrestored: expect.objectContaining({ code: "ELOOP" }) },
  ]);
});

// [LAW:no-ambient-temporal-coupling] A restoration is kept by the directory
// entry resolved before its batch wrote anything, so a path that stops
// resolving as the batch fails cannot drop it.
test("a restoration whose path no longer resolves when it is remembered is still held and told", () => {
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const file = path.join(home, "config.json5");
  const entry = path.join(fs.realpathSync(home), "config.json5");
  const blocked = path.join(dir, "blocked.json5");
  fs.writeFileSync(file, "{a:1}");
  const { recovery, told } = started();
  const result = writeRevisions(
    {
      rewrites: [
        { file, was: "{a:1}", will: "{a:2}" },
        { file: blocked, was: null, will: "{}\n" },
      ],
      state: null,
      ...FILES_ONLY,
      recovery,
    },
    (at, text, mode) => {
      if (at === blocked) {
        // As the batch fails, the first file's directory becomes a link to
        // itself: no path through it resolves.
        fs.rmSync(home, { recursive: true });
        fs.symlinkSync(home, home);
        throw new Error("the second file could not be published");
      }
      writeConfigFile(at, text, mode);
    },
  );
  expect(result).toMatchObject({ kind: "incomplete", unrestored: [{ file }] });
  expect(told).toEqual([
    {
      entry,
      file,
      unrestored: expect.objectContaining({
        message: expect.stringContaining("ELOOP"),
      }),
    },
  ]);
  // Held: once its path resolves again, the guard on the file stands.
  fs.rmSync(home);
  fs.mkdirSync(home);
  expect(recovery.holds(file)).toBe(true);
});
