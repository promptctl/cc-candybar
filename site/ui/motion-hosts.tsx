import {
  ColorDepth,
  FlexStrip,
  RichText,
  SEPARATOR_STYLES,
} from "@promptctl/rich-js";
import {
  elements,
  motion,
  rich,
  signal,
  type Clock,
  type Device,
  type RichCommit,
  type Setup,
  type World,
} from "@promptctl/motion";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

export type HostKind = "strip" | "panel";

export interface ControlCell<K extends string> {
  readonly key: K;
  readonly label: string;
  readonly color: string;
  readonly columns: number;
  readonly generation: number;
  readonly pressed?: boolean;
  readonly offsetColumns?: number;
}

export interface LayoutSpec<K extends string> {
  readonly selection: string;
  readonly separator: "plain" | "powerline";
  readonly rows: ReadonlyArray<ReadonlyArray<ControlCell<K>>>;
}

const stageInk = "#151522";
const panelColumnPx = 10;

type PadKey = `__pad_${number}`;

// [LAW:one-source-of-truth] One row-width calculation governs both RichJS
// wrapping and the centred stage coordinates of its accessible overlay buttons.
function rowColumns<K extends string>(
  row: ReadonlyArray<ControlCell<K>>,
  separator: LayoutSpec<K>["separator"],
) {
  let items = 0;
  let sum = 0;
  for (const cell of row) {
    if (cell.offsetColumns && cell.offsetColumns > 0) {
      sum += cell.offsetColumns;
      items++;
    }
    sum += cell.columns;
    items++;
  }
  return sum + (separator === "powerline" ? Math.max(0, items - 1) : 0);
}

function mountPanel<K extends string>(
  root: HTMLElement,
  layer: HTMLElement,
  keys: ReadonlyArray<K>,
  activate: (key: K) => void,
  clock?: Clock,
) {
  const layout = elements<K>(root, clock);
  const app = createRoot(layer);
  // [LAW:no-ambient-temporal-coupling] Keep one callback ref and generation
  // signal per placement key for the whole mount so re-renders never unbind a
  // held control.
  const bindings = new Map(
    keys.map((key) => {
      const generation = signal(0);
      return [
        key,
        {
          generation,
          bind(node: HTMLButtonElement | null) {
            return node ? layout.bind(key, node, generation) : undefined;
          },
        },
      ] as const;
    }),
  );

  return {
    layout,
    show(spec: LayoutSpec<K>) {
      flushSync(() =>
        app.render(
          <div className="panel-grid">
            {spec.rows.map((row, index) =>
              row.length === 0 ? (
                <div key={index} className="panel-gap" aria-hidden="true" />
              ) : (
                <div key={index} className="panel-row">
                  {row.map((cell) => {
                    const entry = bindings.get(cell.key)!;
                    return (
                      <button
                        key={cell.key}
                        ref={entry.bind}
                        type="button"
                        data-command={cell.key}
                        aria-pressed={cell.pressed}
                        style={{
                          backgroundColor: cell.color,
                          width: `${cell.columns * panelColumnPx}px`,
                          marginLeft: cell.offsetColumns
                            ? `${cell.offsetColumns * panelColumnPx}px`
                            : undefined,
                        }}
                        onClick={() => activate(cell.key)}
                      >
                        {cell.label}
                      </button>
                    );
                  })}
                </div>
              ),
            )}
          </div>,
        ),
      );
      for (const row of spec.rows)
        for (const cell of row)
          bindings.get(cell.key)!.generation.set(cell.generation);
      layout.commit(spec.selection);
    },
    dispose() {
      app.unmount();
    },
  };
}

