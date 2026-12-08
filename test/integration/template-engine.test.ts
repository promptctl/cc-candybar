// [LAW:behavior-not-structure] Tests assert template evaluation outcomes
// (fragment text, error types/messages), never internal AST shapes.

import { RichText, Style } from "@promptctl/rich-js";
import { TEST_ENGINE } from "../helpers/test-engine";
import { createCcCandybarEngine } from "../../src/template-engine/engine";
import { buildScope } from "../../src/template-engine/scope";
import { ccCandybarFuncs } from "../../src/template-engine/funcs";
import { VariableStore } from "../../src/var-system/store";
import { MissingFieldError, ParseError } from "@promptctl/go-template-js";
import { ABSENT, pendingOf, failed, ok } from "../../src/utils/outcome";
import { readPending, toDocument } from "../../src/var-system/types";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

// Helper: evaluate a template against a plain-object scope, return joined text.
function evalText(source: string, scope: object): string {
  const engine = createCcCandybarEngine(TEST_ENGINE);
  return engine
    .parse(source)
    .evaluate(scope)
    .map((rt) => rt.plain)
    .join("");
}

// Helper: evaluate against a VariableStore scope.
function evalStore(source: string, store: VariableStore): string {
  const engine = createCcCandybarEngine(TEST_ENGINE);
  const scope = buildScope(store);
  return engine
    .parse(source)
    .evaluate(scope)
    .map((rt) => rt.plain)
    .join("");
}

// Helper: make a store with one box variable.
function oneBox(name: string, value: string | number | boolean): VariableStore {
  const store = new VariableStore(systemTimekeeper);
  const type = typeof value as "string" | "number" | "boolean";
  store.defineBox(name, type, value);
  return store;
}

// ────────────────────────────────────────────────────────────────
// 1. Text literals and basic interpolation
// ────────────────────────────────────────────────────────────────

describe("text literals", () => {
  test("plain text passes through unchanged", () => {
    expect(evalText("hello world", {})).toBe("hello world");
  });

  test("empty template produces empty string", () => {
    expect(evalText("", {})).toBe("");
  });

  test("field interpolation from plain object", () => {
    expect(evalText("{{ .name }}", { name: "ada" })).toBe("ada");
  });

  test("number field interpolated as string", () => {
    expect(evalText("{{ .count }}", { count: 42 })).toBe("42");
  });

  test("boolean field interpolated as string", () => {
    expect(evalText("{{ .flag }}", { flag: true })).toBe("true");
  });
});

// ────────────────────────────────────────────────────────────────
// 2. Variable resolver (VariableStore → scope Proxy)
// ────────────────────────────────────────────────────────────────

describe("variable resolver (store scope)", () => {
  test("top-level variable reads from store", () => {
    const store = oneBox("cwd", "/home/user/project");
    expect(evalStore("{{ .cwd }}", store)).toBe("/home/user/project");
  });

  test("dotted variable name routes through namespace proxy", () => {
    const store = oneBox("session.id", "abc123");
    expect(evalStore("{{ .session.id }}", store)).toBe("abc123");
  });

  test("multiple dotted namespaces in one store", () => {
    const store = new VariableStore(systemTimekeeper);
    store.defineBox("git.branch", "string", "main");
    store.defineBox("git.dirty", "boolean", false);
    const scope = buildScope(store);
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse("{{ .git.branch }}:{{ .git.dirty }}");
    const result = tpl
      .evaluate(scope)
      .map((rt) => rt.plain)
      .join("");
    expect(result).toBe("main:false");
  });

  test("three-segment dotted variable", () => {
    const store = oneBox("a.b.c", "deep");
    expect(evalStore("{{ .a.b.c }}", store)).toBe("deep");
  });

  test("computed variable resolves correctly", () => {
    const store = new VariableStore(systemTimekeeper);
    store.defineBox("prefix", "string", "hello");
    store.defineComputed(
      "greeting",
      "string",
      (read) => read("prefix") + " world",
    );
    expect(evalStore("{{ .greeting }}", store)).toBe("hello world");
  });

  test("unknown variable throws MissingFieldError", () => {
    const store = oneBox("cwd", "/home");
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const scope = buildScope(store);
    const tpl = engine.parse("{{ .missing }}");
    expect(() => tpl.evaluate(scope)).toThrow(MissingFieldError);
  });
});

