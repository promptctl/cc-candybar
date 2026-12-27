import type { Bounds } from "./geometry.js";
import type { Press } from "./values.js";

interface Segment<K, T> {
  readonly key: K;
  readonly parts: T[];
  state: "waiting" | "blocked" | "broken";
}

interface Row<K, T> {
  readonly segments: Array<Segment<K, T>>;
  cursor: number;
}

// [LAW:no-ambient-temporal-coupling] Only accepted partitions can move a
// row cursor. A single short segment can pass the press on its first split.
export class Departure<K, T> {
  private constructor(
    readonly press: Press,
    private readonly rows: Array<Row<K, T>>,
    readonly id: symbol,
    private remaining: number | "lastBreak",
  ) {}

  get lastBreak() {
    return this.remaining === "lastBreak";
  }

  static layout<K, T extends { sheet: Bounds }>(
    id: symbol,
    press: Press,
    groups: Map<K, T[]>,
  ) {
    const lines = new Map<number, Array<Segment<K, T>>>();
    for (const [key, parts] of groups) {
      const y = parts[0]!.sheet.originPx[1];
      let row = lines.get(y);
      if (!row) lines.set(y, (row = []));
      row.push({ key, parts, state: "waiting" });
    }
    return new Departure(
      press,
      Array.from(lines.values(), (segments) => ({
        cursor: 0,
        segments: segments.sort(
          (a, b) =>
            a.parts[0]!.sheet.originPx[0] - b.parts[0]!.sheet.originPx[0],
        ),
      })),
      id,
      groups.size,
    );
  }

  *supports(): Generator<readonly [K, T]> {
    for (const row of this.rows)
      for (const { key, parts } of row.segments)
        for (const part of parts) yield [key, part];
  }

  // A load can leave the world intact. Losing the opportunity to press it
  // is different from observing its fracture.
  release(leaves: (key: K, part: T) => boolean) {
    let changed = false;
    for (const { segments } of this.rows)
      for (const segment of segments) {
        const { parts, key } = segment;
        for (let i = parts.length - 1; i >= 0; i--) {
          if (!leaves(key, parts[i]!)) continue;
          parts.splice(i, 1);
          segment.state = "blocked";
          changed = true;
        }
      }
    return changed;
  }

  advance(load: (key: K, part: T) => boolean, passed: (part: T) => boolean) {
    if (typeof this.remaining !== "number") return false;
    for (const row of this.rows) {
      while (row.cursor < row.segments.length) {
        const segment = row.segments[row.cursor]!;
        if (segment.state === "waiting") {
          let broken = true;
          for (const part of segment.parts)
            if (!load(segment.key, part)) broken = false;
          segment.state = broken ? "broken" : "blocked";
          if (broken) this.remaining--;
        }
        if (segment.state !== "broken" || !passed(segment.parts.at(-1)!)) break;
        row.cursor++;
      }
    }
    if (this.remaining) return false;
    this.remaining = "lastBreak";
    return true;
  }

  map<U>(copy: (key: K, part: T) => U) {
    return new Departure(
      this.press,
      this.rows.map(({ cursor, segments }) => ({
        cursor,
        segments: segments.map((s) => ({
          ...s,
          parts: s.parts.map((p) => copy(s.key, p)),
        })),
      })),
      this.id,
      this.remaining,
    );
  }
}
