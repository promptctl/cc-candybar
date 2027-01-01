// Assemble the browser experiments *after* the portable guide and the
// statusline explorer have been built into the version directory.
import { execFileSync } from "node:child_process";
import console from "node:console";
import process from "node:process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { deployment, pageStamp, versionAssets, tag } from "./asset-version.mjs";
import { landscapeDir } from "./landscape-dir.mjs";
import { buildStudyClients } from "./study-clients.mjs";
import { studyPage } from "./documents.mjs";
import { studies, retainedStudies, studyFile, checkStudies, comparisonFiles, glasswingFiles } from "./studies.mjs";

const destination = process.argv[2];
if (!destination || process.argv.length !== 3) throw new Error("Usage: node site/publish-studies.mjs <version>");
const root = path.resolve(destination);
const output = name => path.join(root, name);
const read = name => readFileSync(output(name), "utf8");
const run = (program, ...args) => execFileSync(program, args, { stdio: "inherit" });
const groups = studies(landscapeDir());
const listed = groups.flatMap(section => section.entries);
const retained = retainedStudies(groups);
const entries = [...listed, ...retained];

// The guide and explorer already occupy their version-relative destinations.
// Place each additional artifact once even if it has multiple deep links.
const copies = new Map(Object.entries(glasswingFiles));
for (const { artifact, assets, href } of entries) {
  if (artifact) copies.set(studyFile(href), artifact);
  // [LAW:dataflow-not-control-flow] Copy every entry-declared relative asset uniformly.
  for (const [dest, src] of Object.entries(assets ?? {})) copies.set(dest, src);
}
for (const file of comparisonFiles)
  copies.set("studies/interactions/" + file, "packages/motion-v2/example/installed-study/" + file);

// Generate each comparison and take only its published inputs.
run("npm", "--prefix", "packages/motion-v2", "run", "study");
run("npm", "--prefix", "packages/motion-v2", "run", "lantern");
run("npm", "--prefix", "packages/motion-v2", "run", "glasswing");
run("npm", "--prefix", "packages/motion-v2", "run", "surfaces");
const surfaces = "packages/motion-v2/example/installed-surfaces/";
copies.set("studies/surfaces/app/study.css", surfaces + "view/study.css");
const lantern = "packages/motion-v2/example/installed-lantern/";
copies.set("studies/lantern/app/study.css", lantern + "view/study.css");
copies.set("studies/lantern/app/press-comparisons.json", lantern + "evidence/press-comparisons.json");
// Use the same entry points as the two local development servers,
// including the browser-only comparisons documented in the package.
for (const [suite, directory] of [["demo", "studies/examples/app"], ["study", "studies/interactions/build"]])
  run("npm", "--prefix", "packages/motion-v2", "run", suite + ":bundle", "--",
    "--minify", "--outdir=" + output(directory));
await buildStudyClients(root, entries);

run(process.execPath, "docs/design/probes/split-star/build.mjs", output("split-star.html"));
run("npm", "--prefix", "docs/design/probes/salva", "run", "build");
run(process.execPath, "--require", "./scripts/lib/version-stamp.cjs", "--import", "tsx", "proto-looks/render.ts");
run(process.execPath, "proto-looks/build.mjs");
await build({
  stdin: {
    contents: 'export { listThemePalettes, getThemePalette } from "@promptctl/rich-js"',
    resolveDir: process.cwd(),
  },
  format: "iife", globalName: "RJ", bundle: true, minify: true,
  outfile: output("studies/colour-demo-richjs.js"),
});

for (const [name, source] of copies) {
  mkdirSync(path.dirname(output(name)), { recursive: true });
  if (name.endsWith(".html")) {
    let markup = readFileSync(source, "utf8");
    // Older standalone sketches assume a desktop browser.
    if (!markup.includes('name="viewport"'))
      markup = markup.replace("<title>", '<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>');
    writeFileSync(output(name), versionAssets(markup));
  } else copyFileSync(source, output(name));
}

for (const entry of retained) {
  if (!("redirect" in entry)) continue;
  const target = path.posix.relative(path.posix.dirname(entry.href), entry.redirect).replaceAll("&", "&amp;");
  writeFileSync(output(entry.href), `<!doctype html><html lang="en"><meta charset="utf-8">
<title>CandyMotion study</title><meta http-equiv="refresh" content="0;url=${target}">
<a href="${target}">Open the study</a></html>`);
}

const template = readFileSync("site/layout.html", "utf8");
writeFileSync(output("studies.html"), studyPage(template, tag, groups, "./"));
// Only the assembled version contains every producer's HTML, including
// the explorer and the self-contained probes. Leave the portable guide alone.
if (deployment) {
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }))
    if (file.endsWith(".html")) writeFileSync(output(file), pageStamp(file, deployment) + read(file));
}
const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.html"], { encoding: "utf8" });
checkStudies(listed, tracked.split("\0"), read, deployment, retained);
console.log(`Checked ${entries.length} public studies and demos in ${root}`);
