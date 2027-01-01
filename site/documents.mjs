// Render the same checked Markdown for readers and keep its original files
// available for tools. All page addresses are relative to the published version.
import path from "node:path";
import { studies, publicGuide } from "./studies.mjs";
import studio from "./studio.json" with { type: "json" };
import { readFileSync } from "node:fs";
import GithubSlugger from "github-slugger";
import { Marked, Renderer } from "marked";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import bash from "highlight.js/lib/languages/bash";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("bash", bash);

const guides = [
  { file: "README.md", label: "Using Candybar", demo: "session" },
  { file: "docs/live-sessions.md", label: "Live sessions", demo: "qwen" },
  { file: "docs/segment-authoring.md", label: "Segments & plugins", demo: "checks" },
  { file: "docs/interaction-authoring.md", label: "Clicks & menus", demo: "git" },
  { file: "docs/feeder-authoring.md", label: "Agent integrations", demo: "session" },
  { file: "docs/harmony.md", label: "Color & motion", demo: "builder" },
];
// Reference pages reached from the installation and architecture sections.
const sources = [
  ...guides.map(({ file }) => file),
  "CONTRIBUTORS.md",
  "docs/design/host-and-renderer.md",
  "docs/webkit-poll-latency.md",
  "docs/design/gather-and-renderer.md",
  "docs/design/goals.md",
  "docs/design/inventory/renderer-state.md",
];
const route = (file) => (file === "README.md" ? "index" : path.basename(file, ".md"));
const html = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function destination(file, href) {
  if (href.startsWith(publicGuide)) return "../" + href.slice(publicGuide.length);
  if (/^(?:#|[a-z]+:)/i.test(href)) return href;
  const [name, fragment] = href.split("#");
  const target = path.posix.join(path.posix.dirname(file), name);
  const hash = fragment ? "#" + fragment : "";
  if (sources.includes(target)) return "./" + route(target) + ".html" + hash;
  if (target.endsWith(".md")) throw new Error(`No documentation page for ${target} linked from ${file}`);
  if (target.startsWith("examples/") || target.startsWith("site/") || target === "src/config/shell-env.ts") return "../" + target + hash;
  return "https://github.com/promptctl/cc-candybar/blob/main/" + target + hash;
}

function block({ text, lang = "text" }) {
  const [format, role] = lang.split(/\s+/);
  const lexer = { json: "javascript", json5: "javascript", bash: "bash", sh: "bash" }[format];
  const code = lexer ? hljs.highlight(text, { language: lexer }).value : html(text);
  const label =
    {
      "check:fail": "Invalid example",
      "check:pass": "Working config",
      error: "Expected error",
      render: "Rendered output",
    }[role?.startsWith("check:") ? role : format] ??
    role?.replace(/^(file|stub):/, "") ??
    format;
  return `<figure class="sample ${format === "error" || role === "check:fail" ? "negative" : ""}">
    <figcaption>${html(label)}<button type="button" hidden data-copy>Copy</button></figcaption>
    <pre><code>${code}</code></pre></figure>\n`;
}

function article(file, markdown) {
  const guide = guides.find((g) => g.file === file);
  const slugger = new GithubSlugger();
  const contents = [];
  const renderer = new Renderer();
  renderer.code = block;
  renderer.link = function (token) {
    return Renderer.prototype.link.call(this, { ...token, href: destination(file, token.href) });
  };
  renderer.table = function (token) {
    return '<div class="scroll-table" tabindex="0">' + Renderer.prototype.table.call(this, token) + "</div>";
  };
  let title;
  renderer.heading = function ({ depth, tokens }) {
    const body = this.parser.parseInline(tokens);
    const text = this.parser.parseInline(tokens, this.parser.textRenderer);
    const id = slugger.slug(text);
    if (!title && depth === 1) {
      title = text;
      return `<h1 id="${id}">${body}</h1>`;
    }
    if (depth <= 2) contents.push(`<a href="#${id}">${text}</a>`);
    return `<h${depth} id="${id}"><a href="#${id}">${body}</a></h${depth}>`;
  };
  // The project README starts with a GitHub-specific badge block and demo GIF.
  const source =
    file === "README.md"
      ? markdown.replace(/^<div align="center">[\s\S]*?<\/div>/, "# Using cc-candybar")
      : markdown;
  const prose = new Marked({ renderer }).parse(source);
  const links = guides.map(
    (g) =>
      `<a href="./${route(g.file)}.html"${g === guide ? ' aria-current="page"' : ""}>${html(g.label)}</a>`,
  );
  const studios = studio.map(({ file, title }) => `<a href="../${html(file)}">${html(title)} →</a>`);
  const tryIt = guide
    ? `<a class="return" href="../?recipe=${guide.demo}#demo">Try the live example →</a>`
    : "";
  const body = `<main class="wrap reading" id="article">
    <aside>
      <nav class="chapters" aria-label="Documentation"><span class="eyebrow">Documentation</span>${links.join("")}<a href="../motion.html">Motion playground →</a>${studios.join("")}<a href="../release.html">Release rehearsal →</a></nav>
      <nav class="toc" aria-label="On this page"><span class="eyebrow">On this page</span>${contents.join("")}</nav>
    </aside>
    <article><div class="trail"><span class="eyebrow">${guide ? "Guide" : "Reference"} / ${html(guide?.label ?? "Project")}</span>${tryIt}</div>
    ${prose}
    <div class="end"><a href="#article">Back to top ↑</a>${tryIt}</div></article></main>`;
  return {
    body,
    head: `<title>${title} · cc-candybar</title>
    <link rel="stylesheet" href="../article.css">
    <script type="module" src="../reader.js"></script>`,
  };
}

function render(template, slots) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => slots[name]);
}

