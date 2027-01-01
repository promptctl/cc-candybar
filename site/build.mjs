// Build the static guide and the in-page daemon into site/dist (or the supplied directory).
import { build, context } from "esbuild";
import catalog from "./catalog.json" with { type: "json" };
import { tag, versionAssets } from "./asset-version.mjs";
import { documentation } from "./documents.mjs";
import { instrumentPages } from "./studies.mjs";
import { defaultProject, starter } from "../examples/plugins/service/projects.mjs";
import { landscapeDir } from "./landscape-dir.mjs";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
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
const version = JSON.stringify(JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")).version);

// [LAW:one-source-of-truth] A single portable Node file serves this build
// of the guide. No package install, checkout or access to the operator's cwd.
async function connector(outputs) {
  const result = await build({
    entryPoints: [path.join(here, "connector.ts")], platform: "node", target: "node20",
    format: "cjs", bundle: true, write: false, minify: true, logLevel: "warning",
    define: { __PACKAGE_VERSION__: version, __SOURCE_DIGEST__: "undefined" },
  });
  const assets = Object.fromEntries(Object.keys(outputs)
    .filter(file => !file.endsWith(".map"))
    .map(file => [path.relative(dist, file).split(path.sep).join("/"),
      gzipSync(readFileSync(file), { level: 1 }).toString("base64")]));
  const license = readFileSync(path.join(here, "..", "node_modules/ws/LICENSE"), "utf8");
  writeFileSync(path.join(dist, "candybar-connect.cjs"),
    "/* ws\n" + license + "*/\nconst guideFiles=" + JSON.stringify(assets) + ";\n" + result.outputFiles.map(f => f.text).join(""));
}
const page = path.join(here, "..", "scripts", "bar-web");
const rehearsal = path.join(here, "..", "packages", "motion", "example");

const explorer = landscapeDir();
const landscape = explorer === null ? null : explorer + "/";

const pages = documentation(here, tag);
const studio = path.join(here, "ui", "studio");
const instruments = new Map(instrumentPages.map(page => ["?instrument=" + page.slug, page]));
const font = path.join(here, "..", "node_modules", "@fontsource-variable", "space-grotesk");
// [LAW:one-source-of-truth] The same manifest drives the downloads, the
// simulated filesystem and each ZIP. Bundle the HTML parser for the portable kit.
const files = [
  ...Object.values(catalog.recipes).map(file => `examples/${file}`),
  ...Object.entries(catalog.plugins).flatMap(([name, assets]) =>
    Object.values(assets).map(file => `examples/plugins/${name}/${file}`)),
  "README.md", "schema/cc-candybar.schema.json", "docs/segment-authoring.md", "docs/interaction-authoring.md",
  "docs/feeder-authoring.md", "docs/harmony.md", "examples/harmony.json5", "src/config/shell-env.ts",
  "docs/live-sessions.md", "site/activity.ts", "site/live-session.ts", "site/connector.ts", "site/repair.ts", "site/ui/qwen.worker.ts",
];
const parser = path.join(here, "..", "examples", "plugins", "service", catalog.plugins.service.parser);
const license = readFileSync(path.join(here, "..", "node_modules", "parse5", "LICENSE"), "utf8");
const parserBundle = await build({
  entryPoints: [parser], write: false, bundle: true, format: "esm", minify: true,
  banner: { js: "/* parse5\n" + license + "*/" },
});
const bundledParser = parserBundle.outputFiles.map(file => file.text).join("");
// [LAW:one-source-of-truth] Assets the build writes rather than copies: the
// kit's bundled parser, and the service plugin's saved files, which are the
// default project's starter.
const service = path.dirname(parser);
/** @type {Map<string, string>} */
const derived = new Map([
  [parser, bundledParser],
  ...Object.entries(starter(defaultProject)).map(([name, text]) => /** @type {const} */ ([path.join(service, name), text])),
]);
const asset = file => derived.get(file) ?? readFileSync(file, "utf8");
const ctx = await context({
  // [LAW:one-source-of-truth] Resolve the example's public imports against
  // the same Motion sources as typecheck, even on a fresh Pages checkout.
  tsconfig: path.join(here, "..", "tsconfig.browser.json"),
  entryPoints: [
    {out:"shatter",in:path.join(here,"ui","shatter","main.ts")},
    {out:"shatter",in:path.join(here,"shatter.css")},
    {out:"shatter",in:path.join(here,"shatter.html")},
    { out: "studio", in: path.join(studio, "main.ts") },
    { out: "studio", in: path.join(studio, "studio.css") },
    ...Array.from(instruments, ([suffix, page]) => ({
      out: path.parse(page.href).name, in: path.join(here, "..", page.source) + suffix,
    })),
    ...["release.ts", "release.css", "release.html", "hosts.css"].map(file => ({
      out: path.parse(file).name, in: path.join(rehearsal, file),
    })),
    ...Object.entries({
    transport: path.join(here, "transport.ts"),
    // The page and its font are entry points copied as they are, so the watch sees an edit to them as it sees one to the sources.
      ...pages.entries,
      examples: path.join(here, "catalog.json") + "?examples",
      reader: path.join(here, "ui", "reader.ts"),
      article: path.join(here, "article.css"),
      console: path.join(here, "ui", "console.ts"),
      xterm: path.join(here, "..", "node_modules", "@xterm", "xterm", "css", "xterm.css"),
      "XTERM-LICENSE": path.join(here, "..", "node_modules", "@xterm", "xterm", "LICENSE"),
      "UNICODE-LICENSE": path.join(here, "..", "node_modules", "@xterm", "addon-unicode-graphemes", "LICENSE"),
      "FIT-LICENSE": path.join(here, "..", "node_modules", "@xterm", "addon-fit", "LICENSE"),
      "READLINE-LICENSE": path.join(here, "..", "node_modules", "xterm-readline", "LICENSE-MIT"),
      guide: path.join(here, "ui", "index.tsx"),
      "motion-player": path.join(here, "ui", "motion.tsx"),
      "motion-style": path.join(here, "motion.css"),
      qwen: path.join(here, "ui", "qwen.worker.ts"),
      "web-llm": path.join(here, "..", "node_modules", "@mlc-ai", "web-llm", "lib", "index.js") + "?download",
      "WEBLLM-LICENSE": path.join(here, "..", "node_modules", "@mlc-ai", "web-llm", "LICENSE"),
      style: path.join(here, "style.css"),
      pointer: path.join(here, "..", "src", "window-app", "pointer.css"),
      panel: path.join(here, "..", "src", "window-app", "panel.css"),
      candy: path.join(here, "candy.svg"),
      icon: path.join(here, "icon.svg"),
      llms: path.join(here, "llms.txt"),
      live: path.join(here, "live.html"),
      "space-grotesk": path.join(font, "files", "space-grotesk-latin-wght-normal.woff2"),
      "FFLATE-LICENSE": path.join(here, "..", "node_modules", "fflate", "LICENSE"),
      "SPACE-GROTESK-LICENSE": path.join(font, "LICENSE"),
      ...Object.fromEntries(readdirSync(path.join(page, "fonts")).map(file =>
        [path.parse(file).name, path.join(page, "fonts", file)])),
    }).map(([out, input]) => ({ out, in: input })),
    // A guide and its source share the same stem with different extensions.
    ...files.map(f => ({ out: f.slice(0, -path.extname(f).length), in: path.join(here, "..", f) + "?download" })),
  ],
  plugins: [pages.plugin, {
    name: "downloads",
    setup(build) {
      // A written asset has no file to resolve, so its download is placed by name.
      build.onResolve({ filter: /\?download$/ }, ({ path: entry }) => {
        const file = entry.slice(0, -"?download".length);
        return derived.has(file) ? { path: file, suffix: "?download" } : undefined;
      });
      build.onLoad({ filter: /shatter\.html$/ }, ({path:file}) => ({
        loader:"copy",contents:readFileSync(file,"utf8").replaceAll("{{tag}}",tag)
      }));
      build.onLoad({ filter: /[/\\]studio[/\\]index\.html$/ }, ({ path: file, suffix }) => {
        const page = instruments.get(suffix);
        if (!page) throw Error("Unregistered studio destination " + suffix);
        const html = readFileSync(file, "utf8")
          .replace("<title>CandyMotion</title>", `<title>${page.title} · CandyMotion</title>`)
          .replace("<body>", `<body data-instrument="${page.slug}">`);
        return { loader: "copy", contents: versionAssets(html) };
      });
      // [LAW:one-source-of-truth] The source viewer reads the actual inputs
      // on every rebuild, including edits made while the dev server runs.
      build.onLoad({ filter: /[/\\]studio[/\\]source\.ts$/ }, ({ path: file }) => {
        const names = [...instrumentPages.map(page => page.slug), "easing", "controls", "app", "settings", "tracks", "instrument"];
        const watchFiles = names.map(name => path.join(studio, name + ".ts"));
        const sources = Object.fromEntries(watchFiles.map(src => [path.parse(src).name, readFileSync(src, "utf8")]));
        return { loader: "ts", contents: `const SOURCES = ${JSON.stringify(sources)};\n` + readFileSync(file, "utf8"), watchFiles };
      });
      // [LAW:one-source-of-truth] The archive's HTML also runs standalone.
      // Add the Pages revision to local assets only in the published copy.
      build.onLoad({ filter: /release\.html$/ }, ({ path: file }) => ({
        loader: "copy",
        contents: versionAssets(readFileSync(file, "utf8")
          .replace("</head>", '<link rel="stylesheet" href="./fonts.css">\n</head>')),
      }));
      // [LAW:effects-at-boundaries] WebLLM is already a browser ESM bundle.
      // Injecting the daemon's process shim selects its Node WASM loader.
      build.onResolve({ filter: /^@mlc-ai\/web-llm$/ }, () => ({ path: "./web-llm.js" + tag, external: true }));
      // Load the terminal only when a visitor opens the coding session.
      build.onResolve({ filter: /^\.\/console$/ }, (args) =>
        args.kind === "dynamic-import" ? { path: "./console.js" + tag, external: true } : undefined);
      build.onEnd(async result => {
        if (!result.errors.length) await connector(result.metafile.outputs);
      });
      // The editor reads one copy of the same sources. The individual public
      // files remain addressable from the reference pages and llms.txt.
      build.onLoad({ filter: /catalog\.json$/ }, ({ suffix }) => {
        if (suffix !== "?examples") return;
        const watchFiles = [];
        const read = name => {
          const file = path.join(here, "..", "examples", name);
          watchFiles.push(file);
          return asset(file);
        };
        const recipes = Object.fromEntries(Object.entries(catalog.recipes).map(([key, file]) => [key, read(file)]));
        const plugins = Object.fromEntries(Object.entries(catalog.plugins).map(([name, assets]) => [
          name, Object.fromEntries(Object.values(assets).map(file => [file, read(`plugins/${name}/${file}`)])),
        ]));
        return { loader: "copy", contents: JSON.stringify({ recipes, plugins }), watchFiles };
      });
      build.onLoad({ filter: /\.(json5?|md|ts|m?js|html|css)$/ }, ({ path: file, suffix }) =>
        suffix === "?download" ? { contents: asset(file), loader: "copy" } : undefined);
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
  banner: { js: serving ? `if (typeof window !== "undefined" && !globalThis.candybarReload) { globalThis.candybarReload = new EventSource("/esbuild"); globalThis.candybarReload.addEventListener("change", () => location.reload()); }` : "" },
  alias,
  inject: [shim("globals.ts")],
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"', __SOURCE_DIGEST__: "undefined",
    __LANDSCAPE__: JSON.stringify(landscape),
    __PACKAGE_VERSION__: version },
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
