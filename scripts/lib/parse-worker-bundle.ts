import path from "node:path";
import { isBuiltin } from "node:module";
import { build } from "esbuild";
import type { TsdownPlugin } from "tsdown";
import { mayImport, zoneOf } from "../import-zones.mjs";

const ENTRY = "src/transcript-parse-worker.ts";
// [LAW:single-enforcer] The one module that reads the baked worker code.
const STAMPED = "src/daemon/parse-worker-script.ts";
const TOKEN = "__PARSE_WORKER__";

// The parse worker's code, as one CommonJS script a worker evaluates: the
// line parse and the worker's message loop, with no module of the host and
// no builtin but the worker's port. [LAW:effects-at-boundaries]
export async function bundleParseWorker(
  root: string,
): Promise<{ readonly code: string; readonly inputs: readonly string[] }> {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [ENTRY],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    write: false,
    minify: true,
    metafile: true,
    plugins: [
      {
        name: "parse-worker-imports",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, ({ path: specifier }) =>
            isBuiltin(specifier) &&
            specifier.replace(/^node:/, "") !== "worker_threads"
              ? { errors: [{ text: `The parse worker imports ${specifier}` }] }
              : undefined,
          );
        },
      },
    ],
  });
  const [js] = result.outputFiles;
  if (js === undefined || result.outputFiles.length !== 1)
    throw new Error("The parse worker must bundle to one script");
  const inputs = Object.keys(result.metafile.inputs);
  for (const input of inputs)
    if (
      input !== ENTRY &&
      input.startsWith("src/") &&
      !mayImport("parse-worker", zoneOf(input))
    )
      throw new Error(`The parse worker imports a host module: ${input}`);
  return { code: js.text, inputs };
}

// [LAW:one-source-of-truth] Bakes the parse worker's code into the one module
// that reads it, on every build, so the bundle's worker runs the parse this
// build was made with.
export function parseWorker(root: string): TsdownPlugin {
  const stamped = path.join(root, STAMPED);
  let code = "";
  return {
    name: "cc-candybar:parse-worker",
    async buildStart() {
      const bundled = await bundleParseWorker(root);
      for (const input of bundled.inputs)
        this.addWatchFile(path.resolve(root, input));
      code = bundled.code;
    },
    transform(source: string, id: string) {
      if (id !== stamped) return null;
      if (!source.includes(TOKEN))
        this.error(`${STAMPED} no longer reads ${TOKEN}`);
      // A function, so `$&` and its kin in the code are not patterns.
      return source.replaceAll(TOKEN, () => JSON.stringify(code));
    },
  };
}
