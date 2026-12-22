import { FORGE_CLI } from "../../repository-cli.js";
import {
  OWNER_CONTEXT,
  type Launcher,
  type Span,
} from "../../proc/launcher.js";
import {
  parseGithubResponse,
  parseRemoteRef,
  type PullRequest,
} from "../../segments/git.js";
import type { Timekeeper } from "../../time.js";
import { failed, type Outcome } from "../../utils/outcome.js";

export type GithubLookup = (
  remote: string,
  branch: string,
) => Promise<Outcome<PullRequest>>;

const query = `query($owner:String!, $name:String!, $branch:String!) {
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
  launcher: Pick<Launcher, "launch">;
  clock: Pick<Timekeeper, "after">;
  closing: AbortSignal;
  bound: Span;
  request: typeof fetch;
}): GithubLookup {
  let credential: Promise<string> | undefined;
  async function token() {
    const configured = opts.env.GH_TOKEN || opts.env.GITHUB_TOKEN;
    if (configured) return configured;
    const result = await opts.launcher.launch({
      ...OWNER_CONTEXT,
      bin: FORGE_CLI.github.cli,
      args: ["auth", "token", "--hostname", "github.com"],
      timeoutMs: opts.bound,
      category: "forge",
      signal: opts.closing,
    });
    return result.ok ? result.stdout.trim() : "";
  }

  return async (remote, branch) => {
    const ref = parseRemoteRef(remote);
    const [owner, name, ...extra] =
      ref?.path.replace(/\.git$/, "").split("/") ?? [];
    if (!owner || !name || extra.length)
      return failed("Invalid GitHub repository path", "parse");
    const current = (credential ??= token());
    const value = await current;
    if (!value) {
      if (credential === current) credential = undefined;
      return failed(
        "GitHub credentials unavailable. Run gh auth login.",
        "read",
      );
    }

    const deadline = new AbortController();
    const cancel = opts.clock.after("GitHub PR deadline", opts.bound, () =>
      deadline.abort(),
    );
    try {
      const response = await opts.request("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${value}`,
          "User-Agent": "cc-candybar",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables: { owner, name, branch } }),
        signal: AbortSignal.any([opts.closing, deadline.signal]),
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
      cancel();
    }
  };
}
