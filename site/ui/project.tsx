import { useLayoutEffect, useMemo, useRef, useState } from "react";
import hljs from "highlight.js/lib/core";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import { linksPosterStylesheet, origin, route } from "../../examples/plugins/service/html.mjs";
import type { Project as Chosen } from "../../examples/plugins/service/projects.mjs";
import type { Page, View } from "./session";
import { Target } from "./inspect";
import { WindowBar } from "./homepage";
import { Pointer } from "./tour";
import { mountGames } from "./arcade/player";

// The host's own clock drives a game in the preview: the sandboxed frame runs
// no script, so its window schedules nothing.
const hostFrames = {
  request: (callback: (time: number) => void) => requestAnimationFrame(callback),
  cancel: (handle: number) => cancelAnimationFrame(handle),
};

hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);

function Editor({ source, draft, previous }: Pick<View, "draft" | "source" | "previous">) {
  const editor = useRef<HTMLPreElement>(null);
  const text = draft ?? source;
  const baseline = draft !== undefined ? source : previous;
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
    if (draft !== undefined) pane.scrollTop = pane.scrollHeight;
    else pane.scrollTop = Math.max(0, (pane.querySelector<HTMLElement>(".line-edit")?.offsetTop ?? 0) - 50);
  }, [draft, lines]);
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
  styles: string;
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

function Preview({ project, home, page, styles, navigate, leave }: Browser & { page: Page | null }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const currentPath = useRef(page?.path ?? "/");
  // [LAW:no-ambient-temporal-coupling] Each loaded document gets its own
  // player; loading the next one, or leaving, stops the last.
  const stopGame = useRef(() => {});
  useLayoutEffect(() => () => stopGame.current(), []);
  // [LAW:no-ambient-temporal-coupling] Fragment-only navigation can reuse
  // the document. A newly loaded document is scrolled again in onLoad.
  useLayoutEffect(() => {
    currentPath.current = page?.path ?? "/";
    const frame = iframe.current?.contentDocument;
    if (frame && page) scrollToFragment(frame, page.path);
  }, [page]);
  // [LAW:effects-at-boundaries] Route links back into the project. The frame
  // displays static HTML and CSS and cannot run model-authored script.
  const document = useMemo(() => {
    if (!page) return "";
    const policy =
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; base-uri &#39;none&#39;; form-action &#39;none&#39;">';
    const parsed = new DOMParser().parseFromString(policy + page.body, "text/html");
    for (const meta of parsed.querySelectorAll("meta[http-equiv=refresh i]")) meta.remove();
    // No script runs in the frame, so a script there only reports its own
    // blocking. A data block is text, and stays for the player to read.
    for (const script of parsed.querySelectorAll('script:not([type="text/plain" i])')) script.remove();
    for (const link of parsed.querySelectorAll("link[rel][href]:not([disabled])")) {
      if (!linksPosterStylesheet(link.getAttribute("rel"), link.getAttribute("href"), page.path)) continue;
      const style = parsed.createElement("style");
      style.media = link.getAttribute("media") ?? "";
      style.textContent = styles;
      link.replaceWith(style);
    }
    return "<!doctype html>" + parsed.documentElement.outerHTML;
  }, [page, styles]);
  return (
    <Target area="preview" className="site-preview">
      {!home && <Address page={page} navigate={navigate} />}
      {page ? (
        <iframe
          ref={iframe}
          title={project.title + " website"}
          sandbox="allow-same-origin"
          srcDoc={document}
          onLoad={(e) => {
            const frame = e.currentTarget.contentDocument!;
            scrollToFragment(frame, currentPath.current);
            // [LAW:effects-at-boundaries] The trusted player runs here, in the
            // host, and draws into the frame's document.
            stopGame.current();
            stopGame.current = mountGames(frame, hostFrames);
            // [LAW:effects-at-boundaries] Keys in the preview stay in its document.
            frame.addEventListener("keydown", (event) => {
              if (event.key === "Escape") leave();
            });
            frame.addEventListener("click", (event) => {
              const link = (event.target as Element).closest("a[href]");
              if (!link) return;
              event.preventDefault();
              navigate(route(link.getAttribute("href")!, currentPath.current));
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
// tab and navigation intact. Only highlight a streaming draft while visible.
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
            {view.draft !== undefined ? "Writing…" : tab === "editor" ? "Read only" : ""}
          </span>
        </WindowBar>
      )}
      <div
        id="pane-preview"
        role={browser.home ? undefined : "tabpanel"}
        aria-labelledby={browser.home ? undefined : "tab-preview"}
        hidden={!preview}
      >
        <Preview {...browser} page={view.page} />
      </div>
      <div
        id="pane-editor"
        role="tabpanel"
        aria-labelledby={browser.home ? undefined : "tab-editor"}
        hidden={preview}
      >
        {!preview && <Editor source={view.source} previous={view.previous} draft={view.draft} />}
      </div>
    </div>
  );
}
