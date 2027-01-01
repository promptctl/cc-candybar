import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { Guide, Plugin, Reading, Display } from "../guide-api";
import { download } from "./download";
import { examples } from "./feeds";
import catalog from "../catalog.json";
import { diagnosticMessage } from "../../src/utils/describe-value";

const workspace = {
  prompt: [
    "Terminal & prompt",
    "Give Qwen a task and press Enter. It can use several tools, test changes and try again. Open its activity in Candybar to see the steps. Ctrl+C stops the turn.",
  ],
  preview: [
    "Running site",
    "Follow a link to make a request to Afterglow. The address and response code are shown above the page. Use Home to return to the saved homepage. The server and /health readings follow this same app.",
  ],
  editor: [
    "Source · index.html",
    "This read-only file supplies the homepage. Watch Qwen draft changes here. The server, tests and download use the last saved version until a complete edit lands.",
  ],
  window: [
    "Floating window",
    "Drag the handle to move the window. Minimize it to read the terminal underneath, then restore it to keep working.",
  ],
  reset: [
    "Reset workspace",
    "Start over with the original file, a fresh monitor and an empty conversation. Your Candybar configuration stays in place.",
  ],
  tour: [
    "Workspace tour",
    "The yellow light starts or stops the three-step tutorial without changing your session.",
  ],
  homepage: [
    "Afterglow homepage",
    "Maximize the site with the same terminal floating over it. Use the green light again or press Escape to return.",
  ],
  replay: [
    "Session replay",
    "Follow the recorded request and agent activity. Use the clock below the bar to see how the same segments respond to different points in the session.",
  ],
  claude: [
    "Local Claude Code",
    "Use the read-only connector to replace the sample activity with events from your own session. Candybar reads the incoming usage and tool events.",
  ],
} as const;
type Area = keyof typeof workspace;
export type Selection = { area: Area; name: string } | { key: string; name: string; id: string };
export const Picker = createContext<((selection: Selection) => void) | null>(null);

// [LAW:effects-at-boundaries] Pointer motion moves one label without redrawing
// the terminal or changing the selected reading below it.
export function PickLabel() {
  const label = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const tip = label.current!;
    const surface = tip.parentElement!;
    const hide = () => {
      tip.hidden = true;
    };
    function show(event: PointerEvent | FocusEvent) {
      const element = event.target as Element;
      const child = element.ownerDocument;
      const target = child === document || !("clientX" in event)
        ? element.closest<HTMLElement>("[data-pick]")
        : child.querySelector<HTMLElement>("[data-inspect-title]");
      const name = target?.dataset.pick ?? target?.dataset.inspectTitle;
      if (!target || !name) return hide();
      const { x, y } =
        "clientX" in event ? { x: event.clientX, y: event.clientY } : target.getBoundingClientRect();
      const offset = child.defaultView?.frameElement?.getBoundingClientRect();
      const left = x + (offset?.left ?? 0);
      const top = y + (offset?.top ?? 0);
      if (tip.textContent !== name) tip.textContent = name;
      tip.hidden = false;
      const { width, height } = tip.getBoundingClientRect();
      tip.style.left = Math.max(6, Math.min(left + 12, innerWidth - width - 6)) + "px";
      tip.style.top = (top > height + 12 ? top - height - 10 : top + 16) + "px";
    }
    const events = new AbortController();
    const panel = surface.querySelector<HTMLIFrameElement>("iframe.candybar")?.contentWindow;
    panel?.addEventListener("pointermove", show, events);
    panel?.addEventListener("focusin", show, events);
    panel?.addEventListener("focusout", hide, events);
    panel?.document.documentElement.addEventListener("pointerleave", hide, events);
    surface.addEventListener("pointermove", show, events);
    surface.addEventListener("pointerover", show, events);
    surface.addEventListener("pointerleave", hide, events);
    surface.addEventListener("focusin", show, events);
    surface.addEventListener("focusout", hide, events);
    return () => events.abort();
  }, []);
  return <span className="pick-label" hidden aria-hidden="true" ref={label} />;
}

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
  const [name] = workspace[area];
  return (
    <div className={className} data-area={area}>
      <div style={{ display: "contents" }} inert={!!pick}>
        {children}
      </div>
      {pick && (
        <button
          type="button"
          className="pick-area"
          data-pick={name}
          aria-label={"Inspect " + name}
          onClick={() => pick({ area, name })}
        />
      )}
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
  const motion = reading.motion;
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
        {motion && (
          <>
            <dt>Motion</dt>
            <dd>
              {motion.signal && (
                <>
                  Change · {motion.signal.name} = {motion.signal.value}.{" "}
                  {motion.signal.on && (
                    <>
                      {motion.signal.on.from} → {motion.signal.on.to} · {motion.signal.on.effects.join(" + ")}.{" "}
                    </>
                  )}
                </>
              )}
              {motion.light?.kind === "fill" && (
                <>Meter · {Number((motion.light.fraction * 100).toFixed(2))}% filled. </>
              )}
              {motion.light?.kind === "flow" && <>Activity · beat {motion.light.beat}. </>}
              {motion.trace && (
                <>
                  Tool result → {motion.trace.target} · {motion.trace.result}.{" "}
                </>
              )}
              {(motion.signal || motion.trace) && (
                <>
                  WebKit adds {motion.signal?.on ? "the selected effects on that change" : "light on the affected segment"}. Juiced briefly lights the changed reading with transitions
                  on.{" "}
                </>
              )}
              {motion.light && (
                <>
                  For ANSI, use <code>gauge</code> for a measured value or <code>rendererSpinner</code> for
                  ongoing work.
                </>
              )}
            </dd>
          </>
        )}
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
  display,
  guide,
  copy,
}: {
  selected: Selection;
  display: Pick<Display, "fragments"> | undefined;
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
      ? display?.fragments.flat().find((f) => f.reading?.key === selected.key)?.reading
      : undefined;
  return (
    <div className="inspection" ref={panel} tabIndex={-1}>
      {target ? (
        <>
          <div className="reading-heading">
            <strong>{selected.name}</strong>
            <span>Guide workspace</span>
          </div>
          <p>{target[1]}</p>
        </>
      ) : reading ? (
        <Source {...{ guide, reading, copy }} />
      ) : (
        "key" in selected && (
          <p role="status">
            {selected.name} · {selected.id} is no longer visible. Pick another segment or wait for it to
            return.
          </p>
        )
      )}
    </div>
  );
}
