// [LAW:one-source-of-truth] The tmux facts a window follower lays out from.
// The follower reads them, and the host's observer of the server reads the
// same formats on each event, waking followers only when what they show
// differs. A field a follower lays out from that is missing here would move
// without waking it. Each fact is one field, its format beside its reading.
interface Field<T> {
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

export const PANE_FIELDS = {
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
  // A tiled pane prints no border style. A floating one's border takes a cell
  // past it unless its style is `none`. [LAW:no-silent-failure] exception:
  // tmux adds styles on its own schedule, and every style draws a cell.
  floating: {
    format: "#{?pane_floating_flag,#{pane-border-lines},}",
    read: (word: string): "tiled" | "borderless" | "bordered" =>
      word === "" ? "tiled" : word === "none" ? "borderless" : "bordered",
  },
} as const;

export const CLIENT_FIELDS = {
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

// [LAW:parse-dont-validate] Each row read whole, or refused if not as wide.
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
      // [LAW:types-are-the-program] exception: Object.fromEntries cannot carry
      // the mapped record; each value is its own field's reading.
      return Object.fromEntries(
        entries.map(([name, field], i) => [name, field.read(words[i]!)]),
      ) as RowOf<F>;
    });
}

export const PANE_LAYOUT = formatOf(PANE_FIELDS);
export const CLIENT_LAYOUT = formatOf(CLIENT_FIELDS);
