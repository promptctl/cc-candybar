// [LAW:one-source-of-truth] The config FILE is the durable store for every
// value a click can persist (candybar-config-dqe) — there is no second
// machine-written file. That makes the file a document the daemon edits, not
// a value it serializes: JSON5.stringify would drop every comment, reorder
// keys, and requote strings in a format chosen FOR its comments. This module
// treats the source as text with a span map over it and rewrites exactly one
// span per edit; every byte outside that span survives verbatim.
//
// [LAW:effects-at-boundaries] This editor takes text and returns text. The
// host applies config changes to files in src/daemon/effect-interpreter.ts.
//
// [LAW:single-enforcer] The scanner finds token BOUNDARIES only; every leaf
// (string, number, identifier word) is decoded by JSON5.parse over its own
// slice, so a string escape or number form this scanner never considered is
// still decoded exactly as the loader decodes it — one decoder, no drift.

import JSON5 from "json5";

export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Entry {
  readonly key: string;
  readonly keySpan: Span;
  readonly value: Node;
  /** From the key's first byte to the value's last byte, exclusive. */
  readonly span: Span;
}

export interface ObjectNode {
  readonly kind: "object";
  readonly span: Span;
  readonly entries: readonly Entry[];
}

export interface ArrayNode {
  readonly kind: "array";
  readonly span: Span;
  readonly elements: readonly Node[];
}

// [LAW:types-are-the-program] The document model: only the shapes an edit
// needs to navigate (objects by key, arrays by position) carry structure;
// every scalar is a decoded value plus its span.
export type Node =
  | ObjectNode
  | ArrayNode
  | { readonly kind: "string"; readonly span: Span; readonly value: string }
  | { readonly kind: "number"; readonly span: Span; readonly value: number }
  | { readonly kind: "boolean"; readonly span: Span; readonly value: boolean }
  | { readonly kind: "null"; readonly span: Span };

// [LAW:types-are-the-program] `reason` and `offset` are the two facts of a
// refusal; `message` is their one rendering. A consumer that positions the
// refusal in its own vocabulary (the loader names a LINE on the diagnostic
// strip) reads the facts, never re-parses the rendering.
export class Json5EditError extends Error {
  constructor(
    readonly reason: string,
    readonly offset: number,
  ) {
    super(`${reason} (at offset ${offset})`);
    this.name = "Json5EditError";
  }
}

// ─── Scanner ─────────────────────────────────────────────────────────────────

const IDENT_START = /[A-Za-z_$\p{L}]/u;
const IDENT_PART = /[A-Za-z0-9_$\u200C\u200D\p{L}\p{N}]/u;
const WORD_PART = /[A-Za-z0-9_$.+\-\p{L}\p{N}]/u;
const WHITESPACE = /[\t\n\v\f\r \u00A0\uFEFF\u2028\u2029\p{Zs}]/u;
// [LAW:one-source-of-truth] JSON5's line terminators, which end a `//`
// comment: a scanner that ran a comment on past one would hide from the
// editor a value the loader reads.
const LINE_END = /\r\n|[\n\r\u2028\u2029]/g;

class Scanner {
  pos = 0;
  constructor(readonly text: string) {}

  peek(): string {
    return this.text[this.pos] ?? "";
  }

  fail(message: string): never {
    throw new Json5EditError(message, this.pos);
  }

  // Past whitespace and comments. Returns where the last comment it passed
  // ends, or where it started when it passed none.
  skipTrivia(): number {
    let commentEnd = this.pos;
    for (;;) {
      const c = this.peek();
      if (c === "") return commentEnd;
      if (WHITESPACE.test(c)) {
        this.pos++;
      } else if (c === "/" && this.text[this.pos + 1] === "/") {
        LINE_END.lastIndex = this.pos;
        this.pos = LINE_END.exec(this.text)?.index ?? this.text.length;
        commentEnd = this.pos;
      } else if (c === "/" && this.text[this.pos + 1] === "*") {
        const close = this.text.indexOf("*/", this.pos + 2);
        if (close === -1) this.fail("unterminated block comment");
        this.pos = close + 2;
        commentEnd = this.pos;
      } else {
        return commentEnd;
      }
    }
  }

  expect(c: string): void {
    if (this.peek() !== c) this.fail(`expected "${c}"`);
    this.pos++;
  }

