// Build the static guide and the in-page daemon into site/dist (or the supplied directory).
import { context } from "esbuild";
import catalog from "./catalog.json" with { type: "json" };
import { documentation } from "./documents.mjs";
import { landscapeDir } from "./landscape-dir.mjs";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const shim = (f) => path.join(here, "shims", f);
const alias = {};
/** @type {[string[], string][]} */
const shimGroups = [
  [["fs"], "fs.ts"],
  [["fs/promises"], "fs-promises.ts"],
  [["os"], "os.ts"],
  [["url"], "url.ts"],
  [["util"], "util.ts"],
  [["timers/promises"], "timers-promises.ts"],
  [["crypto"], "crypto.ts"],
  [["process"], "process.ts"],
  [["child_process"], "child_process.ts"],
  [["net", "https", "http", "readline", "module", "stream/consumers", "v8", "worker_threads", "tty"], "unavailable.ts"],
];
for (const [mods, file] of shimGroups) for (const m of mods) { alias[m] = shim(file); alias[`node:${m}`] = shim(file); }
alias.path = alias["node:path"] = "path-browserify";
alias.events = alias["node:events"] = "events";
alias.stream = alias["node:stream"] = "readable-stream";
alias.buffer = alias["node:buffer"] = "buffer";
alias.string_decoder = alias["node:string_decoder"] = "string_decoder";
alias.timers = alias["node:timers"] = shim("timers.ts");

// `--serve` watches the sources and serves the page on loopback, reloading it on every rebuild;
// `--port` picks the port (0 for any free one). Any other flag is refused.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { serve: { type: "boolean", default: false }, port: { type: "string" } },
});
const serving = values.serve;
if (positionals.length > 1) throw new Error(`one output directory at most, not ${positionals.length}: ${positionals.join(" ")}`);
if (values.port !== undefined && !serving) throw new Error("--port is the dev server's: use it with --serve");
const portText = values.port ?? "8931";
if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) throw new Error(`--port must be a port number, not "${portText}"`);
const port = Number(portText);
// The output directory: site/dist, or the one named as the first positional argument (the test builds into its own).
const dist = path.resolve(positionals[0] ?? path.join(here, "dist"));
rmSync(dist, { recursive: true, force: true });
const page = path.join(here, "..", "scripts", "bar-web");

const explorer = landscapeDir();
const landscape = explorer === null ? null : explorer + "/";

const pages = documentation(here);
const font = path.join(here, "..", "node_modules", "@fontsource-variable", "space-grotesk");
// [LAW:one-source-of-truth] The same manifest drives the downloads, the
// simulated filesystem and each ZIP. Copy assets without bundling them.
const files = [
  ...Object.values(catalog.recipes).map(file => `examples/${file}`),
  ...Object.entries(catalog.plugins).flatMap(([name, assets]) =>
    Object.values(assets).map(file => `examples/plugins/${name}/${file}`)),
  "schema/cc-candybar.schema.json", "docs/segment-authoring.md", "docs/interaction-authoring.md",
  "docs/feeder-authoring.md", "docs/harmony.md", "examples/harmony.json5", "src/config/shell-env.ts",
];
const ctx = await context({
  entryPoints: [
    ...Object.entries({
    transport: path.join(here, "transport.ts"),
    // The page and its font are entry points copied as they are, so the watch sees an edit to them as it sees one to the sources.
      ...pages.entries,
      examples: path.join(here, "catalog.json") + "?examples",
      reader: path.join(here, "ui", "reader.ts"),
      article: path.join(here, "article.css"),
      guide: path.join(here, "ui", "index.tsx"),
      style: path.join(here, "style.css"),
      candy: path.join(here, "candy.svg"),
      icon: path.join(here, "icon.svg"),
      llms: path.join(here, "llms.txt"),
      live: path.join(here, "live.html"),
      "space-grotesk": path.join(font, "files", "space-grotesk-latin-wght-normal.woff2"),
      "FFLATE-LICENSE": path.join(here, "..", "node_modules", "fflate", "LICENSE"),
      "SPACE-GROTESK-LICENSE": path.join(font, "LICENSE"),
      "rich-powerline": path.join(page, "rich-powerline.woff2"),
      "FONT-LICENSE": path.join(page, "FONT-LICENSE"),
    }).map(([out, input]) => ({ out, in: input })),
    // A guide and its source share the same stem with different extensions.
    ...files.map(f => ({ out: f.slice(0, -path.extname(f).length), in: path.join(here, "..", f) + "?download" })),
  ],
  plugins: [pages.plugin, {
    name: "downloads",
    setup(build) {
      // The editor reads one copy of the same sources. The individual public
      // files remain addressable from the reference pages and llms.txt.
      build.onLoad({ filter: /catalog\.json$/ }, ({ suffix }) => {
        if (suffix !== "?examples") return;
        const watchFiles = [];
        const read = name => {
          const file = path.join(here, "..", "examples", name);
          watchFiles.push(file);
          return readFileSync(file, "utf8");
        };
        const recipes = Object.fromEntries(Object.entries(catalog.recipes).map(([key, file]) => [key, read(file)]));
        const plugins = Object.fromEntries(Object.entries(catalog.plugins).map(([name, assets]) => [
          name, Object.fromEntries(Object.values(assets).map(file => [file, read(`plugins/${name}/${file}`)])),
        ]));
        return { loader: "copy", contents: JSON.stringify({ recipes, plugins }), watchFiles };
      });
      build.onLoad({ filter: /\.(json5?|md|ts|mjs)$/ }, ({ path: file, suffix }) =>
        suffix === "?download" ? { contents: readFileSync(file), loader: "copy" } : undefined);
    },
  }],
  loader: { ".css": "copy", ".svg": "copy", ".txt": "copy", ".html": "copy", ".woff2": "copy", "": "copy" },
  bundle: true,
  jsx: "automatic",
  minify: !serving,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outdir: dist,
  banner: { js: serving ? `if (!globalThis.candybarReload) { globalThis.candybarReload = new EventSource("/esbuild"); globalThis.candybarReload.addEventListener("change", () => location.reload()); }` : "" },
  alias,
  inject: [shim("globals.ts")],
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"', __SOURCE_DIGEST__: "undefined",
    __LANDSCAPE__: JSON.stringify(landscape),
    __PACKAGE_VERSION__: JSON.stringify(JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")).version) },
  logLevel: "warning",
  metafile: true,
  sourcemap: true,
});
if (serving) {
  await ctx.watch();
  const served = await ctx.serve({ servedir: dist, host: "127.0.0.1", port });
  console.log(`serving ${served.hosts.map((host) => `http://${host}:${served.port}/`).join(" ")}`);
  await new Promise(() => {});
}
const result = await ctx.rebuild();
await ctx.dispose();
const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
console.log(`built ${path.relative(process.cwd(), dist)} (${(bytes / 1e6).toFixed(1)} MB with maps)`);
