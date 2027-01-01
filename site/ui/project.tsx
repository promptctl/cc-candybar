import { useLayoutEffect, useMemo, useRef, useState } from "react";
import hljs from "highlight.js/lib/core";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import { contentType, origin, pathname, route } from "../../examples/plugins/service/html.mjs";
import type { Project as Chosen } from "../../examples/plugins/service/projects.mjs";
import type { Page, View } from "./session";
import { Target } from "./inspect";
import { WindowBar } from "./homepage";
import { Pointer } from "./tour";

hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);

function Editor({ files, previous }: Pick<View, "files" | "previous">) {
  const editor = useRef<HTMLPreElement>(null);
  const text = files["index.html"]!;
  const baseline = previous?.["index.html"];
  const lines = useMemo(() => {
    const before = baseline?.split("\n");
    return text
      .trimEnd()
      .split("\n")
      .map((line, i) => ({
        changed: before && line !== before[i],
        markup: hljs.highlight(line, {
          language: line.includes("{") ? "css" : "xml",
        }).value,
      }));
  }, [text, baseline]);
  useLayoutEffect(() => {
    const pane = editor.current!;
    pane.scrollTop = Math.max(0, (pane.querySelector<HTMLElement>(".line-edit")?.offsetTop ?? 0) - 50);
  }, [lines]);
  return (
    <Target area="editor" className="source-file">
      <pre
        ref={editor}
        tabIndex={0}
        aria-label="index.html"
        role="textbox"
        aria-readonly="true"
        aria-multiline="true"
      >
        {lines.map((line, i) => (
          <span
            key={i}
            className={line.changed ? "line-edit" : ""}
            data-number={i + 1}
            dangerouslySetInnerHTML={{ __html: line.markup + "\n" }}
          />
        ))}
      </pre>
    </Target>
  );
}

type Navigate = (path: string) => void;
export function Address({ page, navigate }: { page: Page | null; navigate: Navigate }) {
  return (
    <div className="pane-heading">
      <button onClick={() => navigate("/")} aria-label="Homepage" disabled={!page}>
        ⌂
      </button>
      <b>
        {new URL(origin).host}
        {page?.path ?? "/"}
      </b>
      <span>{page ? page.status : "Offline"}</span>
      <button onClick={() => navigate(page?.path ?? "/")} aria-label="Reload page" disabled={!page}>
        ↻
      </button>
    </div>
  );
}

interface Browser {
  project: Pick<Chosen, "title">;
  home: boolean;
  navigate: Navigate;
  leave: () => void;
}

function scrollToFragment(frame: Document, path: string) {
  const hash = path.includes("#") ? path.slice(path.indexOf("#") + 1) : "";
  if (!hash) {
    frame.defaultView?.scrollTo(0, 0);
    return;
  }
  let fragment = hash;
  try {
    fragment = decodeURIComponent(hash);
  } catch {
    // A malformed escape can still match a literal ID.
  }
  const target = frame.getElementById(fragment) ??
    Array.from(frame.getElementsByName(fragment)).find((element) => element.localName === "a");
  target?.scrollIntoView();
}

