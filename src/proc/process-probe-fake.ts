// [LAW:effects-at-boundaries] An in-memory `ProcessProbe`: the processes a test
// names, and nothing else. Only the fake assembly and tests import it; the
// contract in test/contract/process-probe.contract.ts is what lets a test trust
// it.

import type {
  ParentRead,
  ProcessProbe,
  StartTimeRead,
} from "./process-fingerprint";

export interface FakeProbe extends ProcessProbe {
  // A process is there, started by `parent` (the machine's first process
  // unless named). `startTime` null is one `ps` cannot read (a hardened
  // `/proc`, a permission refusal): alive to a signal, unavailable to a read.
  start(pid: number, startTime: string | null, parent?: number): void;
  // The process ended; its pid answers neither.
  end(pid: number): void;
}

export function fakeProbe(): FakeProbe {
  const table = new Map<
    number,
    { readonly startTime: string | null; readonly parent: number }
  >();
  return {
    start: (pid, startTime, parent = 1) =>
      void table.set(pid, { startTime, parent }),
    end: (pid) => void table.delete(pid),
    alive: (pid) => table.has(pid),
    parentOf: async (pid): Promise<ParentRead> => {
      const row = table.get(pid);
      return row === undefined
        ? { kind: "unavailable", detail: `fake probe: no process ${pid}` }
        : { kind: "parent", pid: row.parent };
    },
    startTime: async (pid): Promise<StartTimeRead> => {
      const token = table.get(pid)?.startTime;
      return token === undefined || token === null
        ? {
            kind: "unavailable",
            detail: `fake probe: no start time for ${pid}`,
          }
        : { kind: "start", token };
    },
  };
}
