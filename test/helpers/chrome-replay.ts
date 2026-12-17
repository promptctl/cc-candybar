import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { untilTestEnds } from "./test-end";

const chrome =
  process.env.CHROME_BIN ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");

export const describeChrome =
  process.env.CHROME_BIN || process.env.CI || fs.existsSync(chrome)
    ? describe
    : describe.skip;

// [LAW:single-enforcer] The one Chrome command line every replay runs, stopped
// only by its test's end. The logged time splits a cold start from a replay.
export async function runChrome(root: string, page: string, scale: number) {
  const run = expect.getState().currentConcurrentTestName?.();
  const started = Date.now();
  const result = await untilTestEnds(
    (signal) =>
      promisify(execFile)(
        chrome,
        [
          "--headless",
          "--force-device-scale-factor=" + scale,
          "--disable-gpu",
          "--user-data-dir=" + path.join(root, "profile"),
          "--virtual-time-budget=20000",
          "--dump-dom",
          page,
        ],
        { signal, maxBuffer: 4 * 1024 * 1024 },
      ),
    "the Chrome replay",
  );
  console.info(`headless Chrome run took ${Date.now() - started} ms (${run})`);
  return result;
}
