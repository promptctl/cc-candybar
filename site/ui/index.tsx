import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { diagnosticMessage as message } from "../../src/utils/describe-value";
import catalog from "../catalog.json";
import type { Guide, Plugin, Examples, RowChange } from "../guide-api";
import { Feed } from "./feeds";
import { Builder } from "./builder";
import { download } from "./download";
import { Icon } from "./icons";
import { Player, type Screen } from "./player";
import { keys, recipes, type Recipe } from "./recipes";
import { Terminal } from "./terminal";
import { Claude } from "./claude";
import { Qwen } from "./qwen";
import { challenge, probes, target as deployment } from "../repair";
import type { LiveSource } from "../activity";

let noticeTimer: number;
function tell(text: string, persistent = false) {
  const notice = document.getElementById("notice")!;
  notice.textContent = text;
  window.clearTimeout(noticeTimer);
  if (persistent) {
    const close = document.createElement("button");
    close.textContent = "Dismiss";
    close.onclick = () => notice.replaceChildren();
    notice.append(close);
    return;
  }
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
  local: boolean;
  files: Map<Recipe, string>;
  library: Examples["plugins"];
}

function requested(): Recipe {
  const key = new URLSearchParams(location.search).get("recipe");
  if (key === null) return "session";
  const recipe = keys.find((k) => k === key);
  if (recipe) return recipe;
  tell("Unknown recipe. Showing Session replay.");
  return "session";
}

