import { isPlainObject } from "../config/loader/validate-core.js";
import type {
  EventInput,
  RendererBoot,
  Renderer,
  RendererOutput,
} from "../renderer-interface/interface.js";
import type {
  RecordedConstruction,
  RecordingEntry,
  Replayed,
  UnreadTurn,
} from "../renderer-interface/recording.js";
import { readRecordingEntry } from "../renderer-interface/wire-parse.generated.js";
import { jsonOf, tag, WireUnread } from "../renderer-interface/wire-read.js";
import { UNKNOWN_FIELDS } from "../renderer-interface/unknown.js";
import { mainRendererOf } from "./main.js";

// [LAW:effects-at-boundaries] Only contract field names, array indices and
// key positions appear in a divergence. Data keys can themselves be private.
const REPORTABLE_FIELDS = new Set([
  "kind",
  "failure",
  "message",
  "detail",
  "secondary",
  "stage",
  "diagnostics",
  "line",
  "level",
  "reply",
  "stats",
  "snapshot",
  "what",
  "effects",
  "frames",
  "frame",
  "bar",
  "handoff",
  "receipt",
  "record",
  "stored",
  "store",
  "value",
  "subscriptions",
  "sources",
  "lanes",
  "configs",
  "managedFolders",
  "configSelections",
  "wake",
  "text",
  "rows",
  "runs",
  "request",
  "id",
  "target",
  "changes",
  "turnMs",
]);

// [LAW:parse-dont-validate] Each line is read through the parse its type
// generates, as a live line is. A turn this build cannot read is that turn's
// verdict; any other line it cannot read leaves nothing to replay against.
function entryOf(
  text: string,
  line: number,
): RecordingEntry | { readonly kind: "unread-turn"; readonly where: string } {
  let value: unknown;
  try {
    value = jsonOf(text);
    return readRecordingEntry(value);
  } catch (thrown) {
    if (!(thrown instanceof WireUnread)) throw thrown;
    if (line > 1 && tag(value, "kind") === "turn")
      return { kind: "unread-turn", where: thrown.where };
    throw new Error(
      `recording line ${line}: this build cannot read ${thrown.where}`,
    );
  }
}

// [LAW:one-source-of-truth] Compare what JSON actually carries, including
// omitted undefined properties and wire-frame nulls. Object key order is
// irrelevant. The order of an array and every recorded field are significant.
function firstDifference(
  expected: unknown,
  actual: unknown,
  at: string,
): string | undefined {
  if (expected === actual) return undefined;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length);
    for (let i = 0; i < length; i++) {
      const changed = firstDifference(expected[i], actual[i], `${at}[${i}]`);
      if (changed !== undefined) return changed;
    }
    return undefined;
  }
  if (isPlainObject(expected) && isPlainObject(actual)) {
    const keys = [
      ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
    ].sort();
    for (const [i, key] of keys.entries()) {
      const path = REPORTABLE_FIELDS.has(key)
        ? `${at}.${key}`
        : `${at}[field ${i + 1}]`;
      if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key))
        return path;
      const changed = firstDifference(expected[key], actual[key], path);
      if (changed !== undefined) return changed;
    }
    return undefined;
  }
  return at;
}

function verify<T>(
  expected: unknown,
  actual: T,
  label: string,
  field: string,
  note = "",
): T {
  let value: unknown;
  try {
    value = JSON.parse(JSON.stringify(actual));
  } catch {
    throw new Error(`${label} could not be encoded as JSON`);
  }
  const changed = firstDifference(expected, value, field);
  if (changed !== undefined)
    throw new Error(`${label} differs at ${changed}${note}`);
  // This detached copy was encoded from the typed production result.
  return value as T;
}

function constructionOf(boot: RendererBoot): {
  readonly result: RecordedConstruction;
  readonly renderer: Renderer | null;
} {
  const built = mainRendererOf(boot);
  if (built.kind === "refused") return { result: built, renderer: null };
  const { renderer, ...result } = built;
  return { result, renderer };
}

// [LAW:effects-at-boundaries] The caller supplies the lines and can inspect a
// verified turn. This function never reads a file or interprets an effect.
// [LAW:no-silent-failure] Only a matching terminal entry at EOF confirms the
// recording. A replayed prefix is not a successful replay.
export async function replayRecording(
  lines: AsyncIterable<string> | Iterable<string>,
  onTurn?: (input: EventInput, output: RendererOutput) => void,
): Promise<Replayed> {
  let renderer: Renderer | null = null;
  let ended = false;
  let line = 0;
  let turns = 0;
  const unread: UnreadTurn[] = [];
  for await (const text of lines) {
    line++;
    if (ended)
      throw new Error(`recording line ${line} follows the terminal entry`);
    const entry = entryOf(text, line);
    if (line === 1) {
      if (entry.kind !== "boot")
        throw new Error("recording line 1 must be a boot entry");
      // [LAW:no-silent-failure] A renderer started without what its boot
      // carried draws as no recorded renderer did, so no turn of it is
      // replayed. Its fields are another build's contract, never data.
      const lacked = entry.input[UNKNOWN_FIELDS];
      if (lacked !== undefined)
        throw new Error(
          `recording line 1: this build has no field for ${lacked.map((field) => `boot.${field}`).join(", ")}`,
        );
      const boot = constructionOf(entry.input);
      verify(entry.result, boot.result, "recording boot", "result");
      renderer = boot.renderer;
    } else if (entry.kind === "turn" || entry.kind === "unread-turn") {
      if (renderer === null)
        throw new Error(
          `recording line ${line} has a turn after refused construction`,
        );
      turns++;
      if (entry.kind === "unread-turn") {
        unread.push({ turn: turns, where: entry.where });
        continue;
      }
      let actual: RendererOutput;
      try {
        actual = await renderer.answer(entry.input);
      } catch {
        throw new Error(`recording turn ${turns} was not answered`);
      }
      const output = verify(
        entry.output,
        actual,
        `recording turn ${turns}`,
        "output",
        // A turn this build could not read was not replayed, so what
        // follows it can differ for that alone.
        unread[0] === undefined
          ? ""
          : ` (after turn ${unread[0].turn}, which this build could not read)`,
      );
      onTurn?.(entry.input, output);
    } else if (entry.kind === "end") {
      if (entry.turns !== turns)
        throw new Error(
          `recording line ${line} has the wrong terminal turn count (expected ${turns})`,
        );
      ended = true;
    } else {
      throw new Error(
        `recording line ${line} must be a turn or terminal entry`,
      );
    }
  }
  if (line === 0) throw new Error("recording has no boot entry");
  if (!ended) throw new Error("recording has no terminal entry");
  const [first, ...more] = unread;
  return first === undefined
    ? { kind: "verified", turns }
    : { kind: "unread", turns, unread: [first, ...more] };
}
