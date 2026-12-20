// Test entry bundled into the private WebKit fixture. Exercise the same React
// rows and measured painter as the visible panel at controlled effect instants.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FrameRows } from "../../src/window-app/rows";
import {
  preparePalette,
  type CanvasDocument,
} from "../../src/window-app/paint";
import { pictureOf } from "../../src/render/picture";
import { measureBar } from "../../src/window-app/geometry";
import type { PanelPaint } from "../../src/bar-window/page-engine";

export async function mount(panel: Document, initial: PanelPaint) {
  // Named CSS canvases belong to a document. A second painter in the live
  // panel's document would overwrite its images while either bar animates.
  const fixture = panel.createElement("iframe");
  Object.assign(fixture.style, {
    position: "fixed",
    inset: "0",
    width: "100%",
    height: "100%",
    border: "0",
  });
  panel.body.append(fixture);
  const doc = fixture.contentDocument!;
  const style = panel.defaultView!.getComputedStyle(
    panel.querySelector("main")!,
  );
  const sourceSheet = panel.querySelector<HTMLLinkElement>(
    'link[rel="stylesheet"]',
  )!;
  const sheet = doc.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = sourceSheet.href;
  try {
    await new Promise<void>((resolve, reject) => {
      sheet.onload = () => resolve();
      sheet.onerror = () =>
        reject(Error("Glyph fixture could not load the panel stylesheet"));
      doc.head.append(sheet);
    });
    await doc.fonts.load(style.fontSize + " Candybar Powerline", "\uE0B0");
    await doc.fonts.ready;
    return mountRows(doc, initial, style, () => fixture.remove());
  } catch (error) {
    fixture.remove();
    throw error;
  }
}