  value(): Node {
    this.skipTrivia();
    const c = this.peek();
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"' || c === "'") {
      const span = this.stringSpan();
      return { kind: "string", span, value: this.decode(span) as string };
    }
    if (c === "") this.fail("unexpected end of input");
    const start = this.pos;
    while (this.pos < this.text.length && WORD_PART.test(this.peek())) {
      this.pos++;
    }
    if (this.pos === start) this.fail(`unexpected character "${c}"`);
    const span = { start, end: this.pos };
    const decoded = this.decode(span);
    if (decoded === null) return { kind: "null", span };
    if (typeof decoded === "boolean") {
      return { kind: "boolean", span, value: decoded };
    }
    if (typeof decoded === "number") {
      return { kind: "number", span, value: decoded };
    }
    return this.fail(`unexpected word "${this.text.slice(start, this.pos)}"`);
  }

  // [LAW:single-enforcer] JSON5 itself decodes every leaf slice.
  private decode(span: Span): unknown {
    try {
      return JSON5.parse(this.text.slice(span.start, span.end));
    } catch (e) {
      throw new Json5EditError((e as Error).message, span.start);
    }
  }

  private stringSpan(): Span {
    const start = this.pos;
    const quote = this.peek();
    this.pos++;
    for (;;) {
      const c = this.peek();
      if (c === "") this.fail("unterminated string");
      if (c === "\\") {
        // A line continuation may be CRLF: skip the backslash and the whole
        // terminator so the LF is not mistaken for an unterminated string.
        const crlf = this.text.startsWith("\r\n", this.pos + 1);
        this.pos += crlf ? 3 : 2;
        continue;
      }
      this.pos++;
      if (c === quote) return { start, end: this.pos };
      if (c === "\n") this.fail("unterminated string");
    }
  }

  private key(): { key: string; span: Span } {
    const c = this.peek();
    if (c === '"' || c === "'") {
      const span = this.stringSpan();
      return { key: this.decode(span) as string, span };
    }
    const start = this.pos;
    if (!IDENT_START.test(c)) this.fail("expected an object key");
    while (this.pos < this.text.length && IDENT_PART.test(this.peek())) {
      this.pos++;
    }
    return {
      key: this.text.slice(start, this.pos),
      span: { start, end: this.pos },
    };
  }

  private object(): ObjectNode {
    const start = this.pos;
    this.expect("{");
    const entries: Entry[] = [];
    for (;;) {
      this.skipTrivia();
      if (this.peek() === "}") break;
      const { key, span: keySpan } = this.key();
      // [LAW:parse-dont-validate] JSON5 reads the LAST duplicate; an edit
      // here would address one and leave the other live.
      if (entries.some((e) => e.key === key)) {
        throw new Json5EditError(`duplicate key "${key}"`, keySpan.start);
      }
      this.skipTrivia();
      this.expect(":");
      const value = this.value();
      entries.push({
        key,
        keySpan,
        value,
        span: { start: keySpan.start, end: value.span.end },
      });
      this.skipTrivia();
      if (this.peek() === ",") {
        this.pos++;
        continue;
      }
      if (this.peek() !== "}") this.fail('expected "," or "}"');
    }
    this.expect("}");
    return { kind: "object", span: { start, end: this.pos }, entries };
  }

  private array(): ArrayNode {
    const start = this.pos;
    this.expect("[");
    const elements: Node[] = [];
    for (;;) {
      this.skipTrivia();
      if (this.peek() === "]") break;
      elements.push(this.value());
      this.skipTrivia();
      if (this.peek() === ",") {
        this.pos++;
        continue;
      }
      if (this.peek() !== "]") this.fail('expected "," or "]"');
    }
    this.expect("]");
    return { kind: "array", span: { start, end: this.pos }, elements };
  }
}

// [LAW:single-enforcer] The one rule for a text with nothing but whitespace
// and comments in it: no document, to the editor and to the loader alike
// (src/config/loader/diagnostics.ts), refused in these words. Read as an
// empty object, it would be what an editor's in-place rewrite shows between
// its truncate and its write, and a click landing there would replace the
// file the editor is still writing.
export const HOLDS_NO_VALUE =
  "the file holds no value (a config that sets nothing is {})";

export function holdsNoValue(text: string): boolean {
  const s = new Scanner(text);
  try {
    s.skipTrivia();
  } catch (e) {
    // An unterminated comment is a syntax error of its own, which the parse
    // names.
    if (e instanceof Json5EditError) return false;
    throw e;
  }
  return s.pos === text.length;
}

// The text of a document with no members, which an edit to a file that does
// not exist starts from: the file it creates is the one an edit to `{}`
// writes.
export const EMPTY_DOCUMENT = "{}\n";

