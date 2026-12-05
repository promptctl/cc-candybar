import { isPlainObject } from "../config/loader/validate-core.js";
import type {
  EventInput,
  RendererBoot,
  Renderer,
  RendererOutput,
} from "../renderer-interface/interface.js";
import {
  type RecordedConstruction,
  type RecordingEntry,
  type Replayed,
  type UnreadEntry,
  type UnreadTurn,
} from "../renderer-interface/recording.js";
import { readRecordingEntry } from "../renderer-interface/wire-parse.generated.js";
import {
  jsonOf,
  tag,
  wherePath,
  WireUnread,
  type Step,
} from "../renderer-interface/wire-read.js";
import {
  noFormAt,
  stepOf,
  unknownsIn,
} from "../renderer-interface/unknowns-in.js";
import { mainRendererOf } from "./main.js";

// [LAW:parse-dont-validate] Each line is read through the parse its type
// generates, as a live line is. A line this build cannot read whole, one the
// parse refuses or one holding an item it has no form for, is unread: a turn
// is that turn's verdict, and any other line leaves nothing to replay
// against. A boot field this build lacks is such a line, since a renderer
// started without it draws as no recorded renderer did.
function entryOf(text: string, line: number): RecordingEntry | UnreadEntry {
  let value: unknown;
  let entry: RecordingEntry;
  try {
    value = jsonOf(text);
    entry = readRecordingEntry(value);
  } catch (thrown) {
    if (!(thrown instanceof WireUnread)) throw thrown;
    return unreadLine(line, value, thrown.where, [
      `this build cannot read ${thrown.where}`,
    ]);
  }
  const lacked = unknownsIn(entry);
  const [first] = lacked;
  return first === undefined
    ? entry
    : unreadLine(line, value, first.where, lacked.map(noFormAt("renderer")));
}

const unreadLine = (
  line: number,
  value: unknown,
  where: string,
  said: readonly string[],
): UnreadEntry => {
  // [LAW:one-source-of-truth] The turn arm's own tag, checked against the
  // entry union, so a renamed arm fails to compile here.
  if (
    line > 1 &&
    tag(value, "kind") === ("turn" satisfies RecordingEntry["kind"])
  )
    return { kind: "unread-turn", where };
  throw new Error(`recording line ${line}: ${said.join("; ")}`);
};

// [LAW:one-source-of-truth] Compare what JSON actually carries, including
// omitted undefined properties and wire-frame nulls. Object key order is
// irrelevant. The order of an array and every recorded field are significant.
// [LAW:single-enforcer] A difference is named as a refusal names its place.
function firstDifference(
  expected: unknown,
  actual: unknown,
  path: readonly Step[],
): readonly Step[] | undefined {
  if (expected === actual) return undefined;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length);
    for (let i = 0; i < length; i++) {
      const changed = firstDifference(expected[i], actual[i], [...path, i]);
      if (changed !== undefined) return changed;
    }
    return undefined;
  }
  if (isPlainObject(expected) && isPlainObject(actual)) {
    const keys = [
      ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
    ].sort();
    for (const [i, key] of keys.entries()) {
      const at = [...path, stepOf(key, i)];
      if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key))
        return at;
      const changed = firstDifference(expected[key], actual[key], at);
      if (changed !== undefined) return changed;
    }
    return undefined;
  }
  return path;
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
  const changed = firstDifference(expected, value, [field]);
  if (changed !== undefined)
    throw new Error(`${label} differs at ${wherePath(changed)}${note}`);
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
      // A turn this build could not read was not replayed, so what follows
      // it can differ for that alone: the note names the nearest before.
      const after = unread.at(-1);
      const output = verify(
        entry.output,
        actual,
        `recording turn ${turns}`,
        "output",
        after === undefined
          ? ""
          : ` (after turn ${after.turn}, which this build could not read)`,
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
