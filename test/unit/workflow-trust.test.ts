import { parse } from "yaml";

import {
  parseAction,
  parseWorkflow,
  trustedJobs,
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
  action(
    "./.github/actions/empty-default",
    `
inputs:
  cache:
    default:
runs:
  using: composite
  steps:
    - uses: actions/setup-node@v4
      with:
        cache: \${{ inputs.CACHE }}
`,
  ),
]);

const workflow = (yaml: string) => parseWorkflow("w.yml", parse(yaml));
const failures = (yaml: string) => trustFailures(trustedJobs([workflow(yaml)]), ACTIONS);
const holders = (yaml: string) =>
  trustedJobs([workflow(yaml)]).map(({ job, why }) => `${job.id}: ${why.join("; ")}`);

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
    ).toEqual(["publishes: holds id-token: write"]);
  });

  test("when no permissions are declared, so it takes the repository's default", () => {
    expect(holders("jobs:\n  j:\n    steps: []\n")).toEqual([
      "j: holds the repository's default token",
    ]);
  });

  test.each([
    ["write-all", ["j: holds write-all"]],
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
  own-in-any-case:
    steps:
      - run: gh pr view
        env:
          GH_TOKEN: \${{ Secrets.github_token }}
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
  build:
    steps: []
  output:
    needs: build
    steps:
      - run: echo \${{ needs.build.outputs.secrets }}
`),
    ).toEqual(["named: holds secrets.GH_TOKEN", "indexed: holds secrets.NPM_KEY"]);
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
    ).toEqual(["j: holds secrets reached by an expression"]);
  });

  test("when a quoted '}}' comes before the secret, as GitHub's lexer reads it", () => {
    expect(
      holders(`
permissions: read-all
jobs:
  j:
    steps:
      - run: echo
        env:
          X: \${{ format('}}', secrets.NPM_KEY) }}
`),
    ).toEqual(["j: holds secrets.NPM_KEY"]);
  });

  test("an expression that is never closed is refused rather than read as text", () => {
    expect(() =>
      holders("jobs:\n  j:\n    steps:\n      - run: echo \${{ secrets.NPM_KEY\n"),
    ).toThrow("w.yml j: an expression is never closed");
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
    ).toEqual(["j: holds secrets.NPM_KEY"]);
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
    ).toEqual(["call: holds every secret (inherit)"]);
  });
});

describe("a credential rests on every job whose outputs reach one", () => {
  const pipeline = (read: string) => `
permissions: read-all
jobs:
  key:
    outputs:
      key: \${{ steps.k.outputs.key }}
    steps: []
  build:
    needs: key
    outputs:
      digest: \${{ steps.b.outputs.digest }}
    steps:
      - run: echo \${{ needs.key.outputs.key }}
  gate:
    needs: build
    steps: []
  publish:
    needs: [build, gate]
    permissions:
      id-token: write
    if: ${read}
    steps: []
`;

  test("through every job its outputs pass on the way", () => {
    expect(holders(pipeline("needs.build.outputs.digest != ''"))).toEqual([
      "key: build reads its outputs",
      "build: publish reads its outputs",
      "publish: holds id-token: write",
    ]);
  });

  test("but not a job whose result alone it reads, a verdict rather than data it made", () => {
    expect(holders(pipeline("needs.gate.result == 'success'"))).toEqual([
      "publish: holds id-token: write",
    ]);
  });

  test("and every job it needs, when it reads the whole context", () => {
    expect(holders(pipeline("\${{ toJSON(needs) != '' }}"))).toEqual([
      "key: build reads its outputs",
      "build: publish reads its outputs",
      "gate: publish reads its outputs",
      "publish: holds id-token: write",
    ]);
  });

  test("a read of a job it does not need is refused", () => {
    expect(() => holders(pipeline("needs.key.outputs.key"))).toThrow(
      "w.yml publish: reads needs.key, a job it does not need",
    );
  });

  test("so a build whose outputs publish acts on restores no cache either", () => {
    expect(
      failures(`
permissions: read-all
jobs:
  build:
    outputs:
      digest: \${{ steps.b.outputs.digest }}
    steps:
      - uses: actions/cache/restore@v4
        with:
          path: target
          key: cargo
  publish:
    needs: build
    permissions:
      id-token: write
    steps:
      - run: echo \${{ needs.build.outputs.digest }}
`),
    ).toEqual(["w.yml build: publish reads its outputs, and actions/cache/restore@v4 restores the entry its key names"]);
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

  test("a setup whose store is switched on in another case is read as GitHub reads it", () => {
    expect(failures(job("      - uses: actions/setup-node@v4\n        with:\n          CACHE: npm\n"))).toEqual(
      refusal("actions/setup-node@v4 restores the package manager's store"),
    );
  });

  test("a save, a lookup that restores nothing, and setups whose store is off, given empty or left at its default, pass", () => {
    expect(
      failures(
        job(`      - uses: actions/checkout@v4
      - uses: actions/cache/save@v4
      - uses: actions/cache/restore@v4
        with:
          key: k
          lookup-only: true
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

  test("a local action's empty default is '', and its inputs are bound in any case", () => {
    expect(failures(job("      - uses: ./.github/actions/empty-default\n"))).toEqual([]);
    expect(
      failures(job("      - uses: ./.github/actions/empty-default\n        with:\n          Cache: pnpm\n")),
    ).toEqual(refusal("./.github/actions/empty-default > actions/setup-node@v4 restores the package manager's store"));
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
