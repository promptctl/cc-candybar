// [LAW:one-source-of-truth] The tmux facts a window follower lays out from.
// The follower reads them, and the host's observer of the server reads the
// same formats on each event, waking followers only when what they show
// differs. A field a follower lays out from that is missing here would move
// without waking it. Each fact is one field: the format tmux prints it by and
// the one reading of what it prints, so the two cannot drift.

// One fact as tmux prints it, and the reading of the word it prints.
export interface Field<T> {
  readonly format: string;
  readonly read: (word: string) => T;
}
type Fields = Readonly<Record<string, Field<unknown>>>;
export type RowOf<F extends Fields> = {
  readonly [K in keyof F]: F[K] extends Field<infer T> ? T : never;
};

const malformed = (format: string, word: string): Error =>
  new Error(`tmux printed ${JSON.stringify(word)} for ${format}`);

export const text = (format: string): Field<string> => ({
  format,
  read: (word) => word,
});
export const count = (format: string): Field<number> => ({
  format,
  read: (word) => {
    if (!/^\d+$/.test(word)) throw malformed(format, word);
    return Number(word);
  },
});
export const flag = (format: string): Field<boolean> => ({
  format,
  read: (word) => {
    if (word !== "0" && word !== "1") throw malformed(format, word);
    return word === "1";
  },
});
// A fact tmux prints as one of a known set of words.
const oneOf = <W extends string>(
  format: string,
  words: readonly W[],
): Field<W> => ({
  format,
  read: (word) => {
    const known = words.find((w) => w === word);
    if (known === undefined) throw malformed(format, word);
    return known;
  },
});

const PANE_FIELDS = {
  id: text("#{pane_id}"),
  session: text("#{session_id}"),
  window: text("#{window_id}"),
  left: count("#{pane_left}"),
  top: count("#{pane_top}"),
  width: count("#{pane_width}"),
  height: count("#{pane_height}"),
  zoomed: flag("#{window_zoomed_flag}"),
  active: flag("#{pane_active}"),
  // A pane kept after its process exited has no pid.
  alive: flag("#{?pane_pid,1,0}"),
  // A tmux without floating panes has no flag, and every pane is tiled.
  floating: flag("#{?pane_floating_flag,1,0}"),
  // A floating pane's border reaches one cell past it, unless it has none.
  borderLines: oneOf("#{pane-border-lines}", [
    "single",
    "double",
    "heavy",
    "simple",
    "number",
    "spaces",
    "none",
  ]),
} as const;

const CLIENT_FIELDS = {
  tty: text("#{client_tty}"),
  pid: count("#{client_pid}"),
  session: text("#{session_id}"),
  window: text("#{window_id}"),
  control: flag("#{client_control_mode}"),
  // A client that has not panned has no offset, so it is panned by none.
  offsetX: count("#{?window_offset_x,#{window_offset_x},0}"),
  offsetY: count("#{?window_offset_y,#{window_offset_y},0}"),
  statusPosition: oneOf("#{status-position}", ["top", "bottom"]),
  // The rows tmux's status line takes, as its `status` option spells them.
  statusRows: {
    format: "#{status}",
    read: (word: string): number =>
      word === "on" ? 1 : word === "off" ? 0 : count("#{status}").read(word),
  },
} as const;

export const formatOf = (fields: Fields): string =>
  Object.values(fields)
    .map((field) => field.format)
    .join("|");

// [LAW:parse-dont-validate] Every row tmux printed for `fields`, each read
// whole: a row with another number of fields than were asked is refused.
export function readRows<F extends Fields>(
  fields: F,
  output: string,
): Array<RowOf<F>> {
  const entries = Object.entries(fields);
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const words = line.split("|");
      if (words.length !== entries.length)
        throw new Error(
          `tmux printed ${words.length} fields where ${entries.length} were asked: ${line}`,
        );
      // [LAW:types-are-the-program] exception: TypeScript cannot carry a
      // mapped record through Object.fromEntries; each value is its field's
      // own reading.
      return Object.fromEntries(
        entries.map(([name, field], i) => [name, field.read(words[i]!)]),
      ) as RowOf<F>;
    });
}

export { PANE_FIELDS, CLIENT_FIELDS };
export const PANE_LAYOUT = formatOf(PANE_FIELDS);
export const CLIENT_LAYOUT = formatOf(CLIENT_FIELDS);