// ────────────────────────────────────────────────────────────────
// 3. String filter functions (from sprigStrings)
// ────────────────────────────────────────────────────────────────

describe("string filters", () => {
  test("lower", () => {
    expect(evalText('{{ lower "HELLO" }}', {})).toBe("hello");
  });

  test("upper", () => {
    expect(evalText('{{ upper "hello" }}', {})).toBe("HELLO");
  });

  test("trunc truncates to n chars", () => {
    expect(evalText('{{ trunc 5 "hello world" }}', {})).toBe("hello");
  });

  test("trim removes whitespace", () => {
    expect(evalText('{{ trim "  hi  " }}', {})).toBe("hi");
  });

  test("trimPrefix removes prefix", () => {
    expect(
      evalText('{{ trimPrefix "refs/heads/" "refs/heads/main" }}', {}),
    ).toBe("main");
  });

  test("trimSuffix removes suffix", () => {
    expect(evalText('{{ trimSuffix ".go" "main.go" }}', {})).toBe("main");
  });

  test("replace replaces substring", () => {
    expect(evalText('{{ replace "-" "_" "foo-bar" }}', {})).toBe("foo_bar");
  });

  test("contains checks substring", () => {
    expect(evalText('{{ if contains "ell" "hello" }}yes{{ end }}', {})).toBe(
      "yes",
    );
  });

  test("hasPrefix checks prefix", () => {
    expect(evalText('{{ if hasPrefix "he" "hello" }}yes{{ end }}', {})).toBe(
      "yes",
    );
  });

  test("hasSuffix checks suffix", () => {
    expect(evalText('{{ if hasSuffix "lo" "hello" }}yes{{ end }}', {})).toBe(
      "yes",
    );
  });
});

// ────────────────────────────────────────────────────────────────
// 4. Path functions (cc-candybar custom)
// ────────────────────────────────────────────────────────────────

describe("path functions", () => {
  test("basename extracts filename", () => {
    expect(evalText('{{ basename "/home/user/project" }}', {})).toBe("project");
  });

  test("dirname extracts parent directory", () => {
    expect(evalText('{{ dirname "/home/user/project" }}', {})).toBe(
      "/home/user",
    );
  });

  test("basename piped from field", () => {
    expect(
      evalText("{{ basename .cwd }}", { cwd: "/home/user/myproject" }),
    ).toBe("myproject");
  });
});

// ────────────────────────────────────────────────────────────────
// 4b. URL-encoding (cc-candybar custom)
// ────────────────────────────────────────────────────────────────

// [LAW:single-enforcer] urlEncode mirrors encodeURIComponent — the same
// function the legacy SegmentRenderer.renderToolbar uses when constructing
// cc-candybar:// click URLs. Templates that build URLs from path-shaped
// values (`.cwd`, `.session.id`, etc.) need this to produce URLs that
// byte-match the legacy form. Surfaced by the chunk-7 toolbar/tray DSL
// migration (lit brandon-segment-dsl-protocol-vhi.3).
describe("urlEncode", () => {
  test("encodes path separators and reserved characters", () => {
    expect(evalText('{{ urlEncode "/work/acme/src" }}', {})).toBe(
      "%2Fwork%2Facme%2Fsrc",
    );
  });

  test("passes alphanumeric strings through unchanged", () => {
    expect(evalText('{{ urlEncode "0a1b2c3d" }}', {})).toBe("0a1b2c3d");
  });

  test("piped from field", () => {
    expect(
      evalText("{{ urlEncode .cwd }}", { cwd: "/home/user space/x" }),
    ).toBe("%2Fhome%2Fuser%20space%2Fx");
  });
});

// ────────────────────────────────────────────────────────────────
// 5. Cast functions (int / string / bool)
// ────────────────────────────────────────────────────────────────