function mountRows(
  doc: CanvasDocument,
  initial: PanelPaint,
  style: CSSStyleDeclaration,
  remove: () => void,
) {
  const bar = doc.createElement("main");
  Object.assign(bar.style, {
    position: "fixed",
    inset: "0",
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
  });
  doc.body.append(bar);
  const root = createRoot(bar);
  const render = (view: PanelPaint, paintable: boolean) =>
    flushSync(() =>
      root.render(<FrameRows rows={view.rows} paintable={paintable} />),
    );
  // The viewport cuts through the second column. Replacing the wide
  // glyph with two narrow ones must leave the colour boundary halfway
  // across the full advance, even though less of it blocks motion.
  const cell = (text: string, bg: string) => ({
    text,
    bg,
    attrs: [],
    clickable: false,
  });
  const wide = {
    rows: [{ runs: [cell("界", "#000000")] }],
    nextChangeMs: 0,
  };
  render(wide, true);
  const full = bar.querySelector(".paint-glyph")!.getBoundingClientRect();
  bar.style.width = full.width * 0.75 + "px";
  const scale = 2;
  const cut = preparePalette(bar, wide, scale);
  if (
    cut.kind !== "painter" ||
    !cut.paint({
      rows: [{ runs: [cell("a", "#ff0000"), cell("b", "#0000ff")] }],
      nextChangeMs: 0,
    })
  )
    throw Error("Cannot repaint a clipped wide glyph");
  const paper = doc.getCSSCanvasContext!(
    "2d",
    "candybar-paper",
    bar.clientWidth * scale,
    bar.clientHeight * scale,
  )!;
  // The bar anchors its rows at the bottom of the reserved viewport.
  // Sample across the glyph's full advance in canvas coordinates.
  const origin = bar.getBoundingClientRect();
  const middle = Math.round((full.left - origin.left + full.width / 2) * scale);
  const pixels = paper.getImageData(
    middle - 1,
    Math.floor((full.top - origin.top + full.height / 2) * scale),
    2,
    1,
  ).data;
  if (pixels[0] !== 255 || pixels[6] !== 255)
    throw Error("Clipping shifted the paint between the two columns");
  cut.restore();
  bar.style.removeProperty("width");
  render(initial, true);
  const viewport = bar.getBoundingClientRect();
  // [LAW:verifiable-goals] Check the painter's text ranges against the
  // independent element boxes WebKit laid out for each glyph.
  const measured = measureBar(bar, pictureOf(initial.rows));
  if (!measured) throw Error("Cannot measure the fitted panel");
  const glyphs = measured.lines.flat();
  const slots = bar.querySelectorAll(".paint-glyph");
  if (slots.length !== glyphs.length) throw Error("Missing glyph bounds");
  let slot = 0;
  for (const glyph of glyphs) {
    const { box } = glyph;
    const rect = slots[slot++]!.getBoundingClientRect();
    if (
      Math.abs(rect.left - viewport.left - box.x) > 1 ||
      Math.abs(rect.width - box.w) > 1
    )
      throw Error(
        `Motion misses the displayed glyph ${glyph.text} at column ${glyph.from}`,
      );
  }
  // [LAW:behavior-not-structure] A no-wrap bar can extend past the
  // viewport. Its cut edge clips one glyph and excludes all later ones.
  const first = slots[0]!.getBoundingClientRect();
  bar.style.width = first.width / 2 + "px";
  const clipped = measureBar(bar, pictureOf(initial.rows));
  const edge = bar.getBoundingClientRect().width;
  if (
    !clipped ||
    Math.abs(clipped.lines[0]![0]!.box.w - edge) > 1 ||
    clipped.lines[0]!.slice(1).some((glyph) => glyph.box.w > 0)
  )
    throw Error("Motion includes glyphs outside the visible panel");
  bar.style.removeProperty("width");
  const lastRow = bar.lastElementChild?.getBoundingClientRect();
  if (!lastRow || lastRow.height <= 0 || lastRow.bottom > viewport.bottom + 0.5)
    throw Error("Glyph fixture rows extend outside the visible panel");
  const palette = preparePalette(
    bar,
    initial,
    doc.defaultView!.devicePixelRatio,
  );
  if (palette.kind !== "painter")
    throw Error(`Glyph fixture cannot paint: ${palette.why}`);
  const buttons = Array.from(
    bar.querySelectorAll<HTMLElement>("[role=button]"),
  );
  const targets = () =>
    buttons.map((el) => {
      const rect = el.getBoundingClientRect();
      return [el.dataset.action, rect.x, rect.width];
    });
  const before = targets();
  return {
    paint(next: PanelPaint) {
      const observer = new MutationObserver(() => {});
      observer.observe(bar, { childList: true, subtree: true });
      try {
        const painted = palette.paint(next);
        const added = observer
          .takeRecords()
          .reduce((sum, record) => sum + record.addedNodes.length, 0);
        return {
          painted,
          added,
          retained: buttons.length > 0 && buttons.every((el) => el.isConnected),
          before,
          after: targets(),
          text: bar.textContent,
        };
      } finally {
        observer.disconnect();
      }
    },
    // Why the canvas would not paint a bar not laid out yet, and one whose
    // drawn rows are not the view's.
    outcomes(next: PanelPaint) {
      const scale = doc.defaultView!.devicePixelRatio;
      const unlaid = preparePalette(doc.createElement("main"), next, scale);
      const extra = { ...next, rows: [...next.rows, ...next.rows] };
      return [unlaid, preparePalette(bar, extra, scale)];
    },
    reference(next: PanelPaint) {
      palette.restore();
      render(next, false);
    },
    close() {
      root.unmount();
      remove();
    },
  };
}

// [LAW:one-source-of-truth] Compare a frozen paint to the production styled
// rows at that same instant, in the same document and measured font.
export function reference(source: HTMLElement, rows: PanelPaint["rows"]) {
  const copy = source.cloneNode(false) as HTMLElement;
  copy.className = "";
  Object.assign(copy.style, { position: "absolute", inset: "0", zIndex: "10" });
  source.ownerDocument.body.append(copy);
  const root = createRoot(copy);
  flushSync(() => root.render(<FrameRows rows={rows} />));
  const geometry = (bar: HTMLElement) =>
    [...bar.children].map((row) => ({
      height: row.getBoundingClientRect().height,
      runs: [...row.children].map((run) => ({
        text: run.textContent,
        x: run.getBoundingClientRect().x,
        width: run.getBoundingClientRect().width,
      })),
    }));
  return {
    observed: { painted: geometry(source), reference: geometry(copy) },
    close() {
      root.unmount();
      copy.remove();
    },
  };
}
