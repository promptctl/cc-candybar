import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

// Motion's grip and the tank must resolve to one WASM instance.
const options = {
  bundle: true,
  write: false,
  minify: true,
  target: "es2022",
  alias: {
    "@dimforge/rapier2d-compat": resolve(
      "node_modules/@promptctl/rapier2d-salva-compat/dist/rapier.mjs",
    ),
  },
};
const bundle = async (file) =>
  (await build({ ...options, entryPoints: [file] })).outputFiles[0].text;
await mkdir("dist", { recursive: true });
const html = await readFile("index.html", "utf8");
const app = (await bundle("app.ts")).replaceAll("</script", "<\\/script");
await writeFile(
  "dist/index.html",
  html.replace("<!--bundle-->", () => `<script>${app}</script>`),
);
if (process.argv.includes("--check")) {
  const worker = await bundle("worker.ts");
  await writeFile(
    "dist/check.js",
    `window.workerSource=${JSON.stringify(worker)};
` + (await bundle("check.ts")),
  );
}
