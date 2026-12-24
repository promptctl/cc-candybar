// [LAW:one-source-of-truth] The source-run reader of the package version
// stamp — tsdown's `define` counterpart for anything that runs untranspiled
// source. src/version.ts throws at load without a stamp, so every such process
// preloads this: a run of the entry from source imports it on its command line
// (scripts/lib/daemon/process.ts), and test/setup.ts threads it through
// NODE_OPTIONS to every other child.
// CommonJS so plain `node`, `tsx`, and Jest's sandbox all load it untransformed.
const { version } = require("../../package.json");
globalThis.__PACKAGE_VERSION__ = version;

// The NODE_OPTIONS a caller spawns children with: whatever it already had,
// plus this stamp's preload. One merge, so no caller clobbers an operator's own
// flags or spells the append a second way.
exports.withStamp = (nodeOptions) =>
  [
    nodeOptions ?? "",
    `--import=${require("node:url").pathToFileURL(__filename).href}`,
  ]
    .filter((s) => s !== "")
    .join(" ");
