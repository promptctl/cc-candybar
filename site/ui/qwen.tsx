import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import hljs from "highlight.js/lib/core";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import { route } from "../../examples/plugins/service/app.mjs";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Files, Guide } from "../guide-api";
import { openSession, type Page, type View } from "./session";
import { Target, Picker } from "./inspect";
import { useHomepage, WindowGrip } from "./homepage";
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
function Preview({
  page,
  styles,
  navigate,
  leave,
}: {
  leave: () => void;
  page: Page | null;
  styles: string;
  navigate: Navigate;
}) {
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
        <button className="back-workspace" onClick={leave}>
          ← Workspace
        </button>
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
          onLoad={(e) => {
            const frame = e.currentTarget.contentDocument!;
            // [LAW:effects-at-boundaries] Keys in the preview stay in its document.
            frame.addEventListener("keydown", (event) => {
              if (event.key === "Escape") leave();
            });
            frame.addEventListener("click", (event) => {
              const link = (event.target as Element).closest("a[href]");
              if (!link) return;
              event.preventDefault();
              navigate(route(link.getAttribute("href")!, page.path));
            });
          }}
        />
      ) : (
        <div className="offline">No response from the server</div>
      )}
    </Target>
  );
}

interface Props extends WorkspaceOptions {
  workflow: ReactNode;
  fileButtons: ReactNode;
  player: Player;
  screen: Screen | null;
  guide: Guide;
  files: Files;
  reset: () => void;
}

export function Qwen({
  guide,
  files,
  reset,
  player,
  screen,
  font,
  light,
  columns,
  workflow,
  fileButtons,
  inspectButton,
}: Props) {
  const site = useHomepage();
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

  // [LAW:single-enforcer] The label, action and inspection target change
  // together when the worker becomes ready. Downloads always need a gesture.
  const red = view?.loaded
    ? { area: "reset" as const, label: "Reset workspace", run: reset }
    : {
        area: "model" as const,
        label: "Download Qwen",
        run: () => {
          tour.dismiss();
          void session.current?.load();
        },
      };
  const status = error
    ? "Terminal unavailable"
    : requirement || view?.progress || (view?.loaded ? "Qwen ready" : "Download Qwen · ~870 MB");
  const awaiting = !requirement && !view?.loaded && !view?.progress && !error;
  return (
    <dialog
      {...site.dialog}
      className="lab"
      aria-label="Qwen and Afterglow"
      data-map={tour.map || undefined}
      data-awaiting={(awaiting && !tour.panel && !picking) || undefined}
      data-ready={view?.loaded || undefined}
    >
      <div className="window-layer">
        <div className="session-window" data-minimized={site.minimized || undefined}>
          <div className="titlebar">
            <div className="stoplights">
              <Target area={red.area}>
                <button
                  id="qwen-switch"
                  className="stoplight red"
                  type="button"
                  aria-label={red.label}
                  aria-describedby="qwen-requirements"
                  title={view?.loaded ? red.label : undefined}
                  disabled={!ready || !!requirement || !!view?.progress}
                  key={red.area}
                  onClick={red.run}
                >
                  {view?.loaded ? "↻" : "↓"}
                </button>
              </Target>
              <Target area="tour">
                <button
                  className="stoplight yellow"
                  type="button"
                  ref={tour.control.ref}
                  title={tour.control.label}
                  aria-label={tour.control.label}
                  onClick={tour.control.onClick}
                >
                  {tour.control.play ? "▶" : "−"}
                </button>
              </Target>
              <Target area="homepage">
                <button
                  className="stoplight green"
                  type="button"
                  title="Enter homepage view"
                  aria-label="Enter homepage view"
                  ref={site.green}
                  onClick={() => {
                    tour.dismiss();
                    site.enter();
                  }}
                >
                  ↗
                </button>
              </Target>
            </div>
            <label
              htmlFor={awaiting && !picking ? "qwen-switch" : undefined}
              className="model-note"
              id="qwen-requirements"
            >
              <span role="status">{status}</span>
            </label>
            {site.home ? <WindowGrip /> : workflow}
            {tour.invitation}
            <div className="lab-tools">
              {site.home ? (
                site.fold
              ) : (
                <>
                  {inspectButton}
                  {fileButtons}
                </>
              )}
            </div>
          </div>
          {tour.panel}
          <div className="agent-shell" inert={!!tour.invitation || site.minimized}>
            <Target area="prompt">
              <div className="pane-heading">
                <Pointer>Terminal</Pointer>
                <b>Terminal</b>
                <span>Qwen2.5 Coder · local</span>
              </div>
              <div ref={host} style={{ fontSize: font }} className="shell-host" aria-label="Qwen terminal" />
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
        </div>
      </div>
      <div className="panes" inert={!!tour.invitation}>
        {view && (
          <>
            <Preview
              leave={site.leave}
              page={view.page}
              styles={files["poster.css"]!}
              navigate={(path) => session.current?.navigate(path)}
            />
            <Editor source={view.source} previous={view.previous} draft={view.draft} />
          </>
        )}
      </div>
    </dialog>
  );
}