export function studyPage(template, tag, groups, online) {
  const sections = groups.map(({ id, topic, title, entries }) => {
    const links = entries.map(({ href, portable, title, task }) =>
      `<li><a href="${portable ? "./" : online}${html(href)}"${href.endsWith(".cast") ? " download" : ""}>
        <strong>${html(title)} <span aria-hidden="true">→</span></strong><p>${html(task)}</p>
      </a></li>`);
    return `<section id="${id}"><div><span class="eyebrow">${html(topic)}</span><h2>${html(title)}</h2></div>
      <ul>${links.join("")}</ul></section>`;
  });
  const navigation = groups.map(({ id, topic }) => `<a href="#${id}">${html(topic)}</a>`);
  return render(template, {
    tag, home: "./", base: "./", skip: "studies",
    head: "<title>Studies &amp; demos · cc-candybar</title>",
    body: `<main class="wrap studies" id="studies"><h1>Studies <em>&amp; demos</em></h1>
      <p>Run a simulation or step through a recorded comparison. Each replay uses readings from the original run.</p>
      <nav aria-label="Jump to studies">${navigation.join("")}</nav>
      ${sections.join("")}</main>`,
  });
}

export function documentation(here, tag) {
  const layout = path.join(here, "layout.html");
  const pages = new Map(sources.map((file) => [route(file), file]));
  const entries = Object.fromEntries([...pages.keys()].map((id) => ["docs/" + id, layout + "?doc=" + id]));
  entries.index = layout;
  entries.motion = layout + "?motion";
  entries.studies = layout + "?studies";
  return {
    entries,
    plugin: {
      name: "documentation",
      setup(build) {
        build.onLoad({ filter: /layout\.html$/ }, ({ suffix }) => {
          const file = pages.get(new URLSearchParams(suffix).get("doc") ?? "");
          const watchFiles = [];
          function read(name) {
            const filename = path.resolve(here, name);
            watchFiles.push(filename);
            return readFileSync(filename, "utf8");
          }
          const motion = suffix === "?motion";
          if (suffix === "?studies") {
            const contents = studyPage(read("layout.html"), tag, studies(), publicGuide);
            return { contents, watchFiles, loader: "copy" };
          }
          const page = motion
            ? { body: read("motion.html").replaceAll("{{tag}}", tag),
                head: `<title>Motion playground · cc-candybar</title><link rel="stylesheet" href="./motion-style.css${tag}">` }
            : file ? article(file, read("../" + file))
            : { body: read("index.html").replaceAll("{{tag}}", tag), head: read("home-head.html").replaceAll("{{tag}}", tag) };
          const slots = {
            ...page,
            tag,
            home: file ? "../" : motion ? "./" : "",
            base: file ? "../" : "./",
            skip: file ? "article" : "demo",
          };
          const contents = render(read("layout.html"), slots);
          return { contents, watchFiles, loader: "copy" };
        });
      },
    },
  };
}
