import { readFileSync } from "node:fs";
import path from "node:path";
import { PHRASES, stageName, stageOf } from "../../site/load-stage";

// [LAW:one-source-of-truth] The loader owns the phrases that name its stages.
// A page that names a phrase the installed loader no longer sends would show
// a finished stage falling back to 0% under the loader's raw words.
test("each phrase the page names is one the installed loader reports", () => {
  const loader = readFileSync(path.resolve("node_modules/@mlc-ai/web-llm/lib/index.js"), "utf8");
  for (const [phrase] of PHRASES) expect(loader).toContain(`"${phrase}`);
});

test("a report names its stage, or keeps the loader's own words for one the page does not name", () => {
  const named = (text: string) => stageName(stageOf(text));
  expect(named("Start to fetch params")).toBe("Loading");
  expect(named("Fetching param cache[6/52]: 390MB fetched. 12% completed, 9 secs elapsed.")).toBe("Downloading");
  expect(named("Loading model from cache[19/52]: 1204MB loaded. 37% completed, 3 secs elapsed.")).toBe("Loading");
  expect(named("Loading GPU shader modules[3/60]: 5% completed, 1 secs elapsed.")).toBe("Compiling shaders");
  expect(named("Finish loading on Apple M2")).toBe("Loading");
  expect(stageOf("Verifying shards[1/2]: 50% completed")).toEqual({ kind: "unnamed", phrase: "Verifying shards" });
  expect(stageOf("Verifying shards 50% completed")).toEqual({ kind: "unnamed", phrase: "Verifying shards" });
});
