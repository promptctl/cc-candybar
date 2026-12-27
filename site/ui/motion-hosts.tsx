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

function fitRows<K extends string>(
  { rows, separator }: LayoutSpec<K>,
  buttons: ReadonlyMap<K, HTMLButtonElement>,
) {
  const entries = rows.map((row) =>
    row.map(({ key, label, columns, color, offsetColumns }) => {
      const bg = buttons.get(key)!.matches(":focus-visible") ? "#ffffff" : color;
      return {
        key,
        spaceBefore: offsetColumns,
        content: new RichText(label, {
          style: `bold ${stageInk} on ${bg}`,
          end: "",
        }).align("center", columns),
      };
    }),
  );
  return FlexStrip.fitRows(entries, {
    colorSystem: ColorDepth.TRUECOLOR,
    separator: separator === "powerline" ? SEPARATOR_STYLES.powerline : undefined,
  });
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
  const commits = signal<RichCommit<K>>({ state: "pending" });
  const layout = rich<K>(root, commits, clock);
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
    const fit = fitRows(current, buttons);
    const maxWidth = Math.max(
      1,
      ...fit.lines.map((line) => line.at(-1)?.end ?? 0),
    );
    const cell = Math.min(10, Math.max(4, Math.floor((width - 24) / maxWidth)));
    const line = Math.round(cell * 2.5);
    const generations = new Map(
      current.rows.flat().map((c) => [c.key, c.generation]),
    );

    const originX = Math.round((width - maxWidth * cell) / 2);
    const originY = Math.round((height - fit.lines.length * line) / 2);
    for (const [key, button] of buttons) {
      const span = fit.spansByKey.get(key)?.[0];
      button.hidden = !span;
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
      selection: current.selection,
      fit,
      fontFamily: getComputedStyle(root).getPropertyValue("--mono").trim(),
      geometry: { cellPx: [cell, line], originPx: [originX, originY] },
      action: (key) => ({
        generation: generations.get(key)!,
        activate() {
          const node = buttons.get(key)!;
          node.click();
          node.focus({ preventScroll: true });
        },
      }),
    });
  }

  const resize = new ResizeObserver(() => {
    if (root.clientWidth !== width || root.clientHeight !== height) publish();
  });
  resize.observe(root);
  layer.addEventListener("focusin", publish);
  layer.addEventListener("focusout", publish);

  return {
    layout,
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