describe("cast functions", () => {
  test("int converts numeric string to number", () => {
    expect(evalText('{{ int "42" }}', {})).toBe("42");
  });

  test("string converts number to string", () => {
    expect(evalText("{{ string .count }}", { count: 7 })).toBe("7");
  });

  test("bool converts 'true' string to boolean", () => {
    expect(evalText('{{ bool "true" }}', {})).toBe("true");
  });

  test("bool converts 'false' string to boolean", () => {
    expect(evalText('{{ bool "false" }}', {})).toBe("false");
  });

  test("int throws on non-numeric string", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse('{{ int "abc" }}');
    expect(() => tpl.evaluate({})).toThrow(/Cannot cast "abc" to number/);
  });

  // An explicit cast is how an author drops a fraction the int gate refuses.
  test("int truncates toward zero, as sprig's does", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    expect(
      engine
        .parse("{{ formatInteger (int 2.7) }} {{ int -2.7 }}")
        .evaluate({})
        .map((r) => r.plain)
        .join(""),
    ).toBe("2 -2");
  });

  test("bool throws on ambiguous string", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse('{{ bool "yes" }}');
    expect(() => tpl.evaluate({})).toThrow(/Cannot cast "yes" to bool/);
  });

  // An `int` parameter refuses a fractional at the engine gate rather than
  // truncating it (brandon-theme-picker-bgw.exj.b7k): 2.7 grouped as "2" would
  // be a plausible wrong number.
  test("an int parameter refuses a fractional instead of truncating it", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    expect(() => engine.parse("{{ formatInteger 2.7 }}").evaluate({})).toThrow(
      /expected integer; found 2\.7/,
    );
    expect(
      engine
        .parse("{{ formatInteger 3 }}")
        .evaluate({})
        .map((r) => r.plain)
        .join(""),
    ).toBe("3");
  });
});

// ────────────────────────────────────────────────────────────────
// 6. Default function and conditionals
// ────────────────────────────────────────────────────────────────

describe("default function and conditionals", () => {
  test("default returns fallback when value is empty", () => {
    expect(evalText('{{ default "n/a" .branch }}', { branch: "" })).toBe("n/a");
  });

  test("default returns value when non-empty", () => {
    expect(evalText('{{ default "n/a" .branch }}', { branch: "main" })).toBe(
      "main",
    );
  });

  test("if/else conditional on boolean", () => {
    expect(
      evalText("{{ if .dirty }}●{{ else }}○{{ end }}", { dirty: true }),
    ).toBe("●");
    expect(
      evalText("{{ if .dirty }}●{{ else }}○{{ end }}", { dirty: false }),
    ).toBe("○");
  });

  test("if with eq builtin", () => {
    expect(
      evalText('{{ if eq .env "prod" }}PROD{{ end }}', { env: "prod" }),
    ).toBe("PROD");
  });

  test("if with ne builtin", () => {
    expect(
      evalText('{{ if ne .branch "" }}{{ .branch }}{{ end }}', {
        branch: "main",
      }),
    ).toBe("main");
  });
});

// ────────────────────────────────────────────────────────────────
// 7. Filter chains
// ────────────────────────────────────────────────────────────────

describe("filter chains", () => {
  test("basename | upper", () => {
    expect(evalText('{{ "/a/b/foo" | basename | upper }}', {})).toBe("FOO");
  });

  test("field piped through multiple filters", () => {
    expect(
      evalText("{{ .cwd | basename | trunc 5 }}", {
        cwd: "/home/user/longproject",
      }),
    ).toBe("longp");
  });

  test("field piped through trimPrefix then lower", () => {
    expect(
      evalText('{{ .branch | trimPrefix "refs/heads/" | lower }}', {
        branch: "refs/heads/MAIN",
      }),
    ).toBe("main");
  });

  test("printf with field", () => {
    expect(evalText('{{ printf "#%s" .id }}', { id: "abc123" })).toBe(
      "#abc123",
    );
  });
});

// ────────────────────────────────────────────────────────────────
// 8. Error cases
// ────────────────────────────────────────────────────────────────

