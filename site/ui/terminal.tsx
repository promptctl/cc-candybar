import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Cell, Guide } from "../guide-api";
import { storedFontSize, rememberFontSize, fontSizes } from "../../scripts/bar-web/font.js";
import { styleOf, useKeys } from "../../src/window-app/rows";
import { download } from "./download";
import { Picker, PickingBar, Inspection, Target, type Selection } from "./inspect";
import { Icon } from "./icons";
import type { Player, Screen } from "./player";

function identity(cell: Cell) {
  return cell.runs[0]?.action ?? cell.link?.url ?? cell.runs.map((run) => run.text).join("");
}

function Line({ line, player }: { line: readonly Cell[]; player: Player }) {
  const keys = useKeys(line.map(identity));
  return (
    <div className="line">
      {line.map(({ link, runs }, x) => {
        const content = runs.map((run, i) => (
          <span key={i} className={run.attrs.join(" ")} style={styleOf(run)}>
            {run.text}
          </span>
        ));
        return link ? (
          <button
            key={keys[x]}
            type="button"
            title={link.description}
            aria-label={link.label || link.description}
            onClick={() => player.follow(link)}
          >
            {content}
          </button>
        ) : (
          <span key={keys[x]}>{content}</span>
        );
      })}
    </div>
  );
}

function Bar({ screen, player }: { screen: Screen; player: Player }) {
  const { lines } = screen.display;
  const keys = useKeys(
    lines.map((line) => {
      const anchor = line.find((cell) => cell.link);
      return anchor ? identity(anchor) : "";
    }),
  );
  return (
    <div className="bar" aria-label="Interactive statusline" role="group">
      {lines.map((line, y) => (
        <Line key={keys[y]} line={line} player={player} />
      ))}
    </div>
  );
}

const elapsed = (n: number) => Math.floor(n / 60) + ":" + String(Math.floor(n) % 60).padStart(2, "0");

interface Props {
  children?: ReactNode;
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
    if (!inspect) return;
    function exit(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [inspect]);
  function choose(target: Selection) {
    pick(false);
    select(target);
  }
  const [font, setFont] = useState(storedFontSize);
  const [light, setLight] = useState(false);
  const bounds = useRef<HTMLDivElement>(null);
  const { scenario, duration } = guide;
  const time = screen?.time;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // This is a terminal-cell measurement. Browser emoji and powerline caps
      // may be wider than one cell, so the bar can scroll at a fixed width.
      const ch = entry!.target.querySelector(".measure")!.getBoundingClientRect().width / 10;
      player.resize(columns || Math.max(20, Math.floor(entry!.contentRect.width / ch)));
    });
    observer.observe(bounds.current!);
    return () => observer.disconnect();
  }, [player, columns, font]);
  return (
    <div className="terminal">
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
        <button
          type="button"
          ref={button}
          data-inspect
          aria-controls="inspect"
          aria-expanded={inspect}
          onClick={() => {
            if (picking) close();
            else {
              inspectBar(true);
              pick(true);
              select(undefined);
            }
          }}
        >
          <Icon name="builder" /> {picking ? "Cancel" : "Inspect"}
        </button>
      </div>
      {picking && (
        <div className="pick-help" role="status">
          Pick a reading or workspace pane. Tab to focus, Enter to inspect, Esc to exit.
        </div>
      )}
      <Picker.Provider value={picking ? choose : null}>
        <div className={light ? "canvas light" : "canvas"} style={{ fontSize: font }}>
          {children ? (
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
          <div className="bounds" ref={bounds}>
            <span className="measure" aria-hidden="true">
              0000000000
            </span>
            {screen && (picking ? <PickingBar screen={screen} /> : <Bar screen={screen} player={player} />)}
          </div>
        </div>
      </Picker.Provider>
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
      <section hidden={!inspect} id="inspect" aria-label="Bar inspector">
        {inspect && (
          <button className="close-inspect" onClick={close}>
            Close
          </button>
        )}
        {selected && <Inspection {...{ selected, guide, copy, screen }} />}
        {inspect && <Inspector {...{ player, screen, light, setLight, font, setFont }} />}
      </section>
    </div>
  );
}

function Inspector({
  player,
  screen,
  light,
  setLight,
  font,
  setFont,
}: Pick<Props, "player" | "screen"> & {
  light: boolean;
  setLight: (next: boolean) => void;
  font?: number;
  setFont: (n: number | undefined) => void;
}) {
  const links =
    screen?.display.lines.flatMap((line) => line.flatMap((cell) => (cell.link ? [cell.link] : []))) ?? [];
  const keys = useKeys(links.map((link) => link.url));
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
              rememberFontSize(size);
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
          disabled={!screen}
          onClick={() => {
            if (screen)
              download({
                filename: "candybar.ansi",
                type: "application/octet-stream",
                bytes: new TextEncoder().encode(screen.display.ansi()).buffer,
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
        {links.map((link, i) => (
          <div className="destination" key={keys[i]}>
            <button onClick={() => player.follow(link)}>{link.label || "Space"}</button>
            <span>{link.description}</span>
          </div>
        ))}
      </details>
    </>
  );
}
