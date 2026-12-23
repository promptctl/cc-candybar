import type { ParentRead } from "./process-fingerprint.js";

// [LAW:types-are-the-program] Where a walk up a process's parents ends: at
// the first process the walk looks for; at the machine's first process or a
// pid seen twice, never meeting one; at a process that has ended; or at a
// parent that cannot be read, which says nothing of where the parents lead.
export type Ancestry =
  | { readonly kind: "found"; readonly pid: number }
  | {
      readonly kind: "elsewhere" | "gone" | "unread";
      readonly why: string;
    };

// [LAW:single-enforcer] The one walk up a process's parents: the process
// itself first, then each parent in turn.
// [LAW:dataflow-not-control-flow] exception: which parent is read next
// depends on the last read.
export async function firstAncestor(
  pid: number,
  sought: (pid: number) => boolean,
  parentOf: (pid: number) => Promise<ParentRead>,
): Promise<Ancestry> {
  const seen = new Set<number>();
  let at = pid;
  while (!sought(at)) {
    if (at <= 1 || seen.has(at))
      return {
        kind: "elsewhere",
        why: `process ${pid}'s parents end at process ${at}`,
      };
    seen.add(at);
    const read = await parentOf(at);
    if (read.kind === "gone")
      return { kind: "gone", why: `process ${at} has ended` };
    if (read.kind === "unavailable")
      return {
        kind: "unread",
        why: `process ${at}'s parent cannot be read: ${read.detail}`,
      };
    at = read.pid;
  }
  return { kind: "found", pid: at };
}