describe("error cases", () => {
  test("unbalanced action throws ParseError", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    expect(() => engine.parse("{{ .foo")).toThrow(ParseError);
  });

  test("unknown function throws at eval time", () => {
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const tpl = engine.parse("{{ nonexistent .x }}");
    expect(() => tpl.evaluate({ x: "y" })).toThrow();
  });

  test("missing field on namespace prefix throws MissingFieldError", () => {
    const store = oneBox("session.id", "x");
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const scope = buildScope(store);
    const tpl = engine.parse("{{ .session.notreal }}");
    expect(() => tpl.evaluate(scope)).toThrow(MissingFieldError);
  });
});

// ────────────────────────────────────────────────────────────────
// 8b. Documents in scope (a `parse: { json }` source)
// ────────────────────────────────────────────────────────────────

// [LAW:behavior-not-structure] A document variable's fields are dotted reads,
// like an input var's payload subtree; its non-value states are errors that
// name the variable — never an empty render.
describe("documents in scope", () => {
  function docStore(outcome: Parameters<VariableStore["defineDocument"]>[1]) {
    const store = new VariableStore(systemTimekeeper);
    store.defineDocument("budget", outcome);
    store.defineBox("session.id", "string", "s1");
    return store;
  }

  test("fields read by dotted path, nested and at the leaf", () => {
    const store = docStore(
      ok(toDocument({ spent: 12.5, limits: { daily: 20 }, tags: ["a", "b"] })),
    );
    expect(
      evalStore("{{ .budget.spent }}/{{ .budget.limits.daily }}", store),
    ).toBe("12.5/20");
    expect(evalStore("{{ index .budget.tags 1 }}", store)).toBe("b");
    expect(evalStore("{{ len .budget.tags }}", store)).toBe("2");
  });

  test("a document sits beside scalar namespaces in one scope", () => {
    const store = docStore(ok(toDocument({ spent: 1 })));
    expect(evalStore("{{ .session.id }}:{{ .budget.spent }}", store)).toBe(
      "s1:1",
    );
  });

  test("a missing field is a MissingFieldError, like a payload field", () => {
    const store = docStore(ok(toDocument({ spent: 1 })));
    const tpl = createCcCandybarEngine(TEST_ENGINE).parse("{{ .budget.nope }}");
    expect(() => tpl.evaluate(buildScope(store))).toThrow(MissingFieldError);
  });

  test("prototype names are not fields of a document", () => {
    const store = docStore(ok(toDocument({ spent: 1 })));
    const tpl = createCcCandybarEngine(TEST_ENGINE).parse(
      "{{ .budget.constructor }}",
    );
    expect(() => tpl.evaluate(buildScope(store))).toThrow(MissingFieldError);
  });

  test("a null leaf prints as <no value>, is falsy, and has no fields", () => {
    const store = docStore(ok(toDocument({ owner: null })));
    expect(evalStore("[{{ .budget.owner }}]", store)).toBe("[<no value>]");
    expect(
      evalStore("{{ if .budget.owner }}set{{ else }}unset{{ end }}", store),
    ).toBe("unset");
    const tpl = createCcCandybarEngine(TEST_ENGINE).parse(
      "{{ .budget.owner.name }}",
    );
    expect(() => tpl.evaluate(buildScope(store))).toThrow(MissingFieldError);
  });

  test("a bare document prints Go-style with sorted keys, never [object Object]", () => {
    const store = docStore(
      ok(toDocument({ spent: 1, limits: { weekly: 100, daily: 20 } })),
    );
    expect(evalStore("{{ .budget }}", store)).toBe(
      "map[limits:map[daily:20 weekly:100] spent:1]",
    );
  });

  test("array- and scalar-rooted documents print bare the same Go way", () => {
    expect(
      evalStore("{{ .budget }}", docStore(ok(toDocument([1, 2, 3])))),
    ).toBe("[1 2 3]");
    expect(evalStore("{{ .budget }}", docStore(ok(toDocument(42))))).toBe("42");
  });

  test("a template cannot edit a document in place: sprig set throws and the store is unchanged", () => {
    const store = docStore(ok(toDocument({ spent: 1 })));
    // The engine wraps a func's throw; the cause is the freeze's own TypeError.
    expect(() => evalStore('{{ set .budget "spent" 0 }}', store)).toThrow(
      expect.objectContaining({ cause: expect.any(TypeError) }),
    );
    expect(store.readDocument("budget")).toEqual({
      kind: "ok",
      value: { spent: 1 },
    });
  });

  test("a document not yet scanned reads as the pending signal naming the variable", () => {
    const store = docStore(pendingOf("unread"));
    let thrown: unknown;
    try {
      evalStore("{{ .budget.spent }}", store);
    } catch (e) {
      thrown = e;
    }
    expect(readPending(thrown)?.variable).toBe("budget");
    expect(String(thrown)).toContain(
      'variable "budget" has no value yet: its source has not completed a scan',
    );
  });

  // Absent is a missing field, for every document: a gate reads it as no
  // key, and an unguarded read is the missing-field error any field is.
  test("a document with nothing to read is a missing field: hasKey reads false, and a read is the missing-field error", () => {
    const store = docStore(ABSENT);
    expect(evalStore('{{ hasKey . "budget" }}', store)).toBe("false");
    let thrown: unknown;
    try {
      evalStore("{{ .budget.spent }}", store);
    } catch (e) {
      thrown = e;
    }
    expect(readPending(thrown)).toBeUndefined();
    expect((thrown as Error).name).toBe("MissingFieldError");
    expect(String(thrown)).toContain(
      'field "budget.spent" not found on receiver',
    );
  });

  test("a failed scan reads as an error carrying the variable and the reason", () => {
    const store = docStore(
      failed("JSON parse failed: Unexpected token }", "read"),
    );
    expect(() => evalStore("{{ .budget.spent }}", store)).toThrow(
      'variable "budget": JSON parse failed: Unexpected token }',
    );
  });
});

