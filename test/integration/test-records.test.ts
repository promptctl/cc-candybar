import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";

const records = createRequire(__filename)("../../scripts/lib/test-records.cjs");

const ROOT = "/repo";
// The shard of a run that is not sharded.
const UNSHARDED = { index: 1, count: 1 };
// The shape jest gives a reporter. A file with no test arrives as a failed
// suite whose exec error says so, and a file that fails to load arrives the
// same way with its own message.
const NO_TEST = { message: "Your test suite must contain at least one test." };
const result = (file: string, over: object = {}, root = ROOT) => ({
  testFilePath: path.join(root, file),
  testResults: [{ ancestorTitles: ["a"], title: "b", status: "passed", failureMessages: [], duration: 5 }],
  perfStats: { runtime: 100, start: 1_000, end: 1_100 },
  numFailingTests: 0,
  numPassingTests: 1,
  ...over,
});
type Row = { file: string; outcome: string; shard: { index: number; count: number } };
const outcome = (over: object) =>
  records.recordOf(result("test/a.test.ts", over), ROOT, "all", UNSHARDED).outcome;

describe("test records", () => {
  it("places a file in the first directory under test/ that holds it", () => {
    expect(records.layerOf("test/unit/a.test.ts")).toBe("unit");
    expect(records.layerOf("test/integration/process/a.test.ts")).toBe("integration");
    expect(records.layerOf("test/contract/unit/a.test.ts")).toBe("contract");
    expect(records.layerOf("test/a.test.ts")).toBe("root");
  });

  it("reads a file with no test as empty, and one that failed to load as errored", () => {
    expect(outcome({ testResults: [], numPassingTests: 0, testExecError: NO_TEST })).toBe("empty");
    expect(
      outcome({ testResults: [], numPassingTests: 0, testExecError: { message: "SyntaxError" } }),
    ).toBe("errored");
  });

  it("reads a file whose cases ran by what they did", () => {
    expect(outcome({})).toBe("passed");
    expect(outcome({ numFailingTests: 1 })).toBe("failed");
    expect(outcome({ numPassingTests: 0 })).toBe("skipped");
  });

  it("gives a file the run lost a record with no count and no time", () => {
    const ran = records.recordOf(result("test/a.test.ts"), ROOT, "all", UNSHARDED);
    expect(records.neverRan(["test/a.test.ts", "test/b.test.ts"], [ran], "all", UNSHARDED)).toEqual([
      { file: "test/b.test.ts", layer: "root", run: "all", shard: UNSHARDED, outcome: "never-ran" },
    ]);
  });

  it("sums every record into its layer and states each run's wall time", () => {
    const at = (start: number, end: number) => ({ perfStats: { runtime: 100, start, end } });
    const all = [
      records.recordOf(result("test/unit/a.test.ts", at(1_000, 3_000)), ROOT, "worker", UNSHARDED),
      records.recordOf(result("test/b.test.ts", at(2_000, 6_000)), ROOT, "worker", UNSHARDED),
      records.recordOf(result("test/c.test.ts", { numFailingTests: 1, ...at(10_000, 11_000) }), ROOT, "process", UNSHARDED),
      ...records.neverRan(["test/d.test.ts"], [], "process", UNSHARDED),
    ];
    const summary = records.summarise(all);
    expect(summary.layers).toEqual([
      { layer: "root", files: 3, cases: 2, durationMs: 200, neverRan: 1 },
      { layer: "unit", files: 1, cases: 1, durationMs: 100, neverRan: 0 },
    ]);
    expect(summary.runs).toEqual([
      { run: "process", wallMs: 0 + 1_000 },
      { run: "worker", wallMs: 5_000 },
    ]);
    expect(summary.wallMs).toBe(6_000);
    expect(summary.notPassed.map((r: Row) => r.file)).toEqual(["test/c.test.ts", "test/d.test.ts"]);
    expect(records.renderSummary(summary)).toContain("Jest wall time, pre-merge (first file start to last file end): 6.0 s");
  });

  it("leaves a file jest built the result of out of the wall time", () => {
    const built = result("test/a.test.ts", {
      testResults: [],
      numPassingTests: 0,
      testExecError: NO_TEST,
      perfStats: { runtime: 0, start: 0, end: 0 },
    });
    const ran = records.recordOf(result("test/b.test.ts"), ROOT, "all", UNSHARDED);
    expect(records.summarise([records.recordOf(built, ROOT, "all", UNSHARDED), ran]).wallMs).toBe(100);
  });

  it("names a run that left no records", () => {
    const ran = records.recordOf(result("test/a.test.ts"), ROOT, "worker", UNSHARDED);
    expect(records.missingRuns([ran], ["worker", "process"])).toEqual(["process"]);
  });

  describe("a run's records against the files its config selects", () => {
    const recorded = (file: string, run: string) => records.recordOf(result(file), ROOT, run, UNSHARDED);
    const selected = [
      { run: "worker", files: ["test/b.test.ts", "test/a.test.ts", "test/c.test.ts"] },
      { run: "process", files: ["test/p.test.ts"] },
    ];

    it("finds nothing when every selected file has its one record", () => {
      const all = [
        recorded("test/a.test.ts", "worker"),
        recorded("test/b.test.ts", "worker"),
        recorded("test/c.test.ts", "worker"),
        recorded("test/p.test.ts", "process"),
      ];
      expect(records.notRunOnce(selected, all)).toEqual([]);
      expect(records.renderNotRunOnce(records.notRunOnce(selected, all))).toEqual([]);
    });

    it("names a file no job ran and a file two jobs ran, each with its run and what the run holds of it", () => {
      const all = [
        recorded("test/a.test.ts", "worker"),
        recorded("test/c.test.ts", "worker"),
        recorded("test/c.test.ts", "worker"),
        recorded("test/p.test.ts", "process"),
      ];
      const found = records.notRunOnce(selected, all);
      expect(found).toEqual([
        { run: "worker", file: "test/b.test.ts", ran: 0, neverRan: 0 },
        { run: "worker", file: "test/c.test.ts", ran: 2, neverRan: 0 },
      ]);
      expect(records.renderNotRunOnce(found)).toEqual([
        "",
        "Files without exactly one record, or whose one record is of a file that never ran:",
        "- test/b.test.ts: records in the worker run: 0 ran, 0 never ran",
        "- test/c.test.ts: records in the worker run: 2 ran, 0 never ran",
      ]);
    });

    it("counts a file's record only in the run that selects it", () => {
      // The same path recorded by another run is no record of this one.
      const all = [recorded("test/p.test.ts", "worker")];
      expect(records.notRunOnce([{ run: "process", files: ["test/p.test.ts"] }], all)).toEqual([
        { run: "process", file: "test/p.test.ts", ran: 0, neverRan: 0 },
      ]);
    });

    it("names a file the run lost: its one record is of a file that never ran", () => {
      const lost = records.neverRan(["test/a.test.ts"], [], "worker", UNSHARDED);
      const found = records.notRunOnce([{ run: "worker", files: ["test/a.test.ts"] }], lost);
      expect(found).toEqual([{ run: "worker", file: "test/a.test.ts", ran: 0, neverRan: 1 }]);
      expect(records.renderNotRunOnce(found)).toEqual([
        "",
        "Files without exactly one record, or whose one record is of a file that never ran:",
        "- test/a.test.ts: records in the worker run: 0 ran, 1 never ran",
      ]);
    });

    it("names a file one job ran and another lost, which was handed to two", () => {
      const all = [recorded("test/a.test.ts", "worker"), ...records.neverRan(["test/a.test.ts"], [], "worker", UNSHARDED)];
      const found = records.notRunOnce([{ run: "worker", files: ["test/a.test.ts"] }], all);
      expect(found).toEqual([{ run: "worker", file: "test/a.test.ts", ran: 1, neverRan: 1 }]);
      expect(records.renderNotRunOnce(found)).toEqual([
        "",
        "Files without exactly one record, or whose one record is of a file that never ran:",
        "- test/a.test.ts: records in the worker run: 1 ran, 1 never ran",
      ]);
    });

    it("does not name a file whose one record failed or was skipped, which is Jest's exit code to judge", () => {
      const all = [
        records.recordOf(result("test/a.test.ts", { numFailingTests: 1 }), ROOT, "worker", UNSHARDED),
        records.recordOf(result("test/b.test.ts", { numPassingTests: 0 }), ROOT, "worker", UNSHARDED),
      ];
      expect(all.map((record) => record.outcome)).toEqual(["failed", "skipped"]);
      expect(records.notRunOnce([{ run: "worker", files: ["test/a.test.ts", "test/b.test.ts"] }], all)).toEqual([]);
    });
  });
});

