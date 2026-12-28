import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkMotionImports } from "./lib/motion-isolation.js";

test("the installed checkout respects both package boundaries", () => {
  checkMotionImports(process.cwd());
});

// [LAW:no-ambient-temporal-coupling] Each case describes a complete checkout.
// Replacing an installed declaration cannot affect another case.
type Files = Record<string, string | object>;
function check(files: Files, prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix + "-checkout-"));
  try {
    for (const [file, data] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        typeof data === "string" ? data : JSON.stringify(data),
      );
    }
    checkMotionImports(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const legacy = { folder: "motion", name: "@promptctl/motion" };
const next = { folder: "motion-v2", name: "@promptctl/candymotion" };
for (const [owner, peer] of [
  [legacy, next],
  [next, legacy],
] as const) {
  const dir = `packages/${owner.folder}`;
  const other = `packages/${peer.folder}`;
  const alias = (paths: Record<string, string[]>) => ({
    compilerOptions: { paths },
  });
  const manifest = `${dir}/package.json`;
  const base = {
    [manifest]: { name: owner.name, dependencies: { shared: "*" } },
    [`${dir}/tsconfig.json`]: alias({
      alias: [`../${peer.folder}/src/index.ts`],
    }),
    [`${dir}/src/index.ts`]:
      'export * from "../../../lib/shared.js"; export * from "shared"',
    // The two projects see the same test through different path aliases.
    "tsconfig.json": alias({ rootAlias: [`./${other}/src/index.ts`] }),
    "test/tsconfig.json": alias({ testAlias: [`../${other}/src/index.ts`] }),
    "lib/shared.ts": "export type X = number;",
    "lib/helper.ts": `export * from "../${other}/src/index.js"`,
    "node_modules/shared/package.json": { name: "shared" },
    "node_modules/shared/index.d.ts": "export type X = number;",
  };
  const installed = {
    ...base,
    [`${other}/package.json`]: { name: peer.name },
    [`${other}/src/index.ts`]: "export type T = number;",
    [`${other}/tsconfig.json`]: {},
  };
  const forbidden = new RegExp(peer.name);
  const local = {
    name: owner.name,
    dependencies: { alias: `file:../${peer.folder}` },
  };
  test(owner.name + " may stand alone or coexist with its peer", () => {
    check(installed, peer.folder);
    check(base, peer.folder);
    assert.throws(
      () => check({ ...base, [manifest]: local }, peer.folder),
      forbidden,
    );
  });

  const reexport = `export * from "${peer.name}"`;
  const source = `${dir}/src/index.ts`;
  const run = (changes: Files) =>
    check({ ...installed, [source]: "export {}", ...changes }, peer.folder);
  const rejects = (changes: Files) =>
    assert.throws(() => run(changes), forbidden);

  test(owner.name + " follows both declarations and executable files", () => {
    const main = {
      "node_modules/shared/package.json": {
        name: "shared",
        types: "./index.d.ts",
        main: "./index.js",
      },
      "node_modules/shared/index.js": reexport,
    };
    run({ ...main, [source]: 'import type { X } from "shared"' });
    const erased = { ...main, [source]: 'import { type X } from "shared"' };
    run(erased);
    rejects({
      ...erased,
      [`${dir}/tsconfig.json`]: {
        compilerOptions: { verbatimModuleSyntax: true },
      },
    });
    run({ ...main, [source]: 'export { type X } from "shared"' });
    rejects({ ...main, [source]: 'import "shared"' });
    rejects({
      [source]: 'import "../../../lib/pair.js"',
      "lib/pair.d.ts": "export type T = number",
      "lib/pair.js": reexport,
    });
    for (const order of ["ab", "ba"]) {
      run({
        [source]: 'import type { X } from "../../../lib/only.js"',
        "lib/only.ts": 'export * from "shared"',
        ...main,
      });
      rejects({
        ...main,
        [source]: [...order]
          .map((key) =>
            key === "a"
              ? 'import type { X } from "../../../lib/only.js"'
              : 'import "../../../lib/only.js"',
          )
          .join(";"),
        "lib/only.ts": 'export * from "shared"',
      });
    }
  });

  test(
    owner.name + " follows only the selected runtime and types branches",
    () => {
      const library = "node_modules/shared/";
      const shared = {
        [`${dir}/tsconfig.json`]: { compilerOptions: { module: "NodeNext" } },
        [library + "package.json"]: {
          name: "shared",
          exports: {
            ".": {
              import: { types: "./api.d.mts", default: "./api.mjs" },
              require: { types: "./api.d.cts", default: "./api.cjs" },
            },
          },
        },
        [library + "api.d.mts"]: "export type T = number",
        [library + "api.d.cts"]: "export type T = number",
        [library + "api.mjs"]: "export {}",
        [library + "api.cjs"]: "module.exports = {}",
      };
      const esm = { [`${dir}/src/use.mts`]: 'import "shared"' };
      const cjs = { [`${dir}/src/use.cts`]: 'import lib = require("shared")' };
      for (const [extension, selected, unused] of [
        ["mjs", esm, cjs],
        ["d.mts", esm, cjs],
        ["cjs", cjs, esm],
        ["d.cts", cjs, esm],
      ] as const) {
        const branch = {
          ...shared,
          [library + "api." + extension]:
            extension === "cjs" ? `require("${peer.name}")` : reexport,
        };
        run({ ...branch, ...unused });
        rejects({ ...branch, ...selected });
      }
    },
  );

  test(owner.name + " keeps the test's aliases through shared helpers", () => {
    const helper = {
      [source]: 'import "../../../lib/transitive.js"',
      "lib/transitive.ts": 'export type { T } from "testAlias"',
    };
    run(helper);
    rejects({
      ...helper,
      [`test/unit/${owner.folder}-indirect.ts`]:
        'import "../../lib/transitive.js"',
    });
  });
  test(owner.name + " follows compiler inputs outside the source tree", () => {
    const config = `${dir}/tsconfig.json`;
    const relative = `../${peer.folder}`;
    rejects({ [config]: { files: [relative + "/src/index.ts"] } });
    rejects({ [config]: { extends: relative + "/tsconfig.json" } });
    rejects({ [config]: { references: [{ path: relative }] } });
    rejects({ [config]: { compilerOptions: { types: [peer.name] } } });
    rejects({
      [config]: { extends: "../../base.json" },
      "base.json": { extends: "./" + other + "/tsconfig.json" },
    });
  });
  test(
    owner.name + " distinguishes loader bindings from local functions",
    () => {
      const script = `${dir}/example/loader.mjs`;
      const loader =
        'import {createRequire as make} from "node:module"; const load = make(import.meta.url);';
      run({
        [script]: `${loader} function f(load){load("${peer.name}")} const require = x => x > 0; require(3)`,
      });
      rejects({ [script]: `${loader} load("${peer.name}")` });
      rejects({ [script]: `${loader} load.resolve("${peer.name}")` });
      const common = `${dir}/example/loader.cjs`;
      const code = `const { createRequire: make } = require("node:module"); const load = make(__filename);`;
      run({ [common]: `${code} function f(load){load("${peer.name}")}` });
      rejects({ [common]: `${code} load("${peer.name}")` });
      const dynamic =
        'const {createRequire: make} = await import("node:module"); const load = make(import.meta.url);';
      run({ [script]: `${dynamic} function f(load){load("${peer.name}")}` });
      rejects({ [script]: `${dynamic} load("${peer.name}")` });
      rejects({ [script]: `import.meta.resolve("${peer.name}")` });
      run({
        [script]: `const local = {resolve: x => x}; local.resolve("${peer.name}")`,
      });
      rejects({
        [script]: `/** @typedef {import("${peer.name}").Value} Value */\nexport const x = 1`,
      });
      rejects({
        [script]: `/** @import { Value } from "${peer.name}" */\nexport const x = 1`,
      });
      rejects({
        [script]: `/** @typedef {{\n * value: import("${peer.name}").Value\n * }} Box */\n/** @type {Box} */ const box = { value: 1 }`,
      });
      assert.throws(
        () => run({ [script]: loader + "load(variable)" }),
        /isolation/,
      );
    },
  );
  const cases: Files = {
    "node_modules/shared/index.d.ts": reexport,
    "node_modules/shared/package.json": {
      name: "shared",
      dependencies: { [peer.name]: "*" },
    },
    [`${dir}/src/type.ts`]: `import type { T } from "${peer.name}"`,
    [`${dir}/example/demo.js`]: `import("../../${peer.folder}/src/index.js")`,
    [`${dir}/test/test.ts`]: 'import "alias"',
    [`${dir}/src/use.ts`]: 'import "../../../lib/helper.js"',
    [`test/unit/${owner.folder}-root.mts`]: 'import "rootAlias"',
    [`test/unit/${owner.folder}-alias.mts`]: 'import "testAlias"',
    [`audits/${owner.folder}-description.ts`]: `import type { Subject } from "${peer.name}"`,
    [`${dir}/dist/index.d.ts`]: `export type X = import("${peer.name}/sub").X`,
    [`${dir}/dist/mod.cjs`]: `require("${peer.name}")`,
    [`${dir}/dist/path.cjs`]: `require.resolve("${peer.name}")`,
    [`${dir}/src/cjs.cts`]: `import mod = require("${peer.name}")`,
    [`${dir}/src/types.d.ts`]: `/// <reference types="${peer.name}" />`,
    [`test/unit/${owner.folder}-example.ts`]: reexport,
    [manifest]: local,
  };
  for (const [file, data] of Object.entries(cases)) {
    test(`${owner.name} rejects a dependency through ${file}`, () => {
      assert.throws(
        () => check({ ...installed, [file]: data }, peer.folder),
        forbidden,
      );
    });
  }
  for (const protocol of ["npm:", "workspace:"]) {
    test(owner.name + " rejects " + protocol + " aliases", () => {
      const devDependencies = { alias: protocol + peer.name + "@*" };
      assert.throws(
        () =>
          check(
            { ...installed, [manifest]: { name: owner.name, devDependencies } },
            peer.folder,
          ),
        forbidden,
      );
    });
  }
  for (const code of ["import(variable)", "import /* lazy */ (variable)"]) {
    test(owner.name + " requires a known target for " + code, () => {
      assert.throws(
        () =>
          check({ ...installed, [`${dir}/src/load.ts`]: code }, peer.folder),
        /isolation/,
      );
    });
  }
}
