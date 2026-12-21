// Bundles the consumer the two ways a page can load it and prints what each
// output weighs. Usage: node build.mjs <out-dir>
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const out = path.resolve(process.argv[2] ?? "out");
fs.rmSync(out, { recursive: true, force: true });
const common = { bundle: true, minify: true, target: "es2022", platform: "browser", metafile: true, logLevel: "warning" };

// An ES module page: physics becomes a chunk fetched on first use.
await build({ ...common, entryPoints: ["src/page.ts", "src/bare.ts"], format: "esm", splitting: true, outdir: path.join(out, "esm") });
// A classic script, as the bar ships: esbuild inlines a dynamic import here.
await build({ ...common, entryPoints: ["src/page.ts", "src/physics-script.ts"], format: "iife", outdir: path.join(out, "iife") });

// The two-function module the probe fetches, beside each page.
const add = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);
for (const dir of ["esm", "iife"]) fs.writeFileSync(path.join(out, dir, "add.wasm"), add);
fs.writeFileSync(path.join(out, "esm", "index.html"), '<!doctype html><meta charset="utf-8"><body><script type="module" src="page.js"></script>');
// What the native loading probe opens: an empty page and a sibling worker.
fs.writeFileSync(path.join(out, "esm", "blank.html"), '<!doctype html><meta charset="utf-8"><body>');
fs.writeFileSync(path.join(out, "esm", "worker.js"), 'postMessage("worker ran");');

const sizes = {};
for (const dir of ["esm", "iife"])
  for (const name of fs.readdirSync(path.join(out, dir)).filter((n) => n.endsWith(".js"))) {
    const bytes = fs.readFileSync(path.join(out, dir, name));
    sizes[`${dir}/${name}`] = {
      raw: bytes.length,
      gzip: zlib.gzipSync(bytes, { level: 9 }).length,
      brotli: zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    };
  }
fs.writeFileSync(path.join(out, "sizes.json"), JSON.stringify(sizes, null, 2));
console.log(JSON.stringify(sizes, null, 2));
