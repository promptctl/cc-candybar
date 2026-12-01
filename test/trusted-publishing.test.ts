// Only a release tag can publish (scripts/trusted-publishing.mjs), checked as
// release.yml's trusted-publishing job checks it: GitHub's API, its OIDC
// endpoint and npm's exchange are one local server here, answering as each
// would.
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import { atTestEnd } from "./helpers/test-end";

const ROOT = resolve(__dirname, "..");
// The packages publish ships, read by Node as publish.mjs reads them.
const NAMES: readonly string[] = JSON.parse(
  execFileSync(
    "node",
    [
      "--input-type=module",
      "--eval",
      `import { releasePackages } from "./scripts/npm-packages.mjs";
       const { platforms, main } = releasePackages(".");
       console.log(JSON.stringify([...platforms, main].map(({ name }) => name)));`,
    ],
    { cwd: ROOT, encoding: "utf8" },
  ),
);
const REPOSITORY = "promptctl/cc-candybar";
const GITHUB_TOKEN = "github-token";
const REQUEST_TOKEN = "github-request-token";
const IDENTITY = "oidc-identity";
const TOKEN = "npm_publish_token";

interface Answer {
  readonly status: number;
  readonly body: string;
}
const ok = (json: unknown): Answer => ({
  status: 200,
  body: JSON.stringify(json),
});

// The environment as GitHub serves it when only a `v*` tag can deploy to it.
const ENVIRONMENT = {
  id: 1,
  name: "npm",
  can_admins_bypass: false,
  deployment_branch_policy: {
    protected_branches: false,
    custom_branch_policies: true,
  },
};
const POLICY = { id: 2, node_id: "MDE2", name: "v*", type: "tag" };
const TAG_ONLY = { total_count: 1, branch_policies: [POLICY] };

const REFUSED: Answer = {
  status: 404,
  body: JSON.stringify({
    message: "OIDC token exchange error - package not found",
  }),
};
const ACCEPTED: Answer = {
  status: 201,
  body: JSON.stringify({ token: TOKEN }),
};

interface Settings {
  readonly environment?: Answer;
  readonly policies?: Answer;
  readonly npm?: (name: string) => Answer;
}
interface Asked {
  readonly audience: string | null;
  readonly packages: string[];
}

// GitHub serves the environment and hands the identity to the bearer of the
// matching token, and npm answers each package's exchange as `npm` says, for
// that identity only. Anything else gets the 401 each answers a stranger.
async function services({
  environment = ok(ENVIRONMENT),
  policies = ok(TAG_ONLY),
  npm = () => REFUSED,
}: Settings) {
  const asked: Asked = { audience: null, packages: [] };
  const bearer = (req: IncomingMessage) =>
    req.headers.authorization?.replace(/^Bearer /, "");
  const api = `/repos/${REPOSITORY}/environments/npm`;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://local");
    const [, escaped] =
      /^\/-\/npm\/v1\/oidc\/token\/exchange\/package\/(.+)$/.exec(
        url.pathname,
      ) ?? [];
    const answer = (() => {
      if (req.method === "GET" && bearer(req) === GITHUB_TOKEN) {
        if (url.pathname === api) return environment;
        if (url.pathname === `${api}/deployment-branch-policies`)
          return policies;
      }
      if (
        req.method === "GET" &&
        url.pathname === "/id-token" &&
        bearer(req) === REQUEST_TOKEN
      ) {
        Object.assign(asked, { audience: url.searchParams.get("audience") });
        return ok({ value: IDENTITY });
      }
      if (
        req.method === "POST" &&
        escaped !== undefined &&
        bearer(req) === IDENTITY
      ) {
        const name = decodeURIComponent(escaped);
        asked.packages.push(name);
        return npm(name);
      }
      return {
        status: 401,
        body: JSON.stringify({ message: "unauthorized" }),
      };
    })();
    res.writeHead(answer.status).end(answer.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  atTestEnd("the GitHub and registry server", () => server.close());
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, asked };
}

