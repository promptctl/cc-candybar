import { useMemo } from "react";
import type { Choreography } from "../../src/render/choreography";
import type { Particle } from "../../src/render/metal";
import { airborne } from "./motion-player";

export const ms = (n: number) => Math.round(n).toLocaleString("en-US") + " ms";

export function Cues({
  plan,
  duration,
  time,
  seek,
}: {
  plan: Choreography;
  duration: number;
  time: number;
  seek: (at: number) => void;
}) {
  const ordered = useMemo(() => plan.cues.toSorted((a, b) => a.start - b.start || a.impact - b.impact), [plan]);
  let previous = 0;
  return (
    <div className="cues">
      {ordered.map((cue, i) => {
        const gap = cue.start - previous;
        previous = Math.max(previous, cue.end);
        const label =
          cue.section.glyphs
            .map((g) => g.text)
            .join("")
            .trim() || "Separator";
        return (
          <button
            type="button"
            className="cue"
            data-kind={cue.kind}
            key={i}
            title={label + " · " + ms(cue.start) + " – " + ms(cue.end) + " · Jump to " + ms(cue.impact)}
            onClick={() => seek(cue.impact)}
          >
            <span>
              <b>{cue.kind === "exit" ? "↗" : "↘"}</b> {label}
            </span>
            <i>
              <em
                style={{
                  left: (100 * cue.start) / duration + "%",
                  width: (100 * (cue.end - cue.start)) / duration + "%",
                }}
              />
              <s style={{ left: (100 * cue.impact) / duration + "%" }} />
              <u style={{ left: (100 * time) / duration + "%" }} />
            </i>
            <span>
              {gap > 0 ? "+" + ms(gap) + " gap · " : ""}
              {ms(cue.impact)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Flight({
  particles,
  time,
  impulse,
  seek,
  kick,
}: {
  particles: readonly Particle[];
  time: number;
  impulse: number | undefined;
  seek: (time: number) => void;
  kick: (time?: number) => void;
}) {
  const contacts = particles.reduce((sum, p) => sum + (p.contact?.count ?? 0), 0);
  const heat = particles.reduce((sum, p) => sum + p.heat, 0) / (particles.length || 1);
  const first = particles.reduce((min, p) => Math.min(min, p.contact?.first ?? Infinity), Infinity);
  const moving = airborne(particles);

  return (
    <>
      <span>
        Particles <strong>{particles.length}</strong>
      </span>
      <span>
        Contacts <strong>{contacts}</strong>
      </span>
      <span>
        Mean heat <strong>{(100 * heat).toFixed(1)}%</strong>
      </span>
      {first !== Infinity && <button onClick={() => seek(first)}>Contact at {ms(first)}</button>}
      <button
        disabled={!moving && impulse === undefined}
        onClick={() => kick(impulse === undefined ? time : undefined)}
      >
        {impulse === undefined ? "Kick swarm" : "Clear kick · " + ms(impulse)}
      </button>
    </>
  );
}
