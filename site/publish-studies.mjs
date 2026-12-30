// Assemble the browser experiments *after* the portable guide and the
// statusline explorer have been built into the version directory.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { versionAssets, tag } from "./asset-version.mjs";
import { landscapeDir } from "./landscape-dir.mjs";
import { studies, publicGuide, checkStudies, comparisonFiles } from "./studies.mjs";

if (process.argv.length !== 3) throw new Error("Usage: node site/publish-studies.mjs <version>");
const root = path.resolve(process.argv[2]);
const output = name => path.join(root, name);
const read = name => readFileSync(output(name), "utf8");
const run = (program, ...args) => execFileSync(program, args, { stdio: "inherit" });
const copy = (source, name) => {
  mkdirSync(path.dirname(output(name)), { recursive: true });
  copyFileSync(source, output(name));
};
const entries = studies(landscapeDir()).flatMap(section => section.entries);
const destinations = new Map(entries.map(({ source, href }) => [source, href.split(/[?#]/)[0]]));
const example = "packages/motion-v2/example";
const study = example + "/installed-study";

// Generate each comparison and take only its published inputs.
run("npm", "--prefix", "packages/motion-v2", "run", "study");
for (const file of comparisonFiles)
  copy(study + "/" + file, "studies/interactions/" + file);
// Use the same entry points as the two local development servers,
// including the browser-only comparisons documented in the package.
for (const [suite, directory] of [["demo", "studies/examples/app"], ["study", "studies/interactions/build"]])
  run("npm", "--prefix", "packages/motion-v2", "run", suite + ":bundle", "--",
    "--minify", "--outdir=" + output(directory));
for (const [source, href] of destinations) {
  if (source.startsWith(example + "/")) {
    mkdirSync(path.dirname(output(href)), { recursive: true });
    writeFileSync(output(href), versionAssets(readFileSync(source, "utf8")));
  }
}

run(process.execPath, "docs/design/probes/split-star/build.mjs", output("split-star.html"));
run("npm", "--prefix", "docs/design/probes/salva", "run", "build");
copy("docs/design/probes/salva/dist/index.html", "photon-wheel.html");
run(process.execPath, "--require", "./scripts/lib/version-stamp.cjs", "--import", "tsx", "proto-looks/render.ts");
run(process.execPath, "proto-looks/build.mjs");
copy("proto-looks/accent-looks.html", "studies/accent-looks.html");
for (const [source, href] of destinations) {
  if (source.startsWith("design-docs/") && !source.startsWith("design-docs/peer-exploration/"))
    copy(source, href);
}
writeFileSync(output("studies/colour-demo.html"), versionAssets(read("studies/colour-demo.html")));
await build({
  stdin: {
    contents: 'export { listThemePalettes, getThemePalette } from "@promptctl/rich-js"',
    resolveDir: process.cwd(),
  },
  format: "iife", globalName: "RJ", bundle: true, minify: true,
  outfile: output("studies/colour-demo-richjs.js"),
});

writeFileSync(output("studies.html"), read("studies.html").replaceAll(`href="${publicGuide}`, 'href="./'));
const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.html"], { encoding: "utf8" });
checkStudies(entries, tracked.split("\0"), read, tag);
console.log(`Checked ${entries.length} public studies and demos in ${root}`);