function Preview({ project, home, page, files, navigate, leave }: Browser & Pick<View, "page" | "files">) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const currentPath = useRef(page?.path ?? "/");
  // [LAW:no-ambient-temporal-coupling] Fragment-only navigation can reuse
  // the document. A newly loaded document is scrolled again in onLoad.
  useLayoutEffect(() => {
    currentPath.current = page?.path ?? "/";
    const frame = iframe.current?.contentDocument;
    if (frame && page) scrollToFragment(frame, page.path);
  }, [page]);
  // [LAW:effects-at-boundaries] srcdoc has no server for relative assets.
  // Resolve project files, leaving browser URLs and scripts to the browser.
  const document = useMemo(() => {
    if (!page) return "";
    const parsed = new DOMParser().parseFromString(page.body, "text/html");
    for (const node of parsed.querySelectorAll("[src], link[href]")) {
      const attr = node.hasAttribute("src") ? "src" : "href";
      const path = pathname(route(node.getAttribute(attr)!, page.path));
      const file = path.slice(1);
      if (path.startsWith("/") && Object.hasOwn(files, file))
        node.setAttribute(attr, "data:" + contentType(path) + ";charset=utf-8," + encodeURIComponent(files[file]!));
    }
    return "<!doctype html>" + parsed.documentElement.outerHTML;
  }, [page, files]);
  return (
    <Target area="preview" className="site-preview">
      {!home && <Address page={page} navigate={navigate} />}
      {page ? (
        <iframe
          ref={iframe}
          title={project.title + " website"}
          key={page.revision}
          srcDoc={document}
          onLoad={(e) => {
            const frame = e.currentTarget.contentDocument;
            if (frame?.URL === "about:blank") return;
            page.loaded.resolve(frame);
            if (!frame || frame.URL !== "about:srcdoc") return;
            scrollToFragment(frame, currentPath.current);
            // [LAW:effects-at-boundaries] Keys in the preview stay in its document.
            frame.addEventListener("keydown", (event) => {
              if (event.key === "Escape") leave();
            });
            frame.addEventListener("click", (event) => {
              const link = (event.target as Element).closest("a[href]");
              if (!link || event.defaultPrevented || link.hasAttribute("download") || link.hasAttribute("target")
                || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              const destination = route(link.getAttribute("href")!, currentPath.current);
              if (!destination.startsWith("/") || destination.startsWith("//")) return;
              event.preventDefault();
              navigate(destination);
            });
          }}
        />
      ) : (
        <div className="offline">No response from the server</div>
      )}
    </Target>
  );
}

const tabs = [
  { id: "preview", label: "Preview", pointer: "Web app" },
  { id: "editor", label: "index.html", pointer: "Text view" },
] as const;

// [LAW:one-source-of-truth] Maximize shows the same frame, keeping the selected
// tab and navigation intact.
export function Project({ view, ...browser }: Browser & { view: View }) {
  const [folded, fold] = useState(false);
  const [tab, select] = useState<(typeof tabs)[number]["id"]>("preview");
  const preview = browser.home || tab === "preview";
  return (
    <div className={browser.home ? "project-window" : "project-window floating"}>
      {!browser.home && (
        <WindowBar name="project" fold={fold} folded={folded}>
          <div role="tablist" aria-label={browser.project.title + " project"}>
            {tabs.map(({ id, label, pointer }) => (
              <Target area={id} key={id}>
                <button
                  type="button"
                  role="tab"
                  id={"tab-" + id}
                  aria-controls={"pane-" + id}
                  aria-selected={tab === id}
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => select(id)}
                  onKeyDown={(event) => {
                    const { key } = event;
                    let next: typeof tab;
                    if (key === "Home") next = "preview";
                    else if (key === "End") next = "editor";
                    else if (key === "ArrowLeft" || key === "ArrowRight")
                      next = tab === "preview" ? "editor" : "preview";
                    else return;
                    event.preventDefault();
                    document.getElementById("tab-" + next)!.focus();
                    select(next);
                  }}
                >
                  {label}
                  <Pointer>{pointer}</Pointer>
                </button>
              </Target>
            ))}
          </div>
          <span className="editor-state" role="status">
            {tab === "editor" ? "Saved" : ""}
          </span>
        </WindowBar>
      )}
      <div
        id="pane-preview"
        role={browser.home ? undefined : "tabpanel"}
        aria-labelledby={browser.home ? undefined : "tab-preview"}
        hidden={!preview}
      >
        <Preview {...browser} page={view.page} files={view.files} />
      </div>
      <div
        id="pane-editor"
        role="tabpanel"
        aria-labelledby={browser.home ? undefined : "tab-editor"}
        hidden={preview}
      >
        {!preview && <Editor files={view.files} previous={view.previous} />}
      </div>
    </div>
  );
}
