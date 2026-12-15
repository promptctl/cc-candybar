import { useState } from "react";
import type { Guide, Row, RowChange } from "../guide-api";

export function Builder({
  guide,
  selection,
  preview,
  editing,
}: {
  guide: Guide;
  selection: Row | null;
  preview: (selection: RowChange) => void;
  editing: boolean;
}) {
  const [filter, search] = useState("");
  if (!selection)
    return (
      <p className="hint">
        Custom layout active. Edit the JSON5 directly or reset the recipe to use the single-row builder.
      </p>
    );
  const { palette, names } = selection;
  const matches = guide.segments.filter((segment) =>
    (segment.name + " " + segment.description).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const change = (names: string[]) => preview({ names });
  const move = (index: number, offset: number) => {
    const next = [...names];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    change(next);
  };
  return (
    <fieldset disabled={editing} className="builder">
      <legend>Design a row</legend>
      <div className="options">
        <label>
          Theme{" "}
          <select value={palette} onChange={(e) => preview({ palette: e.target.value })}>
            {guide.themes.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <span>Add, move or remove segments. Open Edit config to see the JSON5 change.</span>
      </div>
      <div className="chosen">
        {names.map((name, i) => (
          <div key={name}>
            <button onClick={() => move(i, -1)} disabled={!i} aria-label={`Move ${name} left`}>
              ‹
            </button>
            <code>{name}</code>
            <button
              onClick={() => move(i, 1)}
              disabled={i === names.length - 1}
              aria-label={`Move ${name} right`}
            >
              ›
            </button>
            <button
              onClick={() => change(names.filter((n) => n !== name))}
              disabled={names.length === 1}
              aria-label={`Remove ${name}`}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <input
        type="search"
        placeholder="Find a segment by name or purpose…"
        aria-label="Find a segment"
        value={filter}
        onChange={(e) => search(e.target.value)}
      />
      <div className="catalog">
        {matches.map((s) => (
          <button key={s.name} disabled={names.includes(s.name)} onClick={() => change([...names, s.name])}>
            <code>
              {names.includes(s.name) ? "✓" : "+"} {s.name}
            </code>
            <span>{s.description}</span>
          </button>
        ))}
        {matches.length === 0 && <p>No matching segments. Try “cost” or “git”.</p>}
      </div>
    </fieldset>
  );
}
