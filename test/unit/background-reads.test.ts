import { spawnErrored } from "../../src/proc/launch";
import { githubLookup } from "../../src/daemon/cache/github";
import {
  nativeCheckout,
  nativeStatus,
} from "../../src/daemon/cache/native-checkout";
import { parseGithubResponse } from "../../src/segments/git";
import { span, type LaunchResult } from "../../src/proc/launcher";
import type { Checkout } from "../../src/proc/kernel";
import { ABSENT, ok } from "../../src/utils/outcome";
import { heldClock } from "../helpers/held-clock";

const dirty: Checkout = {
  branch: "topic",
  upstream: "origin/gone",
  staged: 0,
  unstaged: 1,
  untracked: 1,
  conflicts: 0,
  remoteConfig: "",
};

test("timeout ends delivery but native reads keep their slots until they really finish", async () => {
  const clock = heldClock(new Date(0));
  let finish!: (result: Checkout) => void;
  const slow = new Promise<Checkout>((resolve) => {
    finish = resolve;
  });
  let admitted!: () => void;
  const both = new Promise<void>((resolve) => {
    admitted = resolve;
  });
  const read = jest.fn((root: string) => {
    if (root === "b") admitted();
    return slow;
  });
  const checkout = nativeCheckout(
    read,
    clock,
    2000,
    new AbortController().signal,
  );
  const pending = Promise.all(["a", "b", "c"].map(checkout));
  await both;
  clock.advance(2000);
  expect(await pending).toEqual(
    Array(3).fill(
      expect.objectContaining({
        kind: "failed",
        reason: expect.stringContaining("timed out"),
      }),
    ),
  );
  expect((await checkout("a")).kind).toBe("failed");
  expect(read.mock.calls).toEqual([["a"], ["b"]]);
  finish(dirty);
  await slow;
  expect(await checkout("a")).toEqual(ok(dirty));
  expect(read.mock.calls).toEqual([["a"], ["b"], ["a"]]);
});

test("a deleted upstream stays named without inventing a divergence", () => {
  expect(nativeStatus(dirty)).toMatchObject({
    status: "dirty",
    upstream: ok("origin/gone"),
    aheadBehind: ABSENT,
  });
  expect(nativeStatus({ ...dirty, conflicts: 1 }).status).toBe("conflicts");
});

const branch = "feature/new";
const remote = "git@github.com:owner/repo.git";
const reply = (...nodes: unknown[]) => ({
  data: { repository: { pullRequests: { nodes } } },
});
const merged = {
  number: 4,
  url: "https://github.com/owner/repo/pull/4",
  headRefOid: "abc",
  state: "MERGED",
  isCrossRepository: false,
};

test("GitHub picks the open PR, then the newest, and excludes forks", () => {
  const fork = { ...merged, isCrossRepository: true, state: "OPEN" };
  expect(parseGithubResponse(reply(fork))).toEqual(ABSENT);
  expect(parseGithubResponse(reply(fork, merged))).toEqual(
    ok({ number: 4, state: "merged", url: merged.url, head: "abc" }),
  );
  expect(
    parseGithubResponse(reply(merged, { ...merged, number: 3, state: "OPEN" })),
  ).toMatchObject({ kind: "ok", value: { number: 3, state: "open" } });
  expect(parseGithubResponse({ ...reply(), errors: [{}] }).kind).toBe("failed");
  expect(parseGithubResponse(reply({})).kind).toBe("failed");
});

function github(request: typeof fetch, env: NodeJS.ProcessEnv = {}) {
  const clock = heldClock(new Date(0));
  const launch = jest.fn(
    async (): Promise<LaunchResult> => ({
      ok: true,
      stdout: "cached-secret\n",
      stderr: "",
      exitCode: 0,
    }),
  );
  const account = jest.fn(() => "first");
  const lookup = githubLookup({
    account,
    clock,
    closing: new AbortController().signal,
    bound: span(5000),
    request,
    env,
    launcher: { launch },
  });
  return { lookup, launch, clock, account };
}

test("lookups share credentials, snapshot the requested branch and forget rejected credentials", async () => {
  const request = jest.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json(reply()),
  );
  const { lookup, launch, account } = github(request);
  expect(
    await Promise.all([lookup(remote, branch), lookup(remote, "main")]),
  ).toEqual([ABSENT, ABSENT]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({
      bin: "gh",
      args: ["auth", "token", "--hostname", "github.com"],
    }),
  );
  expect(
    request.mock.calls.map(
      ([, args]) => JSON.parse(String(args!.body)).variables,
    ),
  ).toEqual(
    [branch, "main"].map((branch) => ({
      owner: "owner",
      name: "repo",
      branch,
    })),
  );
  request.mockResolvedValueOnce(new Response("cached-secret", { status: 401 }));
  expect(await lookup(remote, branch)).toEqual({
    kind: "failed",
    reason: "GitHub PR lookup: HTTP 401",
    failedAt: "read",
  });
  await lookup(remote, branch);
  expect(launch).toHaveBeenCalledTimes(2);
  account.mockReturnValue("second");
  request.mockResolvedValueOnce(
    Response.json({
      data: {
        repository: {
          pullRequest: { ...merged, number: 42, isCrossRepository: true },
        },
      },
    }),
  );
  expect(await lookup(remote, 42)).toMatchObject({
    kind: "ok",
    value: { number: 42 },
  });
  expect(
    JSON.parse(String(request.mock.calls.at(-1)![1]!.body)).variables,
  ).toEqual({ owner: "owner", name: "repo", number: 42 });
  expect(launch).toHaveBeenCalledTimes(3);
});

test("a missing GitHub integration stays absent, a broken one reports its failure", async () => {
  const { lookup, launch, account } = github(jest.fn());
  launch.mockResolvedValueOnce(
    spawnErrored({ kind: "not-found", program: "gh" }),
  );
  expect(await lookup(remote, branch)).toEqual(ABSENT);
  expect(await lookup(remote, "other")).toEqual(ABSENT);
  expect(launch).toHaveBeenCalledTimes(1);
  account.mockReturnValue("changed");
  launch.mockResolvedValueOnce({
    ok: false,
    reason: "timeout",
    exitCode: null,
    signal: null,
    stdout: "secret",
    stderr: "secret",
  });
  expect(await lookup(remote, branch)).toMatchObject({
    kind: "failed",
    reason: "GitHub credential lookup failed (timeout)",
  });
});

test("environment credentials avoid commands and the deadline aborts a stuck request", async () => {
  let started!: () => void;
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { lookup, launch, clock } = github(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        started();
        init!.signal!.addEventListener("abort", () =>
          reject(new Error("secret")),
        );
      }),
    { GH_TOKEN: "secret" },
  );
  const answer = lookup(remote, branch);
  await requested;
  clock.advance(5000);
  expect(await answer).toMatchObject({
    kind: "failed",
    reason: "GitHub PR lookup timed out",
  });
  expect(launch).not.toHaveBeenCalled();
});