test("a skipped case carrying a hook failure is recorded as failed in both the case and the file", () => {
  const file = records.recordOf(result("test/a.test.ts", {
    testResults: [{ ancestorTitles: ["suite"], title: "case", status: "pending", failureMessages: ["beforeAll failed"], duration: 5 }],
    numFailingTests: 0,
  }), ROOT, "worker", UNSHARDED);
  expect(file.cases).toEqual([{ name: "suite › case", outcome: "failed", durationMs: 5 }]);
  expect(file.outcome).toBe("failed");
  expect(records.renderSummary(records.summarise([file]))).toContain("- test/a.test.ts: failed");
});

describe("the records reporter", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "records-reporter-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const reporterOver = (rootDir: string, selected: string[]) => {
    const Reporter = createRequire(__filename)("../test-records-reporter.cjs");
    return new Reporter({ rootDir }, { run: "worker", select: async () => selected });
  };
  const scheduled = (numTotalTestSuites: number) => ({ numTotalTestSuites });
  const written = (rootDir: string): Row[] =>
    fs
      .readFileSync(path.join(rootDir, "test-records", "worker.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  it("writes a ran file, an empty file and a selected file that never produced a result", async () => {
    const root = path.join(dir, "ok");
    const reporter = reporterOver(root, [
      path.join(root, "test/ran.test.ts"),
      path.join(root, "test/empty.test.ts"),
      path.join(root, "test/lost.test.ts"),
    ]);
    reporter.onTestResult({}, result("test/ran.test.ts", {}, root));
    reporter.onTestResult(
      {},
      result("test/empty.test.ts", { testResults: [], numPassingTests: 0, testExecError: NO_TEST }, root),
    );
    await reporter.onRunComplete(new Set(), scheduled(3));
    expect(reporter.getLastError()).toBeUndefined();
    expect(written(root).map((r) => [path.basename(r.file), r.outcome])).toEqual([
      ["ran.test.ts", "passed"],
      ["empty.test.ts", "empty"],
      ["lost.test.ts", "never-ran"],
    ]);
    // Jest's config holds no shard for this run, and the file it lost is a record like the others.
    expect(written(root).map((r) => r.shard)).toEqual([UNSHARDED, UNSHARDED, UNSHARDED]);
  });

  it("names in each record the shard Jest's config says its job is", async () => {
    const root = path.join(dir, "sharded");
    const Reporter = createRequire(__filename)("../test-records-reporter.cjs");
    const reporter = new Reporter(
      { rootDir: root, shard: { shardIndex: 3, shardCount: 8 } },
      { run: "worker", select: async () => [] },
    );
    reporter.onTestResult({}, result("test/ran.test.ts", {}, root));
    await reporter.onRunComplete(new Set(), scheduled(1));
    expect(reporter.getLastError()).toBeUndefined();
    expect(written(root).map((r) => r.shard)).toEqual([{ index: 3, count: 8 }]);
  });

  it("fails the run when the records cannot be written", async () => {
    const blocked = path.join(dir, "blocked");
    fs.writeFileSync(blocked, "a file where the directory would go");
    const reporter = reporterOver(blocked, []);
    await reporter.onRunComplete(new Set(), scheduled(0));
    expect(String(reporter.getLastError())).toMatch(/ENOTDIR|EEXIST/);
  });

  it("does not ask the search for a run that lost nothing, so -o and --shard runs record", async () => {
    const root = path.join(dir, "narrowed");
    const Reporter = createRequire(__filename)("../test-records-reporter.cjs");
    const reporter = new Reporter(
      { rootDir: root },
      { run: "worker", select: async () => { throw new Error("Changed files must be set when running with -o."); } },
    );
    reporter.onTestResult({}, result("test/ran.test.ts", {}, root));
    await reporter.onRunComplete(new Set(), scheduled(1));
    expect(reporter.getLastError()).toBeUndefined();
    expect(written(root).map((r) => r.outcome)).toEqual(["passed"]);
  });

  it("fails the run that lost a file the search cannot name", async () => {
    const root = path.join(dir, "unnamed");
    const reporter = reporterOver(root, [path.join(root, "test/ran.test.ts")]);
    reporter.onTestResult({}, result("test/ran.test.ts", {}, root));
    await reporter.onRunComplete(new Set(), scheduled(2));
    expect(String(reporter.getLastError())).toMatch(/scheduled 2 files and 1 gave a result/);
  });
});
