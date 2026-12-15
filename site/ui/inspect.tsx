import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Guide, Plugin, Reading } from "../guide-api";
import { download } from "./download";
import { examples } from "./feeds";
import catalog from "../catalog.json";
import type { Screen } from "./player";
import { styleOf, useKeys } from "../../src/window-app/rows";
import { diagnosticMessage } from "../../src/utils/describe-value";

const workspace = {
  prompt: [
    "Terminal & prompt",
    "Type a request for Qwen and press Enter. Ctrl+C interrupts a turn. Opening a reading in Candybar prints evidence here without sending it to the model.",
  ],
  preview: [
    "Running site",
    "Follow a link to make a request to Afterglow. The address and response code are shown above the page. Use Home to return to the saved homepage. The server and /health readings follow this same app.",
  ],
  editor: [
    "Source · index.html",
    "This read-only file supplies the homepage. Watch Qwen draft changes here. The server, tests and download use the last saved version until a complete edit lands.",
  ],
  model: [
    "Load Qwen",
    "Choose this to start a local WebGPU model. The first load downloads about 870 MB. Candybar and the site work independently. Inspecting this control never loads the model.",
  ],
  reset: [
    "Reset project",
    "Start over with the original file, a fresh monitor and an empty conversation. Your Candybar configuration stays in place.",
  ],
  replay: [
    "Session replay",
    "Follow the recorded request and agent activity. Use the clock below the bar to see how the same segments respond to different points in the session.",
  ],
  claude: [
    "Local Claude Code",
    "Use the read-only connector to replace the sample activity with events from your own session. Candybar reads the incoming usage and tool events.",
  ],
};
type Area = keyof typeof workspace;
export type Selection = { area: Area } | { key: string; name: string; id: string };
export const Picker = createContext<((selection: Selection) => void) | null>(null);

// [LAW:effects-at-boundaries] Inert contents keep pointer and keyboard picks
// out of the embedded document and the terminal, including an active prompt.
export function Target({
  area,
  className,
  children,
}: {
  area: Area;
  className?: string;
  children: ReactNode;
}) {
  const pick = useContext(Picker);
  return (
    <div className={className} data-area={area}>
      <div style={{ display: "contents" }} inert={!!pick}>
        {children}
      </div>
      {pick && (
        <button
          type="button"
          className="pick-area"
          aria-label={"Inspect " + workspace[area][0]}
          onClick={() => pick({ area })}
        />
      )}
    </div>
  );
}

