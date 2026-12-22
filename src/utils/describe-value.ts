// [LAW:effects-at-boundaries] Diagnostics preserve data without running a
// domain getter or depending on an engine's stack or object inspector.
// An error's own text under `key`, or none when no string stands there.
function errorText(error: Error, key: "name" | "message"): string | undefined {
  for (
    let source: object | null = error;
    source;
    source = Object.getPrototypeOf(source)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor) continue;
    // A DOMException keeps its name and message in internal slots that only
    // its prototype's getters read; any other text is a data property.
    const text: unknown =
      typeof DOMException !== "undefined" &&
      source === DOMException.prototype &&
      descriptor.get !== undefined
        ? descriptor.get.call(error)
        : descriptor.value;
    return typeof text === "string" ? text : undefined;
  }
  return undefined;
}

// [LAW:parse-dont-validate] An error is known by its internal slot, never by
// `instanceof`: a rejection from another realm (a Jest test's vm context,
// where fs errors come from) is no `instanceof Error` here. With no
// `Symbol.toStringTag` to speak for it, `Object.prototype.toString` names
// "Error" only for a value holding the slot, and it imports nothing, as the
// portable renderer requires.
export function isReportedError(value: unknown): value is Error {
  return (
    (typeof DOMException !== "undefined" && value instanceof DOMException) ||
    (typeof value === "object" &&
      value !== null &&
      !(Symbol.toStringTag in value) &&
      Object.prototype.toString.call(value) === "[object Error]")
  );
}
export function errorMessage(error: Error): string {
  return errorText(error, "message") ?? "";
}

export const UNINSPECTABLE = "[Uninspectable value]";

// The one reader of what a caught value says: an error's message, or the
// value described.
export function diagnosticMessage(value: unknown): string {
  try {
    return isReportedError(value) ? errorMessage(value) : describeValue(value);
  } catch {
    return UNINSPECTABLE;
  }
}

/** Another side's own description of an error it threw, when it has one. */
type Crossed = (error: Error) => string | undefined;

const [MAX_TEXT, MAX_DEPTH, MAX_ITEMS] = [4096, 10, 100];
// An error's header line and cause line already show these fields.
const ERROR_HEADER_KEYS = new Set(["name", "message", "stack", "cause"]);
// Each flag's own getter, in the order a regexp spells them: "dgimsuvy".
const REGEXP_FLAGS =
  "hasIndices global ignoreCase multiline dotAll unicode unicodeSets sticky";

const limit = (text: string) =>
  text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "…" : text;

/** A key's array index below `length`, or -1 for any other key. */
const indexOf = (key: string | symbol, length: number) => {
  const index =
    typeof key === "string" && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1;
  return index < length ? index : -1;
};
// [LAW:one-type-per-behavior] An array and an object list their fields the
// same way; an object is a list with no index positions.
const ARRAY = { open: "[", close: "]" };
const OBJECT = { open: "{", close: "}" };

// One description per kind; `kindOf` answers from a closed set, so the
// compiler checks the table whole.
const kindOf = (item: unknown) => (item === null ? "null" : typeof item);

