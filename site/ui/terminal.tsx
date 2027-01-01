import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createViewport, type HitMap, type Viewport } from "./grid";
import type { Guide, InspectionFrame } from "../guide-api";
import { storedFontSize, rememberFontSize, fontSizes } from "../../scripts/bar-web/font.js";
import { useKeys } from "../../src/window-app/rows";
import { download } from "./download";
import { Picker, PickLabel, Inspection, Target, type Selection } from "./inspect";
import { Icon } from "./icons";
import type { Player, Screen } from "./player";
import { binding, pageBar, type BarSurface } from "./controls";
import { Bar } from "./bar";

const elapsed = (n: number) => Math.floor(n / 60) + ":" + String(Math.floor(n) % 60).padStart(2, "0");

// [LAW:locality-or-seam] Embedded controls share the terminal’s inspector and title bar.
export interface WorkspaceOptions {
  map: HitMap | null;
  viewport: Viewport;
  font: number | undefined;
  light: boolean;
  columns: number;
  inspectButton: ReactNode;
  settings: {
    setFont(size: number | undefined): void;
    setLight(light: boolean): void;
    setColumns(columns: number): void;
    inspectBar(open: boolean): void;
  };
}

interface Props {
  children?: ReactNode | ((options: WorkspaceOptions) => ReactNode);
  copy: (s: string) => Promise<void>;
  title?: string;
  player: Player;
  guide: Guide;
  screen: Screen | null;
  columns: number;
  setColumns: (width: number) => void;
}