/**
 * Parse a whole JSON5 document into a span-carrying node tree. Throws
 * Json5EditError on any syntax error or duplicate key, and on a text that
 * holds no value — the documents the editor refuses to splice.
 */
export function parseDocument(text: string): Node {
  if (holdsNoValue(text)) throw new Json5EditError(HOLDS_NO_VALUE, 0);
  const s = new Scanner(text);
  const root = s.value();
  s.skipTrivia();
  if (s.pos !== text.length) s.fail("trailing content after the document");
  return root;
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export function entryOf(node: Node, key: string): Entry | undefined {
  return node.kind === "object"
    ? node.entries.find((e) => e.key === key)
    : undefined;
}

/**
 * The key of the member written after `key` in an object, or null for the
 * last. Throws when `node` holds no member `key`: there is no "after" to name.
 */
export function followingKey(node: Node, key: string): string | null {
  const entries = node.kind === "object" ? node.entries : [];
  const i = entries.findIndex((e) => e.key === key);
  if (i < 0) throw new Error(`no member "${key}" to follow`);
  return entries[i + 1]?.key ?? null;
}

/** The node at an object path, or undefined where any step is absent. */
export function nodeAt(root: Node, path: readonly string[]): Node | undefined {
  let node = root;
  for (const key of path) {
    const entry = entryOf(node, key);
    if (entry === undefined) return undefined;
    node = entry.value;
  }
  return node;
}

// The object at an object path, where a member is added or removed.
export function objectAt(
  root: Node,
  path: readonly string[],
): ObjectNode | undefined {
  const node = nodeAt(root, path);
  return node?.kind === "object" ? node : undefined;
}

export function textOf(text: string, node: Node): string {
  return text.slice(node.span.start, node.span.end);
}

/**
 * A node's text as a value to splice elsewhere: its continuation lines carry
 * the indentation of the line it sat on, which `setValue` would otherwise add
 * to a second time, so that indentation comes off and the text is on LF —
 * the shape `json5Text` mints, nested by `reindent` wherever it lands.
 * Comments inside the node travel with it. A line that continues a string
 * (JSON5's backslash-newline) is the string's own bytes, and keeps them.
 */
export function movableTextOf(text: string, node: Node): string {
  const indent = indentOfLine(text, node.span.start);
  const literals = literalSpans(node);
  const inLiteral = (at: number): boolean =>
    literals.some((s) => s.start < at && at < s.end);
  let lineStart = node.span.start;
  return textOf(text, node)
    .split("\n")
    .map((line, i) => {
      const at = lineStart;
      lineStart += line.length + 1;
      const own = i > 0 && !inLiteral(at - 1) && line.startsWith(indent);
      return (own ? line.slice(indent.length) : line).replace(/\r$/, "");
    })
    .join("\n");
}

// Every span inside `node` whose bytes are a string's — a value or a key.
// Exhaustive by kind, so a new kind is a compile error here.
function literalSpans(node: Node): readonly Span[] {
  switch (node.kind) {
    case "object":
      return node.entries.flatMap((e) => [e.keySpan, ...literalSpans(e.value)]);
    case "array":
      return node.elements.flatMap(literalSpans);
    case "string":
      return [node.span];
    case "number":
    case "boolean":
    case "null":
      return [];
  }
}

// ─── Text generation ─────────────────────────────────────────────────────────

const IDENT_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function keyText(key: string): string {
  return IDENT_KEY.test(key) ? key : JSON.stringify(key);
}

/**
 * The dialect SYNTHESIZED text is written in — a fact about the file's
 * consumer, which neither the text nor its path can tell the splicer: the
 * cc-candybar loader reads `.json` and `.json5` alike through the JSON5 parser,
 * so bare keys and trailing commas are legal in either; Claude Code reads its
 * settings.json strictly, so there they are corruption. Edits that mirror an
 * existing member's style (insertLineAfter) need no dialect — a JSON file has
 * no trailing comma to mirror — so the dialect reaches only the text minted
 * with no neighbour to copy: a key, and the comma after a container's last
 * member. [LAW:one-type-per-behavior] One splicer, two values.
 * [LAW:dataflow-not-control-flow] The same synthesis runs for both; the
 * dialect is data it reads, never a branch it takes.
 *
 * `parse` is the same fact read in the other direction: a reader that accepts
 * more than the file's consumer does would call a file readable that the
 * consumer refuses, and then splice into it [LAW:one-source-of-truth].
 */
export interface Dialect {
  readonly key: (key: string) => string;
  readonly trailingComma: "," | "";
  readonly parse: (text: string) => unknown;
}

export const JSON5_DIALECT: Dialect = {
  key: keyText,
  trailingComma: ",",
  parse: (text) => JSON5.parse(text),
};
export const JSON_DIALECT: Dialect = {
  key: (key) => JSON.stringify(key),
  trailingComma: "",
  parse: (text) => JSON.parse(text),
};

/**
 * A JSON value as JSON5 text — identifier keys unquoted, one member per line,
 * two-space indent — so materialized text (a bundled row or preset root)
 * reads like the authored surface rather than JSON.stringify output.
 * The result is indented from column zero; nest it with `reindent`.
 */
export function json5Text(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((v) => `  ${reindent(json5Text(v), "  ", "\n")},`);
    return `[\n${items.join("\n")}\n]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    if (entries.length === 0) return "{}";
    const items = entries.map(
      ([k, v]) => `  ${keyText(k)}: ${reindent(json5Text(v), "  ", "\n")},`,
    );
    return `{\n${items.join("\n")}\n}`;
  }
  return JSON.stringify(value);
}

// CR and LF separate lines in both supported file formats. JSON permits
// literal Unicode line/paragraph separators inside strings but forbids them
// between members, so never synthesize whitespace from those characters.
function eolOf(text: string): string {
  return /\r\n|[\r\n]/.exec(text)?.[0] ?? "\n";
}

/**
 * Indent every line after the first by `indent` (nesting a multi-line value)
 * and end each on `eol`. [LAW:single-enforcer] Synthesized text is built on
 * LF; this is the one place it takes the document's own terminator.
 */
export function reindent(
  valueText: string,
  indent: string,
  eol: string,
): string {
  return valueText.split("\n").join(`${eol}${indent}`);
}

export type Path = readonly [string, ...string[]];

/** `key: value` for a path's steps, nesting one object per intermediate step. */
function entryText(path: Path, valueText: string, dialect: Dialect): string {
  const [head, next, ...rest] = path;
  const inner =
    next === undefined
      ? valueText
      : `{\n  ${reindent(entryText([next, ...rest], valueText, dialect), "  ", "\n")}${dialect.trailingComma}\n}`;
  return `${dialect.key(head)}: ${inner}`;
}

// ─── Splicing ────────────────────────────────────────────────────────────────

function splice(
  text: string,
  start: number,
  end: number,
  insert: string,
): string {
  return text.slice(0, start) + insert + text.slice(end);
}

function lineStartOf(text: string, offset: number): number {
  let start = offset;
  while (start > 0 && !/[\r\n\u2028\u2029]/.test(text[start - 1]!)) start--;
  return start;
}

function isBlank(s: string): boolean {
  return /^[ \t]*$/.test(s);
}

/** Leading whitespace of the line containing `offset`. */
function indentOfLine(text: string, offset: number): string {
  const ls = lineStartOf(text, offset);
  return /^[ \t]*/.exec(text.slice(ls))![0];
}

/** True when nothing but whitespace precedes `offset` on its line. */
function startsLine(text: string, offset: number): boolean {
  return isBlank(text.slice(lineStartOf(text, offset), offset));
}

/** An optional line comment, then the line's terminator (CRLF, LF, or the text's end). */
const LINE_TRAILER =
  /(?:\/\/[^\r\n\u2028\u2029]*)?(\r\n|[\r\n\u2028\u2029]|$)/y;

/** Where a line ends: its terminator's start, and the next line's start (both EOF at the text's end). */
interface LineEnd {
  readonly at: number;
  readonly next: number;
}

// A member's own comma is the style a sibling added after it mirrors: a
// member without one is given one before the sibling, and the sibling ends
// as the member did.
type Comma = "," | "";
const ADDED: Readonly<Record<Comma, Comma>> = { ",": "", "": "," };

// [LAW:dataflow-not-control-flow] The separator a removed member takes: its
// own comma, or else the one before it. `afterComma` is where the member's
// own separator ends.
const REMOVE: Readonly<
  Record<Comma, (text: string, span: Span, afterComma: number) => string>
> = {
  ",": (text, span, afterComma) => {
    let end = afterComma;
    while (end < text.length && text[end] === " ") end++;
    return splice(text, span.start, end, "");
  },
  "": (text, span, afterComma) => {
    let start = span.start;
    while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t"))
      start--;
    return splice(
      text,
      text[start - 1] === "," ? start - 1 : span.start,
      afterComma,
      "",
    );
  },
};

// `afterComma` is the member's end when it has none.
interface Trailer {
  comma: Comma;
  afterComma: number;
  line: LineEnd | null;
}

/**
 * The bytes right after a member span: an optional comma, then the line's
 * end when the rest of the line holds nothing but an optional line comment,
 * else null.
 */
function trailerAfter(text: string, end: number): Trailer {
  let i = end;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  const comma: Comma = text[i] === "," ? "," : "";
  i += comma.length;
  const afterComma = comma === "" ? end : i;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  LINE_TRAILER.lastIndex = i;
  const m = LINE_TRAILER.exec(text);
  if (m === null) return { comma, afterComma, line: null };
  const next = i + m[0].length;
  return { comma, afterComma, line: { at: next - m[1]!.length, next } };
}

/**
 * Remove a member span (an object entry or an array element) together with
 * its separator. A member alone on its line(s) — nothing but whitespace
 * before it, nothing but an optional comma and line comment after it — takes
 * its whole lines with it, so no blank line is left behind; an inline member
 * takes one adjacent comma and the spaces beside it.
 */
function removeMember(text: string, span: Span): string {
  const { comma, afterComma, line } = trailerAfter(text, span.end);
  if (startsLine(text, span.start) && line !== null) {
    return splice(text, lineStartOf(text, span.start), line.next, "");
  }
  return REMOVE[comma](text, span, afterComma);
}

/**
 * Insert `memberText` as its own line after the member at `span`, whose
 * trailer ends its line. The new line goes AFTER any trailing line comment —
 * that comment belongs to the existing member and stays on its line — and
 * mirrors the member's trailing-comma style.
 */
function insertLineAfter(
  text: string,
  span: Span,
  trailer: { readonly comma: Comma; readonly line: LineEnd },
  memberText: string,
  indent: string,
): string {
  const added = ADDED[trailer.comma];
  const withComma = splice(text, span.end, span.end, added);
  const at = trailer.line.at + added.length;
  const eol = eolOf(text);
  const line = `${eol}${indent}${reindent(memberText, indent, eol)}${trailer.comma}`;
  return splice(withComma, at, at, line);
}

/** Where the last comment in the whitespace and comments from `from` ends, or `from` when there is none. */
function commentsEnd(text: string, from: number): number {
  const s = new Scanner(text);
  s.pos = from;
  return s.skipTrivia();
}

/**
 * Add a member after the last existing one, matching the container's own
 * style: its indentation, one-member-per-line versus inline, and whether it
 * uses trailing commas. An empty container opens onto a new indented line,
 * after any comment it holds.
 */
function appendMember(
  text: string,
  container: ObjectNode | ArrayNode,
  memberText: string,
  dialect: Dialect,
): string {
  const members: ReadonlyArray<{ span: Span }> =
    container.kind === "object" ? container.entries : container.elements;
  const last = members[members.length - 1];
  const baseIndent = indentOfLine(text, container.span.start);
  if (last === undefined) {
    const inner = baseIndent + "  ";
    const eol = eolOf(text);
    return splice(
      text,
      commentsEnd(text, container.span.start + 1),
      container.span.end - 1,
      `${eol}${inner}${reindent(memberText, inner, eol)}${dialect.trailingComma}${eol}${baseIndent}`,
    );
  }
  const { comma, afterComma, line } = trailerAfter(text, last.span.end);
  if (startsLine(text, last.span.start) && line !== null) {
    const indent = text.slice(
      lineStartOf(text, last.span.start),
      last.span.start,
    );
    return insertLineAfter(
      text,
      last.span,
      { comma, line },
      memberText,
      indent,
    );
  }
  return splice(
    text,
    afterComma,
    afterComma,
    `${ADDED[comma]} ${memberText}${comma}`,
  );
}

/**
 * Set the value at an object path, creating every missing object along the
 * way. An existing value is replaced within its own span; a new entry is
 * appended to the deepest existing object.
 */
export function setValue(
  text: string,
  path: Path,
  valueText: string,
  dialect: Dialect,
): string {
  const doc = parseDocument(text);
  if (doc.kind !== "object")
    throw new Json5EditError(
      `cannot set ${path.join(".")}: the document is not an object`,
      doc.span.start,
    );
  return setBelow(text, doc, path, valueText, dialect);
}

/**
 * Add the member at an object path, which its parent object lacks, before
 * the parent's member `precedes`, or last when that is null or no longer
 * there. A member that went back where it was taken from leaves the document
 * as it was before it went. A member that would start the parent goes on a
 * line of its own when the member it precedes starts one, and inline when
 * not.
 */
export function insertValue(
  text: string,
  path: Path,
  valueText: string,
  dialect: Dialect,
  precedes: string | null,
): string {
  const doc = parseDocument(text);
  const { parentPath, leaf } = splitLeaf(path);
  const reached = nodeAt(doc, parentPath);
  const parent = reached?.kind === "object" ? reached : undefined;
  if (parent === undefined)
    throw new Json5EditError(
      `cannot insert ${path.join(".")}: its parent is not an object`,
      (reached ?? doc).span.start,
    );
  if (entryOf(parent, leaf) !== undefined)
    throw new Json5EditError(
      `cannot insert ${path.join(".")}: it is already there`,
      parent.span.start,
    );
  const member = entryText([leaf], valueText, dialect);
  const next =
    precedes === null
      ? undefined
      : parent.entries.find((e) => e.key === precedes);
  if (next === undefined) return appendMember(text, parent, member, dialect);
  if (!startsLine(text, next.span.start))
    return splice(text, next.span.start, next.span.start, `${member}, `);
  const indent = indentOfLine(text, next.span.start);
  const eol = eolOf(text);
  const at = lineStartOf(text, next.span.start);
  return splice(
    text,
    at,
    at,
    `${indent}${reindent(member, indent, eol)},${eol}`,
  );
}

// setValue's descent, from any object node of the document rather than its
// root — how a value lands inside an array element, which no key path names.
function setBelow(
  text: string,
  node: ObjectNode,
  path: Path,
  valueText: string,
  dialect: Dialect,
): string {
  const [head, next, ...rest] = path;
  const entry = entryOf(node, head);
  if (entry === undefined) {
    return appendMember(
      text,
      node,
      entryText(path, valueText, dialect),
      dialect,
    );
  }
  if (next === undefined) {
    const indent = indentOfLine(text, entry.keySpan.start);
    return splice(
      text,
      entry.value.span.start,
      entry.value.span.end,
      reindent(valueText, indent, eolOf(text)),
    );
  }
  if (entry.value.kind !== "object")
    throw new Json5EditError(
      `cannot set ${path.join(".")}: ${head} is not an object`,
      entry.value.span.start,
    );
  return setBelow(text, entry.value, [next, ...rest], valueText, dialect);
}

/**
 * Delete the entry at an object path, and every ancestor object its removal
 * leaves empty — a by-name declaration whose last field is reset returns to
 * tracking the one it overlaid, instead of shadowing it as `{}`. The document
 * root is never pruned: a file that authored one value goes back to `{}`, not
 * to nothing — and neither is any ancestor within `keep` segments of it, for
 * an object that is a declaration by its name alone (a preset the user
 * authored is `{}` once its last field is reset, never gone). An absent path
 * returns the text unchanged.
 */
export function deleteValue(text: string, path: Path, keep = 0): string {
  const { parentPath, leaf } = splitLeaf(path);
  const parent = objectAt(parseDocument(text), parentPath);
  // A reset is idempotent: a value that was never set leaves the file as is.
  const entry = parent && entryOf(parent, leaf);
  if (parent === undefined || entry === undefined) return text;
  const pruned = removeMember(text, entry.span);
  const [above, ...aboveRest] = parentPath;
  return above !== undefined &&
    parentPath.length > keep &&
    parent.entries.length === 1
    ? deleteValue(pruned, [above, ...aboveRest], keep)
    : pruned;
}

// A path's last key, and the object path holding it.
function splitLeaf([head, ...rest]: Path): {
  readonly parentPath: readonly string[];
  readonly leaf: string;
} {
  const [next, ...more] = rest;
  if (next === undefined) return { parentPath: [], leaf: head };
  const inner = splitLeaf([next, ...more]);
  return { parentPath: [head, ...inner.parentPath], leaf: inner.leaf };
}

// ─── Layout tree edits on the authored (shape-grammar) tree ─────────────────

// [LAW:one-source-of-truth] The raw layout grammar the loader accepts
// (src/config/loader/layout.ts): a bare string names a segment; `{ seg }` and
// `{ kind: "segment", name }` name one with options; `h`/`v`/`children`
// arrays hold the children of a container or group; a root's `rows` object
// holds its named rows, each any layout node. Edits address a placement by
// its ID — the document spelling of `placementId`: an authored `id`, else the
// segment's name — which is unique in the tree a preset renders.
const CHILD_KEYS = ["h", "v", "children"] as const;

function placementIdOf(node: Node): string | undefined {
  if (node.kind === "string") return node.value;
  if (node.kind !== "object") return undefined;
  const seg = entryOf(node, "seg")?.value;
  const kind = entryOf(node, "kind")?.value;
  const name = entryOf(node, "name")?.value;
  const segName =
    seg?.kind === "string"
      ? seg.value
      : kind?.kind === "string" &&
          kind.value === "segment" &&
          name?.kind === "string"
        ? name.value
        : undefined;
  if (segName === undefined) return undefined;
  const id = entryOf(node, "id")?.value;
  return id?.kind === "string" ? id.value : segName;
}

function childArraysOf(node: Node): readonly ArrayNode[] {
  if (node.kind !== "object") return [];
  return CHILD_KEYS.map((k) => entryOf(node, k)?.value).filter(
    (v): v is ArrayNode => v?.kind === "array",
  );
}

/**
 * The named rows of a `{ rows }` root fragment, or null when the node is a
 * whole tree — the same discriminator the loader reads (`"rows" in fragment`,
 * src/config/root.ts), on the document.
 */
export function rowEntriesOf(node: Node): readonly Entry[] | null {
  const rows = entryOf(node, "rows")?.value;
  return rows?.kind === "object" ? rows.entries : null;
}

/**
 * Whether a root fragment restages anything — false exactly for the merge's
 * identity, an empty rows map carrying no own field — root.ts's `restages`
 * read off the document, so the file store and the loader classify one
 * fragment alike: a tree restages, and so does any entry beside `rows`,
 * exactly as any own field beside `rows` does there. [LAW:one-source-of-truth]
 * the two are one predicate on two substrates; change them together.
 */
export function restagesFragment(node: Node): boolean {
  if (node.kind !== "object") return true;
  const rows = rowEntriesOf(node);
  return (
    rows === null ||
    rows.length > 0 ||
    node.entries.some((entry) => entry.key !== "rows")
  );
}

// [LAW:types-are-the-program] Every node of a layout fragment in pre-order,
// each with the config-file path it can be REWRITTEN at when it is a bare
// segment ref — the fragment itself, or one member of its `rows` map — and
// null for an array element, which is spliced in place. A bare ref IS the
// one-child horizontal container it abbreviates; the walk carries the
// address so `refAt` can normalize exactly that one ref and nothing beside
// it.
function* nodesIn(
  node: Node,
  bareAt: Path | null,
): IterableIterator<{ node: Node; bareAt: Path | null }> {
  yield { node, bareAt };
  for (const array of childArraysOf(node)) {
    for (const child of array.elements) yield* nodesIn(child, null);
  }
  for (const row of rowEntriesOf(node) ?? []) {
    yield* nodesIn(
      row.value,
      bareAt === null ? null : [...bareAt, "rows", row.key],
    );
  }
}

// Index the placements within a layout change. A diff may start at a child
// array rather than at the containing root. Duplicate IDs are ambiguous.
export function placementNodes(text: string): ReadonlyMap<string, Node> | null {
  const root = parseDocument(text);
  const result = new Map<string, Node>();
  for (const element of root.kind === "array" ? root.elements : [root]) {
    for (const { node } of nodesIn(element, null)) {
      const id = placementIdOf(node);
      if (id === undefined) continue;
      if (result.has(id)) return null;
      result.set(id, node);
    }
  }
  return result;
}

/** Whether the fragment holds the placement `id`, anywhere. */
export function hasSegmentRef(root: Node, id: string): boolean {
  for (const { node } of nodesIn(root, null)) {
    if (placementIdOf(node) === id) return true;
  }
  return false;
}

// [LAW:one-source-of-truth] The placement `id` under the fragment at
// `rootPath`, as an array element — normalized once, here, so the
// splices below are total over every legal shape. A ref that is the whole
// fragment (`root: "directory"`) or a whole row (`rows: { sys: "demo" }`)
// is rewritten as the one-child container it abbreviates — the original text
// kept verbatim as the sole child, its own `when` included — and found again
// inside it; every other byte, every other row, stays untouched. The rewrite
// is only committed by an edit that then finds its target, so a miss leaves
// the file as it was.
type PlacementNode = Extract<Node, { kind: "string" }> | ObjectNode;

function refAt(
  text: string,
  rootPath: Path,
  id: string,
): { text: string; ref: PlacementNode } | null {
  const root = nodeAt(parseDocument(text), rootPath);
  if (root === undefined) return null;
  for (const { node, bareAt } of nodesIn(root, rootPath)) {
    // A placement is written as a name or an object.
    if (node.kind !== "string" && node.kind !== "object") continue;
    if (placementIdOf(node) !== id) continue;
    if (bareAt === null) return { text, ref: node };
    const wrapped = setValue(
      text,
      bareAt,
      `{ h: [${textOf(text, node)}] }`,
      JSON5_DIALECT,
    );
    return refAt(wrapped, rootPath, id);
  }
  return null;
}

/**
 * Remove the placement `target` (an id) from the layout tree rooted at
 * `rootPath`. Returns the edited text, or null when the tree holds no such
 * placement — the caller decides whether that is an error.
 */
export function removeSegmentRef(
  text: string,
  rootPath: Path,
  target: string,
): string | null {
  const hit = refAt(text, rootPath, target);
  return hit === null ? null : removeMember(hit.text, hit.ref.span);
}

/**
 * Insert `placement` immediately before or after the placement `anchor` (an
 * id), as `{ seg, id }`. A ref alone on its line gets its own line at the same
 * indentation; an inline ref gets an inline sibling. Returns null when the
 * anchor is absent.
 */
export function insertSegmentRef(
  text: string,
  rootPath: Path,
  placement: { readonly seg: string; readonly id: string },
  anchor: string,
  relation: "before" | "after",
): string | null {
  const hit = refAt(text, rootPath, anchor);
  if (hit === null) return null;
  const { text: src, ref } = hit;
  const newText = `{ seg: ${JSON.stringify(placement.seg)}, id: ${JSON.stringify(placement.id)} }`;
  const { comma, line } = trailerAfter(src, ref.span.end);
  if (startsLine(src, ref.span.start) && line !== null) {
    const indent = src.slice(lineStartOf(src, ref.span.start), ref.span.start);
    return relation === "after"
      ? insertLineAfter(src, ref.span, { comma, line }, newText, indent)
      : splice(
          src,
          ref.span.start,
          ref.span.start,
          `${newText},${eolOf(src)}${indent}`,
        );
  }
  const refText = textOf(src, ref);
  const pair =
    relation === "before" ? `${newText}, ${refText}` : `${refText}, ${newText}`;
  return splice(src, ref.span.start, ref.span.end, pair);
}

/**
 * The placement `id` in the tree at `rootPath` without its setting `setting`:
 * the text as it was when the placement sets nothing by that name, which is
 * no change to make. Null when the tree holds no such placement.
 */
export function clearPlacementSetting(
  text: string,
  rootPath: Path,
  id: string,
  setting: string,
): string | null {
  const root = nodeAt(parseDocument(text), rootPath);
  if (root === undefined) return null;
  const ref = [...nodesIn(root, rootPath)]
    .map(({ node }) => node)
    .find(
      (node) =>
        (node.kind === "string" || node.kind === "object") &&
        placementIdOf(node) === id,
    );
  if (ref === undefined) return null;
  const settings = ref.kind === "object" ? entryOf(ref, "settings") : undefined;
  const entry =
    settings?.value.kind === "object"
      ? entryOf(settings.value, setting)
      : undefined;
  if (entry === undefined) return text;
  // A placement left setting nothing keeps no empty `settings`.
  const only =
    settings!.value.kind === "object" && settings!.value.entries.length === 1;
  return removeMember(text, only ? settings!.span : entry.span);
}

/**
 * Set one setting of the placement `id` in the layout tree rooted at
 * `rootPath`: `settings.<setting>` inside it, the bare ref `"git"` becoming
 * `{ seg: "git", settings: { … } }` — the spelling that carries values —
 * with every other byte kept. Returns null when the tree holds no such
 * placement.
 */
export function setPlacementSetting(
  text: string,
  rootPath: Path,
  id: string,
  setting: string,
  valueText: string,
): string | null {
  const hit = refAt(text, rootPath, id);
  if (hit === null) return null;
  const { text: src, ref } = hit;
  // A placement is written inline, so its first setting mints an inline
  // object rather than the block a new nested path would get.
  const settings = `{ ${keyText(setting)}: ${valueText} }`;
  if (ref.kind === "string") {
    return splice(
      src,
      ref.span.start,
      ref.span.end,
      `{ seg: ${JSON.stringify(ref.value)}, settings: ${settings} }`,
    );
  }
  return entryOf(ref, "settings") === undefined
    ? setBelow(src, ref, ["settings"], settings, JSON5_DIALECT)
    : setBelow(src, ref, ["settings", setting], valueText, JSON5_DIALECT);
}
