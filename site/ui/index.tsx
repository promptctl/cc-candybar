import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { diagnosticMessage as message } from "../../src/utils/describe-value";
import type { Guide, RowChange } from "../guide-api";
import { Builder } from "./builder";
import { download } from "./download";
import { Icon } from "./icons";
import { Player, type Screen } from "./player";
import { examples, keys, read, recipes, type Recipe } from "./recipes";
import { Terminal } from "./terminal";

let noticeTimer: number;
function tell(text: string) {
  const notice = document.getElementById("notice")!;
  notice.textContent = text;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.textContent = "";
  }, 3800);
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    tell("Copied to clipboard");
  } catch (e) {
    tell(`Copy failed. Select the text manually. ${message(e)}`);
  }
}

interface Props {
  guide: Guide;
  files: Map<Recipe, string>;
  definition: string;
  data: string;
}

function requested(): Recipe {
  const key = new URLSearchParams(location.search).get("recipe");
  if (key === null) return "session";
  const recipe = keys.find((k) => k === key);
  if (recipe) return recipe;
  tell("Unknown recipe. Showing Session replay.");
  return "session";
}

function App({ guide, files, definition, data }: Props) {
  const [key, setKey] = useState(requested);
  const recipe = recipes[key];
  const [screen, show] = useState<Screen | null>(null);
  const [columns, setColumns] = useState(0);
  const [player] = useState(() => new Player(guide, show, tell));
  const [deploy, setDeploy] = useState(data);
  const [expanded, expand] = useState(false);
  useLayoutEffect(() => {
    if (expanded) document.getElementById("editor")!.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [error, setError] = useState("");
  const [drafts, edit] = useState<Partial<Record<Recipe, string>>>({});
  const applied = useRef(new Map(files));
  const active = useRef(key);
  const demo = useRef<HTMLElement>(null);
  const source = screen?.display.source ?? applied.current.get(key)!;
  const { row: selection, deployment } = useMemo(() => guide.describe(source), [guide, source]);
  const draft = drafts[key] ?? source;
  const dirty = draft !== source;

  // [LAW:one-source-of-truth] A Save from inside the real menu changes the
  // same file that the editor and download consume. Keep a separate draft only
  // while there are unapplied edits.
  useLayoutEffect(() => {
    if (screen) applied.current.set(active.current, screen.display.source);
  }, [screen]);

  function apply(text: string, target = key, start?: number) {
    try {
      const notes = player.apply(text, start);
      applied.current.set(target, text);
      setWarnings(notes);
      setError("");
      show(null);
      return true;
    } catch (e) {
      setError(message(e));
      expand(true);
      return false;
    }
  }

  function load(target: Recipe, initial = false) {
    const { scenario } = guide;
    if (!apply(applied.current.get(target)!, target, Object.values(recipes[target].moments)[0])) return;
    active.current = target;
    setKey(target);
    expand(false);
    setColumns(target === "narrow" ? 48 : 0);
    if (target === "session" && !matchMedia("(prefers-reduced-motion: reduce)").matches) scenario.play();
    if (!initial || location.hash === "#demo") {
      demo.current!.focus({ preventScroll: true });
      demo.current!.scrollIntoView({ block: "start" });
    }
  }

  function choose(target: Recipe) {
    const url = new URL(location.href);
    if (target === "session") url.searchParams.delete("recipe");
    else url.searchParams.set("recipe", target);
    url.hash = "demo";
    history.pushState(null, "", url);
    load(target);
  }

  function follow(event: MouseEvent, target: Recipe) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    choose(target);
  }

  useLayoutEffect(() => {
    const stop = player.listen();
    load(key, true);
    const onNavigation = () => {
      const target = requested();
      if (target !== active.current) load(target);
    };
    const build = (event: MouseEvent) => follow(event, "builder");
    const link = document.querySelector<HTMLAnchorElement>("[data-builder]")!;
    link.addEventListener("click", build);
    window.addEventListener("popstate", onNavigation);
    if (location.hash !== "#demo") document.getElementById(location.hash.slice(1))?.scrollIntoView();
    return () => {
      stop();
      link.removeEventListener("click", build);
      window.removeEventListener("popstate", onNavigation);
    };
  }, [player]);

  function commit(text: string) {
    if (!apply(text)) return;
    edit((old) => ({ ...old, [key]: undefined }));
    tell("Applied to the preview");
  }

  function build(change: RowChange) {
    try {
      apply(guide.changeRow(source, change));
    } catch (e) {
      setError(message(e));
      expand(true);
    }
  }

  const moments = Object.entries(recipe.moments);
  const meter = key === "context" ? "context" : key === "limits" ? "fiveHour" : null;
  return (
    <>
      <section className="workbench" aria-label="Live demo" id="demo" tabIndex={-1} ref={demo}>
        <div className="demo-title">
          <div>
            <span className="live">
              <i />
              Live demo
            </span>
            <span className="sim">Simulated session</span>
          </div>
          <select
            aria-label="Choose a workflow"
            value={key}
            onChange={(e) => choose(e.target.value as Recipe)}
          >
            {keys.map((k) => (
              <option key={k} value={k}>
                {recipes[k].label}
              </option>
            ))}
          </select>
        </div>
        <Terminal {...{ player, guide, screen, columns, setColumns }} />
        <div className="shelf">
          <div className="moments">
            <span>Jump to</span>
            {moments.map(([label, seconds]) => (
              <button
                key={label}
                aria-pressed={
                  screen !== null &&
                  !screen.time.playing &&
                  !screen.time.adjusting &&
                  screen.time.seconds === seconds
                }
                onClick={() => guide.scenario.seekSeconds(seconds)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="file-buttons">
            <button aria-expanded={expanded} aria-controls="editor" onClick={() => expand(!expanded)}>
              <Icon name="code" />
              {expanded ? "Hide config" : dirty ? "Edit draft" : "Edit config"}
            </button>
            <button
              className="primary"
              disabled={dirty || !screen}
              onClick={() => {
                try {
                  const filename = download(guide.download());
                  tell("Requested download of " + filename);
                } catch (error) {
                  tell("Download failed. " + message(error));
                }
              }}
            >
              <Icon name="download" />
              {deployment ? "Get deploy kit" : "Get config"}
            </button>
          </div>
        </div>
        <div className="lesson">
          <span aria-hidden="true">✦</span>
          <p>
            {key !== "session" && <strong>{recipe.title}. </strong>}
            {recipe.lesson}
          </p>
        </div>
        {meter && screen && (
          <div className="trial">
            <label htmlFor="trial">{meter === "context" ? "Context used" : "Five-hour limit used"}</label>
            <input
              id="trial"
              type="range"
              min={meter === "context" ? 3 : 0}
              max={100}
              value={screen.time.usage[meter]}
              onChange={(e) => guide.scenario.adjust(meter, e.target.valueAsNumber)}
            />
            <output htmlFor="trial">{screen.time.usage[meter]}%</output>
            <span>
              {meter === "context" ? "The bar reports space left." : "Watch the five-hour estimate change."}
            </span>
          </div>
        )}
        <div id="editor" hidden={!expanded}>
          <label htmlFor="text">config.json5</label>
          <textarea
            id="text"
            spellCheck="false"
            value={draft}
            rows={Math.min(16, Math.max(6, draft.split("\n").length))}
            onChange={(e) => {
              edit({ ...drafts, [key]: e.target.value === source ? undefined : e.target.value });
              setError("");
            }}
          />
          <p>
            Apply starts a fresh preview at this point in the replay. Only the demo’s files change. Review any
            commands before using a config locally.
          </p>
          <div className="options">
            <button className="primary" onClick={() => commit(draft)}>
              Apply config
            </button>
            <button onClick={() => void copy(draft)}>
              <Icon name="copy" />
              Copy text
            </button>
            <button onClick={() => commit(files.get(key)!)}>Reset recipe</button>
            <a className="under" href="#guide">
              Where does this go? ↓
            </a>
          </div>
        </div>
        {dirty && (
          <p className="hint">
            The bar still uses the last applied config. Apply your draft to enable the download.
          </p>
        )}
        {error && (
          <pre className="error" role="alert">
            {error}
          </pre>
        )}
        {warnings.map((note) => (
          <p className="hint" key={note}>
            {note}
          </p>
        ))}
        {deployment && (
          <div className="deploy">
            <div className="options">
              <b>deploy.json</b>
              {[
                ["Staging", data],
                ["Rolling out", '{"env":"production","state":"rolling"}\n'],
                ["Go live", '{"env":"production","state":"live"}\n'],
              ].map(([title, text]) => (
                <button
                  key={title}
                  aria-pressed={text === deploy}
                  onClick={() => {
                    guide.deployment(text!);
                    setDeploy(text!);
                  }}
                >
                  {title}
                </button>
              ))}
            </div>
            <pre>{deploy.trim()}</pre>
            <p>
              <b>Get deploy kit</b> includes this data, the plugin and your config. Unpack it in a new folder.
              Copy <code>plugins/deploy/</code> beside your user config and merge the settings. From that
              directory your rollout script can update the bar with one line.
            </p>
            <pre>{`printf '%s\\n' '${deploy.trim()}' > plugins/deploy/deploy.json`}</pre>
            <details>
              <summary>How the plugin works</summary>
              <pre>{definition}</pre>
            </details>
          </div>
        )}
        {key === "builder" && <Builder guide={guide} selection={selection} editing={dirty} preview={build} />}
      </section>
      <section className="recipes" id="recipes">
        <span className="eyebrow">Interactive recipes</span>
        <h2>What do you want to see?</h2>
        <p>Try a layout on the same session, edit its JSON5 and take the file with you.</p>
        <div className="cards">
          {keys
            .filter((k) => k !== "session")
            .map((k) => (
              <a
                key={k}
                className={k}
                aria-current={key === k ? "true" : undefined}
                href={`?recipe=${k}#demo`}
                onClick={(e) => follow(e.nativeEvent, k)}
              >
                <div className="stamp">
                  <Icon name={k} />
                </div>
                <h3>{recipes[k].title}</h3>
                <p>{recipes[k].question}</p>
                <span>
                  {k === "builder" ? "Open builder" : "Try recipe"} <Icon name="next" />
                </span>
              </a>
            ))}
        </div>
        <p className="how">
          The real Candybar daemon runs in your browser. The transcript, Git repo and usage are samples. The
          demo has no access to your terminal. <a href="./live.html">Open the full terminal ↗</a>
        </p>
      </section>
    </>
  );
}

export async function boot(loading: Promise<Guide>) {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    button.addEventListener("click", () => void copy(button.querySelector("code")!.textContent!));
  }
  const app = document.getElementById("app")!;
  try {
    const [guide, files, definition, data] = await Promise.all([
      loading,
      examples(),
      read("plugins/deploy/plugin.json5"),
      read("plugins/deploy/deploy.json"),
    ]);
    if (guide.landscape) {
      const landscape = document.querySelector<HTMLAnchorElement>("#landscape")!;
      landscape.href = guide.landscape;
      landscape.hidden = false;
    }
    guide.installPlugin(definition, data);
    createRoot(app).render(<App {...{ guide, files, definition, data }} />);
  } catch (e) {
    app.querySelector("strong")!.textContent = "Could not start the demo. " + message(e);
  }
}
