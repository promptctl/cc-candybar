import { useLayoutEffect, useRef } from "react";
import type { Cell, Guide } from "../guide-api";
import { styleOf, useKeys } from "../../src/window-app/rows";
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
  player: Player;
  guide: Guide;
  screen: Screen | null;
  columns: number;
  setColumns: (width: number) => void;
}
export function Terminal({ player, guide, screen, columns, setColumns }: Props) {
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
  }, [player, columns]);
  return (
    <div className="terminal">
      <div className="titlebar">
        <div className="lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <span>
          tidepool <b>/</b> Claude Code
        </span>
        <a href="./live.html" target="_blank" rel="noopener" title="Open the full terminal in a new tab">
          Full terminal <Icon name="out" />
        </a>
      </div>
      <div className="canvas">
        <div className="conversation">
          <div>
            <b>❯</b> {time?.prompt || "Waiting for a task…"}
          </div>
          <div>
            <b>✻</b> {time?.caption ?? "Preparing the sample project…"}
          </div>
        </div>
        <div className="bounds" ref={bounds}>
          <span className="measure" aria-hidden="true">
            0000000000
          </span>
          {screen && <Bar screen={screen} player={player} />}
        </div>
      </div>
      <div className="controls">
        <button
          className="play"
          type="button"
          aria-label={time?.playing ? "Pause replay" : "Play replay"}
          onClick={() => (time?.playing ? scenario.pause() : scenario.play())}
        >
          <Icon name={time?.playing ? "pause" : "play"} />
        </button>
        <button type="button" aria-label="Restart replay" title="Restart replay" onClick={scenario.replay}>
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
    </div>
  );
}
