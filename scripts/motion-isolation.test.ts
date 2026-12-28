// [LAW:behavior-not-structure] Mutate throwaway packages so a passing check cannot rely on the current checkout.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkMotionImports } from "./lib/motion-isolation.js";

const packages = [
  { folder: "motion", name: "@promptctl/motion" },
  { folder: "motion-v2", name: "@promptctl/candymotion" },
] as const;

test("the installed checkout respects both package boundaries", () => {
  checkMotionImports(process.cwd());
});

for (const [owner, peer] of [packages, [packages[1], packages[0]]] as const) {
  test(
    owner.name + " is independent through source, helpers and artifacts",
    (t) => {
      const root = mkdtempSync(join(tmpdir(), peer.folder + "-checkout-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      function write(file: string, contents: string) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
        return path;
      }
      const dir = "packages/" + owner.folder;
      for (const pkg of packages) {
        write(
          "packages/" + pkg.folder + "/package.json",
          JSON.stringify({ name: pkg.name }),
        );
        write(
          "packages/" + pkg.folder + "/src/index.ts",
          "export type T = number;",
        );
        write("packages/" + pkg.folder + "/tsconfig.json", "{}");
      }
      write(
        dir + "/tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            paths: { alias: ["../" + peer.folder + "/src/index.ts"] },
          },
        }),
      );
      write("lib/shared.ts", "export type X = number");
      write(
        "test/tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            paths: {
              testAlias: ["../packages/" + peer.folder + "/src/index.ts"],
            },
          },
        }),
      );
      write(dir + "/src/ok.ts", 'export * from "../../../lib/shared.js"');
      write("node_modules/shared/package.json", '{"name":"shared"}');
      write("node_modules/shared/index.d.ts", "export type X = number;");
      write(dir + "/src/shared.ts", 'export * from "shared"');
      write(
        dir + "/package.json",
        JSON.stringify({ name: owner.name, dependencies: { shared: "*" } }),
      );
      checkMotionImports(root);
      const forbidden = new RegExp(peer.name);
      const relative = "../../" + peer.folder + "/src/index.js";
      write(
        "lib/helper.ts",
        'export * from "../packages/' + peer.folder + '/src/index.js"',
      );
      for (const [file, code] of [
        ["node_modules/shared/index.d.ts", 'export * from "' + peer.name + '"'],
        [dir + "/src/type.ts", 'import type { T } from "' + peer.name + '"'],
        [dir + "/example/demo.js", 'import("' + relative + '")'],
        [dir + "/test/test.ts", 'import "alias"'],
        [dir + "/src/use.ts", 'import "../../../lib/helper.js"'],
        ["test/unit/" + owner.folder + "-alias.mts", 'import "testAlias"'],
        [
          "audits/" + owner.folder + "-description.ts",
          'import type { Subject } from "' + peer.name + '"',
        ],
        [
          dir + "/dist/index.d.ts",
          'export type X = import("' + peer.name + '/sub").X',
        ],
        [dir + "/dist/mod.cjs", 'require("' + peer.name + '")'],
        [dir + "/dist/path.cjs", 'require.resolve("' + peer.name + '")'],
        [dir + "/src/cjs.cts", 'import mod = require("' + peer.name + '")'],
        [
          dir + "/src/types.d.ts",
          '/// <reference types="' + peer.name + '" />',
        ],
        [
          "test/unit/" + owner.folder + "-example.ts",
          'export * from "' + peer.name + '"',
        ],
      ] as const) {
        const path = write(file, code);
        assert.throws(() => checkMotionImports(root), forbidden, file);
        rmSync(path);
      }
      for (const code of ["import(variable)", "import /* lazy */ (variable)"]) {
        const unknown = write(dir + "/src/load.ts", code);
        assert.throws(() => checkMotionImports(root), /isolation/, code);
        rmSync(unknown);
      }
      write(
        "node_modules/shared/package.json",
        JSON.stringify({ name: "shared", dependencies: { [peer.name]: "*" } }),
      );
      assert.throws(() => checkMotionImports(root), forbidden);
      write("node_modules/shared/package.json", '{"name":"shared"}');
      for (const protocol of ["npm:", "workspace:"]) {
        write(
          dir + "/package.json",
          JSON.stringify({
            name: owner.name,
            devDependencies: { alias: protocol + peer.name + "@*" },
          }),
        );
        assert.throws(() => checkMotionImports(root), forbidden, protocol);
      }
      write(
        dir + "/package.json",
        JSON.stringify({
          name: owner.name,
          dependencies: { alias: "file:../" + peer.folder },
        }),
      );
      assert.throws(() => checkMotionImports(root), forbidden);
      rmSync(join(root, "packages", peer.folder), { recursive: true });
      assert.throws(() => checkMotionImports(root), forbidden);
      write(dir + "/package.json", JSON.stringify({ name: owner.name }));
      checkMotionImports(root);
    },
  );
}
