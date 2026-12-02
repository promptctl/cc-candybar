import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { ObservedChanges } from "../../scripts/lib/observed-changes";
import { holdsWithin, until } from "../../scripts/lib/until";
import { eventually } from "../helpers/test-end";

// A probe that has not answered yet, as a tmux call still in flight.
const unanswered = () => new Promise<boolean>(() => {});

test("a wait that holds returns", async () => {
  await expect(
    eventually(() => true, "a held answer"),
  ).resolves.toBeUndefined();
  await expect(
    eventually(() => Promise.resolve(true), "an answer that arrives"),
  ).resolves.toBeUndefined();
});

test("a wait its budget cuts off throws naming what it waited for and what it last saw", async () => {
  let probes = 0;
  await expect(
    until(
      () => {
        probes += 1;
        return unanswered();
      },
      () => "the guardian's answer; probes: " + probes,
      1,
    ),
  ).rejects.toThrow("the guardian's answer; probes: 1 did not hold within 1ms");
});

// Outside jest nothing else keeps the process open, so a wait whose only
// pending work is a probe that never answers is held open by its own budget.
test("a script's wait on a probe that never answers fails by name at its budget, not by exiting", () => {
  const lib = pathToFileURL(path.resolve("scripts/lib/until.ts")).href;
  const script = spawnSync(
    process.execPath,
    [
      // The loader's own deprecation warning, which newer Node prints, is not
      // what the script says at its budget.
      "--no-deprecation",
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { until } from ${JSON.stringify(lib)};
       until(() => new Promise(() => {}), "the guardian's answer", 50).catch(
         (error) => { console.error(error.message); process.exitCode = 1; });`,
    ],
    { encoding: "utf8" },
  );
  expect({ status: script.status, stderr: script.stderr.trim() }).toEqual({
    status: 1,
    stderr: "the guardian's answer did not hold within 50ms",
  });
});

// A fixture torn down at a test's end answers nothing a probe could trust.
test("a wait whose bound ends between probes probes no more", async () => {
  const stop = new AbortController();
  let probes = 0;
  const held = holdsWithin(() => {
    probes += 1;
    queueMicrotask(() => stop.abort());
    return false;
  }, stop.signal);
  await expect(held).resolves.toBe(false);
  expect(probes).toBe(1);
});

test("a probe that throws fails the wait with its own error", async () => {
  const lost = new Error("no server running on the private socket");
  await expect(
    eventually(() => {
      throw lost;
    }, "the server's answer"),
  ).rejects.toBe(lost);
  await expect(
    eventually(() => Promise.reject(lost), "the server's answer"),
  ).rejects.toBe(lost);
});

test("readers of one notification see retained answers, and aborting one reader leaves the others waiting", async () => {
  const changes = new ObservedChanges();
  const end = new AbortController();
  const gone = new AbortController();
  let count = 1;
  await changes.until(() => count === 1, end.signal);
  const second = changes.until(() => count >= 2, end.signal);
  const third = changes.until(() => count >= 3, end.signal);
  const interrupted = expect(
    changes.until(() => false, gone.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  gone.abort();
  await interrupted;
  count = 2;
  changes.notify();
  await second;
  count = 3;
  changes.notify();
  await third;
});
