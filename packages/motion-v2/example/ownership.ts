import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
  type MaterialEdit,
  type Receiver,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol();
const move: Evolution<number, number, number> = {
  initial: 0,
  evolve(n, value) {
    return { next: n + 1, output: value, needs: [] };
  },
};
for (const attempt of [
  "no debit",
  "no credit",
  "duplicate",
  "no exit",
  "stale",
  "receiver",
  "reader",
]) {
  const w = createTimedWorld(scope, step);
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const piece = scalar(3),
    bin = scalar(1),
    out = scalar(0),
    state = scalar(1);
  const load: Receiver<number, number> = { receive: (batch) => batch[0] };
  const [receiver] = result(
    w.edit((d) => {
      d.derive(
        out,
        (n: number) => n,
        [0],
        [current(bin)],
        (v) => v,
      );
      if (attempt === "reader") {
        d.derive(
          bin,
          (n: number) => 2 * n,
          [0],
          [accepted(state)],
          (v) => v,
        );
        return [] as const;
      }
      const port = d.receive([bin], load, {
        initial: 1,
        evolve(prior, n) {
          const next = prior + (n ?? 0);
          return { next, output: [next], needs: [] };
        },
      });
      d.submit(port, "push", 1);
      return [port] as const;
    }),
  );
  result(w.time.advance(1));
  const empty = scalar(0);
  let old: MaterialEdit<typeof scope> | undefined;
  const installed = result(
    w.edit((d) => {
      const first = d.transform(
        move,
        [0],
        [accepted(piece)],
        (n) => n,
        (n, edit, self) => {
          if (attempt === "stale") {
            old = edit;
            return undefined;
          }
          if (attempt === "no exit") return edit.exit(piece, "loss", n);
          if (attempt !== "no debit") edit.withdraw(piece);
          const protectedOutput =
            attempt === "reader" || attempt === "receiver";
          const to = protectedOutput ? bin : empty;
          if (attempt !== "no credit") edit.set(to, protectedOutput ? 5 : n);
          edit.move(piece, to, "catch", n);
          if (attempt === "duplicate") edit.move(piece, to, "again", n);
          return edit.withdraw(self);
        },
      );
      if (attempt === "stale") {
        const second = d.transform(
          move,
          [0],
          [accepted(piece)],
          (v) => v,
          (n, edit) => {
            edit.withdraw(piece);
            return old?.exit(piece, "pretend", n);
          },
        );
        return [first, second] as const;
      }
      return [first] as const;
    }),
  );
  const before = w.revision;
  const denied = w.time.advance(1);
  if (
    denied.accepted ||
    denied.transfers.length ||
    denied.completed ||
    w.revision !== before ||
    result(w.read(piece)) !== 3 ||
    result(w.read(bin)) !== 2 ||
    result(w.read(out)) !== 2 ||
    result(w.read(empty)) !== 0
  )
    throw Error("bad " + attempt);
  result(
    w.edit((d) => {
      for (const ref of installed) d.withdraw(ref);
      if (receiver) d.submit(receiver, "retry", 1);
    }),
  );
  result(w.time.advance(1));
  if (receiver && (result(w.read(bin)) !== 3 || result(w.read(out)) !== 3))
    throw Error("damaged owner");
}
