import { FORGE_CLI } from "../../repository-cli.js";
import {
  OWNER_CONTEXT,
  type Launcher,
  type Span,
} from "../../proc/launcher.js";
import {
  missingForge,
  parseGithubResponse,
  parseRemoteRef,
  type PullRequest,
} from "../../segments/git.js";
import type { Timekeeper } from "../../time.js";
import { ABSENT, ok, failed, type Outcome } from "../../utils/outcome.js";

export type GithubLookup = (
  remote: string,
  branch: string | number,
) => Promise<Outcome<PullRequest>>;

const byNumber = `query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) { number state url headRefOid }
  }
}`;

const byBranch = `query($owner:String!, $name:String!, $branch:String!) {
  repository(owner:$owner, name:$name) {
    pullRequests(headRefName:$branch, first:30, orderBy:{field:CREATED_AT,direction:DESC}) {
      nodes { number state url headRefOid isCrossRepository }
    }
  }
}`;

// [LAW:effects-at-boundaries] The account is the host's, just as it is for
// gh. Let gh read its own credential store once, lazily, when needed.
export function githubLookup(opts: {
  env: Readonly<NodeJS.ProcessEnv>;
  account: () => string;
  launcher: Pick<Launcher, "launch">;
  clock: Pick<Timekeeper, "after">;
  closing: AbortSignal;
  bound: Span;
  request: typeof fetch;
}): GithubLookup {
  const configured = opts.env.GH_TOKEN || opts.env.GITHUB_TOKEN;
  let credential:
    | { account: string; result: Promise<Outcome<string>> }
    | undefined;
  async function token(): Promise<Outcome<string>> {
    if (configured) return ok(configured);
    const result = await opts.launcher.launch({
      ...OWNER_CONTEXT,
      bin: FORGE_CLI.github.cli,
      args: ["auth", "token", "--hostname", "github.com"],
      timeoutMs: opts.bound,
      category: "forge",
      signal: opts.closing,
    });
    if (missingForge(result)) return ABSENT;
    if (!result.ok)
      return failed(
        `GitHub credential lookup failed (${result.reason})`,
        "read",
      );
    return result.stdout.trim()
      ? ok(result.stdout.trim())
      : failed("GitHub credentials unavailable. Run gh auth login.", "read");
  }

  return async (remote, branch) => {
    const ref = parseRemoteRef(remote);
    const [owner, name, ...extra] =
      ref?.path.replace(/\.git$/, "").split("/") ?? [];
    if (!owner || !name || extra.length)
      return failed("Invalid GitHub repository path", "parse");
    // [LAW:one-source-of-truth] gh updates hosts.yml on login, logout
    // and account switch. A still-valid token alone cannot tell us that.
    const account = configured ? "environment" : opts.account();
    if (credential?.account !== account)
      credential = { account, result: token() };
    const current = credential;
    const auth = await current.result;
    if (auth.kind !== "ok") {
      if (auth.kind === "failed" && credential === current)
        credential = undefined;
      return auth;
    }
    if (opts.closing.aborted) return failed("GitHub reader closed", "read");
    const deadline = new AbortController();
    const abort = () => deadline.abort();
    // AbortSignal.any retains a dependency on a daemon-lifetime signal on
    // supported Node versions. Each lookup removes its own listener.
    opts.closing.addEventListener("abort", abort);
    const cancel = opts.clock.after("GitHub PR deadline", opts.bound, abort);
    const body =
      typeof branch === "number"
        ? { query: byNumber, variables: { owner, name, number: branch } }
        : { query: byBranch, variables: { owner, name, branch } };
    try {
      const response = await opts.request("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${auth.value}`,
          "User-Agent": "cc-candybar",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
      if (!response.ok) {
        if (response.status === 401 && credential === current)
          credential = undefined;
        await response.body?.cancel();
        return failed(`GitHub PR lookup: HTTP ${response.status}`, "read");
      }
      return parseGithubResponse(await response.json());
    } catch {
      // No request headers, response bodies or transport exceptions in the bar.
      return failed(
        deadline.signal.aborted
          ? "GitHub PR lookup timed out"
          : "GitHub PR request failed",
        "read",
      );
    } finally {
      opts.closing.removeEventListener("abort", abort);
      cancel();
    }
  };
}