function mountStrip<K extends string>(
  root: HTMLElement,
  layer: HTMLElement,
  keys: ReadonlyArray<K>,
  activate: (key: K) => void,
  clock?: Clock,
) {
  type StripKey = K | PadKey;
  const commits = signal<RichCommit<StripKey>>({ state: "pending" });
  const layout = rich<StripKey>(root, commits, clock);
  const buttons = new Map<K, HTMLButtonElement>();
  for (const key of keys) {
    const node = layer.appendChild(document.createElement("button"));
    node.type = "button";
    node.dataset.command = key;
    node.onclick = () => activate(key);
    buttons.set(key, node);
  }

  let current: LayoutSpec<K> | undefined;
  let revision = 0;
  let width = 0;
  let height = 0;

  function publish() {
    if (!current) return;
    width = root.clientWidth;
    height = root.clientHeight;
    if (width <= 0 || height <= 0) return;
    const { rows, separator, selection } = current;
    const maxWidth = Math.max(
      1,
      ...rows.map((row) => rowColumns(row, separator)),
    );
    const cell = Math.min(10, Math.max(4, Math.floor((width - 24) / maxWidth)));
    const line = Math.round(cell * 2.5);
    const pads = new Set<PadKey>();
    const items: Array<{ key: StripKey; content: RichText }> = [];
    const generations = new Map<K, number>();
    const activeKeys = new Set<K>();

    const addPad = (columns: number) => {
      const key: PadKey = `__pad_${pads.size}`;
      pads.add(key);
      items.push({
        key,
        content: new RichText(" ".repeat(columns), {
          style: `${stageInk} on ${stageInk}`,
          end: "",
        }),
      });
    };

    rows.forEach((row, r) => {
      let used = 0;
      let count = 0;
      const step = (cols: number) => {
        used += cols + (separator === "powerline" && count > 0 ? 1 : 0);
        count++;
      };
      for (const control of row) {
        if (control.offsetColumns && control.offsetColumns > 0) {
          addPad(control.offsetColumns);
          step(control.offsetColumns);
        }
        const button = buttons.get(control.key)!;
        const focused = button.matches(":focus-visible");
        const bg = focused ? "#ffffff" : control.color;
        items.push({
          key: control.key,
          content: new RichText(control.label, {
            style: `bold ${stageInk} on ${bg}`,
            end: "",
          }).align("center", control.columns),
        });
        generations.set(control.key, control.generation);
        activeKeys.add(control.key);
        step(control.columns);
      }
      const remaining =
        maxWidth - used - (separator === "powerline" && count > 0 ? 1 : 0);
      if (r < rows.length - 1 && remaining > 0) addPad(remaining);
    });

    const fitted = FlexStrip.fit(items, {
      maxWidth,
      colorSystem: ColorDepth.TRUECOLOR,
      ...(separator === "powerline"
        ? { separator: SEPARATOR_STYLES.powerline }
        : {}),
    });

    // [LAW:one-source-of-truth] Place background spacers ahead of interactive
    // controls in spansByKey so moving controls render above stage padding.
    const spansByKey = new Map<
      StripKey,
      NonNullable<ReturnType<typeof fitted.spansByKey.get>>
    >();
    for (const pad of pads) {
      const span = fitted.spansByKey.get(pad);
      if (span) spansByKey.set(pad, span);
    }
    for (const [key, span] of fitted.spansByKey)
      if (!pads.has(key as PadKey)) spansByKey.set(key, span);

    const originX = Math.round((width - maxWidth * cell) / 2);
    const originY = Math.round((height - fitted.lines.length * line) / 2);
    for (const [key, button] of buttons) {
      const span = spansByKey.get(key)?.[0];
      button.hidden = !span || !activeKeys.has(key);
      if (!span) continue;
      const style = button.style;
      style.left = `${originX + span.start * cell}px`;
      style.top = `${originY + span.row * line}px`;
      style.width = `${(span.end - span.start) * cell}px`;
      style.height = `${line}px`;
    }

    commits.set({
      state: "ready",
      revision: ++revision,
      selection,
      fit: { ...fitted, spansByKey },
      geometry: { cellPx: [cell, line], originPx: [originX, originY] },
      action: (key) =>
        pads.has(key as PadKey)
          ? null
          : {
              generation: generations.get(key as K) ?? 0,
              activate() {
                const node = buttons.get(key as K)!;
                node.click();
                node.focus({ preventScroll: true });
              },
            },
    });
  }

  const resize = new ResizeObserver(() => {
    if (root.clientWidth !== width || root.clientHeight !== height) publish();
  });
  resize.observe(root);
  layer.addEventListener("focusin", publish);
  layer.addEventListener("focusout", publish);

  return {
    layout: layout as unknown as ReturnType<typeof elements<K>>,
    show(spec: LayoutSpec<K>) {
      current = spec;
      for (const row of spec.rows) {
        for (const cell of row) {
          const node = buttons.get(cell.key)!;
          node.textContent = cell.label;
          node.style.backgroundColor = cell.color;
          if (cell.pressed === undefined) node.removeAttribute("aria-pressed");
          else node.setAttribute("aria-pressed", String(cell.pressed));
        }
      }
      publish();
    },
    dispose() {
      resize.disconnect();
      layer.removeEventListener("focusin", publish);
      layer.removeEventListener("focusout", publish);
      for (const button of buttons.values()) button.onclick = null;
    },
  };
}

// [LAW:one-type-per-behavior] Both RichJS and React benches mount through the
// same LayoutSpec contract while preserving independent world histories.
export function mountBenchHost<K extends string>(
  kind: HostKind,
  root: HTMLElement,
  device: Device,
  keys: ReadonlyArray<K>,
  setup: (world: Setup<K>) => void,
  activate: (key: K) => void,
  clock?: Clock,
): {
  readonly world: World<K>;
  show(spec: LayoutSpec<K>): void;
  dispose(): void;
} {
  const layer = root.appendChild(document.createElement("div"));
  layer.className = "host-layer";
  const host =
    kind === "strip"
      ? mountStrip(root, layer, keys, activate, clock)
      : mountPanel(root, layer, keys, activate, clock);
  const world = motion(host.layout, device, setup);
  return {
    world,
    show: (spec) => host.show(spec),
    dispose() {
      world.dispose();
      host.dispose();
      layer.remove();
    },
  };
}
