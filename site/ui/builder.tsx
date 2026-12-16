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
  const move = (i: number, offset: -1 | 1) =>
    preview({ move: names[i]!, anchor: names[i + offset]!, relation: offset === 1 ? "after" : "before" });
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
              onClick={() => preview({ remove: name })}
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
          <button
            key={s.name}
            disabled={names.includes(s.name)}
            onClick={() => preview({ add: s.name, after: names.at(-1)! })}
          >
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
