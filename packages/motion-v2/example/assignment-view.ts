import type { Outcome } from "@promptctl/candymotion";
import { assignment } from "./glasswing-assignment.js";
import { mark, showControls } from "./glasswing-view.js";

type Reading = ReturnType<ReturnType<typeof assignment>["read"]>;

function occupants(reading: Reading) {
  return new Map(reading.pairs.map(({ seat, piece }) => [seat, piece]));
}

// The map is laid out by seat key. Storage rows may move independently.
function seatMap(doc: Document, initial: Reading) {
  const svg = doc.querySelector<SVGSVGElement>("#seats")!;
  const saved = occupants(initial);
  const cells = Array.from({ length: initial.seatCount }, (_, seat) => {
    const watched = seat === 27 || seat === 31;
    const center = {
      cx: 10 + (seat % 25) * 20,
      cy: 10 + Math.floor(seat / 25) * 20,
    };
    const group = mark(doc, "g", watched ? "watched" : "", {});
    const label = mark(doc, "title", "", {});
    group.append(label, mark(doc, "circle", "seat", { ...center, r: 6.5 }));
    if (watched) group.append(mark(doc, "circle", "ring", { ...center, r: 9 }));
    return { group, label, watched };
  });
  svg.replaceChildren(...cells.map(({ group }) => group));

  return (current: ReadonlyMap<number, number>) => {
    cells.forEach(({ group, label, watched }, seat) => {
      const piece = current.get(seat);
      const title =
        piece === undefined
          ? `Seat ${seat} vacant`
          : `Seat ${seat} holds piece ${piece}`;
      if (label.textContent === title) return;
      const kind =
        piece === undefined
          ? "vacant"
          : saved.get(seat) === piece
            ? "saved"
            : "filled";
      group.setAttribute("class", watched ? kind + " watched" : kind);
      label.textContent = title;
    });
  };
}

function mount(doc: Document) {
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const status = doc.querySelector<HTMLElement>("#status")!;
  const preference = doc.querySelector<HTMLSelectElement>("#preference")!;
  const button = (id: string) =>
    doc.querySelector<HTMLButtonElement>("#" + id)!;
  const fill = button("fill");
  const repack = button("repack");
  const swap = button("swap");
  const conflict = button("conflict");
  const restore = button("restore");
  const restart = button("restart");
  const output = (id: string, value: string | number) => {
    doc.querySelector<HTMLOutputElement>("#" + id)!.value = String(value);
  };

  let trial = assignment();
  const initial = trial.read();
  const draw = seatMap(doc, initial);

  function paint(reading: Reading, message: string) {
    const current = occupants(reading);
    draw(current);
    output("assigned", reading.assigned);
    output("seat-count", reading.seatCount);
    output("piece-count", reading.pieceCount);
    output("vacancies", reading.seatCount - reading.assigned);
    output("surplus-count", reading.surplus.length);
    output("moves", reading.rowMoves);
    output("revision", reading.revision);
    output("seat-27", current.get(27) ?? "Vacant");
    output("seat-31", current.get(31) ?? "Vacant");
    doc.querySelector<HTMLElement>("#surplus")!.textContent =
      reading.surplus.join(", ");
    const full = reading.assigned === reading.seatCount;
    preference.disabled = fill.disabled = full;
    swap.disabled = conflict.disabled = restore.disabled = !full;
    status.textContent = message;
  }
  function report(edit: Outcome<unknown>, message: string) {
    paint(
      trial.read(),
      edit.accepted
        ? message
        : `Refused (${edit.cause}). The accepted assignments remain.`,
    );
  }

  const start = "Choose how to fill the vacant seats.";
  fill.onclick = () => {
    const order = preference.value;
    if (order !== "lowest" && order !== "highest") return;
    report(trial.fill(order), "Vacancies filled. Compare seats 27 and 31.");
  };
  repack.onclick = () => {
    trial.repack();
    paint(
      trial.read(),
      "Rows moved. The same seats still hold the same pieces.",
    );
  };
  swap.onclick = () => report(trial.swap(), "Seats 27 and 31 traded pieces.");
  conflict.onclick = () => report(trial.tryConflict(), "Booking accepted.");
  restore.onclick = () =>
    report(trial.restore(), "Restored in reverse order with fresh references.");
  restart.onclick = () => {
    const previous = trial;
    trial = assignment();
    previous.dispose();
    paint(trial.read(), start);
  };
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) trial.dispose();
  });
  showControls(loading, [repack, restart], () => paint(initial, start));
}

if (typeof document !== "undefined") mount(document);
