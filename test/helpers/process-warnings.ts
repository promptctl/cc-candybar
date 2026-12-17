// What Node's own process is told as a warning, for a case about what a
// process main says on its stderr.

import { runInThisContext } from "node:vm";

import { atTestEnd } from "./test-end";

// A test file's `process` is the runner's copy of Node's, with listeners of
// its own, and Node emits `warning` on the one it holds: this is that one.
const node = runInThisContext("process") as NodeJS.Process;

// Node emits a warning on the next-tick queue after it is raised, and a chain
// of resolved promises never leaves that queue room.
const emitted = (): Promise<void> =>
  new Promise((resolve) => process.nextTick(resolve));

export interface ToldWarning {
  // What Node prints before the message.
  readonly name: string;
  readonly message: string;
}

// [LAW:single-enforcer] The one way a case hears what Node's process is told.
// From here to the running test's end each warning is kept and not printed,
// and Node's own listeners are back at that end. A warning raised before this
// is still Node's to print, so the hold starts once it has been emitted.
export async function processWarnings(): Promise<{
  told(): Promise<readonly ToldWarning[]>;
}> {
  await emitted();
  const printers = node.rawListeners("warning") as NodeJS.WarningListener[];
  const heard: ToldWarning[] = [];
  const hear: NodeJS.WarningListener = ({ name, message }) => {
    heard.push({ name, message });
  };
  node.removeAllListeners("warning");
  node.on("warning", hear);
  atTestEnd("Node's own warning listeners", () => {
    node.off("warning", hear);
    for (const print of printers) node.on("warning", print);
  });
  return {
    told: async () => {
      await emitted();
      return [...heard];
    },
  };
}