// ────────────────────────────────────────────────────────────────
// 9. ccCandybarFuncs shape
// ────────────────────────────────────────────────────────────────

describe("ccCandybarFuncs registry", () => {
  test("registers exactly the expected names", () => {
    const funcs = ccCandybarFuncs();
    expect(Object.keys(funcs).sort()).toEqual([
      "abbreviatePath",
      "basename",
      "bool",
      // brandon-template-funcs-jku: a threshold cascade with a text result. It sits
      // here and not with the palette readers because it needs no palette.
      "cascade",
      "dirname",
      "endcaps",
      "int",
      "isBarRoot",
      "rendererSpinner",
      "sparkline",
      "string",
      "themes",
      "urlEncode",
    ]);
  });

  test("all entries have argTypes array", () => {
    const funcs = ccCandybarFuncs();
    for (const [name, entry] of Object.entries(funcs)) {
      expect(Array.isArray(entry.argTypes)).toBe(true);
    }
  });
});

// ────────────────────────────────────────────────────────────────
// 10. Domain-list bindings (themes / endcaps)
// ────────────────────────────────────────────────────────────────

// [LAW:one-source-of-truth] The DSL `themes()` and `endcaps()` bindings
// project the SAME canonical sources as the set-state validators
// (listResolvablePaletteNames / ENDCAPS_SHAPES). A widget config that
// `range`s over themes() to emit OSC-8 picker cells is iterating the
// allow-list the validator will enforce on the resulting click — the
// list and the gate cannot diverge. These tests pin the projection
// shape (zero-arg, list-returning) so a refactor that changed the
// signature would break here loudly.
describe("themes / endcaps domain-list bindings", () => {
  test("themes() returns the canonical resolvable-palette list", async () => {
    const { listResolvablePaletteNames } = await import("../../src/themes/policy");
    const expected = [...listResolvablePaletteNames()];
    const result = evalText("{{ range themes }}{{ . }}|{{ end }}", {});
    expect(result).toBe(expected.join("|") + "|");
  });

  test("endcaps() returns the canonical ENDCAPS_SHAPES list", async () => {
    const { ENDCAPS_SHAPES } = await import("../../src/themes/policy");
    const expected = [...ENDCAPS_SHAPES];
    const result = evalText("{{ range endcaps }}{{ . }}|{{ end }}", {});
    expect(result).toBe(expected.join("|") + "|");
  });

  test("themes() participates in `has` membership checks", () => {
    // [LAW:dataflow-not-control-flow] A picker template uses `has`
    // against themes() to mark the currently-active item. This exercises
    // the same composition path the widget will use in chunk-11 .3.
    const result = evalText(
      '{{ if has "nord" themes }}yes{{ else }}no{{ end }}',
      {},
    );
    expect(result).toBe("yes");
  });

  test("themes() and endcaps() are zero-arg list-returning bindings", () => {
    const funcs = ccCandybarFuncs();
    const themesEntry = funcs.themes;
    const endcapsEntry = funcs.endcaps;
    expect(themesEntry).toBeDefined();
    expect(endcapsEntry).toBeDefined();
    expect(themesEntry?.argTypes).toEqual([]);
    expect(endcapsEntry?.argTypes).toEqual([]);
  });
});