export function describeValue(
  value: unknown,
  crossed: Crossed = () => undefined,
): string {
  const path = new Set<object>();
  let remaining = MAX_ITEMS;
  const kinds: Record<ReturnType<typeof kindOf>, (item: unknown) => string> = {
    string: (item) =>
      "'" +
      JSON.stringify(limit(String(item)))
        .slice(1, -1)
        .replace(/'/g, "\\'") +
      "'",
    bigint: (item) => String(item) + "n",
    function: () => "[Function]",
    number: String,
    boolean: String,
    symbol: String,
    undefined: String,
    null: String,
    // `Object` hands an object back as itself, typed as one.
    object: (item) => objectText(Object(item)),
  };
  function objectText(object: object): string {
    if (path.has(object)) return "[Circular]";
    path.add(object);
    try {
      return limit(objectDetail(object));
    } finally {
      path.delete(object);
    }
  }

  function describe(item: unknown): string {
    if (--remaining < 0 || path.size >= MAX_DEPTH) return "…";
    try {
      return kinds[kindOf(item)](item);
    } catch {
      // Revoked proxies and proxies of native collections can refuse even
      // their own descriptors or internal slots. Preserve the other causes.
      return UNINSPECTABLE;
    }
  }
  const descriptorText = (field: PropertyDescriptor) =>
    "value" in field ? describe(field.value) : "[Accessor]";

  // [LAW:single-enforcer] The one budget of listed items: each costs one
  // unit, and once the budget is spent "…" stands for the rest (`cut`).
  function take<T>(items: Iterable<T>, text: (item: T) => string) {
    const lines: string[] = [];
    for (const item of items) {
      if (remaining-- <= 0) return { lines: [...lines, "…"], cut: true };
      lines.push(text(item));
    }
    return { lines, cut: false };
  }
  // An owner's own fields, labelled; a key a proxy no longer reports is none.
  // Read lazily, so a descriptor past the budget is never asked for.
  function* ownFields(owner: object, keys: Array<string | symbol>) {
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(owner, key);
      if (field !== undefined) yield { key, field };
    }
  }

  function errorDetail(item: Error): string {
    const original = crossed(item);
    if (original !== undefined) return original;
    const header = [errorText(item, "name") ?? "Error", errorMessage(item)]
      .filter(Boolean)
      .join(": ");
    const cause = Object.getOwnPropertyDescriptor(item, "cause");
    // An AggregateError's errors are an own, non-enumerable array. Every
    // index slot is one of its errors, enumerable or not; its holes have no
    // keys.
    const errors: unknown = Object.getOwnPropertyDescriptor(
      item,
      "errors",
    )?.value;
    const listed = Array.isArray(errors) ? errors : [];
    function* fields() {
      const slots = Reflect.ownKeys(listed).filter(
        (key) => indexOf(key, listed.length) >= 0,
      );
      for (const { key, field } of ownFields(listed, slots))
        yield { key: `errors[${String(key)}]`, field };
      yield* ownFields(
        item,
        Object.keys(item).filter((key) => !ERROR_HEADER_KEYS.has(key)),
      );
    }
    const { lines } = take(
      fields(),
      ({ key, field }) => `${String(key)}: ${descriptorText(field)}`,
    );
    const causeLines = cause ? ["cause: " + descriptorText(cause)] : [];
    return [header, ...causeLines, ...lines].join("\n");
  }

  function regexpDetail(item: RegExp): string {
    // The prototype's own getters, read with the regexp as receiver, so an
    // own property shadowing one is never run.
    const read = (key: string): unknown =>
      Reflect.get(RegExp.prototype, key, item);
    const getters = REGEXP_FLAGS.split(" ");
    const flags = [..."dgimsuvy"]
      .filter((_, i) => read(getters[i] ?? ""))
      .join("");
    return "/" + String(read("source")) + "/" + flags;
  }

  function fieldsDetail(item: object): string {
    const [shape, length] = Array.isArray(item)
      ? [ARRAY, item.length]
      : [OBJECT, 0];
    let next = 0;
    // The positions an array skipped before `end`, shown as one run.
    const holes = (end: number) => {
      const skipped = end - next;
      next = end + 1;
      return skipped > 0 ? [`<${skipped} empty>`] : [];
    };
    function* fields() {
      for (const entry of ownFields(item, Reflect.ownKeys(item)))
        if (entry.field.enumerable) yield entry;
    }
    const { lines, cut } = take(fields(), fieldText);
    // The holes after the last field are no item: they show, free, unless
    // the list was cut before its end.
    const parts = cut ? lines : [...lines, ...holes(length)];
    function fieldText({
      key,
      field,
    }: {
      key: string | symbol;
      field: PropertyDescriptor;
    }): string {
      const index = indexOf(key, length);
      return index >= 0
        ? [...holes(index), descriptorText(field)].join(", ")
        : String(key) + ": " + descriptorText(field);
    }
    return parts.length === 0
      ? shape.open + shape.close
      : `${shape.open} ${parts.join(", ")} ${shape.close}`;
  }

  function objectDetail(item: object): string {
    if (isReportedError(item)) return errorDetail(item);
    if (item instanceof Date)
      return Number.isNaN(Date.prototype.getTime.call(item))
        ? "Invalid Date"
        : Date.prototype.toISOString.call(item);
    if (item instanceof RegExp) return regexpDetail(item);
    if (item instanceof Map)
      return `Map { ${take(Map.prototype.entries.call(item), ([key, entry]) => describe(key) + " => " + describe(entry)).lines.join(", ")} }`;
    if (item instanceof Set)
      return `Set { ${take(Set.prototype.values.call(item), describe).lines.join(", ")} }`;
    return fieldsDetail(item);
  }

  return describe(value);
}