interface Run {
  // The exit code, or the signal that ended the check.
  readonly ended: number | string;
  readonly output: string;
}
const check = (
  registry: string,
  origin: string,
  identity: "identity" | "none" = "identity",
): Promise<Run> =>
  new Promise((done) => {
    execFile(
      "node",
      [resolve(ROOT, "scripts/trusted-publishing.mjs"), registry],
      {
        env: {
          PATH: process.env.PATH,
          NPM_ENVIRONMENT: "npm",
          GITHUB_API_URL: origin,
          GITHUB_REPOSITORY: REPOSITORY,
          GITHUB_TOKEN,
          ...(identity === "identity" && {
            ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/id-token?api-version=2.0`,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
          }),
        },
      },
      (error, stdout, stderr) =>
        done({
          ended: error?.signal ?? error?.code ?? 0,
          output: stdout + stderr,
        }),
    );
  });

const REFUSALS = NAMES.map((name) => `${name}: refused\n`).join("");

describe("only a release tag can publish", () => {
  test("passes when the environment admits only v* and npm refuses every package publish ships, asked for npm's own audience", async () => {
    const { origin, asked } = await services({});
    expect(await check(origin, origin)).toEqual({ ended: 0, output: REFUSALS });
    expect(asked).toEqual({ audience: "npm:127.0.0.1", packages: NAMES });
  });

  test("stops by name, before either half, when it is not told which registry to ask", async () => {
    const { origin, asked } = await services({});
    expect(await check("", origin)).toEqual({
      ended: 1,
      output: "::error::name the registry to ask, as argv[2]\n",
    });
    expect(asked.packages).toEqual([]);
  });

  describe("GitHub's half: the environment admits only a v* tag", () => {
    test.each<[string, Settings, string]>([
      [
        "lets admins bypass its policies",
        { environment: ok({ ...ENVIRONMENT, can_admins_bypass: true }) },
        "the npm environment lets admins bypass its policies",
      ],
      [
        "admits protected branches",
        {
          environment: ok({
            ...ENVIRONMENT,
            deployment_branch_policy: {
              protected_branches: true,
              custom_branch_policies: false,
            },
          }),
        },
        `the npm environment admits refs by {"protected_branches":true,"custom_branch_policies":false}, not by its own policies alone`,
      ],
      [
        "admits every ref, as GitHub creates a missing environment",
        { environment: ok({ ...ENVIRONMENT, deployment_branch_policy: null }) },
        "the npm environment admits refs by null, not by its own policies alone",
      ],
      [
        "admits a branch beside the tag",
        {
          policies: ok({
            total_count: 2,
            branch_policies: [
              POLICY,
              { ...POLICY, id: 3, name: "main", type: "branch" },
            ],
          }),
        },
        `the npm environment admits [{"name":"v*","type":"tag"},{"name":"main","type":"branch"}], not the tag v* alone`,
      ],
      [
        "admits v* as a branch name",
        {
          policies: ok({
            total_count: 1,
            branch_policies: [{ ...POLICY, type: "branch" }],
          }),
        },
        `the npm environment admits [{"name":"v*","type":"branch"}], not the tag v* alone`,
      ],
      [
        "is answered with a body that holds no environment",
        { environment: { status: 200, body: "null" } },
        "the npm environment admits refs by undefined, not by its own policies alone",
      ],
      [
        "is missing",
        {
          environment: {
            status: 404,
            body: JSON.stringify({ message: "Not Found" }),
          },
        },
        `GitHub's <github>/repos/${REPOSITORY}/environments/npm answered 404 {"message":"Not Found"}`,
      ],
    ])(
      "fails when the environment %s, and still asks npm",
      async (_, settings, failure) => {
        const { origin, asked } = await services(settings);
        const run = await check(origin, origin);
        expect(run.ended).toBe(1);
        expect(run.output.replaceAll(origin, "<github>")).toContain(
          `::error::${failure}`,
        );
        expect(asked.packages).toEqual(NAMES);
      },
    );
  });

  describe("npm's half: it refuses an identity outside the environment", () => {
    test.each<[string, Answer]>([
      ["a publish token", ACCEPTED],
      ["a body that is not a token", { status: 200, body: "npm_other_secret" }],
    ])(
      "fails naming the package npm answers with %s, and never prints the answer",
      async (_, answer) => {
        const taken = NAMES[NAMES.length - 1];
        const { origin } = await services({
          npm: (name) => (name === taken ? answer : REFUSED),
        });
        const run = await check(origin, origin);
        expect(run.ended).toBe(1);
        expect(run.output).toContain(
          `::error::npm takes a publish of ${taken} from a job outside the npm environment`,
        );
        expect(run.output).not.toContain(answer.body);
      },
    );

    test.each<[string, Answer]>([
      [
        "a malformed identity",
        {
          status: 401,
          body: JSON.stringify({
            message: "OIDC token exchange error - unauthorized",
          }),
        },
      ],
      [
        "another 404",
        { status: 404, body: JSON.stringify({ message: "Not found" }) },
      ],
      ["an outage", { status: 502, body: "<html>bad gateway</html>" }],
    ])("fails on %s, which is no refusal", async (_, answer) => {
      const { origin } = await services({ npm: () => answer });
      const run = await check(origin, origin);
      expect(run.ended).toBe(1);
      expect(run.output).toContain(
        `::error::${NAMES[0]}: npm answered ${answer.status} ${answer.body}, not a refusal`,
      );
    });

    test("names both a package npm takes and one whose answer is an outage", async () => {
      const [down, taken] = NAMES;
      const { origin, asked } = await services({
        npm: (name) =>
          name === taken
            ? ACCEPTED
            : name === down
              ? { status: 502, body: "bad gateway" }
              : REFUSED,
      });
      const run = await check(origin, origin);
      expect(run.ended).toBe(1);
      expect(run.output).toContain(
        `::error::npm takes a publish of ${taken} from a job outside the npm environment`,
      );
      expect(run.output).toContain(
        `::error::${down}: npm answered 502 bad gateway, not a refusal`,
      );
      expect(asked.packages).toEqual(NAMES);
    });

    test("fails when npm never answers", async () => {
      const { origin } = await services({});
      const run = await check("http://127.0.0.1:9", origin);
      expect(run.ended).toBe(1);
      expect(run.output).toContain(
        `::error::${NAMES[0]}: npm answered no answer (`,
      );
      expect(run.output).not.toContain(": refused");
    });

    test("fails on a run with no identity to ask with, as a fork's pull request has, and still judges the environment", async () => {
      const { origin } = await services({
        environment: ok({ ...ENVIRONMENT, can_admins_bypass: true }),
      });
      const run = await check("https://registry.npmjs.org", origin, "none");
      expect(run.ended).toBe(1);
      expect(run.output).toContain(
        "::error::a pull request from a fork gets no OIDC token",
      );
      expect(run.output).toContain(
        "::error::the npm environment lets admins bypass its policies",
      );
    });
  });
});
