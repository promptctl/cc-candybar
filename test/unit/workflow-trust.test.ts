import { parse } from "yaml";

import {
  credentialedJobs,
  parseAction,
  parseWorkflow,
  trustFailures,
  type LocalAction,
} from "../../scripts/lib/workflow-trust";

// A node setup whose store cache its caller chooses, as the repository's is,
// and actions that call each other or run what this check cannot read.
const NODE_SETUP = "./.github/actions/node-setup";
const action = (where: string, yaml: string): [string, LocalAction] => [
  where,
  parseAction(where, parse(yaml)),
];
const ACTIONS: ReadonlyMap<string, LocalAction> = new Map([
  action(
    NODE_SETUP,
    `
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
`,
  ),
  action(
    "./.github/actions/store",
    `
inputs:
  store:
    default: ''
runs:
  using: composite
  steps:
    - uses: pnpm/action-setup@v4
      with:
        cache: \${{ inputs.store == 'pnpm' }}
`,
  ),
  action(
    "./.github/actions/loop",
    "runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/loop\n",
  ),
  action("./.github/actions/node", "runs:\n  using: node24\n  main: index.js\n"),
]);

const workflow = (yaml: string) => parseWorkflow("w.yml", parse(yaml));
const failures = (yaml: string) => trustFailures(credentialedJobs([workflow(yaml)]), ACTIONS);
const holders = (yaml: string) =>
  credentialedJobs([workflow(yaml)]).map(({ job, holds }) => `${job.id}: ${holds.join(", ")}`);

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
  output:
    steps:
      - run: echo \${{ needs.build.outputs.secrets }}
`),
    ).toEqual(["named: secrets.GH_TOKEN", "indexed: secrets.NPM_KEY"]);
  });

  test.each([
    ["the whole context", "${{ toJSON(secrets) }}"],
    ["a computed name", "${{ secrets[format('{0}_KEY', 'NPM')] }}"],
    ["a name GitHub's expressions cannot quote", '${{ secrets["NPM_KEY"] }}'],
  ])("when an expression reaches the secrets by %s", (_, reach) => {
    expect(
      holders(`
permissions: read-all
jobs:
  j:
    steps:
      - run: echo
        env:
          ALL: |
            ${reach}
`),
    ).toEqual(["j: secrets reached by an expression"]);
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

  test("when it calls a workflow with every secret it has", () => {
    expect(
      holders(`
permissions: read-all
jobs:
  call:
    uses: ./.github/workflows/other.yml
    secrets: inherit
`),
    ).toEqual(["call: every secret (inherit)"]);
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
  const refusal = (found: string) => [`w.yml publish: holds id-token: write, and ${found}`];

  test.each([
    ["setup-node's store", "actions/setup-node@v4", "cache: npm", "restores the package manager's store"],
    ["pnpm's store", "pnpm/action-setup@v4", "cache: true", "restores the pnpm store"],
    [
      "a store turned on by an expression",
      "pnpm/action-setup@v4",
      "cache: ${{ true }}",
      "may restore the pnpm store: its cache is ${{ true }}, an expression this check does not evaluate",
    ],
  ])("refused: %s", (_, uses, input, found) => {
    expect(failures(job(`      - uses: ${uses}\n        with:\n          ${input}\n`))).toEqual(
      refusal(`${uses} ${found}`),
    );
  });

  test.each([
    ["an action it has no rule for", "someone/setup-thing@v1"],
    ["a known action at another ref", "actions/checkout@v5"],
    ["a cache action", "actions/cache@v4"],
    ["a docker image", "docker://alpine:3"],
  ])("refused: %s, as not known to leave the cache alone", (_, uses) => {
    expect(failures(job(`      - uses: ${uses}\n`))).toEqual(
      refusal(`${uses} is not known to leave the cache alone`),
    );
  });

  test("a save, and setups whose store is off, given empty or left at its default, pass", () => {
    expect(
      failures(
        job(`      - uses: actions/checkout@v4
      - uses: actions/cache/save@v4
      - uses: actions/setup-node@v4
        with:
          cache: ''
      - uses: actions/setup-node@v4
        with:
          cache:
      - uses: pnpm/action-setup@v4
      - run: npm publish
`),
      ),
    ).toEqual([]);
  });

  test("a local action's steps are read with the inputs its caller gave", () => {
    expect(failures(job(`      - uses: ${NODE_SETUP}\n`))).toEqual([]);
    expect(failures(job(`      - uses: ${NODE_SETUP}\n        with:\n          cache: pnpm\n`))).toEqual(
      refusal(`${NODE_SETUP} > actions/setup-node@v4 restores the package manager's store`),
    );
  });

  test("an input still an expression once its caller's inputs are bound is not read as off", () => {
    expect(failures(job("      - uses: ./.github/actions/store\n"))).toEqual(
      refusal(
        `./.github/actions/store > pnpm/action-setup@v4 may restore the pnpm store: its cache is \${{ inputs.store == 'pnpm' }}, an expression this check does not evaluate`,
      ),
    );
  });

  test("a local action whose code this check cannot read is refused", () => {
    expect(failures(job("      - uses: ./.github/actions/node\n"))).toEqual(
      refusal("./.github/actions/node runs node24 code this check does not read"),
    );
  });

  test("a called workflow is refused, since this check does not read it", () => {
    expect(
      failures(`
jobs:
  call:
    permissions:
      contents: write
    uses: ./.github/workflows/other.yml
`),
    ).toEqual([
      "w.yml call: holds contents: write, and calls ./.github/workflows/other.yml, which this check does not read",
    ]);
  });

  test("a local action that does not exist, or that uses itself, is named", () => {
    expect(() => failures(job("      - uses: ./.github/actions/missing\n"))).toThrow(
      "./.github/actions/missing: no such local action",
    );
    expect(() => failures(job("      - uses: ./.github/actions/loop\n"))).toThrow(
      "./.github/actions/loop > ./.github/actions/loop: uses itself",
    );
  });
});

test("a job that holds no credential may restore the cache, call a workflow, and run any action", () => {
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
      - uses: ./.github/actions/node
      - uses: actions/cache@v4
  call:
    uses: ./.github/workflows/other.yml
`),
  ).toEqual([]);
});

test("a step that neither runs a command nor uses an action is refused rather than read as harmless", () => {
  expect(() => workflow("jobs:\n  j:\n    steps:\n      - name: nothing\n")).toThrow(
    "w.yml j step 1: neither runs a command nor uses an action",
  );
});
