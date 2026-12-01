// npm takes a publish only from the npm environment (scripts/npm-trust.mjs),
// asked as release.yml's npm-trust job asks it: GitHub's OIDC endpoint and
// npm's exchange are one local server here, answering as each would.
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
      `import { packageNames } from "./scripts/npm-packages.mjs"; console.log(JSON.stringify(packageNames(".")));`,
    ],
    { cwd: ROOT, encoding: "utf8" },
  ),
);
const REQUEST_TOKEN = "github-request-token";
const IDENTITY = "oidc-identity";
const TOKEN = "npm_publish_token";

interface Answer {
  readonly status: number;
  readonly body: string;
}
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

interface Asked {
  readonly audience: string | null;
  readonly packages: string[];
}

// GitHub hands the identity to the bearer of its request token, and npm
// answers each package's exchange as `answerFor` says, for that identity only.
async function services(answerFor: (name: string) => Answer) {
  const asked: Asked = { audience: null, packages: [] };
  const bearer = (req: IncomingMessage) =>
    req.headers.authorization?.replace(/^Bearer /, "");
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://local");
    const [, escaped] =
      /^\/-\/npm\/v1\/oidc\/token\/exchange\/package\/(.+)$/.exec(
        url.pathname,
      ) ?? [];
    if (
      req.method === "GET" &&
      url.pathname === "/id-token" &&
      bearer(req) === REQUEST_TOKEN
    ) {
      Object.assign(asked, { audience: url.searchParams.get("audience") });
      res.end(JSON.stringify({ value: IDENTITY }));
    } else if (
      req.method === "POST" &&
      escaped !== undefined &&
      bearer(req) === IDENTITY
    ) {
      const name = decodeURIComponent(escaped);
      asked.packages.push(name);
      const { status, body } = answerFor(name);
      res.writeHead(status).end(body);
    } else {
      res
        .writeHead(401)
        .end(
          JSON.stringify({
            message: "OIDC token exchange error - unauthorized",
          }),
        );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  atTestEnd("the OIDC and registry server", () => server.close());
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, asked };
}

interface Run {
  readonly code: number;
  readonly output: string;
}
const check = (registry: string, env: NodeJS.ProcessEnv): Promise<Run> =>
  new Promise((done) => {
    execFile(
      "node",
      [resolve(ROOT, "scripts/npm-trust.mjs"), registry],
      { env: { PATH: process.env.PATH, NPM_ENVIRONMENT: "npm", ...env } },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code) : 0, output: stdout + stderr }),
    );
  });

const askedBy = (origin: string) => ({
  ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/id-token?api-version=2.0`,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
});

describe("npm takes a publish only from its environment", () => {
  test("passes when npm refuses every package publish ships, asked for npm's own audience", async () => {
    const { origin, asked } = await services(() => REFUSED);
    const run = await check(origin, askedBy(origin));
    expect(run).toEqual({
      code: 0,
      output: NAMES.map((name) => `${name}: refused\n`).join(""),
    });
    expect(asked).toEqual({ audience: "npm:127.0.0.1", packages: NAMES });
  });

  test("fails naming each package npm would publish for this job, and never prints the token", async () => {
    const taken = NAMES[NAMES.length - 1];
    const { origin } = await services((name) =>
      name === taken ? ACCEPTED : REFUSED,
    );
    const run = await check(origin, askedBy(origin));
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      `npm takes a publish of ${taken} from a job outside the npm environment`,
    );
    expect(run.output).not.toContain(TOKEN);
  });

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
    const { origin } = await services(() => answer);
    const run = await check(origin, askedBy(origin));
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      `${NAMES[0]}: npm answered ${answer.status}, not a refusal: ${answer.body}`,
    );
  });

  test("fails when npm never answers", async () => {
    const { origin } = await services(() => REFUSED);
    const run = await check("http://127.0.0.1:9", askedBy(origin));
    expect(run.code).not.toBe(0);
    expect(run.output).not.toContain("refused");
  });

  test("fails on a run with no identity to ask with, as a fork's pull request has", async () => {
    const run = await check("https://registry.npmjs.org", {});
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      "a pull request from a fork gets no OIDC token",
    );
  });
});
