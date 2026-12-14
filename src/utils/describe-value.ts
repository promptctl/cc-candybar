// [LAW:effects-at-boundaries] Diagnostics preserve data without running a
// domain getter or depending on an engine's stack or object inspector.
function errorText(error: Error, key: "name" | "message"): string {
  for (
    let source: object | null = error;
    source;
    source = Object.getPrototypeOf(source)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor) continue;
    // A DOMException keeps its name and message in internal slots that only
    // its prototype's getters read.
    if (source === DOMException.prototype)
      return descriptor.get!.call(error) as string;
    return typeof descriptor.value === "string" ? descriptor.value : "";
  }
  return "";
}

export function isReportedError(value: unknown): value is Error {
  return value instanceof Error || value instanceof DOMException;
}
export function errorMessage(error: Error): string {
  return errorText(error, "message");
}

export const UNINSPECTABLE = "[Uninspectable value]";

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
const ARRAY = { open: "[", close: "]", length: (a: unknown[]) => a.length };
const OBJECT = { open: "{", close: "}", length: () => 0 };

// One description per primitive kind; `kindOf` answers from a closed set, so
// the compiler checks the table whole.
const kindOf = (item: unknown) => (item === null ? "null" : typeof item);
type Primitive = Exclude<ReturnType<typeof kindOf>, "object">;

export function describeValue(
  value: unknown,
  crossed: Crossed = () => undefined,
): string {
  const path = new Set<object>();
  let remaining = MAX_ITEMS;
  const primitive: Record<Primitive, (item: never) => string> = {
    string: (item: string) =>
      "'" + JSON.stringify(limit(item)).slice(1, -1).replace(/'/g, "\\'") + "'",
    bigint: (item: bigint) => item.toString() + "n",
    function: () => "[Function]",
    number: String,
    boolean: String,
    symbol: String,
    undefined: String,
    null: String,
  };

  function describe(item: unknown): string {
    if (--remaining < 0 || path.size >= MAX_DEPTH) return "…";
    try {
      const kind = kindOf(item);
      if (kind !== "object") return primitive[kind](item as never);
      const object = item as object;
      if (path.has(object)) return "[Circular]";
      path.add(object);
      try {
        return limit(objectDetail(object));
      } finally {
        path.delete(object);
      }
    } catch {
      // Revoked proxies and proxies of native collections can refuse even
      // their own descriptors or internal slots. Preserve the other causes.
      return UNINSPECTABLE;
    }
  }
  const descriptorText = (field: PropertyDescriptor) =>
    "value" in field ? describe(field.value) : "[Accessor]";

  /** Each item's text while the budget lasts, then "…" for any left over. */
  function take<T>(items: Iterable<T>, text: (item: T) => string): string[] {
    const lines: string[] = [];
    for (const item of items) {
      if (remaining <= 0) return [...lines, "…"];
      lines.push(text(item));
    }
    return lines;
  }

  function errorDetail(item: Error): string {
    const original = crossed(item);
    if (original !== undefined) return original;
    const header = [errorText(item, "name") || "Error", errorMessage(item)]
      .filter(Boolean)
      .join(": ");
    const cause = Object.getOwnPropertyDescriptor(item, "cause");
    // An AggregateError's errors are an own, non-enumerable array; its holes
    // have no keys.
    const errors = (
      item instanceof AggregateError
        ? Object.getOwnPropertyDescriptor(item, "errors")!.value
        : []
    ) as unknown[];
    const fields = [
      ...Object.keys(errors).map((i) => [`errors[${i}]`, errors, i] as const),
      ...Object.keys(item)
        .filter((key) => !ERROR_HEADER_KEYS.has(key))
        .map((key) => [key, item, key] as const),
    ];
    const lines = take(fields, ([label, owner, key]) => {
      remaining--;
      return `${label}: ${descriptorText(Object.getOwnPropertyDescriptor(owner, key)!)}`;
    });
    const causeLines = cause ? ["cause: " + descriptorText(cause)] : [];
    return [header, ...causeLines, ...lines].join("\n");
  }

  function regexpDetail(item: RegExp): string {
    const read = (key: string): unknown =>
      Object.getOwnPropertyDescriptor(RegExp.prototype, key)!.get!.call(item);
    const getters = REGEXP_FLAGS.split(" ");
    const flags = [..."dgimsuvy"].filter((_, i) => read(getters[i]!)).join("");
    return "/" + String(read("source")) + "/" + flags;
  }

  function fieldsDetail(item: object): string {
    const shape = Array.isArray(item) ? ARRAY : OBJECT;
    const length = shape.length(item as unknown[]);
    const fields: string[] = [];
    let next = 0;
    const holes = (end: number) => {
      if (end > next) fields.push(`<${end - next} empty>`);
    };
    for (const key of Reflect.ownKeys(item)) {
      if (remaining-- <= 0) {
        fields.push("…");
        break;
      }
      const field = Object.getOwnPropertyDescriptor(item, key)!;
      if (!field.enumerable) continue;
      const index = indexOf(key, length);
      if (index >= 0) {
        holes(index);
        next = index + 1;
        fields.push(descriptorText(field));
      } else fields.push(String(key) + ": " + descriptorText(field));
    }
    if (remaining > 0) holes(length);
    return fields.length
      ? `${shape.open} ${fields.join(", ")} ${shape.close}`
      : shape.open + shape.close;
  }

  function objectDetail(item: object): string {
    if (isReportedError(item)) return errorDetail(item);
    if (item instanceof Date)
      return Number.isNaN(Date.prototype.getTime.call(item))
        ? "Invalid Date"
        : Date.prototype.toISOString.call(item);
    if (item instanceof RegExp) return regexpDetail(item);
    if (item instanceof Map)
      return `Map { ${take(Map.prototype.entries.call(item), ([key, entry]) => describe(key) + " => " + describe(entry)).join(", ")} }`;
    if (item instanceof Set)
      return `Set { ${take(Set.prototype.values.call(item), describe).join(", ")} }`;
    return fieldsDetail(item);
  }

  return describe(value);
}
