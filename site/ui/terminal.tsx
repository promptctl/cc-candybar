import { useLayoutEffect, useRef } from "react";
import type { Cell, Guide } from "../guide-api";
import { Icon } from "./icons";
import type { Player, Screen } from "./player";

function Run({ run }: { run: Cell["runs"][number] }) {
  const { fg, bg, attrs, text, underline, underlineColor } = run;
  const reverse = attrs.includes("reverse");
  return (
    <span
      className={attrs.join(" ")}
      style={{
        color: reverse ? (bg ?? "#191822") : fg,
        backgroundColor: reverse ? (fg ?? "#fff") : bg,
        textDecorationLine: [
          underline && "underline",
          attrs.includes("strike") && "line-through",
          attrs.includes("overline") && "overline",
        ]
          .filter(Boolean)
          .join(" "),
        textDecorationColor: underlineColor,
        textDecorationStyle: underline === "single" ? "solid" : underline === "curly" ? "wavy" : underline,
      }}
    >
      {text}
    </span>
  );
}

function Bar({ screen, player }: { screen: Screen; player: Player }) {
  return (
    <div className="bar" aria-label="Interactive statusline" role="group">
      {screen.display.lines.map((line, y) => (
        <div className="line" key={y}>
          {line.map(({ link, runs }, x) => {
            const content = runs.map((run, i) => <Run key={i} run={run} />);
            return link ? (
              <button
                key={x}
                type="button"
                title={link.description}
                aria-label={
                  runs
                    .map((r) => r.text)
                    .join("")
                    .trim() || link.description
                }
                onClick={() =>
                  player.follow(
                    link.url,
                    runs
                      .map((r) => r.text)
                      .join("")
                      .trim(),
                  )
                }
              >
                {content}
              </button>
            ) : (
              <span key={x}>{content}</span>
            );
          })}
        </div>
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
          <option value={0}>Fit{screen ? ` · ${screen.width} col` : ""}</option>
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
