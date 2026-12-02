import { drawnRenders, logLines } from "../../scripts/lib/daemon/log";
import { eventually } from "./test-end";

// The whole log once `holds` is true of it: for a condition over the log
// entire. A wait on particular lines is loggedLines, whose failure names them.
export async function loggedWhen(
  env: NodeJS.ProcessEnv,
  holds: (lines: readonly string[]) => boolean,
  what: string,
): Promise<string[]> {
  let lines: string[] = [];
  await eventually(() => holds((lines = logLines(env))), what);
  return lines;
}

// The lines `pick` draws from the log, once `holds` is true of them. A wait
// that fails names the picked lines that did land, so a failure on a runner
// nobody can log into says which events were there. [LAW:no-silent-failure]
export async function loggedLines(
  env: NodeJS.ProcessEnv,
  pick: (lines: readonly string[]) => string[],
  holds: (picked: readonly string[]) => boolean,
  what: string,
): Promise<string[]> {
  let picked: string[] = [];
  try {
    await eventually(() => holds((picked = pick(logLines(env)))), what);
  } catch (e) {
    throw new Error(
      `${e instanceof Error ? e.message : String(e)}; the lines picked:\n${picked.join("\n")}`,
      { cause: e },
    );
  }
  return picked;
}

// A session's render events that state a draw, once `count` of them are there.
export async function renderLines(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  count = 1,
): Promise<string[]> {
  return loggedLines(
    env,
    (lines) => drawnRenders(lines, sessionId),
    (events) => events.length >= count,
    `${count} render event(s) stating a draw for ${sessionId}`,
  );
}
