import { parse } from "yaml";

import {
  credentialedJobs,
  parseAction,
  parseWorkflow,
  trustFailures,
  type CompositeAction,
} from "../../scripts/lib/workflow-trust";

// A node setup whose store cache its caller chooses, as the repository's is.
const NODE_SETUP = "./.github/actions/node-setup";
const ACTIONS: ReadonlyMap<string, CompositeAction> = new Map([
  [
    NODE_SETUP,
    parseAction(
      NODE_SETUP,
      parse(`
inputs:
  cache:
    default: ''
runs:
  using: composite
  steps:
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        cache: \${{ inputs.cache }}
    - shell: bash
      run: pnpm install --frozen-lockfile
`),
    ),
  ],
]);

const failures = (yaml: string) =>
  trustFailures(credentialedJobs([parseWorkflow("w.yml", parse(yaml))]), ACTIONS);
const holders = (yaml: string) =>
  credentialedJobs([parseWorkflow("w.yml", parse(yaml))]).map(
    ({ job, holds }) => `${job.id}: ${holds.join(", ")}`,
  );

describe("a job holds a credential", () => {
  test("when its token can write a scope", () => {
    expect(
      holders(`
permissions:
  contents: read
jobs:
  reads:
    steps: []
  publishes:
    permissions:
      contents: read
      id-token: write
    steps: []
`),
    ).toEqual(["publishes: id-token: write"]);
  });

  test("when no permissions are declared, so it takes the repository's default", () => {
    expect(holders("jobs:\n  j:\n    steps: []\n")).toEqual([
      "j: the repository's default token",
    ]);
  });

  test.each([
    ["write-all", ["j: write-all"]],
    ["read-all", []],
    ["{}", []],
  ])("by what permissions: %s grants", (permissions, held) => {
    expect(holders(`permissions: ${permissions}\njobs:\n  j:\n    steps: []\n`)).toEqual(held);
  });

  test("when it names a secret, its own token aside", () => {
    expect(
      holders(`
permissions: read-all
jobs:
  own:
    steps:
      - run: gh pr view
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
  named:
    steps:
      - uses: actions/checkout@v4
        with:
          token: \${{ secrets.GH_TOKEN }}
  indexed:
    steps:
      - run: echo
        env:
          KEY: \${{ secrets['NPM_KEY'] }}
`),
    ).toEqual(["named: secrets.GH_TOKEN", "indexed: secrets.NPM_KEY"]);
  });

  test("when the workflow's env names a secret every job then has", () => {
    expect(
      holders(`
permissions: read-all
env:
  KEY: \${{ secrets.NPM_KEY }}
jobs:
  j:
    steps: []
`),
    ).toEqual(["j: secrets.NPM_KEY"]);
  });
});

describe("a job that holds a credential restores no cache entry", () => {
  const job = (steps: string) => `
jobs:
  publish:
    permissions:
      id-token: write
    steps:
${steps}`;

  test.each([
    ["actions/cache", "      - uses: actions/cache@v4\n"],
    ["a cache restore", "      - uses: actions/cache/restore@v4\n        with:\n          key: k\n"],
    ["setup-node's store", "      - uses: actions/setup-node@v4\n        with:\n          cache: npm\n"],
    ["pnpm's store", "      - uses: pnpm/action-setup@v4\n        with:\n          cache: true\n"],
  ])("refused: %s", (_, steps) => {
    expect(failures(job(steps))).toHaveLength(1);
  });

  test("an action not known to leave the cache alone is refused", () => {
    expect(failures(job("      - uses: someone/setup-thing@v1\n"))).toEqual([
      "w.yml publish: holds id-token: write, and someone/setup-thing is not known to leave the cache alone",
    ]);
  });

  test("a lookup that restores nothing, a save, and setups without a cache pass", () => {
    expect(
      failures(
        job(`      - uses: actions/checkout@v4
      - uses: actions/cache/restore@v4
        with:
          lookup-only: true
      - uses: actions/cache/save@v4
      - uses: actions/setup-node@v4
        with:
          cache: ''
      - uses: pnpm/action-setup@v4
      - run: npm publish
`),
      ),
    ).toEqual([]);
  });

  test("a local action's steps are read with the inputs its caller gave", () => {
    expect(failures(job(`      - uses: ${NODE_SETUP}\n`))).toEqual([]);
    expect(failures(job(`      - uses: ${NODE_SETUP}\n        with:\n          cache: pnpm\n`))).toEqual([
      `w.yml publish: holds id-token: write, and ${NODE_SETUP} > actions/setup-node restores the pnpm store`,
    ]);
  });

  test("a local action that does not exist is refused", () => {
    expect(() => failures(job("      - uses: ./.github/actions/missing\n"))).toThrow(
      "./.github/actions/missing: no such local action",
    );
  });
});

test("a job that holds no credential may restore the cache", () => {
  expect(
    failures(`
permissions:
  contents: read
jobs:
  test:
    steps:
      - uses: ${NODE_SETUP}
        with:
          cache: pnpm
      - uses: someone/setup-thing@v1
      - uses: actions/cache@v4
`),
  ).toEqual([]);
});

test("a job without steps is refused rather than passed unread", () => {
  expect(() =>
    parseWorkflow("w.yml", parse("jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n")),
  ).toThrow("w.yml call: has no steps");
});