function App({ guide, files, library, local }: Props) {
  const [key, setKey] = useState(requested);
  const recipe = recipes[key];
  const [screen, show] = useState<Screen | null>(null);
  const [columns, setColumns] = useState(0);
  const [running, busy] = useState(false);
  const [checkedFile, verified] = useState<string>();
  const [player] = useState(() => new Player(guide, show, tell));
  const [expanded, expand] = useState(false);
  useLayoutEffect(() => {
    if (expanded) document.getElementById("editor")!.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [error, setError] = useState("");
  const [drafts, edit] = useState<Partial<Record<Recipe, string>>>({});
  // [LAW:one-source-of-truth] Each recipe owns its chosen samples. The daemon
  // sees only the active recipe's files, even when two use the same plugin.
  const [samples, setSamples] = useState<Partial<Record<Recipe, Partial<Record<Plugin, string>>>>>({});
  const originalData = (name: Plugin) => library[name][catalog.plugins[name].data]!;
  const defaults = (recipe: Recipe, name: Plugin) => {
    if (recipe === "qwen") {
      if (name === "deploy") return JSON.stringify(deployment);
      if (name === "health") return JSON.stringify(probes[0].data);
    }
    return originalData(name);
  };
  const reading = (recipe: Recipe, name: Plugin) => samples[recipe]?.[name] ?? defaults(recipe, name);
  function changeSample(name: Plugin, value: string) {
    guide.setData(name, value);
    setSamples((old) => ({ ...old, [key]: { ...old[key], [name]: value } }));
  }
  const applied = useRef(new Map(files));
  const active = useRef(key);
  const demo = useRef<HTMLElement>(null);
  const source = screen?.display.source ?? applied.current.get(key)!;
  const checked = source === checkedFile;
  const { row: selection, plugins } = useMemo(() => guide.describe(source), [guide, source]);
  const draft = drafts[key] ?? source;
  const dirty = draft !== source;

  // [LAW:one-source-of-truth] A Save from inside the real menu changes the
  // same file that the editor and download consume. Keep a separate draft only
  // while there are unapplied edits.
  useLayoutEffect(() => {
    if (screen) applied.current.set(active.current, screen.display.source);
  }, [screen]);

  function apply(text: string, target = key, start?: number | LiveSource) {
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

  // [LAW:one-source-of-truth] Only switching or resetting a recipe replaces
  // its samples. A fresh transcript leaves even custom plugin files intact.
  function loadSamples(target: Recipe, values: typeof reading) {
    for (const name of Object.keys(library) as Plugin[]) guide.setData(name, values(target, name));
  }

  function load(target: Recipe, initial = false) {
    const { scenario } = guide;
    const start =
      target === "claude" || target === "qwen" ? target : Object.values(recipes[target].moments)[0];
    if (!apply(applied.current.get(target)!, target, start)) return;
    loadSamples(target, reading);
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
    if (target === key) {
      demo.current?.scrollIntoView({ block: "start" });
      return;
    }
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

  // [LAW:one-source-of-truth] History restores the visitor's current samples,
  // including plugin readings chosen after these listeners were installed.
  const navigate = useEffectEvent(() => {
    const target = requested();
    if (target !== active.current) load(target);
  });
  const openBuilder = useEffectEvent((event: MouseEvent) => follow(event, "builder"));
  useLayoutEffect(() => {
    const stop = player.listen();
    load(key, true);
    const onNavigation = () => navigate();
    const build = (event: MouseEvent) => openBuilder(event);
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

  function reset() {
    const original = files.get(key)!;
    commit(original);
    setSamples((old) => ({ ...old, [key]: undefined }));
    loadSamples(key, defaults);
  }

  function build(change: RowChange) {
    try {
      apply(guide.changeRow(source, change));
    } catch (e) {
      setError(message(e));
      expand(true);
    }
  }

  const moments: [string, number][] = Object.entries(recipe.moments);
  const live = key === "claude" || key === "qwen";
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
            <span className="sim">
              {key === "qwen"
                ? "Browser inference"
                : key === "claude"
                  ? "Local connector"
                  : "Simulated session"}
            </span>
          </div>
          <nav className="live-links" aria-label="Live sessions">
            <a
              aria-current={key === "qwen" ? "page" : undefined}
              href="?recipe=qwen#demo"
              onClick={(e) => follow(e.nativeEvent, "qwen")}
            >
              <Icon name="qwen" />
              Try Qwen
            </a>
            <a
              aria-current={key === "claude" ? "page" : undefined}
              href="?recipe=claude#demo"
              onClick={(e) => follow(e.nativeEvent, "claude")}
            >
              <Icon name="claude" />
              Connect Claude
            </a>
          </nav>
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
        <Terminal {...{ player, guide, screen, columns, setColumns }} title={live ? recipe.label : undefined}>
          {key === "qwen" ? (
            <Qwen
              guide={guide}
              original={files.get("qwen")!}
              draft={dirty}
              busy={busy}
              verified={verified}
              checked={checked}
              source={source}
              sample={reading("qwen", "health")}
              show={(value) => changeSample("health", value)}
              apply={(text, restart) => {
                const ok = apply(text, "qwen", restart ? "qwen" : undefined);
                if (ok && restart) {
                  verified(undefined);
                  changeSample("health", defaults("qwen", "health"));
                }
                return ok;
              }}
            />
          ) : key === "claude" ? (
            <Claude
              guide={guide}
              local={local}
              restart={() => apply(applied.current.get("claude")!, "claude", "claude")}
            />
          ) : null}
        </Terminal>
        <div className="shelf">
          <div className="moments">
            {!live && <span>Jump to</span>}
            {moments.map(([label, seconds]) => (
              <button
                key={label}
                aria-pressed={
                  screen?.time != null &&
                  !screen.time.playing &&
                  !screen.time.adjusting &&
                  screen.time.seconds === seconds
                }
                onClick={() => guide.scenario.seekSeconds(seconds)}
              >
                {label}
              </button>
            ))}
            {live && (
              <a
                className="under"
                href="?recipe=session#demo"
                onClick={(e) => follow(e.nativeEvent, "session")}
              >
                Back to replay
              </a>
            )}
          </div>
          <div className="file-buttons">
            <button aria-expanded={expanded} aria-controls="editor" onClick={() => expand(!expanded)}>
              <Icon name="code" />
              {expanded ? "Hide config" : dirty ? "Edit draft" : "Edit config"}
            </button>
            <button
              className="primary"
              disabled={running || dirty || !screen || (key === "qwen" && !checked)}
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
              {key === "qwen"
                ? "Get verified kit"
                : plugins.length
                  ? plugins.length === 1
                    ? `Get ${plugins[0]} kit`
                    : "Get plugin kit"
                  : "Get config"}
            </button>
          </div>
        </div>
        <div className="lesson">
          <span aria-hidden="true">✦</span>
          <p>
            {key !== "session" && <strong>{recipe.title}. </strong>}
            {recipe.lesson}
            {live && (
              <>
                {" "}
                <a href="./docs/live-sessions.html">How it works →</a>
              </>
            )}
          </p>
        </div>
        {meter && screen?.time && (
          <div className="trial">
            <label htmlFor="trial">{meter === "context" ? "Context used" : "Five-hour limit used"}</label>
            <input
              id="trial"
              type="range"
              min={0}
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
            readOnly={running}
            spellCheck="false"
            value={draft}
            rows={Math.min(16, Math.max(6, draft.split("\n").length))}
            onChange={(e) => {
              edit({ ...drafts, [key]: e.target.value === source ? undefined : e.target.value });
              setError("");
            }}
          />
          <p>
            Apply updates this preview. Only the demo’s files change. Review any commands before using a
            config locally.
          </p>
          <div className="options">
            <button className="primary" disabled={running} onClick={() => commit(draft)}>
              Apply config
            </button>
            <button onClick={() => void copy(draft)}>
              <Icon name="copy" />
              Copy text
            </button>
            <button disabled={running} onClick={reset}>
              Reset recipe
            </button>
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
        {key !== "qwen" && (
          <div className="feeds">
            {plugins.map((name) => (
              <Feed
                key={name}
                name={name}
                files={library[name]}
                data={reading(key, name)}
                change={(value) => changeSample(name, value)}
                copy={copy}
              />
            ))}
          </div>
        )}
        {key === "qwen" && !checked && (
          <p className="hint">
            The kit unlocks when Qwen tests this exact config successfully. For an editable starting point,{" "}
            <a href="?recipe=rollout#demo" onClick={(e) => follow(e.nativeEvent, "rollout")}>
              open the working rollout recipe
            </a>
            .
          </p>
        )}
        {plugins.length > 0 && (key !== "qwen" || checked) && (
          <p className="hint">
            The ZIP includes the current sample data, plugin files and config. Unpack it in a new folder. Copy{" "}
            {plugins.map((name) => (
              <code key={name}>plugins/{name}/ </code>
            ))}{" "}
            beside your user config and merge the settings. Replace the samples with your own data before
            relying on the readings.{" "}
            <a href="./docs/segment-authoring.html#a-segment-another-program-ships-plugins">
              Author a plugin →
            </a>
          </p>
        )}
        {key === "builder" && <Builder guide={guide} selection={selection} editing={dirty} preview={build} />}
      </section>
      <section className="recipes" id="recipes">
        <span className="eyebrow">Interactive recipes</span>
        <h2>What do you want to see?</h2>
        <p>Choose a workflow, edit its JSON5 and take the file with you.</p>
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
          The real Candybar daemon runs in your browser. Replay uses sample data. Open <b>Inspect bar</b> to
          see what each click does, try a lighter background or save the ANSI output.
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
    const [guide, response] = await Promise.all([loading, fetch("./examples.json")]);
    if (!response.ok) throw new Error(`Examples returned HTTP ${response.status}`);
    const { recipes: sources, plugins: library } = (await response.json()) as Examples;
    const files = new Map(
      keys.map((key) => {
        const text = key === "qwen" ? challenge(sources.rollout) : sources[key];
        guide.describe(text);
        return [key, text] as const;
      }),
    );
    for (const name of Object.keys(library) as Plugin[]) guide.installPlugin(name, library[name]);
    const local = response.headers.get("X-Candybar-Connector") === "1";
    if (guide.landscape && !local) {
      const landscape = document.querySelector<HTMLAnchorElement>("#landscape")!;
      landscape.href = guide.landscape;
      landscape.hidden = false;
    }
    createRoot(app).render(<App {...{ guide, files, library, local }} />);
  } catch (e) {
    app.querySelector("strong")!.textContent = "Could not start the demo. " + message(e);
  }
}
