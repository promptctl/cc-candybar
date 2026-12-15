import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import hljs from "highlight.js/lib/core";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import { route } from "../../examples/plugins/service/app.mjs";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Files, Guide } from "../guide-api";
import { openSession, type Page, type View } from "./session";
import { Target, Picker } from "./inspect";
import { Pointer, useTour } from "./tour";
import type { WorkspaceOptions } from "./terminal";
import { Bar } from "./bar";
import type { HitMap } from "./grid";
import type { openConsole } from "./console";
import type { Player, Screen } from "./player";
import { Engine, modelRequirement } from "./engine";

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
      <div className="pane-heading">
        <Pointer>Text view</Pointer>
        <b>index.html</b>
        <span>{draft !== undefined ? "Qwen writing…" : "Read only"}</span>
      </div>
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
function Preview({ page, styles, navigate }: { page: Page | null; styles: string; navigate: Navigate }) {
  // [LAW:effects-at-boundaries] Route links back into the project. The frame
  // displays static HTML and CSS and cannot run model-authored script.
  const document = useMemo(() => {
    if (!page) return "";
    const policy =
      '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; base-uri &#39;none&#39;; form-action &#39;none&#39;">';
    const parsed = new DOMParser().parseFromString(policy + page.body, "text/html");
    for (const meta of parsed.querySelectorAll("meta[http-equiv=refresh i]")) meta.remove();
    for (const link of parsed.querySelectorAll('link[rel="stylesheet"][href]')) {
      if (route(link.getAttribute("href")!, page.path) !== "/poster.css") continue;
      const style = parsed.createElement("style");
      style.textContent = styles;
      link.replaceWith(style);
    }
    return "<!doctype html>" + parsed.documentElement.outerHTML;
  }, [page, styles]);
  return (
    <Target area="preview" className="site-preview">
      <div className="pane-heading">
        <button onClick={() => navigate("/")} aria-label="Homepage" disabled={!page}>
          ⌂
        </button>
        <Pointer>Web app</Pointer>
        <b>afterglow.local{page?.path ?? "/"}</b>
        <span>{page ? page.status : "Offline"}</span>
        <button onClick={() => navigate(page?.path ?? "/")} aria-label="Reload page" disabled={!page}>
          ↻
        </button>
      </div>
      {page ? (
        <iframe
          title="Afterglow website"
          sandbox="allow-same-origin"
          srcDoc={document}
          onLoad={(e) =>
            e.currentTarget.contentDocument?.addEventListener("click", (event) => {
              const link = (event.target as Element).closest("a[href]");
              if (!link) return;
              event.preventDefault();
              navigate(route(link.getAttribute("href")!, page.path));
            })
          }
        />
      ) : (
        <div className="offline">No response from the server</div>
      )}
    </Target>
  );
}

interface Props extends WorkspaceOptions {
  player: Player;
  screen: Screen | null;
  guide: Guide;
  files: Files;
  reset: () => void;
}

export function Qwen({ guide, files, reset, player, screen, font, light, columns, titlebar }: Props) {
  const shell = useRef<ReturnType<typeof openConsole> | null>(null);
  const [map, present] = useState<HitMap | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const picking = useContext(Picker);
  const session = useRef<ReturnType<typeof openSession> | null>(null);
  const [view, show] = useState<View>();
  const [error, fail] = useState("");
  const [requirement, report] = useState("Checking WebGPU…");
  const [ready, setReady] = useState(false);
  const tour = useTour({
    picking: !!picking,
    terminal: map ? "ready" : error ? "unavailable" : "loading",
    requirement,
    progress: view?.progress,
    loaded: view?.loaded,
  });
  useLayoutEffect(() => {
    let disposed = false;
    let reason = "Checking WebGPU…";
    void modelRequirement().then((result) => {
      reason = result;
      if (!disposed) report(result);
    });
    const app = openSession(guide, files, show, (progress) => new Engine(progress, () => reason));
    session.current = app;
    import("./console")
      .then(({ openConsole }) => {
        if (disposed) return;
        app.attach((run, stop) => {
          const console = openConsole(host.current!, run, stop, (cols) => player.resize(cols), present);
          shell.current = console;
          return console;
        });
        setReady(true);
      })
      .catch((error) => {
        if (!disposed) fail(diagnosticMessage(error));
      });
    return () => {
      disposed = true;
      app.close();
      session.current = null;
      shell.current = null;
    };
  }, [guide, files, player]);
  useLayoutEffect(() => {
    shell.current?.draw(screen, light, columns);
  }, [screen, ready, font, light, columns]);
  useLayoutEffect(() => {
    if (tour.map) shell.current?.showPrompt();
  }, [tour.map]);
  return (
    <div className="lab">
      {titlebar(
        <div className="lab-tools">
          {tour.control}
          <Target area="model">
            <button
              className="load-model"
              aria-describedby="qwen-requirements"
              onClick={() => {
                tour.dismiss();
                void session.current?.load();
              }}
              disabled={!ready || !!requirement || view?.loaded || !!view?.progress}
            >
              {view?.loaded ? "Qwen ready" : view?.progress || "Load Qwen"}
            </button>
          </Target>
          <span className="model-note" id="qwen-requirements" role="status">
            {requirement || (view?.loaded ? view.progress || "Local" : "WebGPU · ~870 MB")}
          </span>
          {!view?.progress && (
            <Target area="reset">
              <button onClick={reset} disabled={!view}>
                Reset
              </button>
            </Target>
          )}
        </div>,
      )}
      <div className="lab-body">
        {tour.panel}
        <div className="workspace">
          {tour.invitation}
          <div className="studio" inert={!!tour.invitation} data-map={tour.map || undefined}>
            <div className="agent-shell">
              <Target area="prompt">
                <div className="pane-heading">
                  <Pointer>Terminal</Pointer>
                  <b>Terminal</b>
                  <span>Qwen2.5 Coder · local</span>
                </div>
                <div
                  ref={host}
                  style={{ fontSize: font }}
                  className="shell-host"
                  aria-label="Qwen terminal"
                />
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
              </Target>
              <div className="bounds grid-links" style={map?.style}>
                {map && <Pointer>Candybar</Pointer>}
                {map && <Bar display={map.display} boxes={map.boxes} player={player} />}
              </div>
            </div>
            {view && (
              <>
                <Preview
                  page={view.page}
                  styles={files["poster.css"]!}
                  navigate={(path) => session.current?.navigate(path)}
                />
                <Editor source={view.source} previous={view.previous} draft={view.draft} />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