export function PickingBar({ screen }: { screen: Screen }) {
  const pick = useContext(Picker)!;
  const [highlight, setHighlight] = useState("");
  const rows = screen.display.fragments;
  const keys = useKeys(rows.map((row) => row.map((f) => f.reading?.key).join("|")));
  return (
    <div className="bar picking" aria-label="Choose a segment" role="group">
      {rows.map((row, y) => (
        <div className="line" key={keys[y]}>
          {row.map(({ reading, runs }, x) => {
            const content = runs.map((run, i) => (
              <span key={i} className={run.attrs.join(" ")} style={styleOf(run)}>
                {run.text}
              </span>
            ));
            if (!reading) return <span key={x}>{content}</span>;
            const { key, name, id } = reading;
            return (
              <button
                type="button"
                key={x}
                title={name + " · " + id}
                aria-label={"Inspect " + name + " · " + id + " · " + reading.value.trim()}
                className={highlight === key ? "highlight" : ""}
                onMouseEnter={() => setHighlight(key)}
                onMouseLeave={() => setHighlight("")}
                onFocus={() => setHighlight(key)}
                onBlur={() => setHighlight("")}
                onClick={() => pick({ key, name, id })}
              >
                {content}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Source({
  reading,
  guide,
  copy,
}: {
  reading: Reading;
  guide: Guide;
  copy: (s: string) => Promise<void>;
}) {
  const info = useMemo(() => {
    try {
      return reading.explain();
    } catch (error) {
      return { error: diagnosticMessage(error) };
    }
  }, [reading]);
  if ("error" in info) return <p role="alert">{info.error}</p>;
  const plugins = Object.keys(info.files) as Plugin[];
  return (
    <>
      <div className="reading-heading">
        <strong>{reading.name}</strong>
        <span>{info.origin}</span>
      </div>
      <p>{info.purpose}</p>
      <dl className="reading-facts">
        <dt>Live</dt>
        <dd>{reading.value.trim()}</dd>
        <dt>Placement</dt>
        <dd>
          {reading.id} · {reading.preset}
        </dd>
        {!!info.inputs.length && (
          <>
            <dt>Reads</dt>
            <dd>{info.inputs.map((k) => "." + k).join("  ")}</dd>
          </>
        )}
        {!!reading.links.length && (
          <>
            <dt>Actions</dt>
            <dd>{reading.links.join(" · ")}</dd>
          </>
        )}
      </dl>
      <pre>{info.code}</pre>
      <details>
        <summary>Placement, settings and dependencies</summary>
        <pre>{info.details}</pre>
      </details>
      {plugins.map((p) => (
        <details key={p}>
          <summary>plugins/{p}/plugin.json5 &amp; live data</summary>
          <pre>{info.files[p]!.source}</pre>
          <b>{catalog.plugins[p].data}</b>
          <pre>{info.files[p]!.data}</pre>
        </details>
      ))}
      <h3>Use it on your bar</h3>
      <p>
        {info.isolated
          ? "Start with this row or add its placement to an existing row."
          : "Keep the enclosing layout so this control has its full context."}{" "}
        Save the config as <code>~/.config/cc-candybar/config.json5</code>. Keep a copy of your existing file.
      </p>
      {plugins.length > 0 && (
        <p>
          Unzip the kit separately, then place its plugins folder beside your config. Each plugin reads the
          JSON file next to its definition.
        </p>
      )}
      {plugins.map((p) => (
        <div key={p}>
          <p>{examples[p].use}</p>
          <pre>{examples[p].run(info.files[p]!.data)}</pre>
        </div>
      ))}
      <p>
        Your agent supplies session and tool events.{" "}
        {plugins.includes("service") &&
          "The browser supplies Qwen, tool details, usage explanations and undo. Your local agent supplies its own activity."}
      </p>
      <div className="tools">
        <button onClick={() => void copy(info.config)}>
          {info.isolated ? "Copy row config" : "Copy config"}
        </button>
        <button onClick={() => download(guide.download(plugins))}>
          Download full {plugins.length ? "kit" : "config"}
        </button>
        <a href="./docs/live-sessions.html">Setup guide ↗</a>
      </div>
      <details>
        <summary>View copyable config</summary>
        <pre>{info.config}</pre>
      </details>
    </>
  );
}

export function Inspection({
  selected,
  screen,
  guide,
  copy,
}: {
  selected: Selection;
  screen: Screen | null;
  guide: Guide;
  copy: (s: string) => Promise<void>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current!.focus({ preventScroll: true });
    panel.current!.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const target = "area" in selected ? workspace[selected.area] : undefined;
  const reading =
    "key" in selected
      ? screen?.display.fragments.flat().find((f) => f.reading?.key === selected.key)?.reading
      : undefined;
  return (
    <div className="inspection" ref={panel} tabIndex={-1}>
      {target ? (
        <>
          <div className="reading-heading">
            <strong>{target[0]}</strong>
            <span>Guide workspace</span>
          </div>
          <p>{target[1]}</p>
        </>
      ) : reading ? (
        <Source {...{ guide, reading, copy }} />
      ) : (
        "name" in selected && (
          <p role="status">
            {selected.name} · {selected.id} is no longer visible. Pick another segment or wait for it to
            return.
          </p>
        )
      )}
    </div>
  );
}