export function Terminal({ player, guide, screen, columns, setColumns, children, title, copy }: Props) {
  const [inspect, inspectBar] = useState(() => new URLSearchParams(location.search).has("inspect"));
  const [picking, pick] = useState(false);
  const [selected, select] = useState<Selection>();
  const button = useRef<HTMLButtonElement>(null);
  function close() {
    pick(false);
    inspectBar(false);
    select(undefined);
    button.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!inspect && !picking) return;
    function exit(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (picking) {
        pick(false);
        button.current?.focus({ preventScroll: true });
      } else close();
    }
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [inspect, picking]);
  function choose(target: Selection) {
    pick(false);
    inspectBar(true);
    select(target);
  }
  const [font, changeFont] = useState(storedFontSize);
  function setFont(size: number | undefined) {
    changeFont(size);
    rememberFontSize(size);
  }
  const [light, setLight] = useState(false);
  const embedded = typeof children === "function";
  // [LAW:no-ambient-temporal-coupling] Follow xterm's publications at
  // the source, including withdrawals between two terminal writes.
  const [viewport] = useState(createViewport);
  const map = useSyncExternalStore(viewport.subscribe, viewport.get);
  const ansi = !embedded && screen && !screen.display.window ? screen : null;
  const surface = useMemo(() => embedded || ansi ? map : screen && pageBar(screen.display), [embedded, ansi, map, screen]);
  // A hover or a deadline can refit the panel between player updates.
  // Publishing those readings to Inspect must not request another fit.
  const presented = useSyncExternalStore(player.presented.subscribe, () => inspect ? player.presented.get() : undefined);
  const frame = presented && presented.display === screen?.display ? presented.frame : screen?.display;
  const links = presented && presented.display === surface?.display ? presented.frame.lines : surface?.display.lines;
  const output = useRef<HTMLDivElement>(null);
  const status = useRef<ReturnType<typeof import("./console").openStatusline> | null>(null);
  const terminal = !!ansi;
  const draw = useEffectEvent(() => {
    if (ansi) status.current?.draw(ansi, light);
  });
  useLayoutEffect(() => {
    if (!terminal) return;
    let closed = false;
    void import("./console").then(({ openStatusline }) => {
      if (!closed) {
        status.current = openStatusline(output.current!, viewport);
        draw();
      }
    }).catch(error => player.failed(error));
    return () => {
      closed = true;
      status.current?.close();
      status.current = null;
    };
  }, [terminal, player, viewport]);
  useLayoutEffect(() => draw(), [ansi, light, font]);
  const bounds = useRef<HTMLDivElement>(null);
  const { scenario, duration } = guide;
  const time = screen?.time;
  useLayoutEffect(() => {
    if (embedded) return;
    const observer = new ResizeObserver(([entry]) => {
      // This is a terminal-cell measurement. Browser emoji and powerline caps
      // may be wider than one cell, so the bar can scroll at a fixed width.
      const ch = entry!.target.querySelector(".measure")!.getBoundingClientRect().width / 10;
      player.resize(columns || Math.max(20, Math.floor(entry!.contentRect.width / ch)));
    });
    observer.observe(bounds.current!);
    return () => observer.disconnect();
  }, [player, columns, font, embedded]);
  const inspectButton = (
    <button
      type="button"
      ref={button}
      data-inspect
      aria-label="Inspect"
      aria-controls="inspect"
      aria-expanded={inspect}
      aria-pressed={picking}
      title={picking ? "Cancel inspection (Esc)" : "Inspect"}
      onClick={() => {
        pick(!picking);
      }}
    >
      {embedded ? (
        <span aria-hidden="true">⌖</span>
      ) : (
        <>
          <Icon name="builder" /> <span>Inspect</span>
        </>
      )}
    </button>
  );
  return (
    <div className="terminal">
      {picking && <PickLabel />}
      {!embedded && (
        <div className="titlebar">
          <div className="lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <span>
            {title ?? (
              <>
                tidepool <b>/</b> Claude Code
              </>
            )}
          </span>
          {inspectButton}
        </div>
      )}
      <Picker.Provider value={picking ? choose : null}>
        <div className={light ? "canvas light" : "canvas"} style={{ fontSize: font }}>
          {embedded ? (
            children({ font, light, columns, inspectButton, map, viewport, settings: { setFont, setLight, setColumns, inspectBar } })
          ) : children ? (
            <>{children}</>
          ) : (
            <Target area="replay" className="conversation">
              <div>
                <b>❯</b> {time?.prompt || "Waiting for a task…"}
              </div>
              <div>
                <b>✻</b> {time?.caption ?? "Preparing the sample project…"}
              </div>
            </Target>
          )}
          {!embedded && (
            <div className="bounds" ref={bounds}>
              <span className="measure" aria-hidden="true">
                0000000000
              </span>
              <div className="agent-shell replay-bar" style={{ minWidth: columns ? columns + "ch" : undefined }}>
                {terminal && <div ref={output} className="shell-host" style={map ? undefined : { position: "absolute" }} />}
                <div className={terminal && map ? "grid-links" : undefined} style={terminal ? map?.style : undefined}>
                  <Bar surface={surface} player={player} />
                </div>
              </div>
            </div>
          )}
        </div>
      </Picker.Provider>
      {(!embedded || inspect) && (
        <div className={children ? "controls live-controls" : "controls"}>
          {!children && (
            <>
              <button
                className="play"
                type="button"
                aria-label={time?.playing ? "Pause replay" : "Play replay"}
                onClick={() => (time?.playing ? scenario.pause() : scenario.play())}
              >
                <Icon name={time?.playing ? "pause" : "play"} />
              </button>
              <button
                type="button"
                aria-label="Restart replay"
                title="Restart replay"
                onClick={scenario.replay}
              >
                <Icon name="reset" />
              </button>
              <span className="timer">
                {elapsed(time?.seconds ?? 0)} <span>/ {elapsed(duration)}</span>
              </span>
              <input
                type="range"
                aria-label="Session time"
                min={0}
                max={duration}
                step={1}
                value={Math.floor(time?.seconds ?? 0)}
                style={{ backgroundSize: `${((time?.seconds ?? 0) * 100) / duration}% 100%` }}
                aria-valuetext={elapsed(time?.seconds ?? 0)}
                onChange={(event) => scenario.seekSeconds(event.target.valueAsNumber)}
              />
              <select
                aria-label="Playback speed"
                value={time?.speed ?? 1}
                onChange={(e) => scenario.setSpeed(Number(e.target.value))}
              >
                {[1, 2, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
              </select>
            </>
          )}
          {children && <span>Terminal width</span>}
          <select
            aria-label="Terminal width"
            value={columns}
            onChange={(e) => setColumns(Number(e.target.value))}
          >
            <option value={0}>Fit{screen && !columns ? ` · ${screen.width} col` : ""}</option>
            {[48, 80, 120, 200].map((n) => (
              <option key={n} value={n}>
                {n} col
              </option>
            ))}
          </select>
        </div>
      )}
      <section inert={picking} hidden={!inspect} id="inspect" aria-label="Bar inspector">
        {inspect && (
          <button className="close-inspect" onClick={close}>
            Close
          </button>
        )}
        {/* [LAW:one-source-of-truth] The inspector explains the player's
            latest frame. The painted viewport lags it while xterm pauses
            offscreen, and only what acts on the painted bar waits for it. */}
        {selected && <Inspection {...{ selected, guide, copy, display: frame }} />}
        {inspect && <Inspector {...{ surface, frame, links, player, light, setLight, font, setFont }} />}
      </section>
    </div>
  );
}

function Inspector({
  player,
  surface,
  frame,
  links: lines,
  light,
  setLight,
  font,
  setFont,
}: Pick<Props, "player"> & {
  surface: BarSurface | null;
  frame: InspectionFrame | undefined;
  links: InspectionFrame["lines"] | undefined;
  light: boolean;
  setLight: (next: boolean) => void;
  font?: number;
  setFont: (n: number | undefined) => void;
}) {
  // [LAW:one-source-of-truth] An activation acts on the bar as painted, so
  // the clickable areas come from its surface. Save ANSI saves the frame
  // the inspector explains.
  const links = lines?.flatMap(line => line.flatMap(cell =>
    cell.link ? [{ key: binding(cell), link: cell.link }] : [])) ?? [];
  const keys = useKeys(links.map(({key}) => key));
  return (
    <>
      <div className="tools">
        <label>
          Font size{" "}
          <select
            value={font ?? ""}
            onChange={(e) => {
              const size = Number(e.target.value) || undefined;
              setFont(size);
            }}
          >
            <option value="">Auto</option>
            {fontSizes.map((n) => (
              <option key={n} value={n}>
                {n} px
              </option>
            ))}
          </select>
        </label>
        <label>
          Background{" "}
          <select value={light ? "light" : "dark"} onChange={(e) => setLight(e.target.value === "light")}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </label>
        <button onClick={() => player.refresh()}>Redraw</button>
        <button
          disabled={!frame}
          onClick={() => {
            if (frame)
              download({
                filename: "candybar.ansi",
                type: "application/octet-stream",
                bytes: new TextEncoder().encode(frame.ansi()).buffer,
              });
          }}
        >
          Save ANSI
        </button>
      </div>
      <details>
        <summary>Clickable areas ({links.length})</summary>
        <p>
          Each button runs the same action as the bar above. Menu changes stay in this preview. Actions that
          need a local machine show a description.
        </p>
        {surface && links.map(({link, key}, i) => (
          <div className="destination" key={key + "/" + keys[i]}>
            <button onClick={(event) => player.activate(surface, link, event)}>{link.label || "Space"}</button>
            <span>{link.description}</span>
          </div>
        ))}
      </details>
    </>
  );
}