describe("native rich includes", () => {
  test("source strings retain ANSI paint, ordinary hyperlinks and paragraph text", () => {
    const url = "https://example.org/docs";
    const input = `\u2067א\x1b[31mב\x1b[0mג\u2069\t\x1b]8;;${url}\x07Docs\x1b]8;;\x07\n`;
    const engine = createCcCandybarEngine(TEST_ENGINE);
    const [result] = engine.parse("{{ .source }}").evaluate({ source: input });
    expect(result!.plain).toBe("\u2067אבג\u2069\tDocs\n");
    expect(result!.spans).toEqual([
      expect.objectContaining({ start: 2, end: 3, style: expect.objectContaining({ color: expect.objectContaining({ number: 1 }) }) }),
      expect.objectContaining({ start: 6, end: 10, style: expect.objectContaining({ link: url }) }),
    ]);
    const [painted] = engine.parse("{{ .source }}").evaluate({ source: "\x1b[31mhi\x1b[0m" });
    expect(painted!.plain).toBe("hi");
    expect(painted!.style).toMatchObject({ color: expect.objectContaining({ number: 1 }) });
  });

  test("nested transforms retain original UTF-16 ranges, directional controls and paint", () => {
    let piece = new RichText("[[\u2067אבג\u2069 🌙]]");
    const look = Style.parse("not bold #ff000080 link https://example.org/");
    piece = piece.stylize(look, 4, 5);
    const template = createCcCandybarEngine(TEST_ENGINE).parse(
      '{{ define "inner" }}{{ .piece }}{{ end }}{{ define "outer" }}{{ include "inner" . }}{{ end }}' +
      '{{ $value := include "outer" . | trimPrefix "[[" | trimSuffix "]]" }}{{ $value }}',
    );
    const [result] = template.evaluate({ piece });
    expect(result).toBeInstanceOf(RichText);
    expect(result!.plain).toBe("\u2067אבג\u2069 🌙");
    expect(result!.spans).toContainEqual(expect.objectContaining({ start: 2, end: 3, style: look }));
  });

  test.each([["", "empty|fallback|true"], ["x", "present|x|false"]])(
    "control flow and Sprig use the visible label %j", (label, expected) => {
      expect(evalText('{{ define "piece" }}{{ bold .label }}{{ end }}{{ $p := include "piece" . }}' +
        '{{ if $p }}present{{ else }}empty{{ end }}|{{ default "fallback" $p }}|{{ empty $p }}', { label })).toBe(expected);
    },
  );

  test("plain trimming stays usable by string-only functions and printf projects the label", () => {
    expect(evalText('{{ "prefix-x!" | trimPrefix "prefix-" | trimSuffix "!" | upper }}', {})).toBe("X");
    const [formatted] = createCcCandybarEngine(TEST_ENGINE).parse('{{ define "label" }}{{ link "https://example.org" "Docs" }}{{ end }}{{ printf "%s" (include "label" .) }}').evaluate({});
    expect(formatted!.plain).toBe("Docs");
    expect(formatted!.spans).toHaveLength(0);
  });
});
